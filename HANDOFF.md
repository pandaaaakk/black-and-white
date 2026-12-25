# 《黑与白》3.1 开发说明

当前游戏在仓库根目录。先读 [游戏规则](rules.txt)，按下方的[本机启动](#本机启动)说明运行游戏，再运行 `npm --prefix server test`。`v1-lan/` 仅用于回看一版。

`main` 包含完整的三版游戏、启动器和测试。现有 Render 服务跟踪 `cloud-3.1`，更新 `main` 不会自动更新该服务。发布时同步 `server/`、`web/`、`render.yaml`，将 `deploy/README.md` 作为云端分支的 README。保持单实例，服务重启会清空当前房间。

## 入口速查

| 使用场景 | Windows 入口 | 服务运行位置 |
| --- | --- | --- |
| 进入固定大厅 | `play-online.url` | Render |
| 同一局域网内对战 | `start-game.cmd` | 房主电脑 |
| 临时跨网联机 | `start-public.cmd` | 房主电脑 |

## 已定的玩法与技术

- 两名玩家各有 1–9 点，奇数是白牌，偶数是黑牌。后手能看到先手选择的颜色。
- 后手确认后，牌桌先亮颜色 2 秒，再展示比较结果 4 秒，之后自动继续。服务器控制节奏，普通玩家在第九轮结算前看不到对手点数。
- 房间支持六位码、可选密码、快速匹配、15／30／60 秒出牌时限、超时随机出牌、断线重连、表情和观战。房主可以关闭观战、仅显示颜色或允许查看点数。
- 浏览器通过同源 WebSocket 与服务通信。临时身份保存在本地，客户端不能决定对局状态。中英文切换与独立的本机测试身份已接入。
- `start-public.cmd` 启动独立临时公网游戏，`start-game.cmd` 启动局域网游戏。两台实体设备跨网验收、Electron 客户端及 Steam 上架仍是后续工作。

## 文件入口

| 想找的内容 | 文件 |
| --- | --- |
| 配对、房间、准备、计时 | `server/src/lobby.js` |
| 每轮出牌、结算、点数可见范围 | `server/src/game.js` |
| HTTP、静态页面、WebSocket | `server/src/index.js` |
| 公网通道、验证、自动重试 | `server/src/online.js` |
| 大厅、房间和牌桌界面 | `web/js/app.js`、`web/css/style.css` |
| 浏览器连接和重连 | `web/js/net.js` |

## 维护要点

- 应用版本来自 `server/package.json`，同步更新锁文件。应用版本和网络协议号分别管理。启动器、临时隧道均核对健康检查。
- `server/src/lan.js` 从物理网卡候选中筛选私有 IPv4。只有本机直连页面会在握手时收到 `lanOrigins`。从局域网或公网进入的页面按当前来源生成邀请链接。仅本机监听时不生成手机邀请。
- 公网模式使用随机本机端口，通过 `welcome.sharing` 和 `sharing` 消息更新房主的邀请状态。通过 HTTPS 健康检查和 WSS 心跳验证后才可复制链接。localhost.run 的 SSH 主机公钥保存在 `server/localhost.run.known_hosts`，更换前需核对[官方指纹](https://localhost.run/docs/security)。旧脚本 `open_tunnel.py` 可用于手动调试 Cloudflare，日常开局使用新启动器。
- 连接成功时，`welcome` 消息返回服务版本、当前房间码和排队状态。客户端据此清理失效界面。断线保留时间为 60 秒，期间对局仍在计时。
- 玩家离座时清理上一局数据，观众离开不会中断复盘。服务重启会清空内存中的房间。
- 自动化测试位于 `server/test/`，浏览器回归脚本为 `tests/browser_smoke.py`。跨设备验收单独记录。

## 本机启动

在 Windows 上安装 Node.js LTS 后，按需要双击以下启动文件。首次启动会自动安装依赖。游戏期间请保持命令窗口开启。

| 和谁玩 | 启动文件 | 如何邀请 |
| --- | --- | --- |
| 不同网络的朋友 | [start-public.cmd](start-public.cmd) | 看到“公网已就绪”后，在房间点“复制公网邀请链接” |
| 同一局域网的朋友 | [start-game.cmd](start-game.cmd) | 在房间点“复制邀请链接” |

### 跨网络邀请

1. 房主双击 **start-public.cmd**，在自动打开的浏览器里建房。可以先建房再等待连接。建议设置一个临时房间密码。
2. 看到绿色的“公网已就绪”后，点 **复制公网邀请链接**。把生成的 HTTPS 链接发给朋友。密码另行告知。房主地址栏的 `127.0.0.1` 仅用于本机操作。
3. 朋友用手机或电脑浏览器打开链接，设置昵称，按提示输入密码。双方准备后开局。朋友无需安装程序。
4. 游戏结束后，在公网命令窗口按 Ctrl+C。关闭服务会清空房间。重新启动后需要新建房间并重新邀请。

公网与局域网各自使用独立的大厅。公网模式会临时把这个游戏服务通过第三方通道对外开放。知道网址的人可以看到大厅和房间列表，房间密码可限制加入和观战。请只向朋友分享，勿使用重要密码。

程序使用 Windows OpenSSH 客户端连接 [localhost.run](https://localhost.run/docs/faq)，连接失败时尝试项目目录或 PATH 中的 [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)。[临时域名可能轮换](https://localhost.run/docs/free-tier)。如果提示连接中断，请等恢复后再复制链接。域名变更时，访客可能需要重新选昵称和入座。

### 局域网和本机启动

大厅的在线人数旁应显示 **v3.1.0**。同端口重复启动可打开已运行的同版本局域网游戏。若提示旧版或仅本机服务占用端口，可在本局结束后关闭旧服务，或在本目录运行 `.\start-game.cmd --port 8766`。

也可以在本目录打开 PowerShell，只在本机启动：

```powershell
npm.cmd --prefix server ci
npm.cmd --prefix server start
```

在同一个浏览器里打开 <http://127.0.0.1:8765/?profile=one> 和 <http://127.0.0.1:8765/?profile=two>，这两个地址各存一套身份。分别设置昵称后，第一个页面建房，第二个页面加入，双方点“准备”就能开局。关闭命令窗口即可停止服务。

### 同一 Wi-Fi 下邀请手机

1. 电脑双击 `start-game.cmd`，在自动打开的页面创建房间。
2. 在房间点“复制邀请链接”。即使电脑地址栏是 `127.0.0.1`，按钮也会生成带局域网地址和房间码的链接。若显示多个地址，请选与手机同一网络的地址。
3. 把链接发到手机，在手机浏览器中打开。不要直接复制电脑浏览器地址栏。换 Wi-Fi 后请刷新电脑页面并重新复制。

仅本机模式无法邀请手机。启动脚本找不到可用地址时，请确认电脑与手机接入同一个局域网，且该网络允许设备互访。

## 长期部署

首次配置可用 [Render 部署入口](https://render.com/deploy?repo=https://github.com/pandaaaakk/black-and-white/tree/cloud-3.1)。[render.yaml](render.yaml) 指定 GitHub 的 `cloud-3.1` 分支、新加坡区和免费单实例。已有服务时请在原服务上更新，保留原网址。

- 构建：`npm --prefix server ci`
- 启动：`npm --prefix server start`
- 环境变量：`HOST=0.0.0.0`，`GAME_CLOUD=1`，`PORT` 按平台要求设置
- 健康检查：`/healthz`；WebSocket：`/ws`

前端和服务端用同一个 HTTPS 地址提供。如果前面有反向代理，代理要转发 WebSocket 升级请求，并保留原始 Host。房间状态目前存在内存里，所以只能运行一个服务实例。

## 测试

```powershell
npm.cmd --prefix server test
```

浏览器联机测试可在已安装 Python Playwright 和 Chrome 的机器上运行，命令为 `python -B tests/browser_smoke.py --channel chrome`。使用 Edge 时将 `chrome` 改为 `msedge`。测试会启动一个仅本机可用的独立服务，将座位保留时间缩短为 2 秒，保留正式对局计时，结束后自动关闭。日常玩游戏无需安装浏览器测试工具。

若需验证局域网邀请，在可信网络下追加 `--lan`。此时临时服务监听所有 IPv4 接口，第二个浏览器身份直接访问邀请按钮生成的局域网链接。

若需在本机验证云端模式，追加 `--cloud`，检查固定大厅链接和带房间码的邀请链接。

`python -B tests/public_smoke.py` 会临时开启真实公网通道，创建独立密码房，验证邀请、加入、出牌与刷新重连，结束后关闭测试服务。追加 `--cloud` 时改为在当前 Render 线上大厅创建测试密码房，完成后双方退出。常规 `npm test` 不申请公网地址。

## 版本

- `main` 为三版完整源码，`cloud-3.1` 为 Render 部署分支。
- [二版存档](https://github.com/pandaaaakk/black-and-white/tree/87ba85a49b278169f9ef2c8286a4e86e61635ec6)
- [一版局域网游戏](v1-lan/)
