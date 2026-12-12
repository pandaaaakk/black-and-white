"use strict";

const main = document.querySelector("#main");
const dialog = document.querySelector("#dialog");
const notice = document.querySelector("#notice");
const homeNav = document.querySelector("#home-nav");
const sessionKey = "black-white-seat-v1";
const queryRoom = new URLSearchParams(location.search).get("room") || "";
const inviteCode = /^\d{6}$/.test(queryRoom) ? queryRoom : "";
let seat = null;
let state = null;
let selected = null;
let busy = false;
let polling = false;
let hosts = [];
let inviteHost = "";
let noticeTimer;
let connectionOK = false;

function icon(name) {
    return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}
function esc(value) {
    return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function status(ok) {
    connectionOK = ok;
    const el = document.querySelector("#connection");
    el.className = `online ${ok ? "connected" : "offline"}`;
    el.lastElementChild.textContent = ok ? "服务已连接" : "连接中断";
}
function tell(message) {
    clearTimeout(noticeTimer);
    notice.textContent = message;
    notice.classList.add("visible");
    noticeTimer = setTimeout(() => notice.classList.remove("visible"), 3200);
}
async function api(action, data) {
    let response;
    try {
        response = await fetch(`/api/${action}`, data === undefined ?
            {cache:"no-store", signal:AbortSignal.timeout(8000)} :
            {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data), signal:AbortSignal.timeout(8000)});
    } catch {
        status(false);
        throw new Error("连接中断，正在尝试重新连接牌桌。");
    }
    status(true);
    const result = await response.json();
    if (!response.ok) {
        const error = new Error(result.error || "操作失败，请重试。");
        error.status = response.status;
        throw error;
    }
    return result;
}
function loadSeat() {
    try { return JSON.parse(sessionStorage.getItem(sessionKey)); }
    catch { return null; }
}
function remember(value) {
    seat = value;
    try {
        if (value) sessionStorage.setItem(sessionKey, JSON.stringify(value));
        else sessionStorage.removeItem(sessionKey);
    } catch { /* Browsers without tab storage can still play. */ }
}
function cleanAddress() {
    if (location.search) history.replaceState(null, "", location.pathname);
}

