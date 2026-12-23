// In-memory file system: shows and logs live here for as long as the demo page is open.
const files = new Map();
const dirs = new Set(['/']);
const norm = (p) => String(p).replace(/\/+/g, '/').replace(/\/$/, '') || '/';
const parent = (p) => norm(p).split('/').slice(0, -1).join('/') || '/';
const enoent = (p) => Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { code: 'ENOENT' });
const fs = {
  existsSync: (p) => files.has(norm(p)) || dirs.has(norm(p)),
  mkdirSync: (p) => { let d = norm(p); const add = []; while (d !== '/' && !dirs.has(d)) { add.push(d); d = parent(d); } add.forEach((x) => dirs.add(x)); },
  readFileSync: (p, enc) => { const k = norm(p); if (!files.has(k)) throw enoent(p); return files.get(k); },
  writeFileSync: (p, data) => { fs.mkdirSync(parent(p)); files.set(norm(p), String(data)); },
  appendFileSync: (p, data) => { fs.mkdirSync(parent(p)); files.set(norm(p), (files.get(norm(p)) || '') + String(data)); },
  renameSync: (a, b) => { const k = norm(a); if (!files.has(k)) throw enoent(a); files.set(norm(b), files.get(k)); files.delete(k); },
  unlinkSync: (p) => { files.delete(norm(p)); },
  readdirSync: (p) => {
    const d = norm(p); if (!dirs.has(d)) throw enoent(p);
    const out = new Set();
    for (const k of [...files.keys(), ...dirs]) if (k !== d && parent(k) === d) out.add(k.slice(d === '/' ? 1 : d.length + 1));
    return [...out];
  },
  statSync: (p) => { const k = norm(p); if (!files.has(k) && !dirs.has(k)) throw enoent(p); return { isFile: () => files.has(k), isDirectory: () => dirs.has(k), size: (files.get(k) || '').length, mtimeMs: Date.now() }; },
  promises: {},
  __files: files,
};
module.exports = fs;
