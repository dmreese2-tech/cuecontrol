'use strict';
// Lighting status straight from a Vari-Lite NEO console, over OSC (UDP).
// NEO setup: System Properties, OSC, tick "Enable Open Sound Control (OSC) Interface" and "Send Cue List Events",
// then set the send IP to this computer (or leave the broadcast address) and the send port to the port set here (default 8002).
// Captured from a real NEO: address /NEO/CUE, arguments [cue list name (string), cue number (float32), cue label (string)].
// Rule: this only listens. A bad packet, a busy port or a missing console never touches a GO.
const dgram = require('node:dgram');
const EventEmitter = require('node:events');

const pad4 = (n) => (n + 3) & ~3;
function readString(buf, off) {
  let end = off;
  while (end < buf.length && buf[end] !== 0) end++;
  if (end >= buf.length) throw new Error('unterminated string');
  return { value: buf.toString('utf8', off, end), next: off + pad4(end - off + 1) };
}
function parseMessage(buf) {
  const a = readString(buf, 0);
  let next = a.next;
  if (next >= buf.length || buf[next] !== 0x2c) return { address: a.value, args: [] };
  const t = readString(buf, next);
  next = t.next;
  const args = [];
  for (const c of t.value.slice(1)) {
    if (c === 'i') { args.push(buf.readInt32BE(next)); next += 4; }
    else if (c === 'f') { args.push(buf.readFloatBE(next)); next += 4; }
    else if (c === 'd') { args.push(buf.readDoubleBE(next)); next += 8; }
    else if (c === 'h') { args.push(Number(buf.readBigInt64BE(next))); next += 8; }
    else if (c === 's' || c === 'S') { const s = readString(buf, next); args.push(s.value); next = s.next; }
    else if (c === 'T') args.push(true);
    else if (c === 'F') args.push(false);
    else if (c === 'N' || c === 'I') args.push(null);
    else break; // a type we do not need: stop reading rather than guess
  }
  return { address: a.value, args };
}
function parsePacket(buf) {
  if (buf.length >= 16 && buf.toString('latin1', 0, 8) === '#bundle\0') {
    const out = [];
    let off = 16;
    while (off + 4 <= buf.length) { const n = buf.readInt32BE(off); off += 4; if (n <= 0) break; out.push(...parsePacket(buf.subarray(off, off + n))); off += n; }
    return out;
  }
  return [parseMessage(buf)];
}

// NEO sends the number as a 32-bit float, so 9.9 arrives as 9.899999618530273. Six significant digits undoes that.
const cueText = (n) => String(Number(Number(n).toPrecision(6)));

// One /NEO/CUE message to { list, cue, name }, or null when it is not a cue event.
function cueFromMessage(m) {
  if (!m || String(m.address).toUpperCase() !== '/NEO/CUE') return null;
  const nums = m.args.filter((x) => typeof x === 'number');
  const strs = m.args.filter((x) => typeof x === 'string');
  if (!nums.length) return null; // GO / BACK / STOP / RESET words are commands, not events
  return { list: strs.length >= 2 ? strs[0] : '', cue: cueText(nums[0]), name: strs.length ? strs[strs.length - 1] : '' };
}

class NeoOsc extends EventEmitter {
  // getCfg: () => show.status.lighting.neo  ({ enabled, port, list })
  constructor({ getCfg }) {
    super();
    this.getCfg = getCfg;
    this.sock = null;
    this.port = 0;
    this.error = null;
    this.current = null; // { list, cue, name, at }
  }

  // Cheap and safe to call often: starts, moves or stops the listener to match the settings.
  sync() {
    const cfg = this.getCfg() || {};
    const want = cfg.enabled ? Number(cfg.port) || 8002 : 0;
    if (want === this.port && (this.sock || !want || this.error)) return;
    this.stop();
    if (!want) return;
    this.port = want;
    this.error = null;
    try {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('error', (e) => { this.error = e.code === 'EADDRINUSE' ? `Port ${want} is already in use by another program` : e.message; try { s.close(); } catch { /* already closed */ } if (this.sock === s) this.sock = null; this.emit('update'); });
      s.on('message', (buf, rinfo) => this.onPacket(buf, rinfo));
      s.bind(want, '0.0.0.0');
      this.sock = s;
    } catch (e) { this.error = e.message; }
  }

  onPacket(buf, rinfo) {
    try {
      const cfg = this.getCfg() || {};
      for (const m of parsePacket(buf)) {
        const c = cueFromMessage(m);
        if (!c) continue;
        if (cfg.list && c.list.toLowerCase() !== String(cfg.list).toLowerCase()) continue;
        this.current = { ...c, at: Date.now(), from: rinfo && rinfo.address };
        this.emit('update');
      }
    } catch { /* a malformed packet is ignored */ }
  }

  stop() {
    if (this.sock) { try { this.sock.close(); } catch { /* ignore */ } }
    this.sock = null; this.port = 0;
  }

  view() {
    const cfg = this.getCfg() || {};
    return { enabled: !!cfg.enabled, port: Number(cfg.port) || 8002, list: cfg.list || '', listening: !!this.sock && !this.error, error: this.error, current: this.current };
  }
}

module.exports = { NeoOsc, parsePacket, parseMessage, cueFromMessage, cueText };
