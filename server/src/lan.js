"use strict";

const os = require("node:os");

// 只给本机浏览器生成可分享的地址。局域网访客和反向代理沿用浏览器的 origin。
function isLocalBrowser(req) {
    const { headers, socket } = req;
    const peer = socket.remoteAddress;
    return (peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1")
        && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(headers.host)
        && headers.origin === `http://${headers.host}`
        && !headers.forwarded && !headers["x-forwarded-for"] && !headers["cf-connecting-ip"];
}

function lanOrigins(listener, interfaces = os.networkInterfaces()) {
    if (!listener || listener.address !== "0.0.0.0") return [];
    const origins = new Set();
    for (const [name, entries] of Object.entries(interfaces)) {
        if (/vmware|vmnet|virtualbox|vboxnet|vethernet|docker|^br-|^veth|loopback|tailscale|zerotier|wireguard|^utun|^tun\d|^tap\d/i.test(name)) continue;
        for (const { family, internal, address } of entries || []) {
            if (internal || family !== "IPv4") continue;
            if (!/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address)) continue;
            origins.add(`http://${address}:${listener.port}`);
        }
    }
    return [...origins];
}

module.exports = { isLocalBrowser, lanOrigins };
