// WebSocket server in memory. Each demo page opens a FakeSocket; the server sees it as a ws client.
const EventEmitter = require('events');

class ServerSide extends EventEmitter {
  constructor(client) { super(); this.client = client; this.readyState = 1; }
  send(data) { if (this.readyState === 1) this.client._deliver(String(data)); }
  close(code = 1000, reason = '') { if (this.readyState > 1) return; this.readyState = 3; this.client._closed(code, reason); this.emit('close', code, reason); }
  terminate() { this.close(1006, ''); }
  ping() {} pong() {}
}

class WebSocketServer extends EventEmitter {
  constructor(opts = {}) { super(); this.path = opts.path || null; this.clients = new Set(); }
  // client: { _deliver(text), _closed(code, reason) }; req: same shape the HTTP layer builds
  accept(client, req) {
    const ws = new ServerSide(client);
    this.clients.add(ws);
    ws.on('close', () => this.clients.delete(ws));
    this.emit('connection', ws, req);
    return ws;
  }
  close(cb) { for (const ws of this.clients) ws.terminate(); cb && setTimeout(cb, 0); }
}

module.exports = { WebSocketServer, WebSocket: { OPEN: 1, CLOSED: 3 } };
