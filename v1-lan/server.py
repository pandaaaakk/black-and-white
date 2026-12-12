"""Black & White — two-player card rooms served with the Python standard library."""

import argparse
import functools
import ipaddress
import json
import mimetypes
import secrets
import socket
import threading
import time
import webbrowser
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


WEB = Path(__file__).resolve().parent / "web"
ASSETS = {"/": "index.html", "/style.css": "style.css", "/app.js": "app.js", "/mark.svg": "mark.svg"}
ROOM_LIFETIME = 24 * 60 * 60
rooms = {}
room_lock = threading.Lock()
random = secrets.SystemRandom()


class GameError(Exception):
    def __init__(self, message, status=409):
        super().__init__(message)
        self.status = status


def color(value):
    return "white" if value % 2 else "black"


@dataclass
class Room:
    code: str
    tokens: list = field(default_factory=lambda: [secrets.token_urlsafe(32)])
    phase: str = "waiting"
    game: int = 0
    leader: int = 0
    hands: list = field(default_factory=lambda: [[], []])
    table: list = field(default_factory=lambda: [None, None])
    score: list = field(default_factory=lambda: [0, 0])
    history: list = field(default_factory=list)
    ready: set = field(default_factory=set)
    revision: int = 0
    touched: float = field(default_factory=time.monotonic)

    def start(self):
        self.phase = "playing"
        self.game += 1
        self.leader = secrets.randbelow(2)
        self.hands = [random.sample(range(1, 10), 9) for _ in range(2)]
        self.table = [None, None]
        self.score = [0, 0]
        self.history = []
        self.ready.clear()

    @property
    def round_number(self):
        return min(9, len(self.history) + (1 if self.phase == "playing" else 0))

    @property
    def active(self):
        if self.phase == "playing":
            return self.leader if self.table[self.leader] is None else 1 - self.leader
        return None

    def play(self, seat, card):
        if self.phase != "playing" or self.active != seat:
            raise GameError("请等待轮到你出牌。")
        if type(card) is not int or card not in self.hands[seat]:
            raise GameError("这张牌不在你的手牌中。")
        self.hands[seat].remove(card)
        self.table[seat] = card
        if None in self.table:
            return
        a, b = self.table
        winner = None if a == b else int(b > a)
        if winner is not None:
            self.score[winner] += 1
        self.history.append({"cards": [a, b], "winner": winner, "leader": self.leader})
        if len(self.history) == 9:
            self.phase = "finished"
        else:
            self.phase = "round_result"
            self.table = [None, None]
        self.ready.clear()

    def confirm(self, seat, action):
        required = "round_result" if action == "next" else "finished"
        if self.phase != required:
            raise GameError("对局状态已经更新。")
        self.ready.add(seat)
        if len(self.ready) < 2:
            return
        if action == "again":
            self.start()
        else:
            winner = self.history[-1]["winner"]
            if winner is not None:
                self.leader = winner
            self.ready.clear()
            self.phase = "playing"

    def view(self, seat):
        finished = self.phase == "finished"
        history = self.history[:] if finished else [
            {"leader": entry["leader"], "winner": entry["winner"]} for entry in self.history
        ]
        table = []
        for owner, card in enumerate(self.table):
            if card is None:
                table.append(None)
            elif owner != seat and not finished:
                table.append({"color": color(card)})
            else:
                table.append({"color": color(card), "value": card})
        return {"code": self.code, "seat": seat, "phase": self.phase, "game": self.game,
                "round": self.round_number, "leader": self.leader, "active": self.active,
                "hand": self.hands[seat][:], "opponent": [color(c) for c in self.hands[1-seat]],
                "table": table, "score": self.score[:], "history": history,
                "ready": sorted(self.ready), "revision": self.revision}


