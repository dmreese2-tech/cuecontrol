// A small stand-in for Express that runs in the browser. It supports what CueControl's server uses:
// app.use / get / post / put / patch / delete with :params, express.json, express.text and a no-op static.
const EventEmitter = require('events');

function compile(pattern) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  return { re, keys };
}

function express() {
  const stack = [];
  const add = (method, path, fns) => {
    if (typeof path === 'function') { fns = [path, ...fns]; path = null; }
    for (const fn of fns) stack.push({ method, path, m: path ? compile(path) : null, fn });
  };
  const app = function handler(req, res, done) { app.handle(req, res, done); };
  app.use = (path, ...fns) => add(null, path, fns);
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) app[m] = (path, ...fns) => add(m.toUpperCase(), path, fns);
  app.handle = (req, res, done) => {
    let i = 0;
    const next = (err) => {
      if (err) { res.status(500).json({ error: String(err.message || err) }); return; }
      while (i < stack.length) {
        const layer = stack[i++];
        if (layer.method && layer.method !== req.method && !(layer.method === 'GET' && req.method === 'HEAD')) continue;
        if (layer.m) {
          const hit = layer.m.re.exec(req.path);
          if (!hit) continue;
          req.params = {};
          layer.m.keys.forEach((k, n) => { req.params[k] = decodeURIComponent(hit[n + 1]); });
        }
        try {
          const out = layer.fn(req, res, next);
          if (out && typeof out.catch === 'function') out.catch(next);
        } catch (e) { next(e); }
        return;
      }
      if (done) done(); else res.status(404).json({ error: `Not found: ${req.path}` });
    };
    next();
  };
  return app;
}

// Body parsers: the demo client already sends the body as text; parse it the way Express would.
express.json = () => (req, res, next) => {
  const t = String(req.headers['content-type'] || '');
  if (typeof req.rawBody === 'string' && /json/.test(t)) {
    try { req.body = req.rawBody ? JSON.parse(req.rawBody) : {}; } catch { return res.status(400).json({ error: 'Bad JSON' }); }
  }
  if (req.body === undefined) req.body = {};
  next();
};
express.text = () => (req, res, next) => {
  const t = String(req.headers['content-type'] || '');
  if (typeof req.rawBody === 'string' && /^text\//.test(t)) req.body = req.rawBody;
  next();
};
express.static = () => (req, res, next) => next(); // pages are served by the web host, not by this server

module.exports = express;
module.exports.default = express;
