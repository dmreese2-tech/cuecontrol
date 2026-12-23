'use strict';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } }, del: (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } } };

let token = store.get('cc_token');
let S = null;
let ws = null;
let alertTimer = null;
let attempts = 0;
let base = location.origin;
let bases = [location.origin];
try { bases = JSON.parse(store.get('cc_bases') || '[]'); } catch { bases = []; }
if (!bases.includes(location.origin)) bases.unshift(location.origin);

const params = new URLSearchParams(location.search);
$('code').value = params.get('code') || '';
$('name').value = store.get('cc_name') || '';

const wsUrl = (b) => `${b.replace(/^http/, 'ws')}/ws?token=${token}`;
const otherBases = () => bases.filter((b) => b !== base);

function showJoin(msg) {
  $('join').classList.remove('hidden'); $('show').classList.add('hidden');
  $('err').textContent = msg || '';
}

async function joinOn(b) {
  const name = $('name').value.trim() || 'Crew device';
  const res = await fetch(`${b}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, code: $('code').value.trim() }) });
  return { res, data: await res.json().catch(() => ({})), name };
}

$('joinBtn').onclick = async () => {
  let { res, data, name } = await joinOn(base).catch(() => ({ res: { ok: false }, data: {} }));
  // Joined a standby node? The primary issues the tokens: follow its address.
  if (!res.ok && data.code === 'NOT_PRIMARY' && data.primary) { base = data.primary; ({ res, data } = await joinOn(base)); }
  if (!res.ok) return showJoin(data.error || 'Could not join');
  token = data.token; store.set('cc_token', token); store.set('cc_name', name);
  history.replaceState(null, '', location.pathname); // drop the code from the URL
  start();
};

// Calls go to whichever node is currently primary. A 409 means "not me": go find the primary.
async function call(method, url) {
  try {
    const res = await fetch(base + url, { method, headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json().catch(() => ({}));
    if (res.status === 409 && data.code === 'NOT_PRIMARY') findPrimary();
    return data;
  } catch { findPrimary(); return {}; }
}

function remember(node) {
  const list = [...new Set([location.origin, node.selfUrl, node.peerUrl].filter(Boolean))];
  if (JSON.stringify(list) !== JSON.stringify(bases)) { bases = list; store.set('cc_bases', JSON.stringify(bases)); }
}

function switchTo(b) {
  if (b === base) return;
  base = b; attempts = 0;
  if (ws) { ws.onclose = null; ws.close(); }
  connect();
}

// Ask every other node who is primary and move to it.
async function findPrimary() {
  for (const b of otherBases()) {
    try {
      const r = await fetch(`${b}/api/node`).then((x) => x.json());
      if (r.role === 'primary') return switchTo(b);
    } catch { /* that node is down */ }
  }
}
// A phone left on the standby keeps looking for the primary (covers a failover while connected).
setInterval(() => { if (S && S.node && S.node.role === 'standby' && otherBases().length) findPrimary(); }, 1500);

let hadState = false; // once we've been live, a dropped link means failover, never "join again"
function connect() {
  const sock = new WebSocket(wsUrl(base));
  ws = sock;
  let gotState = false;
  sock.onopen = () => $('conn').classList.add('on');
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') { gotState = true; hadState = true; attempts = 0; S = m.state; statusAt = Date.now(); remember(S.node); render(); }
    if (m.type === 'status' && S) { S.status = m.status; statusAt = Date.now(); renderStatus(); }
    if (m.type === 'fired') flash(m);
    if (m.type === 'message') notice(m);
  };
  sock.onclose = () => {
    $('conn').classList.remove('on');
    if (ws !== sock) return;
    attempts++;
    if (!hadState && attempts > bases.length * 2) { store.del('cc_token'); token = null; return showJoin('Join again: the booth was restarted or removed this device.'); }
    // Lost the node: try the other one (that is the failover reconnect).
    if (hadState) base = bases[attempts % bases.length]; // keep alternating until one answers
    else { const next = otherBases()[0]; if (next && attempts % 2 === 0) base = next; }
    setTimeout(connect, 600);
  };
}

function popup(label, name, notes, ms = 6000) {
  $('aLabel').textContent = label; $('aName').textContent = name || ''; $('aNotes').textContent = notes || '';
  $('alert').style.display = 'flex';
  if (navigator.vibrate) navigator.vibrate(200);
  clearTimeout(alertTimer); alertTimer = setTimeout(() => ($('alert').style.display = 'none'), ms);
}
function flash(m) {
  const mine = S && S.role === 'operator';
  if (!(m.cue.manual || mine)) return; // manual cues are the point; operators also see their own device cues
  popup(m.cue.label, m.cue.name, m.cue.notes);
}
const notice = (m) => popup('MESSAGE', m.text, `from ${m.from}${m.dept ? ` to ${m.dept}` : ''}`, 10000);
$('alert').onclick = () => { $('alert').style.display = 'none'; };

const cueHtml = (c) => c ? `<div class="big"><span class="dtag">${esc(c.label)}</span> ${esc(c.name)}</div>${c.notes ? `<div class="notes">${esc(c.notes)}</div>` : ''}` : '<span class="dim">—</span>';

function pendingHtml() {
  const list = S.manualPending || [];
  return list.map((c) => `<div class="card" style="border-color:var(--us-accent)"><h3>Do now: ${esc(c.label)}</h3><div class="big">${esc(c.name)}</div>${c.notes ? `<div class="notes">${esc(c.notes)}</div>` : ''}<button class="donebtn" data-id="${esc(c.id)}" style="margin-top:10px;width:100%;padding:14px;font-size:20px;font-family:var(--us-font-display);letter-spacing:.1em;border:0;border-radius:8px;background:var(--us-accent);color:var(--us-on-accent)">DONE</button></div>`).join('');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('.donebtn'); if (!b) return;
  b.disabled = true; b.textContent = 'Sending...';
  call('POST', `/api/done/${encodeURIComponent(b.dataset.id)}`).then((d) => { if (d && d.error) { b.disabled = false; b.textContent = 'DONE (try again)'; } });
});

function renderNode() {
  const n = S.node, bar = $('nodebar');
  const down = n.clustered && n.link === 'down';
  bar.classList.remove('hidden', 'primary', 'standby', 'down');
  bar.classList.add(down ? 'down' : n.inControl ? 'primary' : 'standby');
  const sub = down ? (n.inControl ? 'Standby node not responding: backup protection is off' : 'Lost contact with the primary, looking for it')
    : !n.inControl ? 'Looking for the primary node. Calling is disabled here.' : '';
  bar.innerHTML = `${n.inControl ? '▲ PRIMARY · IN CONTROL' : '▽ STANDBY · NOT CALLING'} · ${esc(n.name)}${sub ? `<span class="sub">${esc(sub)}</span>` : ''}`;
}

let statusAt = 0;
function renderStatus() {
  const el = $('statusBox');
  if (el && S) el.innerHTML = window.statusHtml(S.status, statusAt);
}
setInterval(renderStatus, 2000); // so a silent server shows as stale

function render() {
  if (!S) return;
  $('title').textContent = S.show.name;
  $('role').textContent = S.role === 'operator' ? `${S.role}: ${(S.show.departments.find((d) => d.id === S.dept) || {}).name || ''}` : S.role;
  $('join').classList.add('hidden'); $('show').classList.remove('hidden');
  renderNode();
  let html = pendingHtml();

  if (S.role === 'operator') {
    const yours = S.standbyId; // standby cue belongs to this department
    html += `<div class="card ${yours ? 'yours' : ''}"><h3>${yours ? 'Your cue is standing by' : 'Your next cue'}</h3>${cueHtml(yours ? S.standby : S.nextMine)}</div>`;
    html += `<div class="card"><h3>Calling now</h3><div class="dim">Standby ${esc(S.standbyLabel || 'end of show')} · Last GO ${esc(S.currentLabel || '—')}</div></div>`;
    html += `<div class="card"><h3>Your cues</h3><table>${S.show.cues.map((c) =>
      `<tr class="${c.id === S.currentId ? 'cur' : ''} ${c.id === S.standbyId ? 'stb' : ''}"><td><span class="dtag">${esc(c.label)}</span></td><td>${esc(c.name)}</td><td class="dim">${esc(c.notes)}</td></tr>`).join('') || '<tr><td class="dim">No cues in your department</td></tr>'}</table></div>`;
  } else {
    html += `<div class="card standby"><h3>Standby</h3>${S.standby ? cueHtml(S.standby) : '<span class="dim">End of show</span>'}${S.upcoming && S.upcoming.length ? `<div class="dim" style="margin-top:6px">Then: ${S.upcoming.map((c) => esc(c.label)).join(' · ')}</div>` : ''}</div>`;
    html += `<div class="card"><h3>Current</h3>${cueHtml(S.current)}</div>`;
    if (S.role === 'caller') {
      const blocked = !!S.companionBlocked;
      const can = S.standby && S.node.inControl && !blocked;
      if (blocked) html += `<div class="card" style="border-color:var(--us-accent)"><h3>Booth calls this cue</h3><div class="dim">The next cue fires Companion buttons. The booth will call it.</div></div>`;
      html += `<div class="pair"><button id="back" ${S.node.inControl ? '' : 'disabled'}>BACK</button><button class="go" id="go" ${can ? '' : 'disabled'}>GO</button></div>`;
    }
  }
  html += '<div id="statusBox"></div>';
  $('show').innerHTML = html;
  renderStatus();
  if ($('go')) { $('go').onclick = () => call('POST', '/api/go'); $('back').onclick = () => call('POST', '/api/back'); }
}

async function start() {
  if (!token) return showJoin();
  const me = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
  if (me && me.status === 401) { store.del('cc_token'); token = null; return showJoin(); }
  connect();
}
start();
