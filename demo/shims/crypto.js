const { Buffer } = require('buffer');
const rand = (n) => { const a = new Uint8Array(n); globalThis.crypto.getRandomValues(a); return a; };
module.exports = {
  randomBytes: (n) => Buffer.from(rand(n)),
  randomInt: (min, max) => { if (max === undefined) { max = min; min = 0; } const r = new Uint32Array(1); globalThis.crypto.getRandomValues(r); return min + (r[0] % (max - min)); },
  timingSafeEqual: (a, b) => { if (a.length !== b.length) throw new Error('Input buffers must have the same byte length'); let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; },
  createHmac: () => { throw new Error('Not available in the demo'); },
};
