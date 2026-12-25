"use strict";
// Black & White serves the web client and WebSocket matches from one process.
// From the repository root: node server/src/index.js [--port 8765] [--host 0.0.0.0] [--open]
// Environment: PORT, HOST, GAME_CLOUD and ALLOWED_ORIGINS (comma-separated, same origin by default).

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { gzip } = require("node:zlib");
const { WebSocketServer } = require("ws");
const { Lobby } = require("./lobby");
const { isLocalBrowser, lanOrigins } = require("./lan");
const { version: VERSION } = require("../package.json");

const WEB_ROOT = path.resolve(__dirname, "..", "..", "web");
const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".json": "application/json; charset=utf-8",
    ".woff2": "font/woff2",
};
const SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
        "connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

function parseArgs(argv) {
    const cloud = process.env.GAME_CLOUD === "1" || process.env.RENDER === "true";
    const args = { port: Number(process.env.PORT) || 8765, host: process.env.HOST || (cloud ? "0.0.0.0" : "127.0.0.1"), open: false, cloud };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === "--port") args.port = Number(argv[++i]);
        else if (argv[i] === "--host") args.host = argv[++i];
        else if (argv[i] === "--lan") args.host = "0.0.0.0";
        else if (argv[i] === "--open") args.open = true;
    }
    return args;
}

function serveStatic(req, res) {
    let pathname;
    try {
        pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
    } catch {
        res.writeHead(400).end();
        return;
    }
    if (pathname === "/") pathname = "/index.html";
    const file = path.resolve(WEB_ROOT, "." + pathname);
    if (!file.startsWith(WEB_ROOT + path.sep) || !MIME[path.extname(file)]) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS }).end("Not found");
        return;
    }
    fs.readFile(file, (error, data) => {
        if (error) {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS }).end("Not found");
            return;
        }
        const type = MIME[path.extname(file)];
        const respond = compressed => {
            const body = compressed || data;
            res.writeHead(200, {
                "Content-Type": type,
                "Content-Length": body.length,
                "Cache-Control": "no-cache",
                "Vary": "Accept-Encoding",
                ...(compressed && { "Content-Encoding": "gzip" }),
                ...SECURITY_HEADERS,
            });
            res.end(req.method === "HEAD" ? undefined : body);
        };
        if (data.length > 1024 && /^(text\/|image\/svg)/.test(type)
            && /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers["accept-encoding"] || "")) {
            gzip(data, (err, result) => respond(err ? null : result));
        } else respond();
    });
}

function createServer({ lobby = new Lobby(), online = false, cloud = false,
    allowedOrigins = (process.env.ALLOWED_ORIGINS || "").split(",").filter(Boolean) } = {}) {
    const publicOrigin = cloud && process.env.RENDER_EXTERNAL_URL
        ? new URL(process.env.RENDER_EXTERNAL_URL).origin : null;
    let sharing = online ? { state: "connecting" } : null;
    const server = http.createServer((req, res) => {
        if (req.url === "/healthz") {
            res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ ok: true, game: "black-white", protocol: 2, version: VERSION,
                lan: !cloud && server.address()?.address === "0.0.0.0", ...(cloud && { cloud: true }), rooms: lobby.rooms.size }));
            return;
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
            res.writeHead(405).end();
            return;
        }
        serveStatic(req, res);
    });

    const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
    // 只有公网启动器能改变分享状态。转发来的玩家沿用自己打开的 HTTPS 域名。
    if (online) server.updateSharing = status => {
        sharing = status;
        const message = JSON.stringify({ t: "sharing", sharing });
        for (const ws of wss.clients) {
            if (ws.localHostPage && ws.readyState === ws.OPEN) ws.send(message);
        }
    };
    server.on("upgrade", (req, socket, head) => {
        let pathname;
        try { pathname = new URL(req.url, "http://x").pathname; }
        catch { return socket.destroy(); }
        const origin = req.headers.origin;
        let sameHost = false;
        try { sameHost = !!origin && new URL(origin).host === req.headers.host; } catch { /* 无效来源 */ }
        if (pathname !== "/ws" || (origin && !sameHost && origin !== publicOrigin && !allowedOrigins.includes(origin))) {
            socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
            socket.destroy();
            return;
        }
        wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws, req));
    });

    wss.on("connection", (ws, req) => {
        // Only the host's local browser needs LAN addresses. Remote guests share their current origin.
        ws.localHostPage = !cloud && isLocalBrowser(req);
        let tokens = 20;
        let last = Date.now();
        ws.alive = true;
        const session = lobby.connect(
            data => {
                if (ws.readyState !== ws.OPEN) return;
                if (cloud && data.t === "welcome") {
                    data = { ...data, cloud: true };
                } else if (ws.localHostPage && data.t === "welcome") {
                    data = { ...data, lanOrigins: lanOrigins(server.address()), sharing };
                }
                ws.send(JSON.stringify(data));
            },
            () => setTimeout(() => ws.close(4000, "elsewhere"), 50),
        );
        ws.on("pong", () => { ws.alive = true; });
        ws.on("message", (raw, isBinary) => {
            // 简单令牌桶：每秒最多 10 条，突发 20 条
            const now = Date.now();
            tokens = Math.min(20, tokens + ((now - last) / 1000) * 10);
            last = now;
            if (tokens < 1 || isBinary) return;
            tokens -= 1;
            let msg;
            try { msg = JSON.parse(raw.toString("utf8")); } catch { return; }
            try { session.receive(msg); } catch (error) { console.error("处理消息出错", error); }
        });
        ws.on("close", () => session.close());
        ws.on("error", () => {});
    });

    const heartbeat = setInterval(() => {
        for (const ws of wss.clients) {
            if (!ws.alive) { ws.terminate(); continue; }
            ws.alive = false;
            ws.ping();
        }
        lobby.sweep();
    }, 15000);
    server.shutdown = callback => {
        clearInterval(heartbeat);
        for (const ws of wss.clients) ws.terminate();
        server.close(callback);
    };
    return server;
}

