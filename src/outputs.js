'use strict';
// Optional outputs to the other Upstage screens:
//   Upstage Prompter (the iPad teleprompter), through its local Prompter server:
//     GET  http://<host>:8420/api/<ROOM CODE>/<command>[/<value>]
//     GET  http://<host>:8420/api/<ROOM CODE>/status
//     POST http://<host>:8420/api/<ROOM CODE>/script   { title, text }
//   Cue Flash (the performer message display), through its HTTP API:
//     POST http://<host>:3000/api/flash  { message, mode, flash, clearAfter }
//     POST http://<host>:3000/api/timer  { seconds, label, mode, flash }
//     POST http://<host>:3000/api/clear
//
// Same rule as Companion: these screens must never block or break a GO. Every call is
// fire-and-forget with a timeout, and a failure only changes a status light.

const EventEmitter = require('node:events');

const ROOM_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const PROMPTER_COMMANDS = [
  'play', 'pause', 'toggle', 'stop', 'top', 'end', 'next', 'prev', 'section',
  'forward', 'back', 'jump', 'faster', 'slower', 'speed', 'bigger', 'smaller', 'font',
  'mirror', 'flip', 'band', 'countdown',
];
const FLASH_MODES = ['dark', 'light', 'urgent'];
const FLASH_MAX = 80; // Cue Flash shows at most 80 characters
const LABEL_MAX = 40;

function defaultOutputs() {
  return {
    prompter: { enabled: false, host: '127.0.0.1', port: 8420, room: '', timeoutMs: 1500, dryRun: false, onGo: '', onBack: '', onReset: 'top', scriptCues: false },
    cueflash: { enabled: false, host: '127.0.0.1', port: 3000, token: '', timeoutMs: 1500, dryRun: false, everyGo: false, everyGoDept: '', template: '{label} {name}', mode: 'dark', flash: false, clearAfter: 0, onReset: 'clear' },
  };
}

// Fill in anything an older show file is missing.
function migrateOutputs(o) {
  const d = defaultOutputs();
  const src = o && typeof o === 'object' ? o : {};
  return { prompter: { ...d.prompter, ...(src.prompter || {}) }, cueflash: { ...d.cueflash, ...(src.cueflash || {}) } };
}

const cleanRoom = (s) => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '');

function normalizeRoom(s) {
  const c = cleanRoom(s);
  if (!c) return '';
  if (c.length !== 8 || ![...c].every((ch) => ROOM_ALPHABET.includes(ch))) throw new Error('The prompter room code is the 8 letters and numbers shown on the iPad');
  return c;
}

function normalizeHost(h, name) {
  const v = String(h || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!/^[A-Za-z0-9.\-]{1,253}$|^\[[0-9a-fA-F:]+\]$/.test(v)) throw new Error(`${name}: enter a computer name or IP address, like 192.168.1.20`);
  return v;
}

