// A pretend Bitfocus Companion. CueControl talks to it with the same HTTP calls it sends a real one;
// button presses change the variables that the status boxes read back, as if Neo, QLab, vMix and an X32 had answered.
const { BUTTONS, CHANNELS } = require('./sample-show');

function createFakeCompanion(onCall = () => {}) {
  const vars = new Map();
  const preshow = () => {
    vars.set('custom:lx_cue', '0'); vars.set('custom:lx_name', 'Preshow, house full');
    vars.set('qlab:playing', 'Preshow music'); vars.set('qlab:next_number', '1'); vars.set('qlab:next_name', 'Preshow fade');
    vars.set('vmix:program', 'Black'); vars.set('vmix:preview', 'Harbor at dusk');
    CHANNELS.forEach((_, i) => { const ch = String(i + 1).padStart(2, '0'); vars.set(`x32:ch${ch}_fader`, '-inf'); vars.set(`x32:ch${ch}_mute`, '1'); });
  };
  preshow();
  const PREVIEW_AFTER = { 'Harbor at dusk': 'Storm sea', 'Storm sea': 'Calm sea', 'Calm sea': 'Black' };

  const press = (key) => {
    const b = BUTTONS[key];
    if (!b) return { status: 404, text: 'No such button' };
    if (b.lx) { vars.set('custom:lx_cue', b.lx[0]); vars.set('custom:lx_name', b.lx[1]); }
    if (b.sx) { vars.set('qlab:playing', b.sx[0]); vars.set('qlab:next_number', b.sx[1]); vars.set('qlab:next_name', b.sx[2]); }
    if (b.vx) { vars.set('vmix:program', b.vx); vars.set('vmix:preview', PREVIEW_AFTER[b.vx] || 'Black'); }
    if (b.mics) CHANNELS.forEach((_, i) => {
      const ch = String(i + 1).padStart(2, '0');
      const on = b.mics === 'live' && (i < 4 || vars.get('custom:lx_cue') === '6');
      vars.set(`x32:ch${ch}_mute`, on ? '0' : '1'); vars.set(`x32:ch${ch}_fader`, on ? (i < 4 ? '0.0 dB' : '-5.0 dB') : '-inf');
    });
    if (b.reset) preshow();
    return { status: 200, text: 'ok', name: b.name };
  };

  const reply = (status, text, type = 'text/plain') => Promise.resolve(new Response(text, { status, headers: { 'content-type': type } }));

  async function fetchImpl(url, opts = {}) {
    const u = new URL(String(url));
    const method = (opts.method || 'GET').toUpperCase();
    const p = decodeURIComponent(u.pathname);
    let m;
    if ((m = /^\/api\/location\/(\d+)\/(\d+)\/(\d+)\/press$/.exec(p)) && method === 'POST') {
      const r = press(`${m[1]}/${m[2]}/${m[3]}`);
      onCall({ kind: 'press', method, path: p, ok: r.status === 200, name: r.name || 'Unknown button' });
      return reply(r.status, r.text);
    }
    if ((m = /^\/press\/bank\/(\d+)\/(\d+)$/.exec(p))) return reply(200, 'ok');
    if ((m = /^\/api\/custom-variable\/([^/]+)\/value$/.exec(p))) {
      if (method === 'POST') { vars.set(`custom:${m[1]}`, u.searchParams.get('value') ?? ''); onCall({ kind: 'var', method, path: p, ok: true, name: `${m[1]} = ${u.searchParams.get('value')}` }); return reply(200, 'ok'); }
      return vars.has(`custom:${m[1]}`) ? reply(200, vars.get(`custom:${m[1]}`)) : reply(404, 'Not found');
    }
    if ((m = /^\/api\/variable\/([^/]+)\/([^/]+)\/value$/.exec(p))) {
      const k = `${m[1]}:${m[2]}`;
      return vars.has(k) ? reply(200, vars.get(k)) : reply(404, 'Not found');
    }
    if (p === '/api/connections') {
      return reply(200, JSON.stringify([
        { id: 'neo', label: 'neo', enabled: true, status: { category: 'good' } },
        { id: 'qlab', label: 'qlab', enabled: true, status: { category: 'good' } },
        { id: 'vmix', label: 'vmix', enabled: true, status: { category: 'good' } },
        { id: 'x32', label: 'x32', enabled: true, status: { category: 'good' } },
      ]), 'application/json');
    }
    if (p === '/' || p === '') return reply(200, 'Companion (demo)');
    // Anything else, including a failover peer: nothing is there in the demo.
    throw new TypeError('fetch failed');
  }
  return { fetchImpl, vars };
}

module.exports = { createFakeCompanion };
