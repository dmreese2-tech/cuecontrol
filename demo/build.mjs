// Builds the GitHub Pages site in ../docs: the landing page, the live demo and the download.
//   cd demo && npm install && npm run build
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const out = path.join(root, 'docs');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const shim = (f) => path.join(here, 'shims', f);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'downloads'), { recursive: true });

// 1. The real server, bundled for the browser.
await build({
  entryPoints: [path.join(here, 'server-entry.js')],
  bundle: true, platform: 'browser', format: 'iife', target: 'es2020', minify: true,
  outfile: path.join(out, 'demo-server.js'),
  inject: [shim('timers.js')],
  alias: {
    express: shim('express.js'), 'node:http': shim('http.js'), ws: shim('ws.js'), 'node:fs': shim('fs.js'), fs: shim('fs.js'),
    'node:crypto': shim('crypto.js'), 'node:os': shim('os.js'), 'node:dgram': shim('dgram.js'), pdfkit: shim('pdfkit.js'),
    'node:path': 'path-browserify', 'node:events': 'events',
  },
  external: ['pdf-parse/lib/pdf-parse.js'],
  define: { __dirname: '"/app/src"', 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});

// 2. The CueControl pages, with the bridge to the in-page server loaded first.
fs.cpSync(path.join(root, 'public'), path.join(out, 'app'), { recursive: true });
fs.copyFileSync(path.join(here, 'client', 'demo-client.js'), path.join(out, 'app', 'demo-client.js'));
for (const f of fs.readdirSync(path.join(out, 'app')).filter((n) => n.endsWith('.html'))) {
  const p = path.join(out, 'app', f);
  const html = fs.readFileSync(p, 'utf8');
  if (!/<head>/i.test(html)) throw new Error(`${f} has no <head>`);
  fs.writeFileSync(p, html.replace(/<head>/i, '<head>\n<script src="demo-client.js"></script>'));
}

// 3. The download: the same package a booth installs, with its parts included so it runs offline.
const name = `CueControl-${pkg.version}`;
const zip = `${name}.zip`;
const stage = fs.mkdtempSync(path.join(root, '.pkg-'));
try {
  const dir = path.join(stage, name);
  fs.mkdirSync(dir);
  for (const f of ['package.json', 'package-lock.json', 'README.md', 'INSTALL.txt', 'CueControl.vbs', 'CueControl-Tray.ps1', 'Start-CueControl.bat', 'Start-CueControl.command', 'start.sh']) fs.copyFileSync(path.join(root, f), path.join(dir, f));
  for (const d of ['src', 'public']) fs.cpSync(path.join(root, d), path.join(dir, d), { recursive: true });
  fs.mkdirSync(path.join(dir, 'shows'));
  fs.copyFileSync(path.join(root, 'shows', 'README.txt'), path.join(dir, 'shows', 'README.txt'));
  execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'inherit' });
  for (const f of ['start.sh', 'Start-CueControl.command']) fs.chmodSync(path.join(dir, f), 0o755);
  execFileSync('zip', ['-qr9X', path.join(out, 'downloads', zip), name], { cwd: stage });
} finally { fs.rmSync(stage, { recursive: true, force: true }); }
const bytes = fs.readFileSync(path.join(out, 'downloads', zip));
const sha = crypto.createHash('sha256').update(bytes).digest('hex');
fs.writeFileSync(path.join(out, 'downloads', 'SHA256SUMS.txt'), `${sha}  ${zip}\n`);
const size = `${(bytes.length / 1048576).toFixed(1)} MB`;

// 4. The landing page and the demo page.
for (const f of ['index.html', 'demo.html', 'demo.js', 'site.css']) {
  const txt = fs.readFileSync(path.join(here, 'shell', f), 'utf8').replaceAll('{{VERSION}}', pkg.version).replaceAll('{{ZIP}}', zip).replaceAll('{{SIZE}}', size);
  fs.writeFileSync(path.join(out, f), txt);
}
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log(`Built docs/ for CueControl ${pkg.version}: ${zip} ${size}, sha256 ${sha}`);
