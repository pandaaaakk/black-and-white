"use strict";
// 黑与白：HTTP 静态资源 + WebSocket 对战服务。
// 用法：node src/index.js [--port 8765] [--host 0.0.0.0] [--open]
// 环境变量：PORT、HOST、ALLOWED_ORIGINS（逗号分隔，留空表示只允许同源）、TRUST_PROXY=1

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { WebSocketServer } = require("ws");
const { Lobby } = require("./lobby");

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
    const args = { port: Number(process.env.PORT) || 8765, host: process.env.HOST || "127.0.0.1", open: false };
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
        res.writeHead(200, {
            "Content-Type": MIME[path.extname(file)],
            "Content-Length": data.length,
            "Cache-Control": "no-cache",
            ...SECURITY_HEADERS,
        });
        res.end(req.method === "HEAD" ? undefined : data);
    });
}

function createServer({ lobby = new Lobby(), allowedOrigins = (process.env.ALLOWED_ORIGINS || "").split(",").filter(Boolean) } = {}) {
    const server = http.createServer((req, res) => {
        if (req.url === "/healthz") {
            res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ ok: true, game: "black-white", protocol: 2, rooms: lobby.rooms.size }));
            return;
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
            res.writeHead(405).end();
            return;
        }
        serveStatic(req, res);
    });

    const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
    server.on("upgrade", (req, socket, head) => {
        const { pathname } = new URL(req.url, "http://x");
        const origin = req.headers.origin;
        let sameHost = false;
        try { sameHost = !!origin && new URL(origin).host === req.headers.host; } catch { /* 无效来源 */ }
        if (pathname !== "/ws" || (origin && !sameHost && !allowedOrigins.includes(origin))) {
            socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
            socket.destroy();
            return;
        }
        wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws, req));
    });

    wss.on("connection", ws => {
        let tokens = 20;
        let last = Date.now();
        ws.alive = true;
        const session = lobby.connect(
            data => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(data)); },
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

function main() {
    const args = parseArgs(process.argv.slice(2));
    const server = createServer();
    server.on("error", error => {
        console.error(`无法启动（端口 ${args.port}）：${error.message}\n可以换一个端口，例如 --port 8766`);
        process.exit(1);
    });
    server.listen(args.port, args.host, () => {
        const local = `http://127.0.0.1:${args.port}/`;
        console.log(`黑与白 已启动  ${local}`);
        if (args.host === "0.0.0.0") {
            for (const list of Object.values(require("node:os").networkInterfaces())) {
                for (const net of list || []) {
                    if (net.family === "IPv4" && !net.internal) console.log(`局域网地址      http://${net.address}:${args.port}/`);
                }
            }
        }
        console.log("按 Ctrl+C 停止服务。");
        if (args.open) {
            require("node:child_process").exec(process.platform === "win32" ? `start "" "${local}"` : `xdg-open ${local}`);
        }
    });
    const stop = () => server.shutdown(() => process.exit(0));
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
}

if (require.main === module) main();

module.exports = { createServer };