const pipMaps = {
    1:[4], 2:[0,8], 3:[0,4,8], 4:[0,2,6,8], 5:[0,2,4,6,8],
    6:[0,2,3,5,6,8], 7:[0,2,3,4,5,6,8], 8:[0,1,2,3,5,6,7,8], 9:[0,1,2,3,4,5,6,7,8]
};
function face(value, extra = "") {
    const color = value % 2 ? "white" : "black";
    const pips = pipMaps[value].map(p => `<i style="grid-area:${Math.floor(p/3)+1} / ${p%3+1}"></i>`).join("");
    return `<span class="face ${color} ${extra}" aria-hidden="true"><span class="face-frame"></span>
        <span class="corner top">${value}<b></b></span><span class="pips">${pips}</span>
        <span class="corner bottom">${value}<b></b></span></span>`;
}
function art() {
    return `<div class="art" aria-hidden="true"><div class="print-grid"></div><div class="sun"></div>
        <div class="orbit"></div><i class="spark one">✦</i><i class="spark two">✦</i>
        <div class="poster-card back">${face(8)}</div><div class="poster-card front">${face(9)}</div>
        <i class="crop tl"></i><i class="crop tr"></i><i class="crop bl"></i><i class="crop br"></i></div>`;
}
function lobby(prefill = "") {
    homeNav.textContent = "对战大厅";
    main.innerHTML = `<section class="hero"><div class="hero-copy">
        <div class="kicker"><span></span> BLACK &amp; WHITE</div>
        <h1>黑<span class="and">与</span>白</h1>
        <p>对手扣下一张黑牌。是 <b>2</b>，还是 <b>8</b>？<br>用手里的九张牌，赢下更多回合。</p>
        <div class="facts"><span>${icon("people")}双人对战</span><span>${icon("layers")}九轮定胜负</span></div>
        </div>${art()}</section>
        <section class="room-section" aria-labelledby="rooms-heading"><div class="section-title"><i></i><h2 id="rooms-heading">对战大厅</h2></div>
        <div class="room-options"><article class="room-option create">
          <div class="option-top"><span class="option-icon">${icon("plus")}</span><div><h3>创建房间</h3><p>开一张新牌桌，邀请好友入座。</p></div></div>
          <button id="create" class="button primary full" data-action="create"><span>创建房间</span>${icon("arrow")}</button>
        </article><article class="room-option join">
          <div class="option-top"><span class="option-icon">${icon("door")}</span><div><h3>加入房间</h3><p>输入好友的六位房间码，加入对局。</p></div></div>
          <form id="join-form"><label class="sr" for="roomcode">六位房间码</label><input id="roomcode" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="off" placeholder="输入 6 位房间码" value="${esc(prefill)}">
            <button class="button dark" type="submit">加入${icon("arrow")}</button></form>
        </article></div></section>
        <section class="quick"><div class="quick-head"><div class="section-title"><i></i><h2>玩法速览</h2></div><button class="text-button" data-action="rules">完整规则 ${icon("arrow")}</button></div>
        <div class="quick-list"><div>${icon("cards")}<span><b>辨颜色</b><small>奇数为白，偶数为黑</small></span></div><div>${icon("eye")}<span><b>猜点数</b><small>先手扣牌，后手应对</small></span></div><div>${icon("flag")}<span><b>赢回合</b><small>大牌得分，赢家先出</small></span></div></div></section>`;
    if (prefill) document.querySelector("#join-form button").focus();
}
function inviteURL() {
    const url = new URL(location.pathname, location.origin);
    if (inviteHost) url.hostname = inviteHost;
    url.searchParams.set("room", seat.code);
    return url.href;
}
function waiting() {
    const link = inviteURL();
    const sameDevice = ["localhost","127.0.0.1","[::1]"].includes(new URL(link).hostname);
    return `<section class="waiting-layout"><div class="waiting-content"><div class="kicker"><span></span> BLACK &amp; WHITE</div>
      <h1>等待对手入座<span class="red">.</span></h1><p>把房间码或邀请链接交给好友。对方入座后，对局自动开始。</p>
      <div class="invite-box"><span class="label">房间码</span><div class="code-line"><strong>${seat.code}</strong><button class="mini-button" data-action="copy-code" aria-label="复制房间码">${icon("copy")}</button></div>
      <div class="invite-input"><label for="invite-link">邀请链接</label><div><input id="invite-link" readonly value="${esc(link)}"><button class="button dark" data-action="copy-link">复制链接</button></div></div>
      ${hosts.length > 1 ? `<label class="host-select">邀请地址<select id="choose-host">${hosts.map(h=>`<option ${h===inviteHost ? "selected" : ""}>${esc(h)}</option>`).join("")}</select></label>` : ""}
      <small>${sameDevice ? "本机模式：在这台电脑的另一个浏览器窗口打开链接。" : "将邀请链接发给好友即可加入。局域网地址仅适用于同一网络。"}</small></div>
      <button class="text-button" data-action="leave">${icon("door")} 返回大厅</button></div>${art()}</section>`;
}
function colorName(c) { return c==="white" ? "白" : "黑"; }
function who(s) { return s===state.seat ? "你" : "对手"; }
function winnerText(w) { return w===null ? "本轮平局" : `${who(w)}赢下本轮`; }
function nextLeader(entry) { return entry.winner ?? entry.leader; }
function tableCard(seatId, label) {
    const c = state.table[seatId];
    const title = c ? `${colorName(c.color)}牌${c.value!==undefined ? " "+c.value : " · 已扣下"}` : "待出牌";
    let picture = `<span class="slot-empty">${icon("cards")}</span>`;
    if (c) picture = c.value!==undefined ? face(c.value, "table-face") :
        `<span class="card-back table-back ${c.color}"><i></i></span>`;
    return `<div class="slot"><div aria-hidden="true">${picture}</div><b>${label}<em> / </em>${title}</b></div>`;
}
function historyPanel() {
    const finished = state.phase==="finished";
    const rows = state.history.map((r,i)=>{
        const points = finished ? `<td>${r.cards[state.seat]}</td><td>${r.cards[1-state.seat]}</td>` : "";
        const result = r.winner===null ? "平局" : r.winner===state.seat ? "你赢了" : "你输了";
        return `<tr><td>${String(i+1).padStart(2,"0")}</td><td>${who(r.leader)}</td>${points}<td>${result}</td></tr>`;
    });
    const columns = finished ? "<th>你的牌</th><th>对手的牌</th>" : "";
    return `<section class="history"><div class="section-title"><i></i><h2>${finished ? "九轮复盘" : "回合战绩"}</h2></div>
        ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>轮次</th><th>先手</th>${columns}<th>结果</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>` :
        `<p class="muted">每轮记录胜负。九轮结束后可查看双方每轮的点数。</p>`}</section>`;
}
function roundComparison(winner) {
    const relation = winner===null ? ["等于","="] : winner===state.seat ? ["大于","&gt;"] : ["小于","&lt;"];
    return `<div class="round-comparison" role="img" aria-label="你的牌${relation[0]}对手的牌">
        <span>你的牌</span><strong>${relation[1]}</strong><span>对手的牌</span></div>`;
}
function match() {
    const s = state, me = s.seat, opp = 1-me;
    const playing = s.phase==="playing", finished = s.phase==="finished";
    const myTurn = playing && s.active===me;
    const last = s.history.at(-1);
    const done = s.ready.includes(me);
    const tied = s.score[me]===s.score[opp];
    const headline = finished ? (tied ? "整场平局" : s.score[me]>s.score[opp] ? "你赢得了对局" : "对手赢得了对局") :
      playing ? (myTurn ? "轮到你出牌" : "等待对手出牌") : winnerText(last.winner);
    const tip = finished ? `共 ${9-s.score[0]-s.score[1]} 轮平局。下方可查看九轮的具体点数。` :
      playing ? (myTurn ? (s.leader===me ? "你是先手，选一张牌扣到桌上。" : `对手扣下了${colorName(s.table[opp].color)}牌，选一张牌应对。`) :
      (s.leader===me ? "你的牌已锁定，对手只能看到颜色。" : "对手先手，扣牌后你将看到牌的颜色。")) :
      `下一轮由${who(nextLeader(last))}先手。`;
    const action = playing ? "" : `<button class="button ${done?"quiet":"primary"}" data-action="${finished?"again":"next"}" ${done?"disabled":""}>
        ${done ? "已确认，等待对手" : finished ? "再来一局" : "进入下一轮"}${done?"":icon("arrow")}</button>`;
    const backs = s.opponent.map(c=>`<span class="card-back ${c}" role="img" aria-label="${colorName(c)}牌"><i></i></span>`).join("");
    const hand = s.hand.map(v=>`<button class="card-pick ${selected===v?"chosen":""}" data-card="${v}" aria-label="${colorName(v%2?"white":"black")}牌 ${v}" aria-pressed="${selected===v}" ${myTurn?"":"disabled"}>${face(v)}</button>`).join("");
    return `<div class="match-head"><div><div class="kicker"><span></span> 房间 ${s.code}</div><h1>${finished?"对局结算":"对战牌桌"}</h1></div><button class="text-button" data-action="leave">${icon("door")} 离开房间</button></div>
      <section class="game-board"><div class="score-line"><span>对手手牌 <b>${s.opponent.length}</b></span><span class="score" aria-label="你和对手的比分">你 <strong>${s.score[me]}</strong><em>:</em><strong>${s.score[opp]}</strong> 对手</span></div>
      <div class="opponent-hand">${backs || '<span class="muted">手牌已用完</span>'}</div>
      <div class="arena"><div class="arena-copy"><div class="kicker"><span></span> 第 ${String(s.round).padStart(2,"0")} / 09 轮</div>
      <h2>${headline}</h2><p>${tip}</p>${action}${!playing && !done && s.ready.includes(opp) ? '<small class="ready-note">对手已确认</small>' : ""}</div>
      ${!playing && !finished ? roundComparison(last.winner) :
        `<div class="slots">${tableCard(me,"你")}<span class="vs">vs</span>${tableCard(opp,"对手")}</div>`}</div>
      <div class="hand-heading"><span>你的手牌 <b>${s.hand.length}</b></span><small>${playing ? (myTurn ? "点选手牌，再确认出牌" : "等待出牌") : finished ? "对局已结束" : "本轮已结算"}</small></div>
      <div class="hand">${hand || '<span class="muted">手牌已用完</span>'}</div>
      ${myTurn ? `<div class="play-row"><button class="button primary" data-action="play" ${selected===null?"disabled":""}>${selected===null?"确认出牌":"打出 "+selected+" 点"} ${icon("arrow")}</button></div>` : ""}</section>${historyPanel()}`;
}
function render() {
    if (!state) { lobby(); return; }
    homeNav.textContent = "我的牌桌";
    if (state.phase==="waiting") main.innerHTML = waiting();
    else if (state.phase==="closed") main.innerHTML = `<section class="closed"><div class="section-title"><i></i><h2>房间已关闭</h2></div><p>对手已离开这张牌桌。</p><button class="button dark" data-action="home">返回大厅 ${icon("arrow")}</button></section>`;
    else main.innerHTML = match();
}
function accept(next) {
    if (state && state.code===next.code && next.revision<=state.revision) return;
    const flipped = state?.phase==="playing" && next.phase==="finished";
    if (!state || state.game!==next.game || state.round!==next.round || next.active!==next.seat || next.phase!=="playing") selected=null;
    state = next;
    render();
    if (flipped) main.querySelector(".slots")?.classList.add("flipped");
}
function home() {
    remember(null);
    state = null;
    selected = null;
    cleanAddress();
    lobby();
}
function showDialog(title, html) {
    document.querySelector("#dialog-content").innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${title}</h2><button class="mini-button" data-action="dismiss" aria-label="关闭">${icon("close")}</button></div>${html}`;
    dialog.showModal();
}
function rules() {
    showDialog("游戏规则", `<ol class="rules-list"><li><b>每人九张牌</b><p>每人各有 1–9 点。白牌是 1、3、5、7、9，黑牌是 2、4、6、8。对手只能看见你剩余手牌的颜色。</p></li>
      <li><b>先手扣牌，后手跟牌</b><p>第一轮随机决定先手。先手扣下一张牌，后手看到颜色再选牌。确认出牌后锁定。</p></li>
      <li><b>每轮只公布胜负</b><p>双方锁定后，你会知道自己的牌比对手大、小还是相等。点数大的一方得 1 分，下一轮先出。同点双方均不得分，原先手继续先出。</p></li>
      <li><b>九轮结束后亮牌</b><p>最后一轮结算后，双方才能查看每一轮各自出的点数。胜局多的一方获胜，胜局相同则整场平局。</p></li></ol>
      <button class="button dark full" data-action="dismiss">明白了 ${icon("arrow")}</button>`);
}
async function enter(action, code) {
    if (busy) return;
    busy = true;
    const button = document.querySelector(action==="create"?"#create":"#join-form button");
    if (button) button.disabled = true;
    try {
        const result = await api(action, code ? {code} : {});
        remember({code:result.state.code, token:result.token});
        cleanAddress();
        state = null;
        accept(result.state);
        window.scrollTo(0,0);
    } catch(e) { tell(e.message); }
    finally { busy=false; if(button) button.disabled=false; }
}
async function refresh() {
    if (!seat || polling || state?.phase==="closed") return;
    const saved = seat;
    polling = true;
    try {
        const result = await api("state", saved);
        if (seat === saved) accept(result.state);
    } catch(e) {
        if (seat === saved && (e.status===403 || e.status===404)) { home(); tell(e.message); }
    } finally { polling=false; }
}
async function move(action) {
    if (busy || !seat) return;
    busy = true;
    const saved = seat;
    try {
        const data = {...saved, game:state?.game, round:state?.round, card:selected};
        const result = await api(action, data);
        if (seat !== saved) return;
        if (action==="leave") home();
        else accept(result.state);
    } catch(e) { tell(e.message); await refresh(); }
    finally { busy=false; }
}
async function copy(value, label) {
    try {
        if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(value);
        else {
            const input = document.createElement("textarea");
            input.value = value;
            input.className = "clipboard";
            document.body.appendChild(input);
            input.select();
            const copied = document.execCommand("copy");
            input.remove();
            if (!copied) throw Error();
        }
        tell(`${label}已复制`);
    } catch { tell("请手动选择并复制。"); document.querySelector("#invite-link")?.select(); }
}
document.addEventListener("click", event=>{
    const button = event.target.closest("button");
    if (!button || button.disabled) return;
    if (button.id==="home-nav") { window.scrollTo({top:0,behavior:"smooth"}); return; }
    if (button.dataset.card && !busy && state?.active===state.seat) {
        const value = Number(button.dataset.card);
        selected = selected===value ? null : value;
        render();
        document.querySelector(`[data-card="${value}"]`)?.focus({preventScroll:true});
        return;
    }
    switch (button.dataset.action) {
        case "rules": rules(); break;
        case "dismiss": dialog.close(); break;
        case "create": enter("create"); break;
        case "copy-code": copy(seat.code,"房间码"); break;
        case "copy-link": copy(inviteURL(),"邀请链接"); break;
        case "home": home(); break;
        case "leave":
            showDialog("离开房间？",`<p>离开后，这个房间将对双方关闭。</p><div class="dialog-actions"><button class="button quiet" data-action="dismiss" autofocus>留在房间</button><button class="button dark" data-action="confirm-leave">离开房间</button></div>`);
            break;
        case "confirm-leave": dialog.close(); move("leave"); break;
        case "play": case "next": case "again": move(button.dataset.action); break;
    }
});
document.addEventListener("submit",event=>{
    if (event.target.id==="join-form") {
        event.preventDefault();
        enter("join", document.querySelector("#roomcode").value.trim());
    }
});
document.addEventListener("change",event=>{
    if (event.target.id==="choose-host") {
        inviteHost = event.target.value;
        document.querySelector("#invite-link").value = inviteURL();
    }
});
dialog.addEventListener("click",e=>{ if (e.target===dialog) dialog.close(); });
async function info() {
    try {
        const data = await api("info");
        if (data.cardReveal!=="match_end") {
            main.innerHTML = `<section class="closed"><h2>游戏服务需要重启</h2><p>当前服务仍使用逐轮亮牌的旧规则。请房主在本局结束后关闭启动窗口，重新启动游戏，双方再刷新页面。</p></section>`;
            return false;
        }
        const localLobby = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
        hosts = localLobby ? data.hosts : [];
        const old = inviteHost;
        if (!hosts.includes(inviteHost)) inviteHost = hosts[0] || "";
        if (state?.phase==="waiting" && old!==inviteHost) render();
        return true;
    } catch { return false; }
}
async function boot() {
    if (!await info()) {
        setTimeout(boot, 2000);
        return;
    }
    const saved = loadSeat();
    if (saved && (!inviteCode || inviteCode===saved.code)) {
        remember(saved);
        main.innerHTML = `<section class="closed"><h2>正在连接牌桌…</h2><button class="text-button" data-action="home">返回大厅</button></section>`;
        await refresh();
    } else { lobby(inviteCode); }
}
main.innerHTML = `<section class="closed"><h2>正在连接牌桌…</h2></section>`;
boot();
setInterval(()=>{ if (seat) refresh(); else if (!connectionOK && document.querySelector("#create")) info(); }, 850);
document.addEventListener("visibilitychange",()=>{ if (!document.hidden) refresh(); });
