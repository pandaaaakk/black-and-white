"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");
const { WebSocket } = require("ws");
const { createServer } = require("../src/index");
const { Lobby } = require("../src/lobby");

async function connect(origin, name, signal) {
    const socket = new WebSocket(origin.replace("http:", "ws:") + "/ws", { origin });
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
    await waitFor(message => message.t === "welcome");
    return {
        send,
        async roomWhen(predicate) {
            return (await waitFor(message => message.t === "room" && predicate(message.room))).room;
        },
    };
}

test("浏览器入口与 WebSocket 服务能完成一场九轮对局", { timeout: 10000 }, async t => {
    const server = createServer({ lobby: new Lobby({ timing: { reveal: 30, result: 40, reconnect: 1 } }) });
    server.listen(0, "127.0.0.1");
    t.after(() => new Promise(resolve => server.shutdown(resolve)));
    await once(server, "listening", { signal: t.signal });
    const origin = `http://127.0.0.1:${server.address().port}`;

    const home = await fetch(origin, { signal: t.signal });
    assert.equal(home.status, 200);
    assert.match(await home.text(), /type="module" src="\/js\/app\.js"/);
    for (const asset of ["/js/app.js", "/js/net.js", "/css/style.css"]) {
        const response = await fetch(origin + asset, { signal: t.signal });
        assert.equal(response.status, 200, asset);
        await response.arrayBuffer();
    }
    const health = await fetch(origin + "/healthz", { signal: t.signal });
    assert.deepEqual(await health.json(), { ok: true, game: "black-white", protocol: 2, rooms: 0 });

    const players = await Promise.all([connect(origin, "甲", t.signal), connect(origin, "乙", t.signal)]);
    const [host, guest] = players;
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
