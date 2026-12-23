// Node timers return objects with unref(); browser timers return numbers. The server calls unref() on some.
const wrap = (id) => ({ id, unref() { return this; }, ref() { return this; }, hasRef() { return true; }, [Symbol.toPrimitive]() { return id; } });
const idOf = (t) => (t && typeof t === 'object' && 'id' in t ? t.id : t);
export function setTimeout(fn, ms, ...a) { return wrap(globalThis.setTimeout(fn, ms, ...a)); }
export function setInterval(fn, ms, ...a) { return wrap(globalThis.setInterval(fn, ms, ...a)); }
export function clearTimeout(t) { globalThis.clearTimeout(idOf(t)); }
export function clearInterval(t) { globalThis.clearInterval(idOf(t)); }
export function setImmediate(fn, ...a) { return wrap(globalThis.setTimeout(fn, 0, ...a)); }
export { Buffer } from 'buffer';
export const process = { env: {}, platform: 'browser', version: 'v22.0.0', versions: {}, cwd: () => '/', nextTick: (fn, ...a) => queueMicrotask(() => fn(...a)), on() {}, exit() {} };
