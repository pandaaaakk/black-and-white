"use strict";
// 黑与白：大厅、房间、计时、断线重连。与网络层无关，index.js 负责把 WebSocket 接进来。

const crypto = require("node:crypto");
const { Match, GameError } = require("./game");
const { version } = require("../package.json");

const DEFAULT_TIMING = {
    reveal: 2000,       // 只亮颜色的停顿
    result: 4000,       // 公布大小后的停留
    grace: 800,         // 出牌倒计时的网络宽限
    reconnect: 60000,   // 断线后保留座位的时间
    emoteGap: 1200,     // 两次表情的最短间隔
    lobbyThrottle: 250, // 大厅列表推送的合并间隔
    idlePlayer: 6 * 60 * 60 * 1000,
};
const TURN_CHOICES = [15, 30, 60];
const SPECTATOR_MODES = ["off", "colors", "full"];
const EMOTES = ["hi", "gg", "nice", "think", "wow", "oops", "hurry", "thanks"];
const AVATAR_COUNT = 12;
const MAX_SPECTATORS = 30;
const MAX_ROOMS = 2000;
const ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

function clean(value, max) {
    if (typeof value !== "string") return "";
    const text = value
        .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    return Array.from(text).slice(0, max).join("");
}
const hash = (text, salt = "") => crypto.createHash("sha256").update(salt + "\u0000" + text).digest("hex");
const token = () => crypto.randomBytes(24).toString("base64url");

class Room {
    constructor(code, host, { name, password, turn, spectators, quick = false }, now) {
        this.code = code;
        this.name = name;
        this.quick = quick;
        this.salt = token();
        this.passHash = password ? hash(password, this.salt) : null;
        this.settings = { turn, spectators };
        this.hostId = host.id;
        this.seats = [host.id, null];
        this.ready = [false, false];
        this.spectators = new Set();
        this.phase = "waiting"; // waiting | playing | finished
        this.match = null;
        this.game = 0;
        this.forfeit = null;
        this.timer = null;
        this.deadline = null;   // 出牌截止时间
        this.stepEndsAt = null; // 比较动画的阶段结束时间
        this.created = now;
    }
    seatOf(id) {
        const seat = this.seats.indexOf(id);
        return seat === -1 ? null : seat;
    }
    members() {
        return [...this.seats.filter(Boolean), ...this.spectators];
    }
}

class Lobby {
    constructor({ clock = { now: Date.now, setTimeout, clearTimeout }, rand = crypto.randomInt, timing = {} } = {}) {
        this.clock = clock;
        this.rand = rand;
        this.timing = { ...DEFAULT_TIMING, ...timing };
        this.players = new Map();
        this.rooms = new Map();
        this.queue = [];
        this.lobbyTimer = null;
    }

    // ───────────── 连接与身份 ─────────────

    connect(send, close = () => {}) {
        const conn = { send, close, player: null, open: true };
        return {
            receive: msg => this.receive(conn, msg),
            close: () => this.disconnect(conn),
            get player() { return conn.player; },
        };
    }

    receive(conn, msg) {
        if (!conn.open) return;
        try {
            if (!msg || typeof msg !== "object" || typeof msg.t !== "string") throw new GameError("bad_request");
            if (msg.t === "hello") return this.hello(conn, msg);
            const player = conn.player;
            if (!player) throw new GameError("not_ready");
            const handler = this.handlers[msg.t];
            if (!handler) throw new GameError("bad_request");
            handler.call(this, player, msg);
        } catch (error) {
            if (!(error instanceof GameError)) throw error;
            this.emit(conn, { t: "error", code: error.code, ref: typeof msg?.t === "string" ? msg.t : undefined });
        }
    }

    emit(conn, data) {
        if (conn.open) conn.send({ ...data, now: this.clock.now() });
    }
    tell(player, data) {
        for (const conn of player.conns) this.emit(conn, data);
    }

