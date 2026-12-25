"""Share a local server through Cloudflare. For the hosted game, open play-online.url."""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, build_opener, urlopen


ROOT = Path(__file__).resolve().parent
VERSION = json.loads((ROOT / "server" / "package.json").read_text(encoding="utf-8-sig"))["version"]
CLIENT = ROOT / "cloudflared.exe"
PUBLIC_URL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com\b", re.I)
PROVISION_LIMIT = re.compile(r"provisioning failed with status 429\b", re.I)


def check_game(origin, opener):
    with opener(origin + "/healthz", timeout=5) as response:
        info = json.load(response)
    if not isinstance(info, dict) or info.get("ok") is not True or info.get("game") != "black-white":
        raise ValueError("这个地址没有返回《黑与白》的健康检查结果")
    if info.get("version") != VERSION or info.get("protocol") != 2:
        raise ValueError(f"服务版本不符，需要《黑与白》v{VERSION}，请核对端口或关闭旧版")


def verify_public(origin, process):
    # The temporary hostname can take a moment to reach the registered tunnel.
    for delay in (0, 3, 6, 12):
        if process.poll() is not None:
            return
        time.sleep(delay)
        try:
            check_game(origin, urlopen)
        except HTTPError as exc:
            error = f"HTTP {exc.code}"
            if exc.code == 429:
                break
        except (OSError, ValueError) as exc:
            error = str(exc)
        else:
            print(f"公网验证通过。你和朋友都可以在浏览器打开：\n{origin}", flush=True)
            return
    print(f"隧道已注册，本机尚未验证公网访问（{error}）。"
          f"可用手机流量测试：\n{origin}", flush=True)


def run_tunnel(client, game):
    process = subprocess.Popen(
        [client, "tunnel", "--no-autoupdate", "--url", game],
        cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        encoding="utf-8", errors="replace",
    )
    url, registered, shared, limited = "", False, False, False
    try:
        for line in process.stdout:
            if not url:
                match = PUBLIC_URL.search(line)
                if match:
                    url = match.group()
            if "Registered tunnel connection" in line:
                registered = True
            if not shared and url and registered:
                verify_public(url, process)
                if process.poll() is None:
                    print("保持游戏和本窗口开启。房主创建房间后，把邀请链接发给朋友。按 Ctrl+C 结束公网访问。", flush=True)
                shared = True
            if PROVISION_LIMIT.search(line):
                limited = True
            if "failed" in line.lower() or " ERR " in line:
                print(line.strip(), flush=True)
        return process.wait(), limited and not registered
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        process.stdout.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=os.getenv("PORT", "8765"),
                        help="Port of the running game server (default: %(default)s)")
    port = parser.parse_args().port
    if not 1 <= port <= 65535:
        parser.error("端口应为 1 到 65535")
    game = f"http://127.0.0.1:{port}"
    client = str(CLIENT) if CLIENT.is_file() else shutil.which("cloudflared")
    if not client:
        print("请安装 cloudflared 并加入 PATH，或把 cloudflared.exe 放在项目根目录。")
        return 1
    try:
        check_game(game, build_opener(ProxyHandler({})).open)
    except (OSError, ValueError) as exc:
        print(f"请先用 start-game.cmd --port {port} 启动游戏。\n本机检查：{exc}")
        return 1
    for delay in (0, 60, 120):
        if delay:
            print(f"Cloudflare 对创建请求限流。等待 {delay} 秒后再试，按 Ctrl+C 可取消。", flush=True)
            time.sleep(delay)
        print("正在向 Cloudflare 申请游戏临时网址…", flush=True)
        code, limited = run_tunnel(client, game)
        if not limited:
            return code
    print("三次申请都收到 429，尚未创建公网隧道。请稍后再试。")
    return 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("\n本次公网分享已停止。")
    except OSError as exc:
        sys.exit(f"启动隧道失败：{exc}")
