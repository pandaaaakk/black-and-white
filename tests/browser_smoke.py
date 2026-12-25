"""用独立的本地服务和三个浏览器身份验证游戏。可选依赖为 Python Playwright。"""

import argparse
import json
import subprocess
from ipaddress import ip_address
from urllib.parse import urlsplit
from contextlib import contextmanager
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "server/package.json").read_text(encoding="utf-8-sig"))["version"]


@contextmanager
def game(lan=False, cloud=False):
    # 仅缩短断线保留时间，比较与结算沿用正式服计时。
    script = """
        const { createServer } = require('./server/src/index');
        const { Lobby } = require('./server/src/lobby');
        const server = createServer({cloud: process.argv[2] === 'cloud', lobby: new Lobby({timing: {reconnect: 2000}})});
        server.listen(0, process.argv[1], () => console.log(server.address().port));
    """
    bind = "0.0.0.0" if lan else "127.0.0.1"
    with subprocess.Popen(["node", "-e", script, bind, "cloud" if cloud else "local"], cwd=ROOT, stdout=subprocess.PIPE, text=True) as proc:
        try:
            yield f"http://127.0.0.1:{int(proc.stdout.readline())}/"
        finally:
            proc.terminate()


def click(page, action):
    page.locator(f'button[data-action="{action}"]:visible').click()


def submit(page, form, **fields):
    dialog = page.locator(f'form[data-form="{form}"]')
    for name, value in fields.items():
        dialog.locator(f'input[name="{name}"]').fill(value)
    dialog.locator('button[type="submit"]').click()


def check_width(page):
    width, visible = page.evaluate("() => [document.documentElement.scrollWidth, innerWidth]")
    assert width <= visible, (width, visible)


