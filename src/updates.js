'use strict';
// O5: optional update check. Off by default, never required, never blocks startup or a show.
// It only reads a small JSON file from a URL the user chooses: { "version": "1.2.0", "notes": "...", "url": "download page" }.
// Nothing is downloaded or installed; the result is a message.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = { enabled: false, url: '' };

function loadSettings(dir) {
  try { const s = JSON.parse(fs.readFileSync(path.join(dir, 'app-settings.json'), 'utf8')); return { ...DEFAULTS, ...(s.update || {}) }; } catch { return { ...DEFAULTS }; }
}
function saveSettings(dir, update) {
  const file = path.join(dir, 'app-settings.json');
  let all = {}; try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new file */ }
  all.update = update;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(all, null, 2));
}
function normalize(input) {
  const url = String(input.url || '').trim();
  if (url && !/^https?:\/\/[^\s]+$/i.test(url)) throw new Error('Update address must start with http:// or https://');
  return { enabled: !!input.enabled && !!url, url };
}
const parts = (v) => String(v).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
function newer(latest, current) {
  const a = parts(latest), b = parts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d > 0; }
  return false;
}

// Never throws: returns { ok:true, current, latest, available, notes, url } or { ok:false, current, error }.
async function check({ url, current, fetchImpl = fetch, timeoutMs = 4000 }) {
  if (!url) return { ok: false, current, error: 'No update address is set' };
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
    if (!res.ok) return { ok: false, current, error: `Update server answered ${res.status}` };
    const info = JSON.parse((await res.text()).slice(0, 20000));
    if (!info || typeof info.version !== 'string' || !/^v?\d+(\.\d+)*$/.test(info.version.trim())) return { ok: false, current, error: 'The update file has no version number' };
    const safeUrl = typeof info.url === 'string' && /^https?:\/\//i.test(info.url) ? info.url : '';
    return { ok: true, current, latest: info.version.trim().replace(/^v/i, ''), available: newer(info.version, current), notes: String(info.notes || '').slice(0, 500), url: safeUrl };
  } catch (e) {
    return { ok: false, current, error: e.name === 'TimeoutError' ? 'Update server did not answer in time' : 'Could not reach the update server' };
  }
}

module.exports = { loadSettings, saveSettings, normalize, check, newer };