function normalizePort(p, name) {
  const n = Number(p);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${name}: port must be a whole number from 1 to 65535`);
  return n;
}

// "next", "section 3", "speed 4", "jump 50" -> { cmd, value }. Empty means nothing to send.
function parsePrompterCommand(text) {
  const t = String(text == null ? '' : text).trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return null;
  const [cmd, ...rest] = t.split(' ');
  if (!PROMPTER_COMMANDS.includes(cmd)) throw new Error(`Prompter command "${cmd}" is not one of: ${PROMPTER_COMMANDS.join(', ')}`);
  const value = rest.join(' ');
  if (value && !/^[a-z0-9.+\-]{1,12}$/.test(value)) throw new Error(`Prompter command "${t}": the value after ${cmd} must be a number or on/off`);
  return { cmd, value };
}

const normalizePrompterCommand = (text) => {
  const p = parsePrompterCommand(text);
  return p ? (p.value ? `${p.cmd} ${p.value}` : p.cmd) : '';
};

// A cue's Cue Flash action: { action: 'flash'|'timer'|'clear'|'skip', message, mode, flash, clearAfter, seconds }
function normalizeFlashCue(f) {
  if (f == null || f === '' || !f.action) return null;
  const action = String(f.action);
  if (!['flash', 'timer', 'clear', 'skip'].includes(action)) throw new Error('Cue Flash action must be flash, timer, clear or skip');
  const out = { action };
  if (action === 'flash' || action === 'timer') {
    out.message = String(f.message || '').replace(/\s+/g, ' ').trim().slice(0, action === 'timer' ? LABEL_MAX : FLASH_MAX);
    if (action === 'flash' && !out.message) throw new Error('Cue Flash: type the message to show');
    out.mode = FLASH_MODES.includes(f.mode) ? f.mode : '';
    out.flash = !!f.flash;
  }
  if (action === 'flash') out.clearAfter = clampSec(f.clearAfter, 3600);
  if (action === 'timer') {
    out.seconds = clampSec(f.seconds, 99 * 60 + 59);
    if (!out.seconds) throw new Error('Cue Flash timer: enter how many seconds');
  }
  return out;
}

function clampSec(v, max) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0;
}

// Settings from the Setup page -> stored settings. Throws with a plain message on bad input.
function normalizePrompterSettings(cur, b) {
  const next = { ...cur };
  if ('enabled' in b) next.enabled = !!b.enabled;
  if ('dryRun' in b) next.dryRun = !!b.dryRun;
  if ('scriptCues' in b) next.scriptCues = !!b.scriptCues;
  if ('host' in b) next.host = normalizeHost(b.host, 'Prompter');
  if ('port' in b) next.port = normalizePort(b.port, 'Prompter');
  if ('room' in b) next.room = normalizeRoom(b.room);
  for (const k of ['onGo', 'onBack', 'onReset']) if (k in b) next[k] = normalizePrompterCommand(b[k]);
  if (next.enabled && !next.room) throw new Error('Prompter: enter the room code shown on the iPad before switching it on');
  return next;
}

function normalizeFlashSettings(cur, b) {
  const next = { ...cur };
  if ('enabled' in b) next.enabled = !!b.enabled;
  if ('dryRun' in b) next.dryRun = !!b.dryRun;
  if ('everyGo' in b) next.everyGo = !!b.everyGo;
  if ('everyGoDept' in b) next.everyGoDept = String(b.everyGoDept || '').slice(0, 20);
  if ('flash' in b) next.flash = !!b.flash;
  if ('host' in b) next.host = normalizeHost(b.host, 'Cue Flash');
  if ('port' in b) next.port = normalizePort(b.port, 'Cue Flash');
  if ('token' in b) next.token = String(b.token || '').trim().slice(0, 200);
  if ('template' in b) next.template = String(b.template || '').replace(/\s+/g, ' ').trim().slice(0, 120) || '{label} {name}';
  if ('mode' in b) next.mode = FLASH_MODES.includes(b.mode) ? b.mode : 'dark';
  if ('clearAfter' in b) next.clearAfter = clampSec(b.clearAfter, 3600);
  if ('onReset' in b) next.onReset = b.onReset === 'clear' ? 'clear' : '';
  return next;
}

// "{label} {name}" -> "L4 Sunrise". Fields: label, name, notes, dept, scene.
function fillTemplate(tpl, cue, extra = {}) {
  const vals = { label: cue.label || '', name: cue.name || '', notes: cue.notes || '', dept: extra.dept || '', scene: extra.scene || '' };
  return String(tpl || '').replace(/\{(label|name|notes|dept|scene)\}/g, (_, k) => vals[k]).replace(/\s+/g, ' ').trim().slice(0, FLASH_MAX);
}

// The show's prompt book as Prompter text: act and scene lines become sections (# lines),
// so the Prompter's next, prev and section commands step through them.
function scriptForPrompter(lines, cues, { withCues = false, isHead } = {}) {
  const byLine = new Map();
  if (withCues) for (const c of cues || []) if (c.anchor && Number.isInteger(c.anchor.line)) {
    if (!byLine.has(c.anchor.line)) byLine.set(c.anchor.line, []);
    byLine.get(c.anchor.line).push(c);
  }
  const out = [];
  (lines || []).forEach((raw, i) => {
    const line = String(raw).replace(/\s+$/, '');
    for (const c of byLine.get(i) || []) out.push(`[${c.label}${c.name ? ` ${c.name}` : ''}]`);
    if (line.trim() && isHead && isHead(line)) { out.push(''); out.push(`# ${line.trim().replace(/^#+\s*/, '')}`); out.push(''); }
    else out.push(line);
  });
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