def route(action, body):
    now = time.monotonic()
    with room_lock:
        if action == "create":
            for code in [k for k, r in rooms.items() if now - r.touched > ROOM_LIFETIME]:
                del rooms[code]
            code = f"{secrets.randbelow(1_000_000):06d}"
            while code in rooms:
                code = f"{secrets.randbelow(1_000_000):06d}"
            room = rooms[code] = Room(code)
            return {"token": room.tokens[0], "state": room.view(0)}
        code = body.get("code")
        room = rooms.get(code) if isinstance(code, str) else None
        if room is None or now - room.touched > ROOM_LIFETIME:
            raise GameError("房间不存在或已结束，请检查房间码。", 404)
        if action == "join":
            if room.phase != "waiting":
                raise GameError("这个房间已满或已关闭，请换一个房间。")
            room.tokens.append(secrets.token_urlsafe(32))
            room.start()
            room.revision += 1
            room.touched = now
            return {"token": room.tokens[1], "state": room.view(1)}
        token = body.get("token")
        if not isinstance(token, str) or token not in room.tokens:
            raise GameError("当前座位已失效，请返回大厅。", 403)
        seat = room.tokens.index(token)
        room.touched = now
        if action == "leave":
            room.phase = "closed"
            room.revision += 1
        elif action in {"play", "next", "again"}:
            if body.get("game") != room.game or body.get("round") != room.round_number:
                raise GameError("轮次已经更新，请重新选择。")
            if action == "play":
                room.play(seat, body.get("card"))
            else:
                room.confirm(seat, action)
            room.revision += 1
        elif action != "state":
            raise GameError("未知操作。", 404)
        if room.phase == "closed":
            return {"state": {"phase": "closed", "code": room.code, "revision": room.revision}}
        return {"state": room.view(seat)}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def reply(self, data, kind, status=200):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def json_reply(self, data, status=200):
        self.reply(json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8", status)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/api/info":
            host = self.headers.get("Host", "").partition(":")[0].lower()
            local_lobby = (host in {"localhost", "127.0.0.1"}
                           and ipaddress.ip_address(self.client_address[0]).is_loopback
                           and not self.headers.get("X-Forwarded-For"))
            hosts = self.server.invite_hosts if local_lobby else []
            self.json_reply({"hosts": hosts, "cardReveal": "match_end"})
        elif path in ASSETS:
            file = WEB / ASSETS[path]
            mime = mimetypes.guess_type(str(file))[0] or "application/octet-stream"
            self.reply(file.read_bytes(), mime + "; charset=utf-8")
        else:
            self.json_reply({"error": "页面不存在。"}, 404)

    def do_POST(self):
        path = urlsplit(self.path).path
        try:
            if not path.startswith("/api/"):
                raise GameError("页面不存在。", 404)
            origin = self.headers.get("Origin")
            if origin and urlsplit(origin).netloc != self.headers.get("Host"):
                raise GameError("请求来源与牌桌不一致。", 403)
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 2048:
                raise GameError("请求大小无效。", 400)
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise GameError("请求格式无效。", 400)
            self.json_reply(route(path[5:], body))
        except GameError as exc:
            self.json_reply({"error": str(exc)}, exc.status)
        except (ValueError, UnicodeError):
            self.json_reply({"error": "请求格式无效。"}, 400)


def lan_hosts():
    try:
        addresses = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
    except OSError:
        return []
    hosts = list(dict.fromkeys(row[4][0] for row in addresses))
    return [h for h in hosts if ipaddress.ip_address(h).is_private
            and not ipaddress.ip_address(h).is_loopback and not ipaddress.ip_address(h).is_link_local]


def main():
    parser = argparse.ArgumentParser(description="黑与白 · 双人纸牌游戏")
    parser.add_argument("--lan", action="store_true", help="允许局域网中的设备连接")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--open", action="store_true", help="在浏览器打开大厅")
    args = parser.parse_args()
    try:
        server = ThreadingHTTPServer(("0.0.0.0" if args.lan else "127.0.0.1", args.port), Handler)
    except OSError as exc:
        parser.exit(1, f"无法启动，请尝试其他端口（例如 --port 8766）。\n{exc}\n")
    server.invite_hosts = lan_hosts() if args.lan else []
    port = server.server_port
    local = f"http://127.0.0.1:{port}/"
    print("本机大厅", local, flush=True)
    for host in server.invite_hosts:
        print("局域网地址", f"http://{host}:{port}/", flush=True)
    if args.open:
        threading.Timer(0.4, functools.partial(webbrowser.open, local)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
