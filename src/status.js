'use strict';
// Read-back from Bitfocus Companion: Lighting, Sound and Video status boxes.
// Config lives in the show (so it replicates to the standby node); values are volatile and polled by the primary only.
// A variable is written the way Companion writes it: $(connection:variable), or $(custom:name) for custom variables.
// Reads are GET /api/variable/<connection>/<name>/value and GET /api/custom-variable/<name>/value.
// Rule: this must never slow, block or break a GO. Every read is a short, bounded, fire-and-forget fetch.
const EventEmitter = require('node:events');
const { NeoOsc } = require('./neoosc');

const MAX_CHANNELS = 24;
const REF = /^\$\(\s*([^:()\s][^:()]*?)\s*:\s*([^()\s]+)\s*\)$/;

function defaultStatus() {
  return {
    enabled: false,
    pollMs: 1000,
    lighting: { cue: '', name: '', neo: { enabled: true, port: 8002, list: '', v2: true } },
    sound: { invertMute: false, effect: '', next: '', nextNum: '', channels: [] },
    video: { active: '', preview: '' },
  };
}

const parseRef = (s) => { const m = REF.exec(String(s || '').trim()); return m ? { connection: m[1], name: m[2] } : null; };

// Validate and clean what the Setup page sends. Variables must be $(connection:variable); only a channel's label and name may be plain text.
function normalizeStatus(input, prev = defaultStatus()) {
  const i = input || {};
  const str = (v) => String(v == null ? '' : v).trim().slice(0, 120);
  const ref = (v, what) => {
    const s = str(v);
    if (!s) return '';
    if (!parseRef(s)) throw new Error(`${what}: write the variable as Companion shows it, like $(vmix:active_input) or $(custom:lx_cue)`);
    return s;
  };
  const out = defaultStatus();
  out.enabled = i.enabled === undefined ? !!prev.enabled : !!i.enabled;
  const poll = i.pollMs === undefined ? prev.pollMs : Number(i.pollMs);
  if (!Number.isFinite(poll)) throw new Error('Poll interval must be a number of milliseconds');
  out.pollMs = Math.min(10000, Math.max(250, Math.round(poll)));
  const L = i.lighting || prev.lighting || {}, S = i.sound || prev.sound || {}, V = i.video || prev.video || {};
  const pl = prev.lighting || defaultStatus().lighting;
  const nn = L.neo === undefined ? (pl.neo || defaultStatus().lighting.neo) : (L.neo || {});
  const port = Number(nn.port === undefined || nn.port === '' ? 8002 : nn.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Neo OSC port must be a number from 1 to 65535');
  out.lighting = {
    cue: L.cue === undefined ? pl.cue : ref(L.cue, 'Lighting cue number'),
    name: L.name === undefined ? pl.name : ref(L.name, 'Lighting cue name'),
    neo: { enabled: !!nn.enabled, port, list: str(nn.list), v2: true },
  };
  out.video = { active: ref(V.active, 'Video active'), preview: ref(V.preview, 'Video preview') };
  const chans = Array.isArray(S.channels) ? S.channels : [];
  if (chans.length > MAX_CHANNELS) throw new Error(`Sound can show ${MAX_CHANNELS} channels at most`);
  out.sound = {
    invertMute: !!S.invertMute,
    effect: ref(S.effect, 'Sound effect playing'),
    next: ref(S.next, 'Sound next cue name'),
    nextNum: ref(S.nextNum, 'Sound next cue number'),
    channels: chans.map((c, n) => ({
      label: str(c.label), name: str(c.name).startsWith('$(') ? ref(c.name, `Channel ${n + 1} name`) : str(c.name),
      fader: ref(c.fader, `Channel ${n + 1} fader`), mute: ref(c.mute, `Channel ${n + 1} mute`),
    })).filter((c) => c.label || c.name || c.fader || c.mute),
  };
  return out;
}

// Every distinct variable the current config reads, keyed "connection:name".
function refsOf(cfg) {
  const all = [cfg.lighting.cue, cfg.lighting.name, cfg.video.active, cfg.video.preview, cfg.sound.effect, cfg.sound.next, cfg.sound.nextNum];
  for (const c of cfg.sound.channels) all.push(c.name, c.fader, c.mute);
  const map = new Map();
  for (const s of all) { const r = parseRef(s); if (r) map.set(`${r.connection}:${r.name}`, r); }
  return map;
}
const keyOf = (s) => { const r = parseRef(s); return r ? `${r.connection}:${r.name}` : null; };

const TRUE = new Set(['1', 'true', 'on', 'yes', 'muted', 'mute', 'mutes', 'm']);
const FALSE = new Set(['0', 'false', 'off', 'no', 'unmuted', 'live', 'open']);
function muteState(text, invert) {
  const t = String(text).trim().toLowerCase();
  const yes = TRUE.has(t), no = FALSE.has(t);
  if (!yes && !no) return null; // unknown wording: show the text as is
  return invert ? (yes ? 'live' : 'muted') : (yes ? 'muted' : 'live');
}

class StatusPoller extends EventEmitter {
  // getCfg: () => show.status; getCompanion: () => show.companion; isPrimary: () => boolean
  constructor({ getCfg, getCompanion, isPrimary, fetchImpl = globalThis.fetch, neo }) {
    super();
    Object.assign(this, { getCfg, getCompanion, isPrimary, fetch: fetchImpl });
    this.neo = neo || new NeoOsc({ getCfg: () => (this.getCfg().lighting || {}).neo });
    this.neo.on('update', () => { try { this.emit('update', this.view()); } catch { /* never throw into the show */ } });
    this.values = new Map(); // key -> { ok, text, error }
    this.at = 0;
    this.timer = null;
    this.busy = false;
    this.lastState = 'idle';
  }

  urlFor(r) {
    const c = this.getCompanion();
    const base = `http://${c.host}:${c.port}`;
    return r.connection.toLowerCase() === 'custom'
      ? `${base}/api/custom-variable/${encodeURIComponent(r.name)}/value`
      : `${base}/api/variable/${encodeURIComponent(r.connection)}/${encodeURIComponent(r.name)}/value`;
  }

  async readOne(r) {
    const c = this.getCompanion();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), c.timeoutMs || 1500);
    try {
      const res = await this.fetch(this.urlFor(r), { signal: ctl.signal });
      if (res.status === 404) return { ok: false, error: 'Not found in Companion. Check the connection label and variable name.' };
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      let body = String(await res.text()).slice(0, 2000);
      const type = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
      if (/json/i.test(type)) {
        try { const j = JSON.parse(body); body = typeof j === 'object' && j !== null ? ('value' in j ? String(j.value ?? '') : JSON.stringify(j)) : String(j); } catch { /* keep the text */ }
      }
      return { ok: true, text: body.trim().slice(0, 200), raw: body.slice(0, 200) };
    } catch (e) {
      return { ok: false, error: e.name === 'AbortError' ? 'Companion did not answer in time' : 'Could not reach Companion' };
    } finally { clearTimeout(timer); }
  }

  async readAll(cfg = this.getCfg()) {
    const refs = [...refsOf(cfg).entries()];
    const out = new Map();
    await Promise.all(refs.map(async ([k, r]) => out.set(k, await this.readOne(r))));
    return out;
  }

  // Live test for the Setup page: reads every configured variable now and says exactly what came back.
  // connections = Companion's own list (from GET /api/connections) or null. It turns a bare "not found" into advice.
  async test(connections = null) {
    const cfg = this.getCfg();
    const refs = [...refsOf(cfg).entries()];
    const values = await this.readAll(cfg);
    const labels = connections ? connections.map((c) => c.label) : null;
    const advise = (r, v) => {
      if (v.ok || !/^Not found/.test(v.error || '')) return v;
      if (r.connection.toLowerCase() === 'custom') return { ...v, error: `No custom variable named "${r.name}" in Companion. Create it under Custom Variables.` };
      if (labels && !labels.some((l) => l.toLowerCase() === r.connection.toLowerCase())) return { ...v, error: `Companion has no connection labelled "${r.connection}". Its connections are: ${labels.join(', ') || 'none'}.` };
      if (labels) return { ...v, error: `The connection "${r.connection}" exists but has no variable "${r.name}". Check its Variables page in Companion.` };
      return v;
    };
    return { results: refs.map(([k, r]) => ({ ref: `$(${r.connection}:${r.name})`, url: this.urlFor(r), ...advise(r, values.get(k)) })) };
  }

  neoOn() { const n = (this.getCfg().lighting || {}).neo; return !!(n && n.enabled); }

  state() {
    const s = this.companionState();
    // The Neo console is read on this machine, so it works with Companion off, dry-run or not set up at all.
    return this.neoOn() && ['disabled', 'empty', 'companion-off', 'dry'].includes(s) ? 'neo' : s;
  }

  companionState() {
    const cfg = this.getCfg(), co = this.getCompanion();
    if (!cfg.enabled) return 'disabled';
    if (!refsOf(cfg).size) return 'empty';
    if (!co.enabled) return 'companion-off';
    if (co.dryRun) return 'dry';
    if (!this.isPrimary()) return 'standby';
    if (!this.at) return 'waiting';
    const vals = [...this.values.values()];
    if (vals.every((v) => !v.ok)) return 'error';
    return vals.some((v) => !v.ok) ? 'partial' : 'ok';
  }

  // The boxes, ready to draw. Plain text fields pass through; variables become { text, ok, error }.
  view() {
    const cfg = this.getCfg();
    const one = (s) => {
      const k = keyOf(s);
      if (!k) return s ? { text: String(s), ok: true, literal: true } : null;
      const v = this.values.get(k);
      return v ? (v.ok ? { text: v.text, ok: true } : { text: '', ok: false, error: v.error }) : { text: '', ok: false, error: 'No reading yet' };
    };
    const state = this.state();
    const neoOnly = state === 'neo'; // nothing is being read from Companion, so only the Neo box is shown
    const field = (s) => (neoOnly ? null : (keyOf(s) || s ? one(s) : null));
    let lighting = { cue: field(cfg.lighting.cue), name: field(cfg.lighting.name) };
    let neo = null;
    if (this.neoOn()) {
      neo = this.neo.view();
      const c = neo.current;
      lighting = neo.error ? { cue: { text: '', ok: false, error: neo.error }, name: { text: '', ok: false, error: neo.error } }
        : c ? { cue: { text: c.cue, ok: true }, name: { text: c.name, ok: true } }
          : { cue: { text: '', ok: true }, name: { text: 'Waiting for the first cue from Neo…', ok: true } };
    }
    return {
      state, at: this.at, pollMs: cfg.pollMs, neo,
      lighting,
      sound: {
        effect: field(cfg.sound.effect),
        next: field(cfg.sound.next),
        nextNum: field(cfg.sound.nextNum),
        channels: cfg.sound.channels.map((c) => {
          const mute = field(c.mute);
          return { label: c.label, name: field(c.name), fader: field(c.fader), mute: mute && mute.ok ? { ...mute, state: muteState(mute.text, cfg.sound.invertMute) } : mute };
        }),
      },
      video: { active: field(cfg.video.active), preview: field(cfg.video.preview) },
    };
  }

  async tick() {
    try { this.neo.sync(); } catch { /* ignore */ }
    if (this.busy) return;
    this.busy = true;
    try {
      const s = this.state();
      if (s === 'waiting' || s === 'ok' || s === 'partial' || s === 'error') {
        this.values = await this.readAll();
        this.at = Date.now();
      }
      this.emit('update', this.view());
    } catch { /* never throw into the show */ } finally { this.busy = false; }
  }

  start() {
    this.stop();
    const loop = () => {
      this.tick().finally(() => { this.timer = setTimeout(loop, Math.max(250, Number(this.getCfg().pollMs) || 1000)); this.timer.unref && this.timer.unref(); });
    };
    this.timer = setTimeout(loop, 500); this.timer.unref && this.timer.unref();
  }

  stop() { clearTimeout(this.timer); this.timer = null; try { this.neo.stop(); } catch { /* ignore */ } }
}

// Shows saved before 1.5.0 have Neo off on port 8000. CueControl now listens for Neo from launch on port 8002; this runs once per show.
function migrateNeo(status) {
  const L = status.lighting || (status.lighting = {});
  const n = L.neo || (L.neo = { enabled: true, port: 8002, list: '', v2: true });
  if (!n.v2) {
    if (!n.enabled || Number(n.port) === 8000) { n.enabled = true; n.port = 8002; }
    n.v2 = true;
  }
  return status;
}

module.exports = {
  migrateNeo, defaultStatus, normalizeStatus, parseRef, refsOf, muteState, StatusPoller };
