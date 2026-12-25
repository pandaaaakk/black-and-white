# 《黑与白》3.1 开发说明

当前游戏在仓库根目录。先读 [游戏规则](rules.txt)，按 [README](README.md) 启动，再运行 `npm --prefix server test`。`v1-lan/` 仅用于回看一版。

`main` 包含完整的三版游戏、启动器和测试。现有 Render 服务跟踪 `cloud-3.1`，更新 `main` 不会自动更新该服务。发布时同步 `server/`、`web/`、`render.yaml`，将 `deploy/README.md` 作为云端分支的 README。保持单实例，服务重启会清空当前房间。

## 已定的玩法与技术


- 两名玩家各有 1–9 点，奇数是白牌，偶数是黑牌。后手能看到先手选择的颜色。
- 后手确认后，牌桌先亮颜色 2 秒，再展示比较结果 4 秒，之后自动继续。服务器控制节奏，普通玩家在第九轮结算前看不到对手点数。
- 房间支持六位码、可选密码、快速匹配、15／30／60 秒出牌时限、超时随机出牌、断线重连、表情和观战。房主可以关闭观战、仅显示颜色或允许查看点数。
- 浏览器通过同源 WebSocket 与服务通信。临时身份保存在本地，客户端不能决定对局状态。中英文切换与独立的本机测试身份已接入。
- `公网联机.cmd` 启动独立临时公网游戏，`start-game.cmd` 启动局域网游戏。两台实体设备跨网验收、Electron 客户端及 Steam 上架仍是后续工作。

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
