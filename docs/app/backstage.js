'use strict';
// Backstage display: a read-only wall screen for crew and actors. Joins like a phone (viewer role),
// follows the primary node across a failover, and never sends a command.
const $ = (id) => document.getElementById(id);
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } }, del: (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } } };
const q = new URLSearchParams(location.search);
const th = q.get('theme'); if (['dark', 'night', 'light'].includes(th)) document.documentElement.setAttribute('data-theme', th); // not remembered: this page defaults to night

let token = store.get('cc_bs_token'), S = null, ws = null, attempts = 0, hadState = false;
let base = location.origin, bases = [location.origin];
try { bases = JSON.parse(store.get('cc_bs_bases') || '[]'); } catch { bases = []; }
if (!bases.includes(location.origin)) bases.unshift(location.origin);
let doNow = null, msgTimer = null;

// fit the 1920x1080 layout to whatever screen this is
const fit = () => { const k = Math.min(innerWidth / 1920, innerHeight / 1080); $('wall').style.transform = `scale(${k})`; };
addEventListener('resize', fit); fit();
setInterval(() => { $('clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }, 1000);
$('clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const setText = (id, v) => { $(id).textContent = v == null ? '' : v; };
const sceneName = (sc) => (sc ? `${sc.number ? `Scene ${sc.number}: ` : ''}${sc.title}`.trim() : '');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function runList() {
  // run steps from the current cue on, skipping children of group cues
  const cues = S.show.cues, curI = cues.findIndex((c) => c.id === S.currentId);
  let stbI = cues.findIndex((c) => c.id === S.standbyId);
  if (stbI < 0) stbI = cues.length; // no standby cue: the show is finished
  const from = curI >= 0 ? curI : Math.min(stbI, cues.length);
  const out = [];
  for (let i = from; i < cues.length && out.length < 6; i++) {
    const c = cues[i]; if (c.parent) continue;
    out.push({ c, state: i === curI ? 'run' : i === stbI ? 'stb' : '' });
  }
  return { out, cues, stbI };
}

function render() {
  if (!S) return;
  $('join').style.display = 'none';
  setText('show', S.show.name);
  const sc = S.scene || {};
  setText('where', sc.current ? `${sc.current.act ? `Act ${sc.current.act} · ` : ''}${sc.current.number ? `Scene ${sc.current.number}` : ''}`.trim() : '');
  const n = S.node || {};
  setText('nodev', `${n.inControl ? 'Primary' : 'Standby'} · ${n.name || ''}`);
  $('conn').style.display = n.clustered && n.link === 'down' && !n.inControl ? 'block' : 'none';

  const hasScenes = (S.show.scenes || []).length > 0;
  if (hasScenes) {
    setText('nowk', 'Now');
    setText('now', sc.current ? sc.current.title : 'Waiting for places');
    setText('nows', sc.current && sc.current.notes ? sc.current.notes : '');
    $('nextp').style.display = '';
    setText('next', sc.next ? sceneName(sc.next) : 'End of show');
    setText('nexts', sc.next && sc.cuesToNext != null ? `Scene change in ${plural(sc.cuesToNext, 'cue')}.${sc.next.notes ? ` ${sc.next.notes}` : ''}` : '');
  } else {
    setText('nowk', 'Last cue');
    setText('now', S.current ? `${S.current.label} ${S.current.name}` : 'Show not started');
    setText('nows', '');
    $('nextp').style.display = 'none';
  }

  const { out, cues, stbI } = runList();
  $('up').innerHTML = out.map(({ c, state }) => `<li class="${state}"><span class="n"></span><span class="nm"></span><span class="st">${state === 'run' ? 'RUNNING' : state === 'stb' ? 'STANDBY' : ''}</span></li>`).join('');
  [...$('up').children].forEach((li, i) => { li.children[0].textContent = out[i].c.label; li.children[1].textContent = out[i].c.name; });

  // one lane per department: its next cue and how far away it is
  const depts = S.show.departments;
  $('lanes').innerHTML = depts.map(() => '<section class="lane"><div class="h"><span class="d"></span><span class="w"></span></div><div class="n"></div><div class="nm"></div></section>').join('');
  [...$('lanes').children].forEach((el, i) => {
    const d = depts[i];
    let steps = 0, hit = null;
    for (let k = stbI; k < cues.length; k++) { if (cues[k].parent) continue; if (cues[k].dept === d.id) { hit = cues[k]; break; } steps++; }
    el.querySelector('.d').textContent = d.name;
    if (!hit) { el.querySelector('.n').textContent = '—'; el.querySelector('.w').textContent = 'DONE'; return; }
    const hot = steps === 0;
    el.classList.toggle('hot', hot);
    el.querySelector('.w').textContent = hot ? 'STANDBY' : plural(steps, 'cue') + ' away';
    el.querySelector('.n').textContent = hit.label; el.querySelector('.nm').textContent = hit.name;
  });
}

function showMsg(m) {
  setText('msgt', m.text); $('msg').style.display = 'flex';
  clearTimeout(msgTimer); msgTimer = setTimeout(() => { $('msg').style.display = 'none'; }, 90000);
}
function renderTodo() {
  const list = S.manualPending || [];
  const box = $('todo');
  box.classList.toggle('idle', !list.length);
  if (!list.length) { setText('todok', 'Stage crew'); setText('todov', 'No manual cue right now'); setText('todos', ''); $('doneBtn').style.display = 'none'; return; }
  const c = list[0];
  setText('todok', `Stage crew: do now${list.length > 1 ? ` (${list.length})` : ''}`);
  setText('todov', c.name || c.label);
  setText('todos', `${c.label}${c.notes ? ` · ${c.notes}` : ''}`);
  const b = $('doneBtn'); b.style.display = ''; b.dataset.id = c.id; b.disabled = false; b.textContent = 'DONE';
}
$('doneBtn').onclick = async () => {
  const b = $('doneBtn'); b.disabled = true; b.textContent = 'Sending...';
  try { const r = await fetch(`${base}/api/done/${encodeURIComponent(b.dataset.id)}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }); if (!r.ok) throw new Error('refused'); }
  catch { b.disabled = false; b.textContent = 'DONE (try again)'; }
};


// ---- join, connect, follow the primary
const showJoin = (msg) => { $('join').style.display = 'flex'; setText('err', msg || ''); };
const wsUrl = (b) => `${b.replace(/^http/, 'ws')}/ws?token=${token}`;
const otherBases = () => bases.filter((b) => b !== base);
async function joinOn(b) {
  const res = await fetch(`${b}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: $('name').value.trim() || 'Backstage display', code: $('code').value.trim() }) });
  return { res, data: await res.json().catch(() => ({})) };
}
async function doJoin() {
  let { res, data } = await joinOn(base).catch(() => ({ res: { ok: false }, data: {} }));
  if (!res.ok && data.code === 'NOT_PRIMARY' && data.primary) { base = data.primary; ({ res, data } = await joinOn(base)); }
  if (!res.ok) return showJoin(data.error || 'Could not join');
  token = data.token; store.set('cc_bs_token', token);
  history.replaceState(null, '', location.pathname + (th ? `?theme=${th}` : ''));
  connect();
}
$('joinBtn').onclick = doJoin;
function remember(node) {
  const list = [...new Set([location.origin, node.selfUrl, node.peerUrl].filter(Boolean))];
  if (JSON.stringify(list) !== JSON.stringify(bases)) { bases = list; store.set('cc_bs_bases', JSON.stringify(bases)); }
}
async function findPrimary() {
  for (const b of otherBases()) {
    try { const r = await fetch(`${b}/api/node`).then((x) => x.json()); if (r.role === 'primary') { base = b; attempts = 0; if (ws) { ws.onclose = null; ws.close(); } return connect(); } } catch { /* down */ }
  }
}
setInterval(() => { if (S && S.node && !S.node.inControl && otherBases().length) findPrimary(); }, 1500);

function connect() {
  const sock = new WebSocket(wsUrl(base)); ws = sock;
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') { hadState = true; attempts = 0; S = m.state; remember(S.node); render(); renderTodo(); }
    if (m.type === 'message') showMsg(m);
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    attempts++;
    $('conn').style.display = 'block';
    if (!hadState && attempts > bases.length * 2) { store.del('cc_bs_token'); token = null; return showJoin('Join again: the booth was restarted or removed this device.'); }
    if (hadState) base = bases[attempts % bases.length]; else { const nx = otherBases()[0]; if (nx && attempts % 2 === 0) base = nx; }
    setTimeout(connect, 600);
  };
  sock.onopen = () => { if (S) render(); };
}
(async function start() {
  const code = q.get('code');
  if (!token && code) { $('code').value = code; return doJoin(); }
  if (!token) return showJoin();
  const me = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
  if (me && me.status === 401) { store.del('cc_bs_token'); token = null; return code ? (($('code').value = code), doJoin()) : showJoin(); }
  connect();
})();
