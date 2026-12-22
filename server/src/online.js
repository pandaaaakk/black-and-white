"use strict";

// 公网模式单独启动一个游戏服务，始终只转发它自己的回环端口。
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const https = require("node:https");
const path = require("node:path");
const readline = require("node:readline");
const { WebSocket } = require("ws");
const { createServer, openBrowser } = require("./index");
const { version } = require("../package.json");

const ROOT = path.resolve(__dirname, "../..");
const agent = new https.Agent({ proxyEnv: process.env, keepAlive: false });

function providers(port) {
    const cloudflared = path.join(ROOT, "cloudflared.exe");
    return [
        {
            name: "localhost.run",
            command: "ssh",
            args: ["-F", "none", "-T", "-o", "BatchMode=yes", "-o", "IdentityAgent=none",
                "-o", "PubkeyAuthentication=no", "-o", "StrictHostKeyChecking=yes",
                "-o", "UserKnownHostsFile=server/localhost.run.known_hosts",
                "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=12",
                "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3",
                "-R", `80:127.0.0.1:${port}`, "nokey@localhost.run", "--", "--output", "json"],
            address(line) {
                let event;
                try { event = JSON.parse(line); } catch { return; }
                if (event?.type !== "run.localhost.tunnel.registered") return;
                const host = event.data?.address;
                if (typeof host === "string" && /^[a-z0-9-]+\.(?:app\.)?(?:lhr\.life|localhost\.run)$/i.test(host)) {
                    return `https://${host}`;
                }
            },
        },
        {
            name: "Cloudflare",
            command: fs.existsSync(cloudflared) ? cloudflared : "cloudflared",
            args: ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`],
            address: line => line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?=\s|$)/i)?.[0],
        },
    ];
}

function checkHttp(origin, signal) {
    return new Promise((resolve, reject) => {
        const req = https.get(origin + "/healthz", { agent, signal }, res => {
            let body = "";
            res.on("error", reject);
            res.on("data", chunk => {
                body += chunk;
                if (body.length > 4096) res.destroy(new Error("健康检查响应异常"));
            });
            res.on("end", () => {
                let info;
                try { info = JSON.parse(body); } catch { /* 代理错误页 */ }
                if (res.statusCode !== 200 || info?.ok !== true || info.game !== "black-white"
                    || info.version !== version || info.protocol !== 2) {
                    reject(new Error(`公网游戏检查失败 HTTP ${res.statusCode}`));
                } else resolve();
            });
        });
        req.on("error", reject);
    });
}

// 经公网双向收发，不加入大厅、不占玩家座位。
function checkSocket(origin, signal) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(origin.replace(/^https:/, "wss:") + "/ws", {
            origin, agent, handshakeTimeout: 15000,
        });
        const stop = () => ws.terminate();
        ws.once("error", reject);
        ws.once("close", () => {
            signal.removeEventListener("abort", stop);
            reject(new Error("公网实时连接已关闭"));
        });
        ws.once("open", () => ws.ping());
        ws.once("pong", () => { resolve(); ws.close(); });
        signal.addEventListener("abort", stop, { once: true });
    });
}

async function verify(origin, controller) {
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
        await Promise.all([checkHttp(origin, controller.signal), checkSocket(origin, controller.signal)]);
    } finally {
        clearTimeout(timer);
        controller.abort();
    }
}

function share(server, port) {
    const options = providers(port);
    let active, retryTimer, stopped = false;

    function start(index) {
        if (stopped) return;
        if (index === options.length) {
            console.error("暂时无法建立公网连接。保留本局，60 秒后自动重试。");
            server.updateSharing({ state: "retrying" });
            retryTimer = setTimeout(() => start(0), 60000);
            return;
        }
        server.updateSharing({ state: "connecting" });
        const provider = options[index];
        console.log(`正在通过 ${provider.name} 开启公网联机…`);
        const child = spawn(provider.command, provider.args, {
            cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
        });
        active = child;
        let origin, verification, ready = false, failure, retry;
        const timeout = setTimeout(() => fail("申请超时"), 30000);

        function fail(reason) {
            failure = reason;
            child.kill();
        }
        async function test(url, attempt) {
            const current = new AbortController();
            verification = current;
            try {
                await verify(url, current);
            } catch (error) {
                if (stopped || active !== child || verification !== current) return;
                if (!attempt) {
                    retry = setTimeout(() => test(url, 1), 3500);
                } else fail(error.code || error.message);
                return;
            }
            if (stopped || active !== child || verification !== current) return;
            ready = true;
            server.updateSharing({ state: "ready", origin: url });
            console.log(`公网连接已验证  ${url}\n请在电脑上建房，点击“复制公网邀请链接”。保持此窗口开启。`);
        }
        function receive(line) {
            if (stopped || active !== child || failure) return;
            if (line.includes("provisioning failed with status 429")) failure = "申请受限 HTTP 429";
            if (line.includes("Host key verification failed")) failure = "服务端身份校验失败";
            const url = provider.address(line);
            if (!url || url === origin) return;
            clearTimeout(timeout);
            clearTimeout(retry);
            verification?.abort();
            origin = url;
            ready = false;
            server.updateSharing({ state: "checking" });
            console.log("正在验证公网 HTTPS 和 WebSocket 连接…");
            test(url, 0);
        }
        for (const input of [child.stdout, child.stderr]) {
            readline.createInterface({ input }).on("line", receive);
        }
        child.once("error", error => { failure = error.code; });
        child.once("close", () => {
            clearTimeout(timeout);
            clearTimeout(retry);
            verification?.abort();
            active = null;
            if (stopped) return;
            console.error(`${provider.name} 连接已结束（${failure || "连接中断"}）。`);
            if (ready) {
                server.updateSharing({ state: "connecting" });
                retryTimer = setTimeout(() => start(0), 2000);
            } else start(index + 1);
        });
    }
    start(0);
    return () => {
        stopped = true;
        clearTimeout(retryTimer);
        active?.kill();
    };
}

async function main() {
    const server = createServer({ online: true });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    const local = `http://127.0.0.1:${port}/`;
    console.log(`黑与白 v${version} · 公网联机\n房主本机入口  ${local}\n公网大厅对持有网址的人开放，建议设置房间密码。按 Ctrl+C 停止分享和游戏。`);
    const stopSharing = share(server, port);
    const stop = () => {
        stopSharing();
        server.shutdown(() => process.exit(0));
        setTimeout(() => process.exit(0), 1500).unref();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    process.once("exit", stopSharing);
    if (!process.argv.includes("--no-open")) openBrowser(local);
    if (process.argv.includes("--stop-on-eof")) {
        process.stdin.resume();
        process.stdin.once("end", stop);
    }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exit(1); });
module.exports = { providers, share };
