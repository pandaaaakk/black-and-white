# 黑与白

游戏思路来源于lyingman中pdd和半个橙子对弈的游戏。

《黑与白》是一个双人卡牌游戏。双方各有 1 到 9 点的牌。每轮先手先出，后手根据牌的颜色选牌。打完九轮后，胜局更多的一方获胜。

| 版本 | 位置 | 适用场景 |
| --- | --- | --- |
| 第二版 | 本仓库根目录 | 继续开发，从浏览器创建房间、联机和观战 |
| 第一版 | [v1-lan](v1-lan/) | 保留原版，在本机或局域网试玩 |

如果要接着开发，请先读 [接手说明](HANDOFF.md) 和 [游戏规则](游戏规则.txt)。

## 启动第二版

在 Windows 安装 Node.js LTS 后，双击 `start-game.cmd`。首次启动会从锁文件安装依赖。游戏期间保持命令窗口开启。

也可以在仓库目录打开 PowerShell，运行以下命令，仅在本机启动：

```powershell
npm.cmd --prefix server ci
npm.cmd --prefix server start
```

打开 <http://127.0.0.1:8765/?profile=one> 和 <http://127.0.0.1:8765/?profile=two>，分别设置昵称。第一个页面建房，第二个页面加入，双方点击“准备”。这两个地址会在同一浏览器保存两套身份。关闭运行游戏的命令窗口即可停止服务。

同一局域网内的朋友可以访问启动脚本打印的局域网地址。复制邀请链接前，房主可用该局域网地址打开大厅，生成对方能打开的链接。

## 公网测试与发布

跨地区临时测试时，先启动第二版，再安装官方 `cloudflared`，把它加入 PATH 或将 `cloudflared.exe` 放在仓库根目录，然后运行 `python -B open_tunnel.py`。它会打印一个临时公开地址。房主用该公网地址打开大厅再建房，发出邀请链接。测试结束后用 Ctrl+C 关闭隧道。

长期公开试玩可以把同一套 Node.js 服务部署到支持 WebSocket 的托管服务。构建使用 `npm --prefix server ci`，启动使用 `npm --prefix server start`，部署环境设置 `HOST=0.0.0.0` 和平台指定的 `PORT`。健康检查路径是 `/healthz`，WebSocket 路径是 `/ws`。前端和服务端由同一个公开 HTTPS 地址提供，反向代理需要转发 WebSocket 升级请求并保持公开 Host。当前房间状态存于内存，试玩部署使用单个服务实例。

## 测试

```powershell
npm.cmd --prefix server test
Push-Location v1-lan
python -B -m unittest discover -s tests
Pop-Location
```