def exercise(browser, origin, lan=False, cloud=False):
    errors = []

    def player(name, width, height, locale="zh-CN", url=origin):
        page = browser.new_page(viewport={"width": width, "height": height}, locale=locale)
        page.set_default_timeout(7000)
        page.on("pageerror", lambda err: errors.append(str(err)))
        # 只在测试页面控制连接，模拟同一标签页掉线和重连。
        page.add_init_script("""window.WebSocket = class extends WebSocket {
            constructor(...args) {
                if (window.noNetwork) throw new Error("offline");
                super(...args);
                window.testSocket = this;
            }
        }""")
        page.goto(url)
        submit(page, "profile", name=name)
        return page

    host = player("甲一二三四五六七八九十甲乙丙丁戊", 1366, 768)
    expect(host.locator("#lobby-meta")).to_contain_text("v" + VERSION)
    host.evaluate("navigator.clipboard.writeText = async text => { window.copied = text; }")
    if cloud:
        click(host, "copy-lobby")
        assert host.evaluate("window.copied") == origin
    else:
        expect(host.locator("[data-action=copy-lobby]")).to_have_count(0)
    click(host, "create")
    submit(host, "create", password="123", name="九轮联机")
    code = host.locator(".code").inner_text().replace(" ", "")
    # 记录按钮交给剪贴板的内容，不覆盖用户原来的剪贴板。
    click(host, "copy-link")
    if cloud:
        invite = host.evaluate("window.copied")
        assert invite == origin + "?room=" + code
        print("PASS cloud lobby and room URLs", flush=True)
    elif lan:
        if host.locator('dialog[open] [data-index="0"]').count():
            host.locator('dialog[open] [data-index="0"]').click()
        expect(host.locator("#toast.show")).to_contain_text("局域网邀请链接")
        invite = host.evaluate("window.copied")
        parsed = urlsplit(invite)
        ip = ip_address(parsed.hostname)
        assert ip.is_private and not ip.is_loopback and not ip.is_link_local
        assert parsed.port == urlsplit(origin).port and parsed.query == "room=" + code
        print("PASS LAN invite", parsed.hostname, parsed.port, flush=True)
    else:
        expect(host.locator("dialog[open]")).to_contain_text("没有可分享的局域网地址")
        assert host.evaluate("window.copied") is None
        click(host, "dismiss")
        invite = origin + "?room=" + code
    guest = player("GuestWithLongTag", 375, 812, "en-US", invite)
    submit(guest, "password", password="456")
    expect(guest.locator(".form-error")).to_be_visible()
    submit(guest, "password", password="123")
    watcher = player("旁观者", 390, 844)
    click(watcher, "watch")
    submit(watcher, "password", password="123")
    for page in (host, guest, watcher):
        expect(page.locator(".waiting")).to_be_visible()
        check_width(page)
    click(host, "ready")
    click(guest, "ready")
    players = [host, guest]
    for page in (*players, watcher):
        expect(page.locator(".phase-lead")).to_be_visible()
        expect(page.locator(".hand .card")).to_have_count(9)
        check_width(page)
    expect(watcher.locator(".hand .face")).to_have_count(0)
    expect(watcher.locator("[data-action=play]")).to_have_count(0)
    print("PASS invite, password, spectator and initial hands", flush=True)
    for number in range(1, 10):
        expect(host.locator(".phase-lead")).to_be_visible(timeout=8000)
        first = 0 if host.locator(".my-turn").count() else 1
        for index in (first, 1 - first):
            page = players[index]
            value = number if index == 0 else 10 - number
            page.locator(f'.my-turn [data-card="{value}"]').click()
            click(page, "play")
        expect(watcher.locator(".phase-reveal .back")).to_have_count(2)
        watcher.keyboard.press("1")
        expect(host.locator(".phase-result .relation")).to_have_text(
            ">" if number > 5 else "<" if number < 5 else "=")
        for page in players:
            expect(page.locator(".phase-result .right .back")).to_have_count(1)
        assert not errors, errors
    for page in (*players, watcher):
        expect(page.locator(".recap-col")).to_have_count(9, timeout=8000)
        expect(page.locator(".recap-col .face")).to_have_count(18)
        expect(page.locator(".recap-col.win")).to_have_count(4)
        expect(page.locator(".recap-col.tie")).to_have_count(1)
        check_width(page)
    print("PASS nine rounds and recap", flush=True)
    click(host, "ready")
    click(guest, "ready")
    expect(guest.locator(".phase-lead")).to_be_visible()
    guest.evaluate("testSocket.close()")
    expect(host.locator(".offline-tag")).to_be_visible()
    expect(host.locator(".offline-tag")).to_have_count(0)
    expect(guest.locator(".phase-lead")).to_be_visible()
    guest.evaluate("window.noNetwork = true; testSocket.close()")
    expect(host.locator(".banner")).to_be_visible()
    guest.evaluate("window.noNetwork = false")
    expect(guest.locator("#code-form")).to_be_visible()
    expect(host.locator(".recap")).to_have_count(0)
    click(host, "leave")
    click(host, "leave-now")
    expect(watcher.locator("#code-form")).to_be_visible()
    click(guest, "quick")
    expect(guest.locator(".searching")).to_be_visible()
    guest.evaluate("testSocket.close()")
    expect(guest.locator("[data-action=quick]")).to_be_visible()
    click(guest, "quick")
    click(guest, "unquick")
    expect(guest.locator("[data-action=quick]")).to_be_visible()
    click(guest, "quick")
    click(host, "quick")
    expect(guest.locator(".phase-lead")).to_be_visible()
    assert not errors, errors
    print("PASS rematch, reconnect, seat expiry, queue and quick match", flush=True)

    click(host, "leave")
    click(host, "leave-now")
    expect(guest.locator(".banner")).to_be_visible()
    click(guest, "leave")
    click(guest, "leave-now")
    expect(watcher.locator(".room-row")).to_have_count(0)
    click(host, "create")
    host.locator('input[name=turn][value="15"]').check()
    host.locator('input[name=spectators][value=full]').check()
    submit(host, "create", name="Visibility")
    click(watcher, "watch")
    expect(watcher.locator(".waiting")).to_be_visible()
    click(host, "settings")
    host.locator('input[name=spectators][value=off]').check()
    submit(host, "settings")
    expect(watcher.locator("#code-form")).to_be_visible()
    expect(watcher.locator("[data-action=watch]")).to_have_count(0)
    click(host, "settings")
    host.locator('input[name=spectators][value=full]').check()
    submit(host, "settings")
    click(watcher, "watch")
    click(guest, "join")
    click(host, "ready")
    click(guest, "ready")
    expect(watcher.locator(".hand .face")).to_have_count(9)
    expect(watcher.locator(".mini-hand .face")).to_have_count(9)
    expect(guest.locator(".mini-hand .back")).to_have_count(9)
    expect(watcher.locator(".phase-follow .face")).to_have_count(1, timeout=20000)
    assert not errors, errors
    print("PASS spectator settings, host transfer, timeout and auto play", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--channel", help="例如 chrome 或 msedge")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--lan", action="store_true", help="监听局域网并通过复制的局域网链接加入")
    modes.add_argument("--cloud", action="store_true", help="用本机服务模拟固定域名大厅与邀请")
    args = parser.parse_args()
    with game(args.lan, args.cloud) as url, sync_playwright() as playwright:
        chrome = playwright.chromium.launch(channel=args.channel)
        try:
            exercise(chrome, url, args.lan, args.cloud)
        finally:
            chrome.close()