    hello(conn, msg) {
        if (conn.player) throw new GameError("bad_request");
        let player = null;
        let id = typeof msg.id === "string" && ID_PATTERN.test(msg.id) ? msg.id : null;
        const secret = typeof msg.secret === "string" && ID_PATTERN.test(msg.secret) ? msg.secret : null;
        let issued = null;
        if (id && secret) {
            const known = this.players.get(id);
            if (!known) player = this.addPlayer(id, secret);
            else if (known.secretHash === hash(secret)) player = known;
        }
        if (!player) {
            id = token();
            issued = token();
            player = this.addPlayer(id, issued);
        }
        this.setProfile(player, msg);
        // 同一身份只保留最新的窗口
        for (const old of player.conns) {
            this.emit(old, { t: "kicked", reason: "elsewhere" });
            old.open = false;
            old.player = null;
            old.close();
        }
        player.conns.clear();
        player.conns.add(conn);
        conn.player = player;
        player.seen = this.clock.now();
        if (player.offlineTimer) {
            this.clock.clearTimeout(player.offlineTimer);
            player.offlineTimer = null;
        }
        this.emit(conn, {
            t: "welcome",
            version,
            roomCode: player.room?.code ?? null,
            queued: player.queued,
            id: player.id,
            secret: issued || undefined,
            profile: { name: player.name, avatar: player.avatar },
            emotes: EMOTES,
            turnChoices: TURN_CHOICES,
            timing: { reveal: this.timing.reveal, result: this.timing.result },
        });
        if (player.room) {
            this.pushRoom(player.room);
        } else {
            this.emit(conn, { t: "lobby", ...this.lobbySnapshot() });
        }
        if (player.queued) this.emit(conn, { t: "queue", searching: true });
        this.scheduleLobby();
    }

    addPlayer(id, secret) {
        const player = {
            id, secretHash: hash(secret), name: "", avatar: 0, conns: new Set(),
            room: null, queued: false, offlineTimer: null, lastEmote: 0, seen: this.clock.now(),
        };
        this.players.set(id, player);
        return player;
    }

    setProfile(player, msg) {
        const name = clean(msg.name, 16);
        player.name = name || player.name || `Player${String(this.rand(10000)).padStart(4, "0")}`;
        if (Number.isInteger(msg.avatar) && msg.avatar >= 0 && msg.avatar < AVATAR_COUNT) player.avatar = msg.avatar;
    }

    disconnect(conn) {
        conn.open = false;
        const player = conn.player;
        conn.player = null;
        if (!player || !player.conns.delete(conn) || player.conns.size) return;
        player.seen = this.clock.now();
        this.unqueue(player);
        const room = player.room;
        if (room) {
            // 座位（或观战位置）保留一段时间，刷新页面或网络抖动后可以回来
            player.offlineTimer = this.clock.setTimeout(() => {
                player.offlineTimer = null;
                if (!player.conns.size && player.room === room) this.leave(player, "timeout");
            }, this.timing.reconnect);
            this.pushRoom(room);
        }
        this.scheduleLobby();
    }

    // ───────────── 大厅 ─────────────

    roomSummary(room) {
        const seat = id => (id ? { name: this.players.get(id).name, avatar: this.players.get(id).avatar } : null);
        return {
            code: room.code, name: room.name, quick: room.quick, locked: !!room.passHash,
            seats: room.seats.map(seat), spectators: room.spectators.size, phase: room.phase,
            round: room.match && room.phase === "playing" ? room.match.round : null,
            turn: room.settings.turn, spectatorMode: room.settings.spectators,
        };
    }

    lobbySnapshot() {
        const open = room => (room.phase !== "playing" && room.seats.includes(null) ? 0 : 1);
        const rooms = [...this.rooms.values()]
            .sort((a, b) => open(a) - open(b) || b.created - a.created)
            .slice(0, 200)
            .map(room => this.roomSummary(room));
        let online = 0;
        for (const player of this.players.values()) if (player.conns.size) online++;
        return { rooms, online, searching: this.queue.length };
    }

