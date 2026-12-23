'use strict';
// Optional Bitfocus Companion output over its HTTP API.
// Companion 3.x: POST /api/location/<page>/<row>/<column>/press
// Companion 2.x: GET  /press/bank/<page>/<bank>   (set action.bank, apiMode "legacy")
//
// Rule: Companion must never block or break a GO. Every call is fire-and-forget
// with a timeout; failures are reported as results, never thrown.

const EventEmitter = require('node:events');

class Companion extends EventEmitter {
  constructor(getConfig, fetchImpl = globalThis.fetch) {
    super();
    this.getConfig = getConfig; // () => show.companion
    this.fetch = fetchImpl;
    this.status = { state: 'idle', lastError: null, lastOkAt: null, missing: [] };
    this.missing = new Set(); // custom variables CueControl writes that do not exist in Companion yet
    this.dryLog = []; // what a dry run would have sent
  }

  base() {
    const c = this.getConfig();
    return `http://${c.host}:${c.port}`;
  }

  url(action) {
    const c = this.getConfig();
    if (c.apiMode === 'legacy') return `${this.base()}/press/bank/${action.page}/${action.bank}`;
    return `${this.base()}/api/location/${action.page}/${action.row}/${action.column}/press`;
  }

  setStatus(ok, error) {
    const missing = [...this.missing];
    this.status = ok
      ? { state: 'ok', lastError: null, lastOkAt: Date.now(), missing }
      : { state: 'error', lastError: String(error), lastOkAt: this.status.lastOkAt, missing };
    this.emit('status', this.status);
  }

  async press(action) {
    const c = this.getConfig();
    if (c.dryRun) {
      // Rehearse without a rig: record the call, send nothing.
      const entry = { t: Date.now(), method: c.apiMode === 'legacy' ? 'GET' : 'POST', url: this.url(action) };
      this.dryLog.push(entry);
      if (this.dryLog.length > 100) this.dryLog.shift();
      return { ok: true, dry: true, url: entry.url, method: entry.method };
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), c.timeoutMs || 1500);
    try {
      const res = await this.fetch(this.url(action), {
        method: c.apiMode === 'legacy' ? 'GET' : 'POST',
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.setStatus(true);
      return { ok: true };
    } catch (err) {
      const msg = err.name === 'AbortError' ? 'timeout' : err.message;
      this.setStatus(false, msg);
      return { ok: false, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  // Fire all of a cue's Companion actions. Returns immediately; results arrive
  // via the 'result' event so GO is never held up.
  fire(cue) { this.fireList(cue.actions, { id: cue.id, label: cue.label }); }

  // The same for any list of buttons: a cue's, or the ones mapped to Back and Reset.
  fireList(actions, ctx = {}) {
    const c = this.getConfig();
    if (!c.enabled || !actions || !actions.length) return;
    actions.forEach((action, index) => {
      const run = async () => {
        const result = await this.press(action);
        this.emit('result', { cueId: ctx.id, label: ctx.label, index, ...result });
      };
      const delay = Number(action.delayMs) || 0;
      if (delay > 0) setTimeout(run, delay);
      else run();
    });
  }

  // Push a value into a Companion custom variable (Companion 3.x HTTP API).
  // Best effort: never throws, failures only update the status light.
  async setVariable(name, value) {
    const c = this.getConfig();
    if (!c.enabled || !c.pushVariables || c.apiMode === 'legacy' || c.dryRun) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), c.timeoutMs || 1500);
    try {
      const res = await this.fetch(`${this.base()}/api/custom-variable/${encodeURIComponent(name)}/value?value=${encodeURIComponent(value)}`, { method: 'POST', signal: ctl.signal });
      if (res.status === 404) {
        // Companion answered, so it is reachable. The custom variable just has not been created there (its API cannot create one).
        this.missing.add(name);
        this.setStatus(true);
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} setting ${name}`);
      this.missing.delete(name);
      this.setStatus(true);
    } catch (err) {
      this.setStatus(false, err.name === 'AbortError' ? 'timeout' : err.message);
    } finally {
      clearTimeout(timer);
    }
  }

  async get(path) {
    const c = this.getConfig();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), c.timeoutMs || 1500);
    try { return await this.fetch(`${this.base()}${path}`, { signal: ctl.signal }); } finally { clearTimeout(timer); }
  }

  // Companion's own list of connections and their health (GET /api/connections, Companion 4.3 and newer). Never throws.
  async connections() {
    try {
      const res = await this.get('/api/connections');
      if (!res.ok) return null;
      const list = JSON.parse(await res.text());
      if (!Array.isArray(list)) return null;
      return list.map((x) => ({ id: x.id, label: String(x.label || ''), enabled: x.enabled !== false, health: x.status && (x.status.category || x.status.level) ? `${x.status.category || x.status.level}${x.status.message ? `: ${x.status.message}` : ''}` : '' }));
    } catch { return null; }
  }

  // Settings "Test": is Companion reachable, which connections does it have, and do the custom variables CueControl
  // writes exist? names = those variables. Any HTTP response counts as reachable.
  async test(names = []) {
    try {
      await this.get('/');
    } catch (err) {
      const msg = err.name === 'AbortError' ? 'timeout' : err.message;
      this.setStatus(false, msg);
      return { ok: false, error: msg };
    }
    const missing = [];
    await Promise.all(names.map(async (n) => {
      try { const r = await this.get(`/api/custom-variable/${encodeURIComponent(n)}/value`); if (r.status === 404) missing.push(n); } catch { /* ignore */ }
    }));
    missing.sort();
    this.missing = new Set(missing);
    this.setStatus(true);
    return { ok: true, connections: await this.connections(), missing };
  }
}

module.exports = { Companion };
