'use strict';
// Primary / standby failover between two CueControl nodes on the same LAN.
//
// - Exactly one node is PRIMARY ("in control"). Only it can fire cues.
// - The primary pushes the full show state to the standby on every change and
//   pings it every heartbeat, so the standby always mirrors the exact position.
// - If the standby hears nothing for timeoutMs it promotes itself (auto failover),
//   but only after it has synced at least once, so a boot-order race cannot
//   create two primaries.
// - Every promotion bumps an EPOCH. The higher epoch always wins, so when a
//   returning old primary sees the newer epoch it demotes itself (split-brain guard).
// - Forced failover never needs the other node's help.

const EventEmitter = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

class Cluster extends EventEmitter {
  constructor({
    dir, name, role = 'primary', peerUrl = null, secret = '', timeoutMs = 3000,
    heartbeatMs = 500, auto = true, fetchImpl = globalThis.fetch, hooks,
  }) {
    super();
    this.file = path.join(dir, 'node.json');
    const saved = this.readSaved();
    this.id = saved.id || crypto.randomBytes(4).toString('hex');
    this.epoch = saved.epoch || 0;
    this.name = name || `node-${this.id.slice(0, 4)}`;
    this.configuredRole = role;
    this.peerUrl = peerUrl ? peerUrl.replace(/\/$/, '') : null;
    this.secret = secret;
    this.timeoutMs = timeoutMs;
    this.heartbeatMs = heartbeatMs;
    this.auto = auto;
    this.fetch = fetchImpl;
    this.hooks = hooks; // buildPayload({logFrom, version}), applyPayload(payload), logCount()

    this.role = this.peerUrl && role === 'standby' ? 'standby' : 'primary';
    this.peer = { reachable: false, role: null, epoch: null, id: null, lastOkAt: 0, error: null };
    this.lastHeard = 0;      // standby: last time the primary spoke to us
    this.syncedOnce = false; // standby: has the primary ever synced us since boot?
    this.counter = 0;
    this.peerVersion = null;
    this.appliedVersion = null;
    this.peerLogCount = 0;
    this.needFull = true;
    this.inflight = false;
    this.dirty = false;
    this.timer = null;
    this.persist();
  }

  get enabled() { return !!this.peerUrl; }
  get isPrimary() { return this.role === 'primary'; }
  version() { return `${this.id}.${this.epoch}.${this.counter}`; }
  ident() { return { id: this.id, name: this.name, epoch: this.epoch, role: this.role }; }

