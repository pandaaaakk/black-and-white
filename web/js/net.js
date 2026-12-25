// Black & White connects to the game server over WebSocket and retries after disconnects.
export class Net {
    constructor({ onMessage, onStatus, hello }) {
        this.onMessage = onMessage;
        this.onStatus = onStatus;
        this.hello = hello;
        this.ws = null;
        this.retry = 0;
        this.stopped = false;
        this.timer = null;
        this.offset = 0;
    }

    url() {
        // A desktop client can supply a server URL. Browsers use the page host and WSS on HTTPS.
        if (window.BW_SERVER) return window.BW_SERVER.replace(/^http/, "ws").replace(/\/$/, "") + "/ws";
        return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
    }

    connect() {
        this.stopped = false;
        clearTimeout(this.timer);
        this.onStatus("connecting");
        let ws;
        try {
            ws = new WebSocket(this.url());
        } catch {
            this.schedule();
            return;
        }
        this.ws = ws;
        ws.onopen = () => {
            if (this.ws !== ws) return;
            ws.send(JSON.stringify(this.hello()));
        };
        ws.onmessage = event => {
            if (this.ws !== ws) return;
            let msg;
            try { msg = JSON.parse(event.data); } catch { return; }
            if (typeof msg.now === "number") this.offset = msg.now - Date.now();
            if (msg.t === "welcome") {
                this.retry = 0;
                this.onStatus("online");
            }
            this.onMessage(msg);
        };
        ws.onclose = event => {
            if (this.ws !== ws) return;
            this.ws = null;
            this.onStatus("offline");
            if (event.code === 4000) this.stopped = true; // 在其他窗口打开了
            if (!this.stopped) this.schedule();
        };
        ws.onerror = () => {};
    }

    schedule() {
        const delay = Math.min(5000, 400 * 2 ** this.retry++);
        this.timer = setTimeout(() => this.connect(), delay);
    }

    stop() {
        this.stopped = true;
        clearTimeout(this.timer);
        if (this.ws) this.ws.close();
    }

    get ready() {
        return this.ws && this.ws.readyState === WebSocket.OPEN;
    }

    send(data) {
        if (!this.ready) return false;
        this.ws.send(JSON.stringify(data));
        return true;
    }

    now() {
        return Date.now() + this.offset;
    }
}
