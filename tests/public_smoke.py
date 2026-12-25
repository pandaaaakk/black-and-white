"""Test joining a password room, playing a round and reconnecting in Chrome.

Run without arguments to open a temporary tunnel to a local server.
Use --cloud to create a temporary room in the live lobby instead.
"""

import argparse
import os
import re
import secrets
import subprocess
import time
from contextlib import contextmanager, nullcontext
from urllib.parse import urlsplit

from browser_smoke import ROOT, VERSION, click, expect, submit, sync_playwright

CLOUD_URL = "https://black-and-white-ii57.onrender.com/"


@contextmanager
def public_game():
    command = [str(ROOT / "start-public.cmd")] if os.name == "nt" else ["node", "server/src/online.js"]
    command.extend(["--no-open", "--stop-on-eof"])
    with subprocess.Popen(command, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          encoding="utf-8") as server:
        try:
            for line in server.stdout:
                match = re.search(r"http://127\.0\.0\.1:\d+/", line)
                if match:
                    yield match[0]
                    return
            raise RuntimeError("公网启动器未提供本机入口")
        finally:
            server.stdin.close()
            try:
                server.wait(timeout=6)
            except subprocess.TimeoutExpired:
                server.terminate()


def check(browser, origin, cloud=False):
    host = browser.new_page(locale="zh-CN")
    guest = browser.new_page(locale="zh-CN", viewport={"width": 390, "height": 844}, has_touch=True)
    errors = []
    for page in (host, guest):
        page.set_default_timeout(25000)
        page.on("pageerror", lambda err: errors.append(str(err)))
    host.goto(origin, timeout=100000)
    if cloud:
        host.locator('form[data-form="profile"]').wait_for(timeout=100000)
    submit(host, "profile", name="Host")
    host.evaluate("navigator.clipboard.writeText = async text => { window.copied = text; }")
    if cloud:
        expect(host.locator("#lobby-meta")).to_contain_text("v" + VERSION, timeout=20000)
        click(host, "copy-lobby")
        assert host.evaluate("window.copied") == origin
        print("PASS fixed lobby", origin, VERSION, flush=True)
    click(host, "create")
    password = secrets.token_hex(8)
    submit(host, "create", password=password)
    code = host.locator(".code").inner_text().replace(" ", "")
    button = host.locator("[data-action=copy-link]")
    if not cloud:
        if not host.locator("#share-status.ready").count():
            expect(button).to_be_disabled()
        expect(host.locator("#share-status.ready")).to_be_visible(timeout=100000)
    click(host, "copy-link")
    invite = host.evaluate("window.copied")
    parsed = urlsplit(invite)
    assert parsed.scheme == "https" and parsed.query == "room=" + code and password not in invite
    if cloud:
        assert invite == origin + "?room=" + code
    print("PASS public invite generated", flush=True)
    started = time.monotonic()
    guest.goto(invite, timeout=60000)
    submit(guest, "profile", name="Guest")
    submit(guest, "password", password=password)
    expect(guest.locator(".waiting")).to_be_visible(timeout=20000)
    print("PASS remote join after", round(time.monotonic() - started, 1), "s", flush=True)
    click(host, "ready")
    click(guest, "ready")
    expect(host.locator(".phase-lead")).to_be_visible(timeout=15000)
    first, other = (host, guest) if host.locator(".my-turn").count() else (guest, host)
    for page, card in ((first, 2), (other, 5)):
        page.locator(f".my-turn [data-card='{card}']").click()
        click(page, "play")
    for page in (host, guest):
        expect(page.locator(".track .win, .track .loss")).to_have_count(1, timeout=20000)
    assert not errors, errors
    print("PASS public WebSocket play and result", flush=True)
    guest.reload(timeout=55000)
    expect(guest.locator(".table")).to_be_visible(timeout=20000)
    expect(guest.locator(".track .win, .track .loss")).to_have_count(1)
    print("PASS same seat after reconnect", flush=True)
    if cloud:
        click(host, "leave")
        click(host, "leave-now")
        expect(guest.locator(".banner")).to_be_visible(timeout=15000)
        click(guest, "leave")
        click(guest, "leave-now")
        for page in (host, guest):
            expect(page.locator("#code-form")).to_be_visible(timeout=15000)
        print("PASS both players left test room", flush=True)
    assert not errors, errors


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cloud", action="store_true", help="在 Render 线上大厅创建临时密码房并验证邀请")
    args = parser.parse_args()
    with (nullcontext(CLOUD_URL) if args.cloud else public_game()) as url, sync_playwright() as pw:
        chrome = pw.chromium.launch(channel="chrome")
        try:
            check(chrome, url, cloud=args.cloud)
        finally:
            chrome.close()
