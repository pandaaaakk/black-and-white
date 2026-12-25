# [Play Black & White online](https://black-and-white-ii57.onrender.com/)

[English](https://github.com/pandaaaakk/black-and-white/blob/main/README.md) · [Chinese](https://github.com/pandaaaakk/black-and-white/blob/main/README.zh-CN.md)

两人各持 1 至 9 点的牌，后手看先手的牌色应对。打满九轮后比较胜局数，并公开双方每轮的点数。游戏思路来自《Lying Man》中 PDD 和半个橙子的对弈。

## 一起玩

在大厅点“复制固定大厅链接”，可收藏或发给朋友。建房后点“复制邀请链接”，朋友打开后可直接加入当前房间。密码需另行告知。对局进行时不需要任何一名玩家运行本地服务器。

## 免费部署

[使用 Render 部署 cloud-3.1 分支](https://render.com/deploy?repo=https://github.com/pandaaaakk/black-and-white/tree/cloud-3.1)

配置只声明一个新加坡区的免费 Web Service。固定网址由 Render 分配。应用在单个 Node.js 进程内同时提供网页和 WebSocket 服务。服务空闲时可能休眠，唤醒需要等待。服务重启或重新部署会清空房间，固定大厅地址不变。

## 上线验证

打开 [健康检查](https://black-and-white-ii57.onrender.com/healthz)，确认 `ok` 和 `cloud` 都为 `true`，再用两个浏览器分别创建房间和通过邀请链接加入。自建服务请替换成自己的域名。

## 本机验证

安装 Node.js 24 后运行以下命令。默认只监听本机，云端由 render.yaml 提供主机地址和运行模式。

```sh
npm --prefix server ci
npm --prefix server test
node server/src/index.js
```