    scheduleLobby() {
        if (this.lobbyTimer) return;
        this.lobbyTimer = this.clock.setTimeout(() => {
            this.lobbyTimer = null;
            const snapshot = { t: "lobby", ...this.lobbySnapshot() };
            for (const player of this.players.values()) if (!player.room) this.tell(player, snapshot);
        }, this.timing.lobbyThrottle);
    }

    newCode() {
        for (;;) {
            const code = String(this.rand(1000000)).padStart(6, "0");
            if (!this.rooms.has(code)) return code;
        }
    }

    // ───────────── 房间 ─────────────

    roomView(room, player) {
        const seat = room.seatOf(player.id);
        const viewer = seat === null ? "spectator" : seat;
        const info = id => {
            const p = this.players.get(id);
            return { name: p.name, avatar: p.avatar, online: p.conns.size > 0 };
        };
        return {
            code: room.code, name: room.name, quick: room.quick, locked: !!room.passHash,
            settings: { ...room.settings },
            me: { role: seat === null ? "spectator" : "player", seat },
            host: room.seatOf(room.hostId),
            seats: room.seats.map((id, i) => (id ? { ...info(id), ready: room.ready[i] } : null)),
            spectators: [...room.spectators].map(info),
            phase: room.phase,
            game: room.game,
            forfeit: room.forfeit,
            match: room.match ? room.match.view(viewer, { full: room.settings.spectators === "full" }) : null,
            deadline: room.deadline,
            stepEndsAt: room.stepEndsAt,
        };
    }

    pushRoom(room) {
        for (const id of room.members()) {
            const player = this.players.get(id);
            this.tell(player, { t: "room", room: this.roomView(room, player) });
        }
        this.scheduleLobby();
    }

    requireOutside(player) {
        if (player.room) throw new GameError("already_in_room");
    }

    settingsFrom(msg, base = { turn: 30, spectators: "colors" }) {
        const turn = msg.turn === undefined ? base.turn : msg.turn;
        const spectators = msg.spectators === undefined ? base.spectators : msg.spectators;
        if (!TURN_CHOICES.includes(turn) || !SPECTATOR_MODES.includes(spectators)) throw new GameError("bad_settings");
        return { turn, spectators };
    }

    createRoom(player, msg, quick = false) {
        this.requireOutside(player);
        if (this.rooms.size >= MAX_ROOMS) throw new GameError("server_full");
        const settings = this.settingsFrom(msg);
        const password = quick || typeof msg.password !== "string" ? "" : msg.password.slice(0, 32);
        const name = quick ? "" : clean(msg.name, 24) || player.name;
        this.unqueue(player);
        const room = new Room(this.newCode(), player, { name, password, quick, ...settings }, this.clock.now());
        this.rooms.set(room.code, room);
        player.room = room;
        this.pushRoom(room);
        return room;
    }

    joinRoom(player, msg) {
        const room = typeof msg.code === "string" ? this.rooms.get(msg.code) : null;
        if (!room) throw new GameError("room_not_found");
        if (player.room === room) return this.pushRoom(room);
        this.requireOutside(player);
        if (room.passHash) {
            if (typeof msg.password !== "string" || !msg.password) throw new GameError("password_required");
            const given = Buffer.from(hash(msg.password.slice(0, 32), room.salt));
            if (!crypto.timingSafeEqual(given, Buffer.from(room.passHash))) throw new GameError("bad_password");
        }
        if (msg.as === "spectator") {
            if (room.settings.spectators === "off") throw new GameError("no_spectators");
            if (room.spectators.size >= MAX_SPECTATORS) throw new GameError("spectators_full");
            room.spectators.add(player.id);
        } else {
            const free = room.seats.indexOf(null);
            if (room.phase === "playing" || free === -1) throw new GameError("room_full");
            if (room.phase === "finished") {
                room.phase = "waiting";
                room.forfeit = null;
                room.ready = [false, false];
            }
            room.seats[free] = player.id;
            room.ready[free] = false;
        }
        this.unqueue(player);
        player.room = room;
        this.pushRoom(room);
        return room;
    }

