"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");
const { WebSocket } = require("ws");
const { createServer, openRunningGame } = require("../src/index");
const { execFile } = require("node:child_process");
const http = require("node:http");
const run = require("node:util").promisify(execFile);
const { Lobby } = require("../src/lobby");
const { isLocalBrowser, lanOrigins } = require("../src/lan");
const { providers } = require("../src/online");

async function connect(origin, name, signal, headers = {}) {
    const socket = new WebSocket(origin.replace("http:", "ws:") + "/ws", { origin, headers });
    const messages = [];
    socket.on("message", data => messages.push(JSON.parse(data)));
    await once(socket, "open", { signal });

    const send = data => socket.send(JSON.stringify(data));
    async function waitFor(predicate) {
        while (true) {
            const index = messages.findIndex(predicate);
            if (index !== -1) return messages.splice(0, index + 1).at(-1);
            await once(socket, "message", { signal });
        }
    }

    send({ t: "hello", name, avatar: 1 });
    const welcome = await waitFor(message => message.t === "welcome");
    return {
        welcome,
        send,
        waitFor,
        async roomWhen(predicate) {
            return (await waitFor(message => message.t === "room" && predicate(message.room))).room;
        },
    };
}

test("公网启动器只解析服务注册消息，忽略其他网址和错误输出", () => {
    const [ssh, cloudflare] = providers(8769);
    assert.ok(ssh.args.includes("80:127.0.0.1:8769"));
    const registered = address => JSON.stringify({ type: "run.localhost.tunnel.registered", data: { address } });
    assert.equal(ssh.address(registered("example.app.lhr.life")), "https://example.app.lhr.life");
    assert.equal(ssh.address(registered("example.app.lhr.life.invalid")), undefined);
    assert.equal(ssh.address("welcome to https://localhost.run/"), undefined);
    assert.equal(cloudflare.address("|  https://test-abc.trycloudflare.com  |"), "https://test-abc.trycloudflare.com");
    assert.equal(cloudflare.address("https://test-abc.trycloudflare.com.invalid"), undefined);
});

test("公网邀请状态随通道变化，仅直连房主页面接收分享地址", { timeout: 5000 }, async t => {
    const server = createServer({ online: true });
    server.listen(0, "127.0.0.1");
    t.after(() => new Promise(resolve => server.shutdown(resolve)));
    await once(server, "listening");
    const local = `http://127.0.0.1:${server.address().port}`;
    const host = await connect(local, "甲", t.signal);
    assert.equal(host.welcome.sharing.state, "connecting");
    const ready = { state: "ready", origin: "https://test.app.lhr.life" };
    server.updateSharing(ready);
    assert.deepEqual((await host.waitFor(m => m.t === "sharing")).sharing, ready);
    const visitor = await connect(local, "乙", t.signal, { "x-forwarded-for": "192.0.2.10" });
    assert.equal(visitor.welcome.sharing, undefined);
    const secondPage = await connect(local, "丙", t.signal);
    assert.deepEqual(secondPage.welcome.sharing, ready);
    server.updateSharing({ state: "retrying" });
    assert.deepEqual((await host.waitFor(m => m.t === "sharing")).sharing, { state: "retrying" });
});

test("云端大厅不分发主机的内网地址或临时隧道", { timeout: 5000 }, async t => {
    const server = createServer({ cloud: true });
    server.listen(0, "127.0.0.1");
    t.after(() => new Promise(resolve => server.shutdown(resolve)));
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    const info = await (await fetch(origin + "/healthz")).json();
    assert.equal(info.cloud, true);
    assert.equal(info.lan, false);
    const { welcome } = await connect(origin, "云端", t.signal);
    assert.equal(welcome.cloud, true);
    assert.equal(welcome.lanOrigins, undefined);
    assert.equal(welcome.sharing, undefined);
});

test("静态页面压缩传输与未压缩内容一致", async t => {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    t.after(() => new Promise(resolve => server.shutdown(resolve)));
    await once(server, "listening");
    const path = `http://127.0.0.1:${server.address().port}/js/app.js`;
    const get = encoding => fetch(path, { headers: { "Accept-Encoding": encoding } });
    const plain = await get("identity");
    const compressed = await get("gzip");
    assert.equal(plain.headers.get("content-encoding"), null);
    assert.equal(compressed.headers.get("content-encoding"), "gzip");
    assert.ok(Number(compressed.headers.get("content-length")) < Number(plain.headers.get("content-length")));
    assert.equal(await compressed.text(), await plain.text());
});

test("本机邀请只使用当前监听端口与可用局域网地址，过滤虚拟网卡并去重", () => {
    const addr = address => ({ family: "IPv4", internal: false, address });
    const interfaces = {
        "VMware Network Adapter VMnet8": [addr("192.168.206.1")],
        loopback: [addr("127.0.0.1")],
        disconnected: [addr("169.254.30.44")],
        WLAN: [addr("10.1.2.3"), addr("10.1.2.3")],
        Ethernet: [addr("172.31.5.7"), addr("192.168.1.5"), addr("172.32.1.1")],
    };
    const lan = { address: "0.0.0.0", port: 8766 };
    assert.deepEqual(lanOrigins(lan, interfaces),
        ["http://10.1.2.3:8766", "http://172.31.5.7:8766", "http://192.168.1.5:8766"]);
    assert.deepEqual(lanOrigins(lan, {}), []);
    assert.deepEqual(lanOrigins({ ...lan, address: "127.0.0.1" }, interfaces), []);
});

