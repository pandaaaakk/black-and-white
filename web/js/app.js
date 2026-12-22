// 黑与白：前端主程序
import { t, setLang, getLang, guessLang } from "./i18n.js";
import { avatar, AVATAR_COUNT } from "./avatars.js";
import { Net } from "./net.js";

const $ = selector => document.querySelector(selector);
const main = $("#main");
const dialog = $("#dialog");
const dialogContent = $("#dialog-content");
const toastEl = $("#toast");

// ───────────── 本地存储 ─────────────
const params = new URLSearchParams(location.search);
const localPage = ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(location.hostname);
const namespace = (params.get("profile") || "").replace(/[^\w-]/g, "").slice(0, 16);
const ID_KEY = "bw.identity" + (namespace ? "." + namespace : "");
const LANG_KEY = "bw.lang";

function loadJSON(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function saveIdentity() {
    try { localStorage.setItem(ID_KEY, JSON.stringify(identity)); } catch { /* 无痕模式等情况 */ }
}

const stored = loadJSON(ID_KEY);
const identity = {
    id: stored?.id || "", secret: stored?.secret || "",
    name: stored?.name || "", avatar: Number.isInteger(stored?.avatar) ? stored.avatar : Math.floor(Math.random() * AVATAR_COUNT),
};
const firstVisit = !stored?.name;
let savedLang = null;
try { savedLang = localStorage.getItem(LANG_KEY); } catch { /* 忽略 */ }
setLang(savedLang || guessLang());

const inviteParam = params.get("room") || "";
if (params.has("room")) {
    params.delete("room");
    const query = params.toString();
    history.replaceState(null, "", location.pathname + (query ? "?" + query : ""));
}

// ───────────── 状态 ─────────────
const S = {
    status: "connecting",
    welcomed: false,
    lobby: { rooms: [], online: 0, searching: 0 },
    room: null,
    version: "",
    lanOrigins: [],
    sharing: null,
    cloud: false,
    searching: false,
    timing: { reveal: 2000, result: 4000 },
    turnChoices: [15, 30, 60],
    emotes: ["hi", "gg", "nice", "think", "wow", "oops", "hurry", "thanks"],
    selected: null,
    filter: "all",
    pendingInvite: /^\d{6}$/.test(inviteParam) ? inviteParam : "",
    joinAttempt: null,
    fresh: false,
    newly: [false, false],
    animKey: "",
    bubbles: {},
    emoteOpen: false,
    view: "",
};

const net = new Net({
    hello: () => ({ t: "hello", id: identity.id || undefined, secret: identity.secret || undefined, name: identity.name, avatar: identity.avatar }),
    onStatus: status => {
        S.status = status;
        if (status === "offline" && S.sharing) {
            S.sharing = { state: "connecting" };
            if (S.view === "waiting" || S.view === "lobby") render();
        }
        renderTopbar();
    },
    onMessage: handle,
});

// ───────────── 小工具 ─────────────
function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function icon(name, cls = "") {
    return `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}
let toastTimer;
function toast(text) {
    clearTimeout(toastTimer);
    toastEl.textContent = text;
    toastEl.classList.add("show");
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 3200);
}
function send(data) {
    if (!net.send(data)) toast(t("err.offline"));
}
function formatCode(code) {
    return `${code.slice(0, 3)} ${code.slice(3)}`;
}
function roomName(room) {
    return room.quick ? t("room.quickName") : room.name;
}

// ───────────── 卡牌 ─────────────
function card(c, extra = "") {
    if (!c) return `<div class="card empty ${extra}"></div>`;
    const color = c.c === "w" ? "white" : "black";
    if (c.v === undefined) {
        return `<div class="card back ${color} ${extra}" role="img" aria-label="${esc(t("card." + c.c))}"><i></i></div>`;
    }
    return `<div class="card face ${color} ${extra}" role="img" aria-label="${esc(t("card." + c.c))} ${c.v}">` +
        `<span class="corner">${c.v}</span><span class="num">${c.v}</span><span class="corner flip">${c.v}</span></div>`;
}

// ───────────── 消息处理 ─────────────
function resetRoom() {
    S.room = null;
    S.selected = null;
    S.emoteOpen = false;
    S.animKey = "";
    S.bubbles = {};
    if (dialog.open && ["leave", "room-form", "invite"].includes(dialog.dataset.kind)) dialog.close();
}

function joinInvitation() {
    if (!S.pendingInvite || S.room || dialog.open || S.status !== "online") return;
    const code = S.pendingInvite;
    S.pendingInvite = "";
    tryJoin(code, "player");
}

function handle(msg) {
    switch (msg.t) {
        case "welcome": {
            identity.id = msg.id;
            if (msg.secret) identity.secret = msg.secret;
            identity.name = msg.profile.name;
            identity.avatar = msg.profile.avatar;
            saveIdentity();
            S.welcomed = true;
            S.version = msg.version || "";
            S.lanOrigins = msg.lanOrigins || [];
            S.sharing = msg.sharing || null;
            S.cloud = !!msg.cloud;
            // 断线期间的 left 和 queue 消息可能未送达，以本次握手为准。
            if (S.room && S.room.code !== msg.roomCode) {
                resetRoom();
                toast(t("left.expired"));
            }
            if (S.searching && !msg.queued && !msg.roomCode) toast(t("lobby.queueLost"));
            S.searching = !!msg.queued;
            if (msg.roomCode) S.pendingInvite = "";
            if (msg.emotes) S.emotes = msg.emotes;
            if (msg.turnChoices) S.turnChoices = msg.turnChoices;
            if (msg.timing) S.timing = msg.timing;
            renderTopbar();
            if (!msg.roomCode) render();
            if (firstVisit && !S.profileShown) {
                S.profileShown = true;
                profileDialog(true);
            }
            break;
        }
        case "sharing":
            S.sharing = msg.sharing;
            if (S.view === "waiting") render();
            else if (S.view === "lobby" && $("#share-status")) $("#share-status").outerHTML = sharingStatus();
            else if (S.sharing.state !== "ready") toast(t("share.interrupted"));
            break;
        case "lobby":
            S.lobby = msg;
            if (S.room) break;
            joinInvitation();
            if (S.view === "lobby") updateLobby();
            else render();
            break;
        case "queue":
            S.searching = msg.searching;
            if (S.view === "lobby") updateLobby();
            break;
        case "room":
            acceptRoom(msg.room);
            break;
        case "left":
            resetRoom();
            if (msg.reason !== "left") toast(t("left." + msg.reason));
            render();
            break;
        case "emote":
            S.bubbles[msg.seat] = { id: msg.id, until: Date.now() + 3000 };
            if (S.view === "table") render();
            setTimeout(() => { if (S.view === "table") render(); }, 3100);
            break;
        case "profile":
            identity.name = msg.profile.name;
            identity.avatar = msg.profile.avatar;
            saveIdentity();
            renderTopbar();
            break;
        case "kicked":
            kickedDialog();
            break;
        case "error":
            if (msg.ref === "join" && (msg.code === "password_required" || msg.code === "bad_password") && S.joinAttempt) {
                passwordDialog(S.joinAttempt.code, S.joinAttempt.as, msg.code === "bad_password");
            } else {
                toast(t("err." + msg.code));
            }
            break;
    }
}

function acceptRoom(room) {
    const prev = S.room;
    S.searching = false;
    S.room = room;
    if (dialog.open && dialog.dataset.kind === "password") dialog.close();
    const m = room.match;
    const key = m ? `${room.game}:${m.round}:${m.phase}:${room.phase}` : `${room.phase}`;
    S.fresh = key !== S.animKey;
    S.animKey = key;
    S.newly = [false, false];
    if (m && S.fresh && prev?.match && prev.game === room.game) {
        const before = prev.match.table || [null, null];
        S.newly = m.table.map((c, seat) => !!c && !before[seat]);
        S.newly.forEach((isNew, seat) => {
            if (isNew && m.auto?.[seat]) toast(seat === room.me.seat ? t("game.autoMine") : t("game.auto"));
        });
    } else if (m && S.fresh && !prev) {
        S.newly = [false, false];
    }
    if (!m || m.active !== room.me.seat || m.phase !== "lead" && m.phase !== "follow") S.selected = null;
    if (m && S.selected !== null && !m.hands[room.me.seat]?.some(c => c.v === S.selected)) S.selected = null;
    if (room.phase !== "playing") S.emoteOpen = false;
    render();
}

function tryJoin(code, as, password) {
    S.joinAttempt = { code, as };
    send({ t: "join", code, as, password });
}

// ───────────── 顶栏 ─────────────
function renderTopbar() {
    $(".brand").setAttribute("aria-label", t("nav.lobby"));
    $("#brand-name").textContent = t("brand");
    $("#nav-lobby").textContent = t("nav.lobby");
    $("#nav-rules").textContent = t("nav.rules");
    $("#nav-lobby").classList.toggle("current", !S.room);
    const lang = $("#lang");
    lang.textContent = t("lang.switch");
    lang.setAttribute("aria-label", t("lang.label"));
    const conn = $("#conn");
    conn.className = `conn ${S.status}`;
    conn.lastElementChild.textContent = t("conn." + S.status);
    $("#me-chip").innerHTML = `${avatar(identity.avatar, 24)}<span>${esc(identity.name || "…")}</span>`;
}

// ───────────── 页面分发 ─────────────
function render() {
    renderTopbar();
    if (!S.welcomed && !S.room) {
        S.view = "loading";
        main.innerHTML = `<section class="loading"><div class="spinner"></div><p>${t("conn.connecting")}</p></section>`;
        return;
    }
    const room = S.room;
    if (!room) {
        setView("lobby");
        main.innerHTML = lobbyView();
        updateLobby();
        return;
    }
    const seated = room.seats.every(Boolean);
    if (room.phase === "playing") {
        setView("table");
        main.innerHTML = tableView();
    } else if (room.phase === "finished" && room.match && seated && !room.forfeit) {
        setView("end");
        main.innerHTML = endView();
    } else {
        setView("waiting");
        main.innerHTML = waitingView();
    }
    S.fresh = false;
}

function setView(view) {
    if (S.view !== view) window.scrollTo(0, 0);
    S.view = view;
}

// ───────────── 大厅 ─────────────
function sharingStatus() {
    if (!S.sharing) return "";
    const { state, origin } = S.sharing;
    return `<p id="share-status" role="status" class="share-status ${state === "ready" ? "ready" : ""}">
        ${esc(t("share." + state))}${origin ? ` · ${esc(new URL(origin).host)}` : ""}
    </p>`;
}

function lobbyView() {
    return `<section class="hero">
        <div class="hero-art" aria-hidden="true">
            ${card({ c: "b", v: 8 }, "art a")}${card({ c: "w", v: 9 }, "art b")}
        </div>
        <h1>${esc(t("hero.title"))}</h1>
        <p class="hero-sub">${esc(t("hero.sub")).replace("\n", "<br>")}</p>
        ${sharingStatus()}
        ${S.cloud ? `<button class="btn link small" data-action="copy-lobby">${icon("link")}${t("cloud.copy")}</button>` : ""}
        <div class="hero-actions" id="hero-actions"></div>
        <form class="code-join" id="code-form" autocomplete="off">
            <input id="code-input" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" placeholder="${esc(t("lobby.codePh"))}" aria-label="${esc(t("lobby.codePh"))}" required>
            <button class="btn ghost small" type="submit">${t("lobby.join")}</button>
        </form>
    </section>
    <section class="rooms">
        <div class="rooms-head">
            <div><h2>${t("lobby.rooms")}</h2><p class="meta" id="lobby-meta"></p></div>
            <div class="segmented" role="tablist">
                <button role="tab" data-filter="all" aria-selected="${S.filter === "all"}">${t("lobby.filterAll")}</button>
                <button role="tab" data-filter="open" aria-selected="${S.filter === "open"}">${t("lobby.filterOpen")}</button>
            </div>
        </div>
        <div class="room-list" id="room-list"></div>
    </section>`;
}

function updateLobby() {
    const actions = $("#hero-actions");
    if (!actions) return;
    actions.innerHTML = S.searching
        ? `<div class="searching"><span class="pulse"></span>${t("lobby.searching")}<span class="dots"><i></i><i></i><i></i></span>
             <button class="btn ghost small" data-action="unquick">${t("lobby.cancel")}</button></div>`
        : `<button class="btn primary large" data-action="quick">${icon("bolt")}${t("lobby.quick")}</button>
           <button class="btn link large" data-action="create">${t("lobby.create")}${icon("chevron")}</button>`;
    const { online, searching } = S.lobby;
    $("#lobby-meta").textContent = t("lobby.online", { n: online })
        + (searching ? " · " + t("lobby.inQueue", { n: searching }) : "")
        + (S.version ? " · v" + S.version : "");
    for (const btn of document.querySelectorAll("[data-filter]")) btn.setAttribute("aria-selected", btn.dataset.filter === S.filter);
    const isOpen = room => room.phase !== "playing" && room.seats.includes(null);
    const rooms = S.lobby.rooms.filter(room => S.filter === "all" || isOpen(room));
    $("#room-list").innerHTML = rooms.length ? rooms.map(roomRow).join("") :
        `<div class="room-empty"><p>${t("lobby.empty")}</p><small>${t("lobby.emptySub")}</small></div>`;
}

function roomRow(room) {
    const open = room.phase !== "playing" && room.seats.includes(null);
    const status = room.phase === "playing" ? t("status.playing", { n: room.round }) : t("status." + room.phase);
    const seats = room.seats.map(s => (s ? `<span class="seat-dot" title="${esc(s.name)}">${avatar(s.avatar, 28)}</span>` : `<span class="seat-dot empty"></span>`)).join("");
    const watch = room.spectatorMode !== "off"
        ? `<button class="btn ghost small" data-action="watch" data-code="${room.code}" data-locked="${room.locked}">${icon("eye")}${t("room.watch")}</button>` : "";
    return `<div class="room-row ${open ? "" : "busy"}">
        <div class="room-info">
            <div class="room-name">${room.locked ? icon("lock", "lock") : ""}<span>${esc(roomName(room))}</span></div>
            <div class="room-sub"><span class="state ${room.phase}">${status}</span><span>${t("room.turn", { n: room.turn })}</span>${room.spectators ? `<span>${icon("eye")}${room.spectators}</span>` : ""}<span class="mono">#${room.code}</span></div>
        </div>
        <div class="room-seats">${seats}</div>
        <div class="room-actions">${watch}
            <button class="btn ${open ? "dark" : "ghost"} small" data-action="join" data-code="${room.code}" data-locked="${room.locked}" ${open ? "" : "disabled"}>${open ? t("room.join") : t("room.full")}</button>
        </div>
    </div>`;
}

// ───────────── 视角 ─────────────
function perspective(room) {
    const spectator = room.me.role === "spectator";
    const bottom = spectator ? 0 : room.me.seat;
    return { spectator, bottom, top: 1 - bottom };
}
function nameOf(room, seat) {
    return room.seats[seat]?.name ?? "—";
}
function label(room, seat) {
    if (room.me.role === "spectator") return nameOf(room, seat);
    return seat === room.me.seat ? t("game.you") : t("game.opponent");
}

// ───────────── 等待房间 ─────────────
function waitingView() {
    const room = S.room;
    const me = room.me;
    const isHost = me.seat !== null && room.host === me.seat;
    const s = room.settings;
    let banner = "";
    if (room.forfeit) {
        const forfeitName = room.forfeit.name;
        banner = `<div class="banner">${me.role === "player" && room.forfeit.seat !== me.seat && !room.seats.every(Boolean)
            ? esc(t("end.forfeitWin", { name: forfeitName })) : esc(t("room.lastForfeit", { name: forfeitName }))}</div>`;
    }
    const chips = [
        `<span class="chip">${t("room.turn", { n: s.turn })}</span>`,
        `<span class="chip">${icon("eye")}${t("spec." + s.spectators)}</span>`,
        room.locked ? `<span class="chip">${icon("lock")}${t("room.password")}</span>` : "",
    ].join("");
    const seatCard = seat => {
        const p = room.seats[seat];
        if (!p) return `<div class="seat-card empty"><div class="seat-avatar"><span class="empty-avatar"></span></div><b>${t("room.emptySeat")}</b><span class="pill muted">${icon("link")}${room.code}</span></div>`;
        const mine = seat === me.seat;
        return `<div class="seat-card ${p.ready ? "ready" : ""}">
            <div class="seat-avatar">${avatar(p.avatar, 88)}${room.host === seat ? `<span class="crown" title="${t("room.host")}">${icon("crown")}</span>` : ""}</div>
            <b>${esc(p.name)}${mine ? `<em>${t("room.you")}</em>` : ""}</b>
            <span class="pill ${p.ready ? "ok" : ""}">${p.ready ? icon("check") + t("room.isReady") : t("room.notReady")}</span>
            ${p.online ? "" : `<span class="offline-tag">${t("room.offline")}</span>`}
        </div>`;
    };
    const myReady = me.seat !== null && room.seats[me.seat]?.ready;
    const action = me.role === "player"
        ? `<button class="btn ${myReady ? "ghost" : "primary"} large wide" data-action="ready" data-ready="${!myReady}">${myReady ? t("room.unready") : room.phase === "finished" ? t("end.again") : t("room.ready")}</button>`
        : `<p class="watching">${icon("eye")}${t("room.watching")}</p>`;
    const spectators = room.spectators.length
        ? room.spectators.map(p => `<span class="spec" title="${esc(p.name)}">${avatar(p.avatar, 28)}</span>`).join("")
        : `<small>${t("room.noSpectators")}</small>`;
    return `<section class="waiting">
        ${banner}
        <div class="w-head">
            <span class="eyebrow">${t("room.code")}</span>
            <button class="code" data-action="copy-code" title="${esc(t("room.copyCode"))}">${formatCode(room.code)}</button>
            <h1>${esc(roomName(room))}</h1>
            <div class="chips">${chips}</div>
            <div class="w-tools">
                <button class="btn link" data-action="copy-link" ${S.sharing && S.sharing.state !== "ready" ? "disabled" : ""}>${icon("link")}${t(S.sharing ? "share.copy" : "room.copyLink")}</button>
                ${isHost ? `<button class="btn link" data-action="settings">${icon("gear")}${t("room.edit")}</button>` : ""}
            </div>
            ${sharingStatus()}
            ${localPage && S.lanOrigins.length === 1 ? `<p class="hint">${t("room.lan")} · ${esc(S.lanOrigins[0])}</p>` : ""}
        </div>
        <div class="seats">${seatCard(0)}<span class="vs">vs</span>${seatCard(1)}</div>
        <div class="w-actions">${action}<p class="hint">${t("room.startHint")}</p></div>
        <div class="spectators"><span class="eyebrow">${t("room.spectators")} ${room.spectators.length}</span><div>${spectators}</div></div>
        <button class="btn link subtle" data-action="leave">${icon("back")}${t("room.leave")}</button>
    </section>`;
}

// ───────────── 对局牌桌 ─────────────
function track(room, view) {
    const m = room.match;
    const dots = [];
    for (let i = 0; i < 9; i++) {
        const entry = m.history[i];
        let cls = "future";
        if (entry && entry.winner !== undefined) cls = entry.winner === null ? "tie" : entry.winner === view.bottom ? "win" : "loss";
        else if (i === m.round - 1 && m.phase !== "finished") cls = "current";
        dots.push(`<i class="${cls}"></i>`);
    }
    return `<div class="track" aria-hidden="true">${dots.join("")}</div>`;
}

function band(room, seat, view, position) {
    const m = room.match;
    const p = room.seats[seat] || { name: "—", avatar: 0, online: true };
    const active = m.active === seat;
    const bubble = S.bubbles[seat] && S.bubbles[seat].until > Date.now()
        ? `<span class="bubble">${esc(t("emote." + S.bubbles[seat].id))}</span>` : "";
    const isMe = room.me.seat === seat;
    const leads = (m.phase === "lead" || m.phase === "follow") && m.leader === seat;
    const mini = position === "top"
        ? `<div class="mini-hand">${m.hands[seat].map(c => card(c, "mini")).join("")}</div>` : "";
    const emote = isMe && position === "bottom"
        ? `<div class="emote-wrap"><button class="btn round" data-action="emote-menu" aria-label="${t("game.emote")}" aria-expanded="${S.emoteOpen}">${icon("chat")}</button>
            ${S.emoteOpen ? `<div class="emote-pop">${S.emotes.map(id => `<button data-emote="${id}">${esc(t("emote." + id))}</button>`).join("")}</div>` : ""}</div>` : "";
    const playButton = isMe && position === "bottom" && active
        ? `<button class="btn primary play-btn" data-action="play" ${S.selected === null ? "disabled" : ""}>${S.selected === null ? t("game.pick") : t("game.playN", { n: S.selected })}</button>` : "";
    return `<div class="band ${position} ${active ? "active" : ""}">
        <div class="who">
            <div class="avatar-wrap">${avatar(p.avatar, 44)}
                <svg class="ring" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="24.5"/></svg>${bubble}</div>
            <div class="who-text">
                <b>${esc(p.name)}${isMe ? `<em>${t("room.you")}</em>` : ""}</b>
                <small>${leads ? `<span class="lead-tag">${t("game.lead")}</span>` : ""}${p.online ? "" : `<span class="offline-tag">${t("room.offline")}</span>`}<span class="clock" data-seat="${seat}"></span></small>
            </div>
        </div>
        ${mini}
        <div class="band-end">${playButton}${emote}<span class="score ${S.fresh && m.phase === "result" && m.history.at(-1)?.winner === seat ? "bump" : ""}">${m.score[seat]}</span></div>
    </div>`;
}

function stage(room, view) {
    const m = room.match;
    const phase = m.phase;
    const last = m.history.at(-1);
    const showing = phase === "reveal" || phase === "result";
    const slot = (seat, side) => {
        const c = m.table[seat];
        let cls = S.fresh && S.newly[seat] ? "drop" : "";
        if (phase === "result" && last.winner !== null) cls += last.winner === seat ? " won" : " lost";
        const colorLabel = c ? ` · ${t("card." + c.c)}` : "";
        return `<div class="slot ${side}">
            ${card(c, cls)}
            <span class="slot-label">${esc(label(room, seat))}<span class="${showing ? "strong" : ""}">${colorLabel}</span></span>
        </div>`;
    };
    let center = `<span class="vs-mark">vs</span>`;
    if (phase === "reveal") {
        center = `<div class="comparing"><span class="dots"><i></i><i></i><i></i></span><small>${t("game.comparing")}</small></div>`;
    } else if (phase === "result") {
        const symbol = last.winner === null ? "=" : last.winner === view.bottom ? "&gt;" : "&lt;";
        center = `<div class="relation ${S.fresh ? "pop" : ""}">${symbol}</div>`;
    }
    return `<div class="stage phase-${phase}">${slot(view.bottom, "left")}<div class="center">${center}</div>${slot(view.top, "right")}</div>`;
}

function statusLine(room, view) {
    const m = room.match;
    const me = room.me.seat;
    const spectator = view.spectator;
    const last = m.history.at(-1);
    let head = "";
    let sub = "";
    const colorWord = c => t("color." + c);
    if (m.phase === "lead") {
        if (spectator) head = t("game.specLead", { name: nameOf(room, m.leader) });
        else head = m.leader === me ? t("game.leadYou") : t("game.waitLead");
    } else if (m.phase === "follow") {
        const leadCard = m.table[m.leader];
        if (spectator) head = t("game.specFollow", { name: nameOf(room, m.leader), color: colorWord(leadCard.c), other: nameOf(room, 1 - m.leader) });
        else head = m.leader === me ? t("game.waitFollow") : t("game.followYou", { color: colorWord(leadCard.c) });
    } else if (m.phase === "reveal") {
        head = t("game.comparing");
        sub = [view.bottom, view.top].map(seat => `${label(room, seat)} · ${t("card." + m.table[seat].c)}`).join("　·　");
    } else if (m.phase === "result") {
        const w = last.winner;
        if (w === null) head = t("game.tie");
        else if (spectator) head = t("game.nameWins", { name: nameOf(room, w) });
        else head = w === me ? t("game.youWin") : t("game.youLose");
        if (m.history.length < 9) {
            const next = w ?? last.leader;
            sub = spectator ? t("game.nextName", { name: nameOf(room, next) }) : next === me ? t("game.nextYou") : t("game.nextThem");
        }
    }
    const offline = room.seats.findIndex(p => p && !p.online);
    const warn = offline !== -1 && offline !== me ? `<p class="warn">${esc(t("game.offline", { name: nameOf(room, offline) }))}</p>` : "";
    let progress = "";
    if ((m.phase === "reveal" || m.phase === "result") && room.stepEndsAt) {
        const total = m.phase === "reveal" ? S.timing.reveal : S.timing.result;
        const elapsed = Math.max(0, Math.min(total, total - (room.stepEndsAt - net.now())));
        progress = `<div class="progress"><i style="animation-duration:${total}ms;animation-delay:-${elapsed}ms"></i></div>`;
    }
    return `<div class="status ${m.phase}"><h2>${esc(head)}</h2><p>${esc(sub)}</p>${progress}${warn}</div>`;
}

function handView(room, view) {
    const m = room.match;
    if (view.spectator) {
        const cards = m.hands[view.bottom].slice().sort((a, b) => (a.v ?? 0) - (b.v ?? 0));
        return `<div class="hand watching-hand">${cards.map(c => `<div class="card-slot">${card(c)}</div>`).join("")}</div>`;
    }
    const me = room.me.seat;
    const myTurn = m.active === me;
    const cards = m.hands[me].slice().sort((a, b) => a.v - b.v);
    const hand = cards.map(c => `<button class="card-btn ${S.selected === c.v ? "chosen" : ""}" data-card="${c.v}" ${myTurn ? "" : "disabled"}
        aria-pressed="${S.selected === c.v}" aria-label="${esc(t("card." + c.c))} ${c.v}">${card(c)}</button>`).join("");
    return `<div class="hand ${myTurn ? "my-turn" : ""}">${hand}</div>`;
}

function tableView() {
    const room = S.room;
    const view = perspective(room);
    const m = room.match;
    return `<section class="table ${S.fresh ? "fresh" : ""}">
        <div class="table-head">
            <div class="th-left"><span class="th-room">${esc(roomName(room))}</span><span class="th-round">${t("game.round", { n: m.round })}<em> / 9</em></span></div>
            ${track(room, view)}
            <div class="th-right">${room.spectators.length ? `<span class="th-spec">${icon("eye")}${room.spectators.length}</span>` : ""}
                <button class="btn link subtle" data-action="leave">${t("room.leave")}</button></div>
        </div>
        ${band(room, view.top, view, "top")}
        ${stage(room, view)}
        ${statusLine(room, view)}
        ${band(room, view.bottom, view, "bottom")}
        ${handView(room, view)}
    </section>`;
}

// ───────────── 结算 ─────────────
function endView() {
    const room = S.room;
    const view = perspective(room);
    const m = room.match;
    const me = room.me.seat;
    const [a, b] = [m.score[view.bottom], m.score[view.top]];
    let title;
    if (a === b) title = t("end.draw");
    else if (view.spectator) title = t("end.winner", { name: nameOf(room, a > b ? view.bottom : view.top) });
    else title = a > b ? t("end.win") : t("end.lose");
    const ties = m.history.filter(h => h.winner === null).length;
    const columns = m.history.map((h, i) => {
        // 胜负以上排玩家为准，观众视角上排为座位 0。
        const cls = h.winner === null ? "tie" : h.winner === view.bottom ? "win" : "loss";
        const rel = t("recap." + cls);
        const lead = seat => (h.leader === seat ? `<span class="lead-dot" title="${t("game.lead")}"></span>` : `<span class="lead-dot none"></span>`);
        const mark = seat => (h.winner === seat ? "won" : "");
        return `<div class="recap-col ${cls}" style="--i:${i}">
            <span class="rn">${i + 1}</span>
            ${lead(view.bottom)}${card(h.cards[view.bottom], "small " + mark(view.bottom))}
            <span class="rel">${rel}</span>
            ${card(h.cards[view.top], "small " + mark(view.top))}${lead(view.top)}
        </div>`;
    }).join("");
    const myReady = me !== null && room.seats[me]?.ready;
    const otherReady = me !== null && room.seats[1 - me]?.ready;
    const actions = view.spectator
        ? `<p class="watching">${icon("eye")}${t("room.watching")}</p><button class="btn ghost large" data-action="leave-now">${t("end.back")}</button>`
        : `<button class="btn ${myReady ? "ghost" : "primary"} large" data-action="ready" data-ready="${!myReady}" >${myReady ? t("end.waitingAgain") : t("end.again")}</button>
           <button class="btn ghost large" data-action="leave-now">${t("end.back")}</button>`;
    return `<section class="end">
        <span class="eyebrow">${esc(roomName(room))}</span>
        <h1 class="end-title">${esc(title)}</h1>
        <div class="final">
            <div class="final-side">${avatar(room.seats[view.bottom].avatar, 40)}<span>${esc(label(room, view.bottom))}</span></div>
            <div class="final-score"><b>${a}</b><em>:</em><b>${b}</b></div>
            <div class="final-side">${avatar(room.seats[view.top].avatar, 40)}<span>${esc(label(room, view.top))}</span></div>
        </div>
        ${ties ? `<p class="muted">${t("end.ties", { n: ties })}</p>` : ""}
        <div class="recap">
            <div class="recap-head"><h2>${t("end.recap")}</h2><p>${t("end.recapHint")}</p></div>
            <div class="recap-labels"><span>${esc(label(room, view.bottom))}</span><span>${esc(label(room, view.top))}</span></div>
            <div class="recap-grid">${columns}</div>
        </div>
        <div class="end-actions">${actions}</div>
        ${otherReady && !myReady ? `<p class="hint strong">${t("end.opponentAgain")}</p>` : ""}
    </section>`;
}

// ───────────── 对话框 ─────────────
function openDialog(kind, html) {
    dialog.dataset.kind = kind;
    dialogContent.innerHTML = html;
    if (!dialog.open) dialog.showModal();
    const focus = dialogContent.querySelector("[autofocus]");
    if (focus) focus.focus();
}
function dialogHead(title, sub = "", closable = true) {
    return `<div class="d-head"><div><h2>${esc(title)}</h2>${sub ? `<p>${esc(sub)}</p>` : ""}</div>
        ${closable ? `<button class="btn round subtle" data-action="dismiss" aria-label="close">${icon("close")}</button>` : ""}</div>`;
}

function profileDialog(first = false) {
    const choices = Array.from({ length: AVATAR_COUNT }, (_, i) => `<label class="avatar-choice">
        <input type="radio" name="avatar" value="${i}" ${i === identity.avatar ? "checked" : ""}>${avatar(i, 48)}</label>`).join("");
    openDialog("profile", `${dialogHead(first ? t("profile.welcome") : t("profile.title"), first ? t("profile.welcomeSub") : "", !first)}
        <form data-form="profile" class="form">
            <label class="field"><span>${t("profile.name")}</span>
                <input name="name" maxlength="16" required value="${esc(identity.name)}" placeholder="${esc(t("profile.namePh"))}" autofocus></label>
            <fieldset class="field"><legend>${t("profile.avatar")}</legend><div class="avatar-grid">${choices}</div></fieldset>
            <button class="btn primary large wide" type="submit">${first ? t("profile.start") : t("profile.save")}</button>
        </form>`);
}

function roomFormDialog(edit = false) {
    const s = edit ? S.room.settings : { turn: 30, spectators: "colors" };
    const seg = (name, values, current, text) => `<div class="seg-field">${values.map(v => `<label>
        <input type="radio" name="${name}" value="${v}" ${v === current ? "checked" : ""}><span>${text(v)}</span></label>`).join("")}</div>`;
    openDialog("room-form", `${dialogHead(edit ? t("settings.title") : t("create.title"))}
        <form data-form="${edit ? "settings" : "create"}" class="form">
            ${edit ? "" : `<label class="field"><span>${t("create.name")}</span>
                <input name="name" maxlength="24" placeholder="${esc(t("create.namePh", { name: identity.name }))}"></label>
            <label class="field"><span>${t("create.password")}</span>
                <input name="password" type="password" maxlength="32" autocomplete="new-password" placeholder="${esc(t("create.passwordPh"))}"></label>`}
            <div class="field"><span>${t("create.turn")}</span>${seg("turn", S.turnChoices, s.turn, v => t("room.turn", { n: v }))}
                <small>${t("create.turnHint")}</small></div>
            <div class="field"><span>${t("create.spectators")}</span>${seg("spectators", ["off", "colors", "full"], s.spectators, v => t("spec." + v))}
                <small>${t("create.specHint")}</small></div>
            <button class="btn primary large wide" type="submit">${edit ? t("settings.save") : t("create.submit")}</button>
        </form>`);
}

function passwordDialog(code, as, wrong = false) {
    openDialog("password", `${dialogHead(t("pw.title"), `#${code}`)}
        <form data-form="password" class="form" data-code="${code}" data-as="${as}">
            <label class="field"><span>${t("create.password")}</span>
                <input name="password" type="password" maxlength="32" required autofocus autocomplete="off"></label>
            ${wrong ? `<p class="form-error">${t("err.bad_password")}</p>` : ""}
            <button class="btn primary large wide" type="submit">${t("pw.submit")}</button>
        </form>`);
}

function rulesDialog() {
    const items = [1, 2, 3, 4].map(n => `<li><span class="rule-n">${n}</span><div><b>${t(`rules.${n}t`)}</b><p>${t(`rules.${n}b`)}</p></div></li>`).join("");
    openDialog("rules", `${dialogHead(t("rules.title"))}<ol class="rules">${items}</ol>
        <button class="btn primary large wide" data-action="dismiss">${t("rules.ok")}</button>`);
}

function leaveDialog() {
    const playing = S.room?.phase === "playing" && S.room.me.role === "player";
    openDialog("leave", `${dialogHead(t("leave.title"), playing ? t("leave.playing") : t("leave.body"))}
        <div class="d-actions"><button class="btn ghost large" data-action="dismiss" autofocus>${t("leave.stay")}</button>
        <button class="btn danger large" data-action="leave-now">${t("leave.confirm")}</button></div>`);
}

function kickedDialog() {
    openDialog("kicked", `${dialogHead(t("kicked.title"), t("kicked.body"), false)}
        <button class="btn primary large wide" data-action="reconnect">${t("kicked.reconnect")}</button>`);
}

dialog.addEventListener("cancel", event => {
    if (dialog.dataset.kind === "kicked") event.preventDefault();
});
dialog.addEventListener("close", joinInvitation);
dialog.addEventListener("click", event => {
    if (event.target === dialog && dialog.dataset.kind !== "kicked" && dialog.dataset.kind !== "profile") dialog.close();
});

// ───────────── 复制 ─────────────
function copyInvite(index) {
    if (!S.room) return;
    if (S.sharing) {
        if (S.sharing.state !== "ready" || !S.sharing.origin) return;
        copyText(`${S.sharing.origin}/?room=${S.room.code}`, "share.copied");
        return;
    }
    const useLan = localPage && !S.cloud;
    const origins = useLan ? S.lanOrigins : [location.origin];
    if (!origins.length) {
        openDialog("invite", dialogHead(t("room.copyLink"), t("room.noLan")));
        return;
    }
    if (origins.length > 1 && index === undefined) {
        const options = origins.map((origin, i) => `<button class="btn ghost wide" data-action="copy-link" data-index="${i}">${icon("copy")}${esc(origin)}</button>`);
        openDialog("invite", dialogHead(t("room.lan"), t("room.chooseLan")) + options.join(""));
        return;
    }
    const origin = origins[index ?? 0];
    if (!origin) return;
    if (dialog.open && dialog.dataset.kind === "invite") dialog.close();
    copyText(`${origin}/?room=${S.room.code}`, useLan ? "room.lanCopied" : "room.copied");
}

async function copyText(text, message = "room.copied") {
    try {
        if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
        else {
            const area = document.createElement("textarea");
            area.value = text;
            area.className = "offscreen";
            document.body.appendChild(area);
            area.select();
            const ok = document.execCommand("copy");
            area.remove();
            if (!ok) throw new Error("copy");
        }
        toast(t(message));
    } catch {
        toast(t(message === "cloud.copied" ? "cloud.failed" : "room.copyFail"));
    }
}

// ───────────── 事件 ─────────────
function playSelected() {
    if (S.selected === null || !S.room?.match) return;
    send({ t: "play", card: S.selected, game: S.room.game });
}

document.addEventListener("click", event => {
    const target = event.target.closest("button, [data-filter]");
    if (!target || target.disabled) {
        if (S.emoteOpen && !event.target.closest(".emote-wrap")) { S.emoteOpen = false; render(); }
        return;
    }
    if (target.dataset.filter) {
        S.filter = target.dataset.filter;
        updateLobby();
        return;
    }
    if (target.dataset.card) {
        const value = Number(target.dataset.card);
        S.selected = S.selected === value ? null : value;
        render();
        document.querySelector(`[data-card="${value}"]`)?.focus({ preventScroll: true });
        return;
    }
    if (target.dataset.emote) {
        send({ t: "emote", id: target.dataset.emote });
        S.emoteOpen = false;
        render();
        return;
    }
    const code = target.dataset.code;
    switch (target.dataset.action) {
        case "home":
            if (S.room) leaveDialog();
            else window.scrollTo({ top: 0, behavior: "smooth" });
            break;
        case "rules": rulesDialog(); break;
        case "lang":
            setLang(getLang() === "zh" ? "en" : "zh");
            try { localStorage.setItem(LANG_KEY, getLang()); } catch { /* 忽略 */ }
            render();
            break;
        case "profile": profileDialog(false); break;
        case "dismiss": dialog.close(); break;
        case "quick": send({ t: "quick" }); break;
        case "unquick": send({ t: "unquick" }); break;
        case "create": roomFormDialog(false); break;
        case "settings": roomFormDialog(true); break;
        case "join":
            if (target.dataset.locked === "true") { S.joinAttempt = { code, as: "player" }; passwordDialog(code, "player"); }
            else tryJoin(code, "player");
            break;
        case "watch":
            if (target.dataset.locked === "true") { S.joinAttempt = { code, as: "spectator" }; passwordDialog(code, "spectator"); }
            else tryJoin(code, "spectator");
            break;
        case "ready": send({ t: "ready", ready: target.dataset.ready === "true" }); break;
        case "leave": leaveDialog(); break;
        case "leave-now": if (dialog.open) dialog.close(); send({ t: "leave" }); break;
        case "copy-code": copyText(S.room.code); break;
        case "copy-lobby": if (S.cloud) copyText(`${location.origin}/`, "cloud.copied"); break;
        case "copy-link": copyInvite(target.dataset.index); break;
        case "play": playSelected(); break;
        case "emote-menu": S.emoteOpen = !S.emoteOpen; render(); break;
        case "reconnect": dialog.close(); net.connect(); break;
    }
});

document.addEventListener("submit", event => {
    const form = event.target;
    event.preventDefault();
    const data = new FormData(form);
    switch (form.dataset.form || form.id) {
        case "code-form": {
            const code = $("#code-input").value.replace(/\D/g, "");
            if (code.length === 6) tryJoin(code, "player");
            break;
        }
        case "profile":
            identity.name = String(data.get("name") || "").trim().slice(0, 16) || identity.name;
            identity.avatar = Number(data.get("avatar"));
            saveIdentity();
            send({ t: "profile", name: identity.name, avatar: identity.avatar });
            renderTopbar();
            dialog.close();
            break;
        case "create":
            send({ t: "create", name: String(data.get("name") || "").trim() || t("create.namePh", { name: identity.name }),
                password: String(data.get("password") || ""), turn: Number(data.get("turn")), spectators: String(data.get("spectators")) });
            dialog.close();
            break;
        case "settings":
            send({ t: "settings", turn: Number(data.get("turn")), spectators: String(data.get("spectators")) });
            dialog.close();
            break;
        case "password":
            S.joinAttempt = { code: form.dataset.code, as: form.dataset.as };
            send({ t: "join", code: form.dataset.code, as: form.dataset.as, password: String(data.get("password") || "") });
            break;
    }
});

document.addEventListener("input", event => {
    if (event.target.id === "code-input") event.target.value = event.target.value.replace(/\D/g, "").slice(0, 6);
});

document.addEventListener("keydown", event => {
    if (dialog.open || S.view !== "table" || event.target.closest("input, textarea")) return;
    const m = S.room?.match;
    if (!m || m.active === null || m.active !== S.room.me.seat || event.repeat) return;
    if (/^[1-9]$/.test(event.key)) {
        const value = Number(event.key);
        if (m.hands[S.room.me.seat].some(c => c.v === value)) {
            S.selected = value;
            render();
        }
    } else if (event.key === "Enter" && S.selected !== null) {
        event.preventDefault();
        playSelected();
    } else if (event.key === "Escape" && S.selected !== null) {
        S.selected = null;
        render();
    }
});

// ───────────── 倒计时动画 ─────────────
const RING = 2 * Math.PI * 24.5;
function tick() {
    const room = S.room;
    if (S.view === "table" && room?.deadline && room.match) {
        const total = room.settings.turn * 1000;
        const left = Math.max(0, room.deadline - net.now());
        const ratio = left / total;
        const seconds = Math.ceil(left / 1000);
        for (const ring of document.querySelectorAll(".band.active .ring circle")) {
            ring.style.strokeDasharray = RING;
            ring.style.strokeDashoffset = RING * (1 - ratio);
        }
        for (const clock of document.querySelectorAll(".clock")) {
            const active = Number(clock.dataset.seat) === room.match.active;
            const text = active ? `${seconds}s` : "";
            if (clock.textContent !== text) clock.textContent = text;
            clock.classList.toggle("urgent", active && seconds <= 5);
        }
        document.querySelector(".band.active")?.classList.toggle("urgent", seconds <= 5);
    }
    requestAnimationFrame(tick);
}

// ───────────── 启动 ─────────────
render();
net.connect();
requestAnimationFrame(tick);