    leave(player, reason = "left") {
        const room = player.room;
        if (!room) return;
        const seat = room.seatOf(player.id);
        player.room = null;
        if (seat === null) {
            room.spectators.delete(player.id);
        } else {
            if (room.phase === "playing") this.endByForfeit(room, seat);
            // 复盘只属于原来的两名玩家。有人离座后仅保留判负通知。
            room.match = null;
            if (!room.forfeit) room.phase = "waiting";
            room.seats[seat] = null;
            room.ready = [false, false];
            if (room.hostId === player.id) {
                const other = room.seats.find(Boolean);
                room.hostId = other || null;
            }
        }
        if (player.offlineTimer) {
            this.clock.clearTimeout(player.offlineTimer);
            player.offlineTimer = null;
        }
        this.tell(player, { t: "left", reason });
        this.tell(player, { t: "lobby", ...this.lobbySnapshot() });
        if (!room.seats.some(Boolean)) this.closeRoom(room);
        else this.pushRoom(room);
        this.scheduleLobby();
    }

    closeRoom(room) {
        this.clearTimer(room);
        this.rooms.delete(room.code);
        for (const id of room.members()) {
            const member = this.players.get(id);
            member.room = null;
            this.tell(member, { t: "left", reason: "closed" });
            this.tell(member, { t: "lobby", ...this.lobbySnapshot() });
        }
        room.seats = [null, null];
        room.spectators.clear();
        this.scheduleLobby();
    }

    setReady(player, msg) {
        const room = player.room;
        const seat = room ? room.seatOf(player.id) : null;
        if (seat === null) throw new GameError("not_seated");
        if (room.phase === "playing") throw new GameError("bad_phase");
        room.ready[seat] = msg.ready !== false;
        if (room.seats.every(Boolean) && room.ready.every(Boolean)) this.startMatch(room);
        else this.pushRoom(room);
    }

    changeSettings(player, msg) {
        const room = player.room;
        if (!room || room.hostId !== player.id) throw new GameError("not_host");
        if (room.phase === "playing") throw new GameError("bad_phase");
        room.settings = this.settingsFrom(msg, room.settings);
        room.ready = [false, false];
        if (room.settings.spectators === "off") {
            for (const id of [...room.spectators]) this.leave(this.players.get(id), "spectators_off");
        }
        this.pushRoom(room);
    }

    // ───────────── 对局与计时 ─────────────

    clearTimer(room) {
        if (room.timer) this.clock.clearTimeout(room.timer);
        room.timer = null;
        room.deadline = null;
        room.stepEndsAt = null;
    }

    startMatch(room) {
        room.match = new Match({ rand: this.rand });
        room.game += 1;
        room.phase = "playing";
        room.forfeit = null;
        room.ready = [false, false];
        this.startTurn(room);
    }

    startTurn(room) {
        this.clearTimer(room);
        const ms = room.settings.turn * 1000;
        room.deadline = this.clock.now() + ms;
        room.timer = this.clock.setTimeout(() => {
            room.timer = null;
            const match = room.match;
            if (room.phase !== "playing" || match.active === null) return;
            this.applyPlay(room, match.active, match.randomCard(match.active), true);
        }, ms + this.timing.grace);
        this.pushRoom(room);
    }

    startStep(room, ms) {
        this.clearTimer(room);
        room.stepEndsAt = this.clock.now() + ms;
        room.timer = this.clock.setTimeout(() => {
            room.timer = null;
            this.step(room);
        }, ms);
        this.pushRoom(room);
    }

