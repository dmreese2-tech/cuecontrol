// The server's HTTP layer, in memory. The demo client calls window.__ccDemo.request() instead of the network.
const EventEmitter = require('events');

class Server extends EventEmitter {
  constructor(app) { super(); this.app = app; this.port = null; }
  listen(port, host, cb) { if (typeof host === 'function') cb = host; this.port = Number(port) || 3000; setTimeout(() => { this.emit('listening'); cb && cb(); }, 0); return this; }
  address() { return this.port ? { port: this.port, address: '0.0.0.0', family: 'IPv4' } : null; }
  close(cb) { this.port = null; cb && setTimeout(cb, 0); }
  closeAllConnections() {}
  // { method, url, headers, body, remoteAddress } -> Promise<{ status, headers, body }>
  request({ method = 'GET', url, headers = {}, body, remoteAddress = '127.0.0.1' }) {
    return new Promise((resolve) => {
      const u = new URL(url, 'http://localhost');
      const req = new EventEmitter();
      Object.assign(req, {
        method: method.toUpperCase(), url: u.pathname + u.search, path: u.pathname, originalUrl: u.pathname + u.search,
        query: Object.fromEntries(u.searchParams), params: {},
        headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)])),
        rawBody: body == null ? undefined : String(body), body: undefined,
        socket: { remoteAddress }, connection: { remoteAddress }, ip: remoteAddress,
      });
      req.headers.host ||= 'localhost';
      this.app.handle(req, makeRes(resolve), () => resolve({ status: 404, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: `Not found: ${u.pathname}` }) }));
    });
  }
}

// Same response object the express shim uses (kept here so http does not depend on express internals).
function makeRes(resolve) {
  const res = new EventEmitter();
  Object.assign(res, {
    statusCode: 200, headersSent: false, headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = String(v); return this; },
    getHeader(k) { return this.headers[k.toLowerCase()]; },
    get(k) { return this.getHeader(k); },
    set(k, v) { if (typeof k === 'object') { for (const [a, b] of Object.entries(k)) this.setHeader(a, b); return this; } return this.setHeader(k, v); },
    status(c) { this.statusCode = c; return this; },
    type(t) { return this.setHeader('content-type', t.includes('/') ? t : t === 'json' ? 'application/json' : `text/${t}`); },
    send(body) {
      if (this.headersSent) return this;
      if (body !== null && typeof body === 'object' && !(body instanceof Uint8Array)) return this.json(body);
      if (!this.headers['content-type']) this.setHeader('content-type', typeof body === 'string' ? 'text/html' : 'application/octet-stream');
      this.headersSent = true;
      resolve({ status: this.statusCode, headers: this.headers, body: body == null ? '' : body });
      queueMicrotask(() => this.emit('finish'));
      return this;
    },
    end(body) { return this.send(body == null ? '' : body); },
    json(obj) { if (!this.headers['content-type']) this.setHeader('content-type', 'application/json'); return this.send(JSON.stringify(obj)); },
    sendStatus(c) { this.statusCode = c; return this.send(String(c)); },
  });
  return res;
}

module.exports = { createServer: (app) => new Server(app), Server };