  readSaved() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return {}; } }
  persist() { try { fs.writeFileSync(this.file, JSON.stringify({ id: this.id, epoch: this.epoch })); } catch { /* best effort */ } }

  // ---- lifecycle
  async start() {
    if (!this.enabled) return;
    await this.negotiate();
    this.timer = setInterval(() => this.tick(), this.heartbeatMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  // On boot, ask the peer who is in control so a restarted old primary never steals control.
  async negotiate() {
    const r = await this.call('GET', '/peer/status', null, 1200);
    if (!r.ok) { this.lastHeard = Date.now(); return; } // peer unreachable: keep configured role
    const p = r.body;
    this.peer = { reachable: true, role: p.role, epoch: p.epoch, id: p.id, lastOkAt: Date.now(), error: null };
    if (p.role === 'primary') {
      this.setRole('standby', Math.max(this.epoch, p.epoch), 'peer is already primary');
    } else if (this.configuredRole === 'primary') {
      this.setRole('primary', Math.max(this.epoch, p.epoch) + 1, 'configured primary, peer is standby');
    }
    this.lastHeard = Date.now();
  }

  setRole(role, epoch, reason) {
    const changed = this.role !== role;
    this.role = role;
    this.epoch = Math.max(this.epoch, epoch);
    this.persist();
    if (role === 'primary') {
      this.counter = 0; this.peerVersion = null; this.needFull = true; this.peerLogCount = 0;
      this.peer.reachable = false;
    } else {
      this.appliedVersion = null; this.lastHeard = Date.now();
    }
    this.emit('role', { role, epoch: this.epoch, reason, changed });
  }

  tick() {
    if (this.isPrimary) this.pushSync();
    else if (this.auto && this.syncedOnce && Date.now() - this.lastHeard > this.timeoutMs) {
      this.promote(`auto failover: primary silent for ${Math.round((Date.now() - this.lastHeard) / 100) / 10}s`);
    }
  }

  // ---- state for the UI
  link() {
    if (!this.enabled) return 'none';
    if (this.isPrimary) return this.peer.reachable ? 'ok' : 'down';
    return this.lastHeard && Date.now() - this.lastHeard < this.timeoutMs && this.syncedOnce ? 'ok' : 'down';
  }

  info(selfUrl) {
    return {
      id: this.id, name: this.name, role: this.role, epoch: this.epoch,
      inControl: this.isPrimary, clustered: this.enabled, link: this.link(),
      auto: this.auto, timeoutMs: this.timeoutMs, selfUrl: selfUrl || null, peerUrl: this.peerUrl,
      peer: { ...this.peer, silentMs: this.isPrimary ? null : (this.lastHeard ? Date.now() - this.lastHeard : null) },
      noPrimaryYet: this.enabled && !this.isPrimary && !this.syncedOnce,
    };
  }

  // ---- peer HTTP
  async call(method, urlPath, body, timeout = 800) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await this.fetch(this.peerUrl + urlPath, {
        method,
        headers: { 'content-type': 'application/json', 'x-peer-secret': this.secret },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctl.signal,
      });
      let json = {};
      try { json = await res.json(); } catch { /* empty body */ }
      return { ok: res.ok, status: res.status, body: json };
    } catch (e) {
      return { ok: false, status: 0, error: e.name === 'AbortError' ? 'timeout' : e.message };
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- primary side
  bump() {
    this.counter++;
    if (this.isPrimary && this.enabled) setImmediate(() => this.pushSync());
  }

  async pushSync() {
    if (!this.enabled || !this.isPrimary) return;
    if (this.inflight) { this.dirty = true; return; }
    this.inflight = true;
    try {
      const sendFull = this.needFull || this.peerVersion !== this.version();
      const body = sendFull
        ? { kind: 'sync', from: this.ident(), payload: this.hooks.buildPayload({ logFrom: this.peerLogCount, version: this.version() }) }
        : { kind: 'ping', from: this.ident(), version: this.version() };
      const r = await this.call('POST', '/peer/sync', body, Math.max(700, this.heartbeatMs * 2));
      if (!this.isPrimary) return; // demoted while the request was in flight
      if (r.ok) {
        this.peer = { reachable: true, role: 'standby', epoch: r.body.epoch, id: this.peer.id, lastOkAt: Date.now(), error: null };
        this.needFull = r.body.need === 'full';
        this.peerVersion = r.body.need ? null : r.body.version;
        this.peerLogCount = r.body.need === 'full' ? 0 : (r.body.logCount ?? 0);
      } else if (r.status === 409) {
        if (r.body.role === 'primary') this.setRole('standby', r.body.epoch, 'peer is primary with a higher epoch');
        else { this.epoch = Math.max(this.epoch, r.body.epoch); this.persist(); }
      } else {
        this.peer.reachable = false;
        this.peer.error = r.status === 401 ? 'peer rejected our secret' : r.error || `HTTP ${r.status}`;
      }
    } finally {
      this.inflight = false;
      if (this.dirty) { this.dirty = false; setImmediate(() => this.pushSync()); }
    }
  }

  // ---- promotion
  promote(reason) {
    if (this.isPrimary) return false;
    this.setRole('primary', Math.max(this.epoch, this.peer.epoch || 0) + 1, reason);
    return true;
  }

  // Forced failover: this node takes control, no help needed from the peer.
  async force() {
    if (this.isPrimary) throw new Error('This node is already PRIMARY');
    this.promote('forced by operator');
    if (this.enabled) await this.call('POST', '/peer/demote', { from: this.ident() }, 800); // best effort
  }

  // Planned switchover: push the latest state, then ask the peer to take over.
  async handoff() {
    if (!this.isPrimary) throw new Error('This node is not PRIMARY');
    if (!this.enabled) throw new Error('No standby node is configured');
    this.needFull = true;
    this.inflight = false;
    await this.pushSync();
    const next = this.epoch + 1;
    const r = await this.call('POST', '/peer/promote', { from: this.ident(), epoch: next }, 1500);
    if (!r.ok) throw new Error('The other node did not answer. Use FORCE on the other node instead.');
    this.setRole('standby', next, 'handed control to the other node');
  }

  // ---- peer endpoints (receiver side). Return { status, body }.
  handleStatus() {
    return { status: 200, body: this.ident() };
  }

  handleSync(msg) {
    const f = msg.from;
    if (this.isPrimary) {
      const mineWins = this.epoch > f.epoch || (this.epoch === f.epoch && this.id < f.id);
      if (mineWins) return { status: 409, body: this.ident() };
      this.setRole('standby', f.epoch, 'peer has a newer epoch');
    } else if (f.epoch < this.epoch) {
      return { status: 409, body: this.ident() };
    }
    if (f.epoch > this.epoch) { this.epoch = f.epoch; this.persist(); }
    this.peer = { reachable: true, role: 'primary', epoch: f.epoch, id: f.id, lastOkAt: Date.now(), error: null };
    this.lastHeard = Date.now();
    this.syncedOnce = true;
    if (msg.kind === 'ping') {
      if (msg.version !== this.appliedVersion) {
        return { status: 200, body: { role: 'standby', epoch: this.epoch, need: 'full', version: this.appliedVersion, logCount: this.hooks.logCount() } };
      }
      return { status: 200, body: { role: 'standby', epoch: this.epoch, version: this.appliedVersion, logCount: this.hooks.logCount() } };
    }
    const result = this.hooks.applyPayload(msg.payload);
    if (!result.need) this.appliedVersion = msg.payload.version;
    return { status: 200, body: { role: 'standby', epoch: this.epoch, ...result } };
  }

  handleDemote(msg) {
    const f = msg.from;
    if (f.epoch <= this.epoch) return { status: 409, body: this.ident() };
    this.setRole('standby', f.epoch, 'peer forced control');
    this.peer = { reachable: true, role: 'primary', epoch: f.epoch, id: f.id, lastOkAt: Date.now(), error: null };
    return { status: 200, body: this.ident() };
  }

  handlePromote(msg) {
    if (!this.isPrimary) this.setRole('primary', Math.max(this.epoch, msg.epoch), 'peer handed control over');
    return { status: 200, body: this.ident() };
  }
}

module.exports = { Cluster };