    step(room) {
        if (room.phase !== "playing") return;
        const phase = room.match.advance();
        if (phase === "result") this.startStep(room, this.timing.result);
        else if (phase === "lead") this.startTurn(room);
        else {
            this.clearTimer(room);
            room.phase = "finished";
            this.pushRoom(room);
        }
    }

    applyPlay(room, seat, card, auto) {
        room.match.play(seat, card, auto);
        if (room.match.phase === "follow") this.startTurn(room);
        else this.startStep(room, this.timing.reveal);
    }

    play(player, msg) {
        const room = player.room;
        const seat = room ? room.seatOf(player.id) : null;
        if (seat === null || room.phase !== "playing") throw new GameError("bad_phase");
        if (msg.game !== undefined && msg.game !== room.game) throw new GameError("stale");
        this.applyPlay(room, seat, msg.card, false);
    }

    endByForfeit(room, seat) {
        this.clearTimer(room);
        room.phase = "finished";
        room.forfeit = { seat, name: this.players.get(room.seats[seat]).name };
    }

    emote(player, msg) {
        const room = player.room;
        const seat = room ? room.seatOf(player.id) : null;
        if (seat === null) throw new GameError("not_seated");
        if (!EMOTES.includes(msg.id)) throw new GameError("bad_request");
        const now = this.clock.now();
        if (now - player.lastEmote < this.timing.emoteGap) throw new GameError("too_fast");
        player.lastEmote = now;
        for (const id of room.members()) this.tell(this.players.get(id), { t: "emote", seat, id: msg.id });
    }

    // ───────────── 快速匹配 ─────────────

    quick(player) {
        this.requireOutside(player);
        if (player.queued) return;
        const open = [...this.rooms.values()]
            .filter(room => room.phase === "waiting" && !room.passHash && room.seats.includes(null)
                && room.seats.some(id => id && this.players.get(id).conns.size))
            .sort((a, b) => a.created - b.created)[0];
        if (open) {
            this.joinRoom(player, { code: open.code });
            this.setReady(player, { ready: true });
            return;
        }
        const partner = this.queue.find(p => p !== player && p.conns.size);
        if (partner) {
            this.unqueue(partner);
            const room = this.createRoom(partner, {}, true);
            this.joinRoom(player, { code: room.code });
            this.tell(partner, { t: "queue", searching: false });
            this.tell(player, { t: "queue", searching: false });
            room.ready = [true, true];
            this.startMatch(room);
            return;
        }
        player.queued = true;
        this.queue.push(player);
        this.tell(player, { t: "queue", searching: true });
        this.scheduleLobby();
    }

    unqueue(player) {
        if (!player.queued) return;
        player.queued = false;
        this.queue = this.queue.filter(p => p !== player);
        this.tell(player, { t: "queue", searching: false });
        this.scheduleLobby();
    }

    sweep() {
        const now = this.clock.now();
        for (const [id, player] of this.players) {
            if (!player.conns.size && !player.room && now - player.seen > this.timing.idlePlayer) this.players.delete(id);
        }
    }
}

Lobby.prototype.handlers = {
    profile(player, msg) {
        this.setProfile(player, msg);
        this.tell(player, { t: "profile", profile: { name: player.name, avatar: player.avatar } });
        if (player.room) this.pushRoom(player.room);
        this.scheduleLobby();
    },
    lobby(player) {
        this.tell(player, { t: "lobby", ...this.lobbySnapshot() });
    },
    create(player, msg) { this.createRoom(player, msg); },
    join(player, msg) { this.joinRoom(player, msg); },
    leave(player) { this.leave(player); },
    ready(player, msg) { this.setReady(player, msg); },
    settings(player, msg) { this.changeSettings(player, msg); },
    play(player, msg) { this.play(player, msg); },
    emote(player, msg) { this.emote(player, msg); },
    quick(player) { this.quick(player); },
    unquick(player) { this.unqueue(player); },
};

module.exports = { Lobby, TURN_CHOICES, SPECTATOR_MODES, EMOTES, AVATAR_COUNT, clean };
