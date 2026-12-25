"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Match } = require("../src/game");
const { Lobby } = require("../src/lobby");

// ───────────── 可控时钟 ─────────────
function fakeClock() {
    let now = 1_000_000;
    let seq = 0;
    const timers = new Map();
    return {
        now: () => now,
        setTimeout(fn, ms) { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
        clearTimeout(id) { timers.delete(id); },
        advance(ms) {
            const end = now + ms;
            for (;;) {
                let next = null;
                for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
                if (!next) break;
                timers.delete(next[0]);
                now = next[1].at;
                next[1].fn();
            }
            now = end;
        },
    };
}

function client(lobby, name, previous) {
    const inbox = [];
    const c = { inbox, closed: false };
    c.session = lobby.connect(msg => inbox.push(msg), () => { c.closed = true; });
    c.send = msg => c.session.receive(msg);
    c.last = t => [...inbox].reverse().find(m => m.t === t);
    c.room = () => c.last("room")?.room;
    c.send({ t: "hello", name, avatar: 1, id: previous?.id, secret: previous?.secret });
    c.id = c.last("welcome").id;
    c.secret = c.last("welcome").secret ?? previous?.secret;
    return c;
}

function setup(timing) {
    const clock = fakeClock();
    const lobby = new Lobby({ clock, timing });
    return { clock, lobby };
}

function seatedPair(settings = {}) {
    const env = setup();
    const a = client(env.lobby, "甲");
    const b = client(env.lobby, "乙");
    a.send({ t: "create", name: "测试房", turn: 30, spectators: "colors", ...settings });
    const code = a.room().code;
    b.send({ t: "join", code, password: settings.password });
    return { ...env, a, b, code };
}

function start(pair) {
    pair.a.send({ t: "ready" });
    pair.b.send({ t: "ready" });
    const room = pair.a.room();
    assert.equal(room.phase, "playing");
    return room;
}

// ───────────── 规则 ─────────────

test("比较阶段只亮颜色，结果阶段才给出胜负", () => {
    const m = new Match({ leader: 0 });
    m.hands = [[1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 5, 6, 7, 8, 9]];
    m.play(0, 6);
    assert.deepEqual(m.view(1).table, [{ c: "b" }, null]);
    m.play(1, 7);
    assert.equal(m.phase, "reveal");
    for (const viewer of [0, 1]) {
        const v = m.view(viewer);
        assert.equal(v.history[0].winner, undefined, "比较中不能泄露胜负");
        assert.deepEqual(v.score, [0, 0]);
        assert.equal(v.table[1 - viewer].v, undefined, "比较中不能泄露对手点数");
        assert.equal(v.table[1 - viewer].c, viewer === 0 ? "w" : "b");
    }
    m.advance();
    const v = m.view(0);
    assert.equal(v.phase, "result");
    assert.equal(v.history[0].winner, 1);
    assert.deepEqual(v.score, [0, 1]);
    assert.equal(v.table[1].v, undefined, "结果阶段依旧不公开点数");
    m.advance();
    assert.equal(m.phase, "lead");
    assert.equal(m.leader, 1, "赢家下一轮先手");
});

test("平局保留原先手，九轮后公开全部点数", () => {
    const m = new Match({ leader: 1 });
    for (let card = 1; card <= 9; card++) {
        m.play(m.leader, card);
        m.play(1 - m.leader, card);
        m.advance();
        m.advance();
        if (card < 9) assert.equal(m.leader, 1);
    }
    assert.equal(m.phase, "finished");
    const v = m.view(0);
    assert.deepEqual(v.score, [0, 0]);
    assert.ok(v.history.every(h => h.cards.every(c => typeof c.v === "number")));
});

test("非法出牌被拒绝", () => {
    const m = new Match({ leader: 0 });
    assert.throws(() => m.play(1, 3), { code: "not_your_turn" });
    assert.throws(() => m.play(0, 10), { code: "bad_card" });
    assert.throws(() => m.play(0, "3"), { code: "bad_card" });
    m.play(0, 3);
    assert.throws(() => m.play(0, 4), { code: "not_your_turn" });
    assert.throws(() => m.play(1, 3.5), { code: "bad_card" });
});

test("观众视角由房主设置决定", () => {
    const m = new Match({ leader: 0 });
    assert.ok(m.view("spectator").hands.flat().every(c => c.v === undefined));
    assert.ok(m.view("spectator", { full: true }).hands.flat().every(c => typeof c.v === "number"));
});

// ───────────── 房间流程 ─────────────

test("完整一局：倒计时、比较停顿 2 秒、结果停留 4 秒、自动下一轮", () => {
    const pair = seatedPair();
    const { a, b, clock } = pair;
    let room = start(pair);
    const players = [a, b];
    for (let round = 1; round <= 9; round++) {
        room = a.room();
        assert.equal(room.match.round, round);
        assert.equal(room.match.phase, "lead");
        const leader = players[room.match.leader];
        const follower = players[1 - room.match.leader];
        leader.send({ t: "play", card: leader.room().match.hands[leader.room().me.seat][0].v, game: room.game });
        assert.equal(follower.room().match.phase, "follow");
        follower.send({ t: "play", card: follower.room().match.hands[follower.room().me.seat][0].v });
        assert.equal(a.room().match.phase, "reveal");
        assert.equal(a.room().stepEndsAt, clock.now() + 2000);
        clock.advance(1999);
        assert.equal(a.room().match.phase, "reveal");
        clock.advance(1);
        assert.equal(b.room().match.phase, "result");
        assert.equal(b.room().stepEndsAt, clock.now() + 4000);
        clock.advance(4000);
    }
    room = a.room();
    assert.equal(room.phase, "finished");
    assert.equal(room.match.phase, "finished");
    assert.ok(room.match.history.every(h => h.cards.every(c => typeof c.v === "number")));
    // 再来一局
    a.send({ t: "ready" });
    assert.equal(b.room().phase, "finished");
    b.send({ t: "ready" });
    assert.equal(a.room().phase, "playing");
    assert.equal(a.room().game, 2);
});

test("超时自动随机出牌", () => {
    const pair = seatedPair({ turn: 15 });
    const room = start(pair);
    const leaderSeat = room.match.leader;
    pair.clock.advance(15000 + 799);
    assert.equal(pair.a.room().match.phase, "lead");
    pair.clock.advance(1);
    const after = pair.a.room();
    assert.equal(after.match.phase, "follow");
    assert.equal(after.match.auto[leaderSeat], true);
    assert.equal(after.match.hands[leaderSeat].length, 8);
});

test("完整对局后换人不会继承复盘、比分或准备状态", () => {
    const pair = seatedPair();
    const { a, b, clock, lobby, code } = pair;
    const watcher = client(lobby, "观众");
    watcher.send({ t: "join", code, as: "spectator" });
    start(pair);
    for (let card = 1; card <= 9; card++) {
        for (let turn = 0; turn < 2; turn++) {
            const active = a.room().match.active;
            [a, b][active].send({ t: "play", card: active ? 10 - card : card });
        }
        clock.advance(6000);
    }
    assert.deepEqual(a.room().match.score, [4, 4]);
    watcher.send({ t: "leave" });
    a.send({ t: "ready" });
    assert.equal(b.room().match.history.length, 9);
    b.send({ t: "leave" });
    assert.equal(a.room().match, null);
    const c = client(lobby, "丙");
    c.send({ t: "join", code });
    for (const player of [a, c]) {
        assert.equal(player.room().phase, "waiting");
        assert.equal(player.room().match, null);
        assert.ok(player.room().seats.every(p => !p.ready));
    }
    const game = start({ a, b: c });
    assert.deepEqual(game.match.score, [0, 0]);
    assert.equal(game.game, 2);
    assert.equal(game.match.history.length, 0);
});

test("重连握手区分保留座位、过期、重启和队列取消", () => {
    const { a, lobby, clock, code } = seatedPair();
    a.session.close();
    clock.advance(59999);
    const back = client(lobby, "甲", a);
    assert.equal(back.last("welcome").roomCode, code);
    assert.equal(back.last("welcome").version, require("../package.json").version);
    back.session.close();
    clock.advance(60000);
    const expired = client(lobby, "甲", back);
    assert.equal(expired.last("welcome").roomCode, null);
    assert.ok(expired.last("lobby"));
    const fresh = setup().lobby;
    const afterRestart = client(fresh, "甲", back);
    assert.equal(afterRestart.last("welcome").roomCode, null);
    afterRestart.send({ t: "quick" });
    assert.equal(afterRestart.last("queue").searching, true);
    afterRestart.session.close();
    const again = client(fresh, "甲", afterRestart);
    assert.equal(again.last("welcome").queued, false);
    again.send({ t: "quick" });
    assert.equal(again.last("queue").searching, true);
    again.send({ t: "unquick" });
    assert.equal(again.last("queue").searching, false);
});

test("快速匹配跳过房主掉线的空房", () => {
    const { lobby } = setup();
    const a = client(lobby, "甲");
    a.send({ t: "create" });
    a.session.close();
    const b = client(lobby, "乙");
    b.send({ t: "quick" });
    assert.equal(b.last("queue").searching, true);
    assert.equal(b.room(), undefined);
});

test("密码房间：列表可见，进入需要密码", () => {
    const pair = setup();
    const a = client(pair.lobby, "甲");
    const b = client(pair.lobby, "乙");
    a.send({ t: "create", name: "私房", password: "abc", turn: 60, spectators: "off" });
    const code = a.room().code;
    pair.clock.advance(300);
    const listed = b.last("lobby").rooms.find(r => r.code === code);
    assert.equal(listed.locked, true);
    b.send({ t: "join", code });
    assert.equal(b.last("error").code, "password_required");
    b.send({ t: "join", code, password: "abd" });
    assert.equal(b.last("error").code, "bad_password");
    b.send({ t: "join", code, password: "abc", as: "spectator" });
    assert.equal(b.last("error").code, "no_spectators");
    b.send({ t: "join", code, password: "abc" });
    assert.equal(b.room().code, code);
});

test("观众只能看到颜色；房主可改为公开点数", () => {
    const pair = seatedPair();
    const c = client(pair.lobby, "丙");
    c.send({ t: "join", code: pair.code, as: "spectator" });
    assert.equal(c.room().me.role, "spectator");
    start(pair);
    assert.ok(c.room().match.hands.flat().every(card => card.v === undefined));
    const full = seatedPair({ spectators: "full" });
    const d = client(full.lobby, "丁");
    d.send({ t: "join", code: full.code, as: "spectator" });
    start(full);
    assert.ok(d.room().match.hands.flat().every(card => typeof card.v === "number"));
    d.send({ t: "emote", id: "hi" });
    assert.equal(d.last("error").code, "not_seated");
});

test("断线 60 秒内重连保留座位，超时判负", () => {
    const pair = seatedPair();
    start(pair);
    pair.b.session.close();
    assert.equal(pair.a.room().seats[1].online, false);
    pair.clock.advance(30000);
    // 新连接用旧身份重连
    const re = { inbox: [] };
    re.session = pair.lobby.connect(m => re.inbox.push(m));
    re.session.receive({ t: "hello", id: pair.b.id, secret: pair.b.secret, name: "乙" });
    const roomMsg = re.inbox.find(m => m.t === "room");
    assert.ok(roomMsg, "重连后直接回到牌桌");
    assert.equal(roomMsg.room.me.seat, 1);
    assert.equal(pair.a.room().seats[1].online, true);
    // 再次断线并超时
    re.session.close();
    pair.clock.advance(60000);
    const room = pair.a.room();
    assert.equal(room.phase, "finished");
    assert.equal(room.forfeit.seat, 1);
    assert.equal(room.seats[1], null);
    assert.equal(room.match, null, "判负后不再下发任何手牌和复盘");
});

test("同一身份在新窗口打开时，旧窗口被踢下线", () => {
    const { lobby } = setup();
    const a = client(lobby, "甲");
    const other = { inbox: [] };
    other.session = lobby.connect(m => other.inbox.push(m));
    other.session.receive({ t: "hello", id: a.id, secret: a.secret });
    assert.equal(a.last("kicked").reason, "elsewhere");
    assert.equal(a.closed, true);
    assert.ok(other.inbox.find(m => m.t === "welcome"));
});

test("错误的密钥不能冒用别人的身份", () => {
    const { lobby } = setup();
    const a = client(lobby, "甲");
    const evil = { inbox: [] };
    evil.session = lobby.connect(m => evil.inbox.push(m));
    evil.session.receive({ t: "hello", id: a.id, secret: "x".repeat(32) });
    const welcome = evil.inbox.find(m => m.t === "welcome");
    assert.notEqual(welcome.id, a.id);
    assert.ok(welcome.secret);
});

test("快速匹配：两人排队自动开局；有空房时直接加入", () => {
    const { lobby } = setup();
    const a = client(lobby, "甲");
    const b = client(lobby, "乙");
    a.send({ t: "quick" });
    assert.equal(a.last("queue").searching, true);
    b.send({ t: "quick" });
    assert.equal(a.room().phase, "playing");
    assert.equal(a.room().quick, true);

    const c = client(lobby, "丙");
    const d = client(lobby, "丁");
    c.send({ t: "create", name: "空房", turn: 30, spectators: "colors" });
    d.send({ t: "quick" });
    assert.equal(d.room().code, c.room().code);
    assert.equal(c.room().seats[1].ready, true);
    c.send({ t: "ready" });
    assert.equal(c.room().phase, "playing");
});

test("房主离开后转交房主；最后一人离开房间关闭", () => {
    const pair = seatedPair();
    const spectator = client(pair.lobby, "丙");
    spectator.send({ t: "join", code: pair.code, as: "spectator" });
    pair.a.send({ t: "leave" });
    assert.equal(pair.b.room().host, 1);
    pair.b.send({ t: "settings", turn: 15 });
    assert.equal(pair.b.room().settings.turn, 15);
    pair.b.send({ t: "leave" });
    assert.equal(spectator.last("left").reason, "closed");
    assert.equal(pair.lobby.rooms.size, 0);
});

test("对局中离开判负，房间保留给另一位玩家", () => {
    const pair = seatedPair();
    start(pair);
    pair.a.send({ t: "leave" });
    const room = pair.b.room();
    assert.equal(room.phase, "finished");
    assert.equal(room.forfeit.seat, 0);
    assert.equal(room.host, 1);
    const c = client(pair.lobby, "丙");
    c.send({ t: "join", code: pair.code });
    assert.equal(c.room().me.seat, 0);
    assert.equal(c.room().phase, "waiting");
    assert.equal(c.room().match, null);
    assert.equal(c.room().forfeit, null);
});

test("表情有频率限制", () => {
    const pair = seatedPair();
    pair.a.send({ t: "emote", id: "gg" });
    assert.equal(pair.b.last("emote").id, "gg");
    pair.a.send({ t: "emote", id: "hi" });
    assert.equal(pair.a.last("error").code, "too_fast");
    pair.clock.advance(1200);
    pair.a.send({ t: "emote", id: "hi" });
    assert.equal(pair.b.last("emote").id, "hi");
});

test("昵称清洗与长度限制", () => {
    const { lobby } = setup();
    const a = client(lobby, "  \u0000很长很长很长很长很长很长很长很长很长的名字  ");
    const name = a.last("welcome").profile.name;
    assert.equal(Array.from(name).length, 16);
    assert.ok(!name.includes("\u0000"));
});
