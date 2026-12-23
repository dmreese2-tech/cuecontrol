'use strict';
// Crew devices: join by QR / 4-digit code, per-device roles.
// The code is regenerated every launch; devices live in memory only.

const crypto = require('node:crypto');

const ROLES = ['viewer', 'operator', 'caller'];

class Devices {
  constructor({ code } = {}) {
    this.code = code || String(crypto.randomInt(0, 10000)).padStart(4, '0');
    this.byId = new Map();
    this.byToken = new Map();
    this.failures = new Map(); // ip -> { count, until }
  }

  locked(ip) {
    const f = this.failures.get(ip);
    return !!(f && f.until > Date.now());
  }

  join(code, name, ip = '?') {
    if (this.locked(ip)) throw Object.assign(new Error('Too many wrong codes, wait a minute'), { status: 429 });
    if (String(code) !== this.code) {
      const f = this.failures.get(ip) || { count: 0, until: 0 };
      f.count++;
      if (f.count >= 8) { f.until = Date.now() + 60000; f.count = 0; }
      this.failures.set(ip, f);
      throw Object.assign(new Error('Wrong join code'), { status: 403 });
    }
    this.failures.delete(ip);
    const device = {
      id: crypto.randomBytes(4).toString('hex'),
      token: crypto.randomBytes(16).toString('hex'),
      name: String(name || 'Crew device').slice(0, 40),
      role: 'viewer', // new devices can only watch until the booth promotes them
      dept: null,
      companion: true, // may call cues that fire Companion buttons (callers only matter)
      joinedAt: Date.now(),
    };
    this.byId.set(device.id, device);
    this.byToken.set(device.token, device);
    return device;
  }

  fromToken(token) { return token ? this.byToken.get(token) || null : null; }

  update(id, { role, dept, name, companion }, validDept) {
    const d = this.byId.get(id);
    if (!d) throw new Error('No such device');
    const nextRole = role ?? d.role;
    const nextDept = dept === undefined ? d.dept : dept;
    if (!ROLES.includes(nextRole)) throw new Error(`Role must be one of ${ROLES.join(', ')}`);
    if (nextRole === 'operator' && !validDept(nextDept)) throw new Error('Operators need a department. Choose one first.');
    if (nextDept && !validDept(nextDept)) throw new Error('Unknown department');
    d.role = nextRole;
    d.dept = nextDept || null; // kept for every role; only operators are limited by it
    if (name) d.name = String(name).slice(0, 40);
    if (companion !== undefined) d.companion = !!companion;
    return d;
  }

  remove(id) {
    const d = this.byId.get(id);
    if (!d) throw new Error('No such device');
    this.byId.delete(id);
    this.byToken.delete(d.token);
  }

  // Full copy (with tokens) for the standby node. Only sent over the authenticated peer link.
  dump() { return [...this.byId.values()].map((d) => ({ ...d })); }

  restore(list, code) {
    this.byId = new Map(list.map((d) => [d.id, { ...d }]));
    this.byToken = new Map(list.map((d) => [d.token, this.byId.get(d.id)]));
    if (code) this.code = code;
  }

  // Public view (no tokens)
  list() {
    return [...this.byId.values()].map(({ token, ...d }) => d);
  }
}

module.exports = { Devices, ROLES };