class Outputs extends EventEmitter {
  constructor(getConfig, fetchImpl = globalThis.fetch) {
    super();
    this.getConfig = getConfig; // () => show.outputs
    this.fetch = fetchImpl;
    this.status = { prompter: { state: 'idle', lastError: null, lastOkAt: null }, cueflash: { state: 'idle', lastError: null, lastOkAt: null } };
    this.dryLog = [];
  }

  cfg(target) { return migrateOutputs(this.getConfig())[target]; }
  base(c) { return `http://${c.host}:${c.port}`; }

  setStatus(target, ok, error) {
    const prev = this.status[target];
    this.status[target] = ok ? { state: 'ok', lastError: null, lastOkAt: Date.now() } : { state: 'error', lastError: String(error), lastOkAt: prev.lastOkAt };
    if (prev.state !== this.status[target].state || prev.lastError !== this.status[target].lastError) this.emit('status', this.status);
  }

  // One HTTP call. Never throws; returns { ok, error?, data? }.
  async call(target, method, url, body, { force = false, headers = {} } = {}) {
    const c = this.cfg(target);
    if (c.dryRun && !force) {
      const entry = { t: Date.now(), target, method, url: url.replace(/token=[^&]+/, 'token=***'), body: body ? JSON.stringify(body).slice(0, 200) : '' };
      this.dryLog.push(entry);
      if (this.dryLog.length > 100) this.dryLog.shift();
      return { ok: true, dry: true, method, url: entry.url };
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), c.timeoutMs || 1500);
    try {
      const res = await this.fetch(url, {
        method,
        signal: ctl.signal,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      let data = null; try { data = JSON.parse(text); } catch { /* not JSON */ }
      if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
      this.setStatus(target, true);
      return { ok: true, data };
    } catch (err) {
      const code = err.cause && err.cause.code;
      const msg = err.name === 'AbortError' ? 'timeout' : code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENOTFOUND' || err.message === 'fetch failed' ? `nothing answered at ${c.host}:${c.port}` : err.message;
      this.setStatus(target, false, msg);
      return { ok: false, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- Prompter
  prompterUrl(c, cmd, value) {
    return `${this.base(c)}/api/${encodeURIComponent(c.room)}/${encodeURIComponent(cmd)}${value ? `/${encodeURIComponent(value)}` : ''}`;
  }

  async prompter(text, ctx = {}, opts = {}) {
    const c = this.cfg('prompter');
    if ((!c.enabled && !opts.force) || !c.room) return null;
    let p;
    try { p = parsePrompterCommand(text); } catch (err) { return this.report('prompter', ctx, { ok: false, error: err.message }); }
    if (!p) return null;
    const r = await this.call('prompter', 'GET', this.prompterUrl(c, p.cmd, p.value), null, opts);
    return this.report('prompter', { ...ctx, sent: p.value ? `${p.cmd} ${p.value}` : p.cmd }, r);
  }

  async sendScript(title, text) {
    const c = this.cfg('prompter');
    if (!c.room) return { ok: false, error: 'Enter the prompter room code first' };
    if (!String(text || '').trim()) return { ok: false, error: 'This show has no script yet. Add one under Run show, Show script beside cues.' };
    return this.call('prompter', 'POST', `${this.base(c)}/api/${encodeURIComponent(c.room)}/script`, { title: String(title || '').slice(0, 120), text }, { force: true });
  }

  // ---- Cue Flash
  flashHeaders(c) { return c.token ? { 'x-cueflash-token': c.token } : {}; }

  async cueflash(action, ctx = {}, opts = {}) {
    const c = this.cfg('cueflash');
    if ((!c.enabled && !opts.force) || !action || action.action === 'skip') return null;
    const base = this.base(c);
    const mode = action.mode || c.mode;
    const flash = action.flash != null ? !!action.flash : !!c.flash;
    let r, sent;
    if (action.action === 'clear') {
      sent = 'clear';
      r = await this.call('cueflash', 'POST', `${base}/api/clear`, {}, { ...opts, headers: this.flashHeaders(c) });
    } else if (action.action === 'timer') {
      sent = `timer ${action.seconds}s${action.message ? ` ${action.message}` : ''}`;
      r = await this.call('cueflash', 'POST', `${base}/api/timer`, { seconds: action.seconds, label: action.message || '', mode, flash }, { ...opts, headers: this.flashHeaders(c) });
    } else {
      const clearAfter = action.clearAfter != null && action.clearAfter !== '' ? action.clearAfter : c.clearAfter;
      sent = action.message;
      r = await this.call('cueflash', 'POST', `${base}/api/flash`, { message: action.message, mode, flash, clearAfter: clearAfter || 0 }, { ...opts, headers: this.flashHeaders(c) });
    }
    return this.report('cueflash', { ...ctx, sent }, r);
  }

  report(target, ctx, r) {
    const out = { target, cueId: ctx.id, label: ctx.label, sent: ctx.sent, ...r };
    this.emit('result', out);
    return out;
  }

  // ---- what GO, Back and Reset send
  // cue: the cue fired. meta.group is set for a cue inside a group (it fires with its group).
  // extra: { dept, scene } names for the message template.
  fireCue(cue, meta = {}, extra = {}) {
    const ctx = { id: cue.id, label: cue.label };
    const p = this.cfg('prompter');
    if (p.enabled) {
      const own = String(cue.prompter || '').trim();
      const cmd = own || (meta.group ? '' : p.onGo);
      if (cmd) this.prompter(cmd, ctx);
    }
    const f = this.cfg('cueflash');
    if (f.enabled) {
      if (cue.cueflash && cue.cueflash.action) this.cueflash(cue.cueflash, ctx);
      else if (f.everyGo && !meta.group && (!f.everyGoDept || f.everyGoDept === cue.dept)) {
        const message = fillTemplate(f.template, cue, extra);
        if (message) this.cueflash({ action: 'flash', message }, ctx);
      }
    }
  }

  back() {
    const p = this.cfg('prompter');
    if (p.enabled && p.onBack) this.prompter(p.onBack, { id: 'back', label: 'Back' });
  }

  reset() {
    const p = this.cfg('prompter');
    if (p.enabled && p.onReset) this.prompter(p.onReset, { id: 'reset', label: 'Reset' });
    const f = this.cfg('cueflash');
    if (f.enabled && f.onReset === 'clear') this.cueflash({ action: 'clear' }, { id: 'reset', label: 'Reset' });
  }

  // ---- Setup "Test": reach the screen and say what it reports. Never sends a cue.
  async test(target) {
    const c = this.cfg(target);
    if (target === 'prompter') {
      if (!c.room) return { ok: false, error: 'Enter the room code shown on the iPad' };
      const r = await this.call('prompter', 'GET', this.prompterUrl(c, 'status'), null, { force: true });
      if (!r.ok) return { ok: false, error: `Prompter server not reachable at ${c.host}:${c.port} (${r.error})` };
      const st = r.data || {};
      return { ok: true, online: !!st.online, playing: !!st.playing, section: st.section || 0, sections: st.sections || 0, pos: st.pos || 0 };
    }
    const v = await this.call('cueflash', 'GET', `${this.base(c)}/api/version`, null, { force: true });
    if (!v.ok) return { ok: false, error: `Cue Flash not reachable at ${c.host}:${c.port} (${v.error})` };
    const s = await this.call('cueflash', 'GET', `${this.base(c)}/api/state`, null, { force: true });
    const snap = (s.ok && s.data) || {};
    return { ok: true, version: (v.data && v.data.version) || '', displays: Array.isArray(snap.displays) ? snap.displays.length : (Number(snap.displays) || 0) };
  }
}

module.exports = {
  Outputs, defaultOutputs, migrateOutputs, parsePrompterCommand, normalizePrompterCommand, normalizeFlashCue,
  normalizePrompterSettings, normalizeFlashSettings, fillTemplate, scriptForPrompter, PROMPTER_COMMANDS,
};
