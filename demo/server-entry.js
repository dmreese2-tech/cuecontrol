// Runs the real CueControl server (src/server.js) inside the demo page, with a pretend Companion.
const fs = require('node:fs');
const { createApp } = require('../src/server');
const { sampleShow } = require('./sample-show');
const { createFakeCompanion } = require('./fake-companion');

const SHOW = 'The Lantern Keeper';
const SHOWS = '/shows';
fs.mkdirSync(SHOWS, { recursive: true });
fs.writeFileSync(`${SHOWS}/the-lantern-keeper.json`, JSON.stringify(sampleShow(SHOW), null, 2));

const listeners = new Set();
const companion = createFakeCompanion((call) => { for (const fn of listeners) try { fn(call); } catch { /* ignore */ } });

// Which page is asking decides who it is: the booth page is "this computer", phones are on the show network.
const ADDR = { booth: '127.0.0.1', phone: '192.168.1.41', backstage: '192.168.1.52', companion: '192.168.1.20' };
const ctl = createApp({
  showsDir: SHOWS, showName: SHOW, fetchImpl: companion.fetchImpl,
  updateFetch: () => Promise.reject(new Error('Update check is off in the demo')),
  isLocal: (req) => req.socket.remoteAddress === ADDR.booth,
  node: { name: 'BOOTH', role: 'primary' },
});
ctl.server.listen(3000, '0.0.0.0', () => ctl.start());

const http = ctl.server;
window.__ccDemo = {
  version: require('../package.json').version,
  ctl, companion,
  onCompanion: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  request: ({ who = 'booth', ...r }) => http.request({ ...r, remoteAddress: ADDR[who] || ADDR.phone }),
  // A WebSocket for a page: client = { _deliver(text), _closed(code, reason) }
  socket: (who, url, client) => {
    const u = new URL(url, 'http://localhost');
    const req = { url: u.pathname + u.search, headers: { host: 'localhost' }, socket: { remoteAddress: ADDR[who] || ADDR.phone } };
    return ctl.wss.accept(client, req);
  },
  joinCode: () => ctl.devices.code,
  inboundKey: () => ctl.engine.show.inboundKey,
};
window.dispatchEvent(new Event('cc-demo-ready'));