function openBrowser(local) {
    require("node:child_process").exec(process.platform === "win32" ? `start "" "${local}"` : `xdg-open ${local}`);
}

async function openRunningGame(local, open = openBrowser, requireLan = false) {
    let health;
    try {
        const response = await fetch(new URL("healthz", local), {
            redirect: "error",
            signal: AbortSignal.timeout(1500),
        });
        if (!response.ok) return false;
        health = await response.json();
    } catch {
        return false;
    }
    if (health?.ok !== true || health.game !== "black-white") return false;
    const incompatible = health.protocol !== 2 || health.version !== VERSION;
    if (incompatible || (requireLan && !health.lan)) {
        const port = Number(new URL(local).port || 80);
        const other = port === 65535 ? 8765 : port + 1;
        const reason = incompatible ? `版本为 ${health.version || "旧版"}，当前需要 ${VERSION}` : "仅限本机访问，手机无法加入";
        console.error(`端口 ${port} 上的《黑与白》${reason}。请先关闭旧服务，或运行 start-game.cmd --port ${other}`);
        process.exitCode = 1;
        return true; // 已处理冲突，不能继续启动或打开旧版
    }
    console.log(`黑与白已在运行，正在打开现有游戏  ${local}`);
    open(local);
    return true;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const local = `http://127.0.0.1:${args.port}/`;
    const reuse = () => openRunningGame(local, openBrowser, args.host === "0.0.0.0");
    if (args.open && await reuse()) return;

    const server = createServer({ cloud: args.cloud });
    server.on("error", async error => {
        if (error.code === "EADDRINUSE" && args.open && await reuse()) {
            server.shutdown(() => {});
            return;
        }
        console.error(`无法启动（端口 ${args.port}）：${error.message}\n可以换一个端口，例如 --port 8766`);
        process.exit(1);
    });
    server.listen(args.port, args.host, () => {
        if (args.cloud) {
            console.log(`黑与白 v${VERSION} 云端服务已启动，监听端口 ${args.port}`);
            return;
        }
        console.log(`黑与白 v${VERSION} 已启动  ${local}`);
        if (args.host === "0.0.0.0") {
            const origins = lanOrigins(server.address());
            for (const origin of origins) console.log(`局域网地址      ${origin}/`);
            if (!origins.length) console.log("未找到局域网地址，请检查 Wi-Fi 或网线连接。");
        }
        console.log("按 Ctrl+C 停止服务。");
        if (args.open) openBrowser(local);
    });
    const stop = () => server.shutdown(() => process.exit(0));
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
}

if (require.main === module) main();

module.exports = { createServer, openRunningGame, openBrowser };