test("只对电脑本机的直连页面提供局域网地址", () => {
    const req = (host, remoteAddress, headers = {}) => ({
        headers: { host, origin: `http://${host}`, ...headers }, socket: { remoteAddress },
    });
    assert.ok(isLocalBrowser(req("127.0.0.1:8765", "127.0.0.1")));
    assert.ok(isLocalBrowser(req("localhost:8765", "::1")));
    assert.ok(!isLocalBrowser(req("127.0.0.1:8765", "192.168.1.2")));
    assert.ok(!isLocalBrowser(req("example.com", "127.0.0.1")));
    assert.ok(!isLocalBrowser(req("localhost:8765", "127.0.0.1", { "x-forwarded-for": "10.1.1.3" })));
});

test("旧版占用端口时拒绝复用并提示更换端口", { timeout: 8000 }, async t => {
    const legacy = http.createServer((req, res) => {
        res.end(JSON.stringify({ ok: true, game: "black-white", protocol: 2, rooms: 0 }));
    });
    legacy.listen(0, "127.0.0.1");
    t.after(() => legacy.close());
    await once(legacy, "listening");
    const port = String(legacy.address().port);
    await assert.rejects(
        run(process.execPath, [require.resolve("../src/index"), "--open", "--port", port], { timeout: 5000 }),
        error => error.code === 1 && error.stderr.includes("旧版") && error.stderr.includes("--port")
    );
});

test("浏览器入口与 WebSocket 服务能完成一场九轮对局", { timeout: 10000 }, async t => {
    const server = createServer({ lobby: new Lobby({ timing: { reveal: 30, result: 40, reconnect: 1 } }) });
    server.listen(0, "127.0.0.1");
    t.after(() => new Promise(resolve => server.shutdown(resolve)));
    await once(server, "listening", { signal: t.signal });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const opened = [];
    assert.ok(await openRunningGame(origin + "/", url => opened.push(url)));
    assert.deepEqual(opened, [origin + "/"]);

    const home = await fetch(origin, { signal: t.signal });
    assert.equal(home.status, 200);
    assert.match(await home.text(), /type="module" src="\/js\/app\.js"/);
    for (const asset of ["/js/app.js", "/js/net.js", "/css/style.css"]) {
        const response = await fetch(origin + asset, { signal: t.signal });
        assert.equal(response.status, 200, asset);
        await response.arrayBuffer();
    }
    const health = await fetch(origin + "/healthz", { signal: t.signal });
    assert.deepEqual(await health.json(), { ok: true, game: "black-white", protocol: 2, version: require("../package.json").version, lan: false, rooms: 0 });
    await assert.rejects(
        run(process.execPath, [require.resolve("../src/index"), "--lan", "--open", "--port", String(server.address().port)], { timeout: 5000 }),
        error => error.code === 1 && error.stderr.includes("仅限本机")
    );

    const players = await Promise.all([connect(origin, "甲", t.signal), connect(origin, "乙", t.signal)]);
    const [host, guest] = players;
    assert.deepEqual(host.welcome.lanOrigins, []);
    host.send({ t: "create", name: "联机测试", turn: 30, spectators: "colors" });
    const waiting = await host.roomWhen(room => room.phase === "waiting");
    guest.send({ t: "join", code: waiting.code, as: "player" });
    await guest.roomWhen(room => room.seats.every(Boolean));
    for (const player of players) player.send({ t: "ready", ready: true });

    for (let round = 1; round <= 9; round++) {
        const [room] = await Promise.all(players.map(player => player.roomWhen(
            state => state.match?.round === round && state.match.phase === "lead"
        )));
        const lead = room.match.leader;
        const follow = 1 - lead;
        const cards = [round, 10 - round];
        players[lead].send({ t: "play", game: room.game, card: cards[lead] });
        const reply = await players[follow].roomWhen(state => state.match?.phase === "follow");
        assert.equal(reply.match.table[lead].v, undefined);
        players[follow].send({ t: "play", game: room.game, card: cards[follow] });

        for (const [seat, player] of players.entries()) {
            const reveal = await player.roomWhen(state => state.match?.phase === "reveal");
            assert.equal(reveal.match.table[1 - seat].v, undefined);
            assert.equal(reveal.match.history.at(-1).winner, undefined);
            const result = await player.roomWhen(state => state.match?.phase === "result");
            assert.equal(result.match.table[1 - seat].v, undefined);
            const winner = cards[0] === cards[1] ? null : Number(cards[1] > cards[0]);
            assert.equal(result.match.history.at(-1).winner, winner);
        }
    }

    for (const player of players) {
        const finished = await player.roomWhen(room => room.phase === "finished");
        assert.deepEqual(finished.match.score, [4, 4]);
        assert.equal(finished.match.history.length, 9);
        assert.ok(finished.match.history.every(round => round.cards.every(card => Number.isInteger(card.v))));
    }
});
