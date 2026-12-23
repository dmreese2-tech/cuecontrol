'use strict';
let S = null; // latest state snapshot from the server

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg, ok = false) {
  const t = $('toast');
  t.textContent = msg; t.className = `toast${ok ? ' ok' : ''}`; t.style.display = 'block';
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.style.display = 'none'), 3500);
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { toast(data.code === 'NOT_PRIMARY' ? 'This node is STANDBY. Control is on the other node (or use FORCE).' : data.error || `Error ${res.status}`); throw new Error(data.error); }
  return data;
}

// ---- websocket
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') { S = m.state; statusAt = Date.now(); render(); }
    if (m.type === 'status' && S) { S.status = m.status; statusAt = Date.now(); renderStatus(); }
    if (m.type === 'companion-result' && m.dry) toast(`DRY RUN ${m.label || ''}: ${m.method} ${m.url}`, true);
    else if (m.type === 'companion-result' && !m.ok) toast(`Companion ${m.label || ''}: ${m.error}`);
    if (m.type === 'output-result' && m.dry) toast(`DRY RUN ${m.target === 'prompter' ? 'Prompter' : 'Cue Flash'} ${m.label || ''}: ${m.method} ${m.url}`, true);
    else if (m.type === 'output-result' && !m.ok) toast(`${m.target === 'prompter' ? 'Prompter' : m.target === 'cueflash' ? 'Cue Flash' : 'Screen'} ${m.label || ''}: ${m.error}`);
    if (m.type === 'log-reset') { LOG = m.entries; renderLog(); }
    if (m.type === 'devices') renderDevices(m.devices);
    if (m.type === 'log') { LOG.push(m.entry); renderLog(); }
  };
  // Not the booth computer? Send phones to the crew page.
  ws.onclose = () => { if (!S) location.href = '/crew.html'; else setTimeout(connect, 1000); };
}

// ---- helpers
const dept = (id) => S.show.departments.find((d) => d.id === id);
const cueHtml = (c, big) => {
  if (!c) return '<span class="cuename">—</span>';
  return `<div class="${big ? 'cuebig' : ''}"><span class="dtag">${esc(c.label)}</span> ${esc(c.name) || '<span class="cuename">(unnamed)</span>'}</div>` +
    `<div class="cuename">${esc((dept(c.dept) || {}).name)}${c.fadeSec ? ` · fade ${esc(c.fadeSec)}s` : ''}</div>` +
    (c.notes ? `<div class="notes">${esc(c.notes)}</div>` : '');
};
// ---- Prompter and Cue Flash status pills (shown only when switched on)
function renderOutPills() {
  const o = S.show.outputs || {}, st = S.outputStatus || {};
  [['ppStatus', 'prompter', 'Prompter'], ['cfStatus', 'cueflash', 'Cue Flash']].forEach(([id, k, name]) => {
    const el = $(id), on = o[k] && o[k].enabled, s = st[k] || {};
    el.style.display = on ? '' : 'none';
    if (!on) return;
    el.textContent = `${name}${o[k].dryRun ? ' dry run' : s.state === 'error' ? ' error' : s.state === 'ok' ? ' ok' : ' on'}`;
    el.className = `pill ${o[k].dryRun ? '' : s.state || ''}`;
    el.title = s.state === 'error' ? (s.lastError || '') : '';
  });
}

// ---- render
function render() {
  if (!S) return;
  const { show, position } = S;
  $('showname').textContent = show.name;
  const co = $('coStatus');
  if (!show.companion.enabled) { co.textContent = 'Companion off'; co.className = 'pill'; }
  else {
    const cs = S.companionStatus, miss = cs.missing || [];
    if (cs.state === 'ok' && miss.length) { co.textContent = `Companion ok · ${miss.length} variable${miss.length > 1 ? 's' : ''} to create`; co.className = 'pill warn'; co.title = `Create these custom variables in Companion: ${miss.join(', ')}`; }
    else { co.textContent = `Companion ${cs.state === 'error' ? 'error' : cs.state === 'ok' ? 'ok' : 'on'}`; co.className = `pill ${cs.state}`; co.title = cs.state === 'error' ? (cs.lastError || '') : ''; }
  }
  renderOutPills();

  const locked = show.mode === 'show';
  $('modeBtn').textContent = locked ? 'SHOW MODE (locked)' : 'EDIT MODE';
  $('modeBtn').style.background = locked ? 'var(--bad)' : '';
  $('addcue').disabled = locked || !S.node.inControl;
  $('modeBtn').disabled = !S.node.inControl;
  $('prev').innerHTML = cueHtml(S.previous);
  $('cur').innerHTML = cueHtml(S.current, true);
  $('stby').innerHTML = S.standby ? cueHtml(S.standby, true) : '<div class="cuename">End of show</div>';
  $('upc').innerHTML = S.upcoming.length ? 'Then: ' + S.upcoming.map((c) => esc(c.label)).join(' · ') : '';
  $('btnCount').textContent = (S.show.companion.buttons || []).length;
  $('crewWait').textContent = (S.manualPending || []).length ? 'Waiting on the crew to mark done: ' + S.manualPending.map((c) => `${c.label} ${c.name}`).join(', ') : '';
  $('go').disabled = !S.standby || !S.node.inControl;

  $('runlist').innerHTML = '<tr><th>Cue</th><th>Name</th><th>Dept</th><th>Notes</th></tr>' + show.cues.map((c, i) =>
    `<tr class="clickable ${i === position.standby ? 'isstandby' : ''} ${i === position.current ? 'iscurrent' : ''}" data-id="${esc(c.id)}">` +
    `<td><span class="dtag">${esc(c.label)}</span></td><td>${esc(c.name)}</td><td>${esc((dept(c.dept) || {}).name)}</td><td>${esc(c.notes)}</td></tr>`).join('');

  // keep standby in view in the scrolling cue list (only when it changed, so scrolling by hand is left alone)
  const sb = show.cues[position.standby];
  if (sb && sb.id !== lastStandbyShown) {
    lastStandbyShown = sb.id;
    const row = $('runlist').querySelector('tr.isstandby');
    if (row) row.scrollIntoView({ block: 'center' });
  }
  renderNode();
  renderEditor();
  renderSetup();
  renderScript();
  renderStatus();
  renderStatusForm(); renderNeoForm(); renderTransportButtons(); renderMsgForm();
}

// ---- Cues tab: options for the selected cue on the left, the whole cue list (drag to reorder) on the right
let selCue = null, flashId = null, dragId = null, lastStandbyShown = null;
const typing = (root) => { const a = document.activeElement; return !!(a && root.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)); };
function renderEditor() {
  const { show } = S;
  if (!show.cues.some((c) => c.id === selCue)) selCue = show.cues.length ? show.cues[0].id : null;
  const lock = show.mode === 'show' || !S.node.inControl;
  const dept = (id) => show.departments.find((d) => d.id === id) || {};
  // the list is plain text, so it can always be redrawn
  const list = $('editlist');
  const keepTop = $('editListCard').scrollTop;
  list.innerHTML = '<tr><th></th><th>Cue</th><th>Name</th><th>Dept</th><th>Notes</th><th>Fade</th><th>Companion</th><th></th></tr>' +
    show.cues.map((c) => `<tr class="cuerow ${c.id === selCue ? 'sel' : ''} ${c.parent ? 'child' : ''}" data-id="${esc(c.id)}" ${lock ? '' : 'draggable="true"'}>` +
      `<td class="handle" title="Drag to reorder">⠿</td>` +
      `<td><span class="dtag">${esc(c.label)}</span></td>` +
      `<td>${esc(c.name)}${c.manual ? ' <span class="hint">· manual</span>' : ''}${c.actStart ? ` <span class="hint">· ${esc(c.actStart)}</span>` : ''}</td>` +
      `<td>${esc(dept(c.dept).name || '')}</td>` +
      `<td class="hint">${esc(c.notes || '')}</td>` +
      `<td class="hint">${c.fadeSec ? esc(c.fadeSec) + ' s' : ''}</td>` +
      `<td class="hint">${(c.actions || []).length ? `▸ ${c.actions.length}` : ''}</td>` +
      `<td style="white-space:nowrap"><button class="btn up" ${lock ? 'disabled' : ''} aria-label="Move up">↑</button><button class="btn dn" ${lock ? 'disabled' : ''} aria-label="Move down">↓</button></td></tr>`).join('');
  $('editListCard').scrollTop = keepTop;
  if (flashId) {
    const row = [...list.querySelectorAll('tr[data-id]')].find((r) => r.dataset.id === flashId);
    if (row) { row.classList.add('flash'); row.scrollIntoView({ block: 'nearest' }); }
    flashId = null;
  }
  $('cueDel').disabled = lock || !selCue;
  if (!typing($('cueForm'))) renderCueForm(lock);
}
// Prompter and Cue Flash fields of the selected cue. Shown only when that screen is switched on in Setup.
function outputFields(c) {
  const o = S.show.outputs || {};
  let h = '';
  if (o.prompter && o.prompter.enabled) {
    h += `<label>Prompter command on GO</label><input data-f="prompter" list="ppCmds" value="${esc(c.prompter || '')}" placeholder="${o.prompter.onGo ? `(every GO sends: ${esc(o.prompter.onGo)})` : 'none, or e.g. next, section 3, play'}">` +
      '<datalist id="ppCmds"><option value="next"><option value="prev"><option value="play"><option value="pause"><option value="toggle"><option value="top"><option value="section 1"><option value="speed 4"><option value="forward 3"></datalist>';
  }
  if (o.cueflash && o.cueflash.enabled) {
    const f = c.cueflash || {}, a = f.action || '';
    const opt = (v, t) => `<option value="${v}" ${a === v ? 'selected' : ''}>${t}</option>`;
    h += '<label>Cue Flash on GO</label><div class="row" style="margin-top:0">' +
      `<select data-cf="action" style="flex:1">${opt('', o.cueflash.everyGo ? 'Every-GO message (Setup)' : 'Nothing')}${opt('flash', 'Show a message')}${opt('timer', 'Start a countdown')}${opt('clear', 'Clear the display')}${o.cueflash.everyGo ? opt('skip', 'Nothing for this cue') : ''}</select></div>` +
      '<div id="cfCueMore"></div>';
  }
  return h;
}
function cueFlashMore(a, f) {
  if (a !== 'flash' && a !== 'timer') return '';
  const m = f.mode || '';
  const mopt = (v, t) => `<option value="${v}" ${m === v ? 'selected' : ''}>${t}</option>`;
  return `<input data-cf="message" maxlength="${a === 'timer' ? 40 : 80}" value="${esc(f.message || '')}" placeholder="${a === 'timer' ? 'Label, like TIME LEFT' : 'Message, like Places for Act 2'}">` +
    '<div class="row">' +
    (a === 'timer' ? `<label class="hint">Seconds</label><input data-cf="seconds" type="number" min="1" max="5999" value="${esc(f.seconds || '')}" style="width:90px">` : `<label class="hint">Clear after</label><input data-cf="clearAfter" type="number" min="0" max="3600" value="${esc(f.clearAfter || '')}" placeholder="Setup" style="width:80px"><span class="hint">s</span>`) +
    `<select data-cf="mode" style="flex:1">${mopt('', 'Look from Setup')}${mopt('dark', 'Dark')}${mopt('light', 'Light')}${mopt('urgent', 'Urgent (red)')}</select>` +
    `<label><input data-cf="flash" type="checkbox" ${f.flash ? 'checked' : ''}> Flash</label></div>` +
    (a === 'flash' ? '<div class="hint">Saved when you leave the message box.</div>' : '');
}
// A new Flash or Countdown choice needs its text before it can be saved.
function renderCueFormAction(a) {
  const box = $('cfCueMore'); if (!box) return;
  box.innerHTML = cueFlashMore(a, {});
  const m = box.querySelector('[data-cf=message]'); if (m && a === 'flash') m.focus();
  if (a === 'timer') { const sec = box.querySelector('[data-cf=seconds]'); if (sec) sec.focus(); }
}

function renderCueForm(lockArg) {
  const { show } = S;
  const lock = lockArg === undefined ? (show.mode === 'show' || !S.node.inControl) : lockArg;
  const c = show.cues.find((x) => x.id === selCue);
  if (!c) { $('cueForm').innerHTML = '<div class="hint">No cues yet. Press + Add cue.</div>'; return; }
  const opts = (sel) => show.departments.map((d) => `<option value="${esc(d.id)}" ${d.id === sel ? 'selected' : ''}>${esc(d.name)}</option>`).join('');
  const groups = '<option value="">None</option>' + show.cues.filter((g) => !g.parent && g.id !== c.id).map((g) => `<option value="${esc(g.id)}" ${g.id === c.parent ? 'selected' : ''}>${esc(g.label)}</option>`).join('');
  $('cueForm').dataset.id = c.id;
  $('cueForm').innerHTML = `<h3>${esc(c.label)} · selected cue</h3>` +
    `<label>Name</label><input data-f="name" value="${esc(c.name)}">` +
    `<label>Department</label><select data-f="dept">${opts(c.dept)}</select>` +
    `<label>Notes (shown to the caller and crew)</label><textarea data-f="notes" rows="3">${esc(c.notes || '')}</textarea>` +
    `<div class="two"><div><label>Fade (seconds)</label><input data-f="fadeSec" type="number" min="0" step="0.5" value="${esc(c.fadeSec)}"></div>` +
    `<div><label>Auto-follow after (seconds)</label><input data-f="followSec" type="number" min="0" step="0.5" value="${c.followSec ?? ''}" placeholder="off"></div></div>` +
    `<div class="chk"><input data-f="manual" id="cfManual" type="checkbox" ${c.manual ? 'checked' : ''}><label for="cfManual">Manual: crew must mark it done</label></div>` +
    `<label>In group</label><select data-f="parent">${groups}</select>` +
    `<div class="two"><div><label>Act starts here</label><input data-f="actStart" value="${esc(c.actStart || '')}" placeholder="Act 1"></div>` +
    `<div class="chk" style="align-self:end"><input data-f="actEnd" id="cfActEnd" type="checkbox" ${c.actEnd ? 'checked' : ''}><label for="cfActEnd">Act ends here</label></div></div>` +
    `<label>Companion buttons pressed on GO</label><button class="btn coedit" style="width:100%">${(c.actions || []).length ? `▸ ${c.actions.length} button${c.actions.length > 1 ? 's' : ''} (edit)` : '+ Add buttons'}</button>` +
    outputFields(c);
  const more = $('cfCueMore');
  if (more) more.innerHTML = cueFlashMore((c.cueflash || {}).action || '', c.cueflash || {});
  $('cueForm').querySelectorAll('input,select,textarea,button').forEach((el) => { if (lock) el.disabled = true; });
}
$('cueForm').addEventListener('change', async (e) => {
  const id = $('cueForm').dataset.id;
  if (e.target.dataset.cf && id) { // Cue Flash fields are saved together
    const q = (k) => $('cueForm').querySelector(`[data-cf=${k}]`);
    const action = q('action').value;
    const body = action ? { action, message: q('message') ? q('message').value : '', mode: q('mode') ? q('mode').value : '', flash: q('flash') ? q('flash').checked : false, clearAfter: q('clearAfter') ? q('clearAfter').value : 0, seconds: q('seconds') ? q('seconds').value : 0 } : null;
    if (body && (action === 'flash' || action === 'timer') && e.target === q('action')) { renderCueFormAction(action); return; }
    if (body && ((action === 'flash' && !body.message.trim()) || (action === 'timer' && !Number(body.seconds)))) return; // wait for the text or the seconds
    try { await api('PATCH', `/api/cues/${id}`, { cueflash: body }); } catch (err) { toast(err.message); }
    renderEditor();
    return;
  }
  const f = e.target.dataset.f;
  if (!f || !id) return;
  try {
    let v = e.target.value;
    if (f === 'fadeSec') v = Number(v) || 0;
    if (f === 'followSec') v = v === '' ? null : Number(v);
    if (f === 'manual' || f === 'actEnd') v = e.target.checked;
    if (f === 'parent') v = v || null;
    await api('PATCH', `/api/cues/${id}`, { [f]: v });
  } catch (err) { toast(err.message); }
  if (e.target.tagName !== 'TEXTAREA') e.target.blur();
  renderEditor();
});
$('cueForm').addEventListener('click', (e) => { if (e.target.classList.contains('coedit')) openCo($('cueForm').dataset.id); });
$('cueDel').onclick = () => {
  const c = S.show.cues.find((x) => x.id === selCue); if (!c) return;
  ask(`Delete ${c.label} ${c.name}?`, 'The cue is removed from the show.', 'Delete', async () => {
    const i = S.show.cues.findIndex((x) => x.id === selCue);
    const next = S.show.cues[i + 1] || S.show.cues[i - 1];
    try { await api('DELETE', `/api/cues/${selCue}`); selCue = next ? next.id : null; renderEditor(); } catch { /* shown by api() */ }
  });
};
$('addcue').onclick = async () => {
  try { const r = await api('POST', '/api/cues', { fields: { name: 'New cue' } }); const n = r && r.cue; if (n) { selCue = n.id; flashId = n.id; } renderEditor(); setTimeout(() => { const el = $('cueForm').querySelector('[data-f=name]'); if (el) { el.focus(); el.select(); } }, 50); } catch { /* shown by api() */ }
};

const cueIndex = (id) => S.show.cues.findIndex((c) => c.id === id);
function moveCueTo(id, index) {
  if (index < 0 || index > S.show.cues.length - 1 || index === cueIndex(id)) return;
  flashId = id; selCue = id;
  api('POST', `/api/cues/${id}/move`, { index }).catch(() => { flashId = null; });
}
$('editlist').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  const idx = cueIndex(tr.dataset.id);
  if (e.target.classList.contains('up')) { e.target.blur(); moveCueTo(tr.dataset.id, idx - 1); return; }
  if (e.target.classList.contains('dn')) { e.target.blur(); moveCueTo(tr.dataset.id, idx + 1); return; }
  if (selCue !== tr.dataset.id) { selCue = tr.dataset.id; if (document.activeElement) document.activeElement.blur(); renderEditor(); }
});
// drag and drop: grab a row, drop it above or below another
const clearDrop = () => $('editlist').querySelectorAll('.dropbefore,.dropafter,.dragging').forEach((r) => r.classList.remove('dropbefore', 'dropafter', 'dragging'));
$('editlist').addEventListener('dragstart', (e) => {
  const tr = e.target.closest && e.target.closest('tr[data-id]'); if (!tr) return;
  dragId = tr.dataset.id; selCue = dragId;
  e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', dragId); } catch { /* some browsers */ }
  setTimeout(() => tr.classList.add('dragging'), 0);
});
$('editlist').addEventListener('dragover', (e) => {
  if (!dragId) return;
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  const r = tr.getBoundingClientRect(); const after = e.clientY > r.top + r.height / 2;
  $('editlist').querySelectorAll('.dropbefore,.dropafter').forEach((x) => x.classList.remove('dropbefore', 'dropafter'));
  if (tr.dataset.id !== dragId) tr.classList.add(after ? 'dropafter' : 'dropbefore');
  // scroll the frame when the pointer nears its top or bottom edge
  const box = $('editListCard').getBoundingClientRect();
  if (e.clientY < box.top + 50) $('editListCard').scrollTop -= 14; else if (e.clientY > box.bottom - 50) $('editListCard').scrollTop += 14;
});
$('editlist').addEventListener('drop', (e) => {
  if (!dragId) return;
  e.preventDefault();
  const tr = e.target.closest('tr[data-id]'); const id = dragId;
  const after = tr && tr.classList.contains('dropafter');
  clearDrop(); dragId = null;
  if (!tr || tr.dataset.id === id) return;
  const from = cueIndex(id); let to = cueIndex(tr.dataset.id) + (after ? 1 : 0);
  if (from < to) to -= 1; // the dragged cue leaves its old place first
  moveCueTo(id, to);
});
$('editlist').addEventListener('dragend', () => { clearDrop(); dragId = null; });

let setupBuilt = false;
// Select a value, adding it as a choice first if it was typed elsewhere (like "section 2").
function setSel(sel, v) {
  if (![...sel.options].some((o) => o.value === v)) { const op = document.createElement('option'); op.value = v; op.textContent = v; sel.appendChild(op); }
  sel.value = v;
}
function renderSetup() {
  const focused = document.activeElement && $('setup').contains(document.activeElement);
  $('showpick').innerHTML = S.shows.map((n) => `<option>${esc(n)}</option>`).join('');
  if (focused && setupBuilt) return;
  const c = S.show.companion;
  $('coDry').checked = !!c.dryRun; $('coPush').checked = !!c.pushVariables; $('coOn').checked = c.enabled; $('coHost').value = c.host; $('coPort').value = c.port; $('coMode').value = c.apiMode || 'location';
  const o = S.show.outputs || {}, pp = o.prompter || {}, cf = o.cueflash || {};
  $('ppOn').checked = !!pp.enabled; $('ppDry').checked = !!pp.dryRun; $('ppHost').value = pp.host || ''; $('ppPort').value = pp.port || ''; $('ppRoom').value = pp.room || '';
  setSel($('ppOnGo'), pp.onGo || ''); setSel($('ppOnBack'), pp.onBack || ''); setSel($('ppOnReset'), pp.onReset || ''); $('ppScriptCues').checked = !!pp.scriptCues;
  $('cfOn').checked = !!cf.enabled; $('cfDry').checked = !!cf.dryRun; $('cfHost').value = cf.host || ''; $('cfPort').value = cf.port || ''; $('cfToken').value = cf.token || '';
  $('cfEvery').checked = !!cf.everyGo; $('cfTpl').value = cf.template || ''; $('cfMode').value = cf.mode || 'dark'; $('cfBlink').checked = !!cf.flash; $('cfClear').value = cf.clearAfter || ''; $('cfReset').checked = cf.onReset === 'clear';
  $('cfEveryDept').innerHTML = '<option value="">for all departments</option>' + S.show.departments.map((d) => `<option value="${esc(d.id)}">for ${esc(d.name)} only</option>`).join('');
  $('cfEveryDept').value = cf.everyGoDept || '';
  $('deptlist').innerHTML = '<tr><th>Id</th><th>Name</th><th>Prefix</th><th></th></tr>' + S.show.departments.map((d) =>
    `<tr><td><input value="${esc(d.id)}"></td><td><input value="${esc(d.name)}"></td><td><input value="${esc(d.prefix)}" style="width:70px"></td><td><button class="btn rmdept">✕</button></td></tr>`).join('');
  setupBuilt = true;
}

// ---- script beside the cue list (S1 to S3)
let scr = { rev: -1, lines: [], loading: false };
let scriptOn = false; try { scriptOn = localStorage.getItem('cc_script') === '1'; } catch { /* ignore */ }
let scrSig = '', scrTarget = '', anchorTouched = false, scrPdf = null;
const isHeadLine = (t) => /^\s*(act|scene|prologue|epilogue|interlude|intermission)\b/i.test(t);
const scrWords = (t) => t.split(/(\s+)/);

async function loadScript() {
  if (scr.loading) return;
  scr.loading = true;
  try { const r = await api('GET', '/api/script'); scr = { rev: r.rev, lines: r.lines || [], loading: false }; scrSig = ''; renderScript(); }
  catch { scr.loading = false; }
}

function renderScript() {
  if (!S) return;
  const info = S.show.script || { rev: 0, count: 0 };
  $('scriptToggle').textContent = scriptOn ? 'Hide script' : 'Show script beside cues';
  $('scriptHint').textContent = info.count ? `${info.count} script lines` : 'No script yet. Add one in Setup.';
  $('scriptInfo').textContent = info.count ? `Current script: ${info.count} lines.` : '';
  $('runSplit').classList.toggle('split', scriptOn);
  $('scriptPane').style.display = scriptOn ? 'flex' : 'none';
  if (!scriptOn) return;
  if (info.rev !== scr.rev) { loadScript(); return; }
  const editable = S.show.mode !== 'show' && S.node.inControl;
  const stbId = S.standby && S.standby.id, curId = S.current && S.current.id;
  const cues = S.show.cues;
  const sig = [scr.rev, stbId, curId, editable, cues.map((c) => `${c.id}:${c.anchor ? `${c.anchor.line}.${c.anchor.word}` : ''}:${c.label}`).join('|')].join('#');
  // the cue picker
  const pick = $('anchorCue');
  if (document.activeElement !== pick) {
    const want = anchorTouched && pick.value && cues.some((c) => c.id === pick.value) ? pick.value : (stbId || (cues[0] && cues[0].id) || '');
    pick.innerHTML = cues.filter((c) => !c.parent).map((c) => `<option value="${esc(c.id)}" ${c.id === want ? 'selected' : ''}>${esc(c.label)} ${esc(c.name)}${c.anchor ? ' ✓' : ''}</option>`).join('');
  }
  $('anchorBar').style.display = $('anchorHelp').style.display = editable ? '' : 'none';
  if (sig === scrSig) return;
  scrSig = sig;
  const by = new Map();
  for (const c of cues) if (c.anchor) { if (!by.has(c.anchor.line)) by.set(c.anchor.line, []); by.get(c.anchor.line).push(c); }
  const body = $('scriptBody');
  const keep = body.scrollTop;
  body.innerHTML = scr.lines.map((t, i) => {
    const here = by.get(i) || [];
    const cls = here.some((c) => c.id === stbId) ? 'stby' : here.some((c) => c.id === curId) ? 'cur' : '';
    const mk = (c) => `<span class="mk ${c.id === stbId ? 'stby' : c.id === curId ? 'cur' : ''}" data-cue="${esc(c.id)}" title="${esc(c.name)}">${esc(c.label)}${c.id === stbId ? ' STANDBY' : c.id === curId ? ' NOW' : ''}</span>`;
    let n = -1;
    const html = scrWords(t).map((tok) => {
      if (/^\s*$/.test(tok)) return esc(tok);
      n++;
      const at = here.filter((c) => c.anchor.word === n).map(mk).join('');
      return `${at}<span class="w" data-w="${n}">${esc(tok)}</span>`;
    }).join('');
    const lead = here.filter((c) => c.anchor.word == null).map(mk).join('');
    return `<div class="sl ${isHeadLine(t) ? 'head' : ''} ${cls}" data-i="${i}"><span class="ln" title="${editable ? 'Anchor the cue to this line' : ''}">${i + 1}</span><span class="tx">${lead}${t.trim() ? html : '&nbsp;'}</span></div>`;
  }).join('');
  body.scrollTop = keep;
  // follow the calling: bring the standby (else current, else next anchored) cue's line into view when it changes
  const target = (cues.find((c) => c.id === stbId && c.anchor) || cues.find((c) => c.id === curId && c.anchor)
    || cues.slice(Math.max(0, cues.findIndex((c) => c.id === stbId))).find((c) => c.anchor) || {}).anchor;
  const tk = target ? `${target.line}:${stbId}:${curId}` : '';
  if (target && tk !== scrTarget) {
    const el = body.querySelector(`.sl[data-i="${target.line}"]`);
    if (el) body.scrollTop = Math.max(0, el.offsetTop - body.offsetTop - body.clientHeight / 3);
  }
  scrTarget = tk;
}

$('scriptToggle').onclick = () => { scriptOn = !scriptOn; try { localStorage.setItem('cc_script', scriptOn ? '1' : '0'); } catch { /* ignore */ } scrSig = ''; renderScript(); };
$('anchorCue').onchange = () => { anchorTouched = true; };
$('anchorClear').onclick = () => { const id = $('anchorCue').value; if (id) api('PATCH', `/api/cues/${id}`, { anchor: null }).catch((e) => toast(e.message)); };
$('scriptBody').addEventListener('click', async (e) => {
  const mk = e.target.closest('.mk');
  if (mk) { api('POST', `/api/standby/${mk.dataset.cue}`).catch((er) => toast(er.message)); return; }
  if (!(S.show.mode !== 'show' && S.node.inControl)) return;
  const row = e.target.closest('.sl'); if (!row) return;
  const id = $('anchorCue').value; if (!id) return;
  let anchor = null;
  if (e.target.classList.contains('ln')) anchor = { line: Number(row.dataset.i), word: null };
  else if (e.target.classList.contains('w')) anchor = { line: Number(row.dataset.i), word: Number(e.target.dataset.w) };
  if (!anchor) return;
  try {
    await api('PATCH', `/api/cues/${id}`, { anchor });
    // move on to the next cue so a whole script can be anchored in one pass
    const list = S.show.cues.filter((c) => !c.parent); const i = list.findIndex((c) => c.id === id);
    if (list[i + 1]) { anchorTouched = true; $('anchorCue').value = list[i + 1].id; }
  } catch (er) { toast(er.message); }
});
$('scrFile').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  scrPdf = null;
  if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
    const buf = new Uint8Array(await f.arrayBuffer()); let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    scrPdf = btoa(bin); $('scrText').value = ''; $('scrMsg').textContent = `${f.name} ready to import.`;
  } else $('scrText').value = await f.text();
};
$('scrGo').onclick = async () => {
  try {
    const r = await api('PUT', '/api/script', scrPdf ? { pdfBase64: scrPdf } : { text: $('scrText').value });
    $('scrMsg').textContent = `Imported ${r.lines} lines.` + (r.kept + r.moved + r.cleared ? ` Cue anchors: ${r.kept} kept, ${r.moved} moved, ${r.cleared} cleared.` : '');
    $('scrText').value = ''; scrPdf = null; $('scrFile').value = '';
  } catch (er) { $('scrMsg').textContent = er.message; }
};
$('scrClear').onclick = () => ask('Remove the script?', 'The script text is removed and every cue loses its anchor.', 'Remove', async () => {
  try { await api('DELETE', '/api/script'); $('scrMsg').textContent = 'Script removed.'; } catch (er) { $('scrMsg').textContent = er.message; }
});

// ---- optional update check (O5)
async function loadUpdate() {
  try {
    const u = await api('GET', '/api/update');
    $('updOn').checked = !!u.enabled; $('updUrl').value = u.url || ''; $('updVer').textContent = `This is version ${u.version}.`;
  } catch { /* the card simply stays empty */ }
}
const updText = (r) => !r.ok ? r.error : r.available ? `Version ${r.latest} is available (you have ${r.current}).${r.notes ? ' ' + r.notes : ''}` : `You have the latest version (${r.current}).`;
$('updSave').onclick = async () => {
  try { const u = await api('PUT', '/api/update', { enabled: $('updOn').checked, url: $('updUrl').value }); $('updOn').checked = u.enabled; $('updMsg').textContent = 'Saved.'; } catch (e) { $('updMsg').textContent = e.message; }
};
$('updCheck').onclick = async () => {
  $('updMsg').textContent = 'Checking...';
  try { const r = await api('POST', '/api/update/check', { url: $('updUrl').value }); $('updMsg').textContent = updText(r); if (r.ok && r.available && r.url) { const a = document.createElement('a'); a.href = r.url; a.textContent = ' Open download page'; a.target = '_blank'; a.rel = 'noopener'; $('updMsg').appendChild(a); } }
  catch (e) { $('updMsg').textContent = e.message; }
};
loadUpdate();

// ---- status read back from Companion (Lighting, Sound, Video)
let statusAt = 0, stSig = '';
function renderStatus() {
  const el = $('statusBox');
  if (el && S) el.innerHTML = window.statusHtml(S.status, statusAt);
  renderNeoLive();
}
function renderNeoLive() {
  const el = $('nxLive'); const n = S && S.status && S.status.neo;
  if (!el) return;
  if (!n) { el.textContent = ''; return; }
  el.innerHTML = n.error ? `<span style="color:var(--us-danger-text)">${esc(n.error)}</span>`
    : n.current ? `Listening on UDP ${n.port}. Last from Neo ${Math.max(0, Math.round((Date.now() - n.current.at) / 1000))} s ago: <b>${esc(n.current.cue)}</b> ${esc(n.current.name)}${n.current.list ? ` (${esc(n.current.list)})` : ''}`
      : `Listening on UDP ${n.port}. Nothing received yet. Fire a cue on the Neo.`;
}
let nxSig = '';
function renderNeoForm() {
  const cfg = S && S.show && S.show.status && S.show.status.lighting && S.show.status.lighting.neo;
  if (!cfg || $('nxCard').contains(document.activeElement)) return;
  const sig = JSON.stringify(cfg);
  if (sig === nxSig) return;
  nxSig = sig;
  $('nxOn').checked = !!cfg.enabled; $('nxPort').value = cfg.port || 8002; $('nxList').value = cfg.list || '';
}
$('nxSave').onclick = async () => {
  try { await api('PUT', '/api/status', { lighting: { neo: { enabled: $('nxOn').checked, port: $('nxPort').value, list: $('nxList').value } } }); nxSig = ''; $('nxMsg').textContent = 'Saved.'; } catch (e) { $('nxMsg').textContent = e.message; }
};
setInterval(renderStatus, 2000); // so a silent server shows as stale

const chanRow = (c = {}) => `<tr class="stc"><td><input data-f="label" placeholder="Ch 1" value="${esc(c.label || '')}" style="width:70px"></td><td><input data-f="name" placeholder="Name or $(x32:ch01_name)" value="${esc(c.name || '')}"></td><td><input data-f="fader" placeholder="Fader $(x32:ch01_fader)" value="${esc(c.fader || '')}"></td><td><input data-f="mute" placeholder="Mute $(x32:ch01_mute)" value="${esc(c.mute || '')}"></td><td><button class="btn stdel">✕</button></td></tr>`;
function renderStatusForm() {
  const cfg = S && S.show && S.show.status;
  if (!cfg || $('stCard').contains(document.activeElement)) return;
  const sig = JSON.stringify(cfg);
  if (sig === stSig) return;
  stSig = sig;
  $('stOn').checked = !!cfg.enabled; $('stPoll').value = cfg.pollMs;
  $('stLxCue').value = cfg.lighting.cue; $('stLxName').value = cfg.lighting.name;
  $('stSxEffect').value = cfg.sound.effect; $('stSxNext').value = cfg.sound.next || ''; $('stSxNextNum').value = cfg.sound.nextNum || ''; $('stInvert').checked = !!cfg.sound.invertMute;
  $('stChans').innerHTML = cfg.sound.channels.map(chanRow).join('');
  $('stVxActive').value = cfg.video.active; $('stVxPrev').value = cfg.video.preview;
}
const statusForm = () => ({
  enabled: $('stOn').checked, pollMs: Number($('stPoll').value) || 1000,
  lighting: { cue: $('stLxCue').value, name: $('stLxName').value },
  sound: { effect: $('stSxEffect').value, next: $('stSxNext').value, nextNum: $('stSxNextNum').value, invertMute: $('stInvert').checked, channels: [...$('stChans').querySelectorAll('tr.stc')].map((tr) => ({ label: tr.querySelector('[data-f=label]').value, name: tr.querySelector('[data-f=name]').value, fader: tr.querySelector('[data-f=fader]').value, mute: tr.querySelector('[data-f=mute]').value })) },
  video: { active: $('stVxActive').value, preview: $('stVxPrev').value },
});
$('stAddChan').onclick = () => { $('stChans').insertAdjacentHTML('beforeend', chanRow()); };
$('stChans').addEventListener('click', (e) => { if (e.target.classList.contains('stdel')) e.target.closest('tr').remove(); });
$('stSave').onclick = async () => {
  try { await api('PUT', '/api/status', statusForm()); stSig = ''; $('stMsg').textContent = 'Saved.'; } catch (e) { $('stMsg').textContent = e.message; }
};
$('stTest').onclick = async () => {
  $('stMsg').textContent = 'Reading…'; $('stOut').innerHTML = '';
  try {
    await api('PUT', '/api/status', statusForm()); stSig = '';
    const r = await api('POST', '/api/status/test');
    $('stMsg').textContent = r.results.length ? `${r.results.filter((x) => x.ok).length} of ${r.results.length} read.` : 'Nothing to read yet. Fill in at least one variable.';
    $('stOut').innerHTML = r.results.map((x) => `<tr><td><code>${esc(x.ref)}</code></td><td>${x.ok ? esc(x.text === '' ? '(empty)' : x.text) : `<span style="color:var(--us-danger-text)">${esc(x.error)}</span>`}</td></tr>`).join('');
  } catch (e) { $('stMsg').textContent = e.message; }
};

// ---- Companion calls CueControl: GO, BACK and RESET addresses
let inboundInfo = { origins: [], key: '' };
function renderInbound(j) {
  // One set per network address this PC has: use the one on the same network as Companion (or localhost when Companion runs on this PC).
  const origins = [...new Set(j.urls.map((u) => new URL(u).origin))];
  inboundInfo = { origins, key: j.inboundKey }; renderMsgForm(true);
  const html = origins.map((origin) => `<div class="hint" style="margin-top:6px">${esc(origin.replace(/^https?:\/\//, ''))}${origins.length > 1 ? '' : ' (this PC)'}</div>` +
    [['GO', 'go'], ['BACK', 'back'], ['RESET', 'reset']].map(([label, p]) => {
      const u = `${origin}/api/${p}?key=${j.inboundKey}`;
      return `<div class="row"><span class="hint" style="width:50px">${label}</span><input readonly value="${esc(u)}" style="flex:1;font-family:var(--us-font-mono);font-size:12px"><button class="btn incopy">Copy</button></div>`;
    }).join('')).join('');
  $('inUrls').innerHTML = html;
}
async function loadInboundLog() {
  try {
    const { calls } = await api('GET', '/api/inbound/log');
    const why = (c) => (c.status === 200 ? 'worked' : c.status === 401 ? (c.keyGiven ? 'refused: the key is wrong (copy the URL again from here)' : 'refused: no key in the URL') : c.status === 409 ? 'refused: this node is standby' : c.status === 403 ? 'refused: not allowed' : `error ${c.status}`);
    $('inLog').innerHTML = calls.length ? calls.map((c) => `<div>${new Date(c.t).toLocaleTimeString()} ${esc(c.method)} ${esc(c.path)} from ${esc(c.from)}: <b>${esc(why(c))}</b></div>`).join('')
      : 'Nothing has reached CueControl from Companion yet. If you press the button and nothing appears here, the call is not arriving: check the address, the port and the Windows firewall.';
  } catch (e) { $('inLog').textContent = e.message; }
}
$('inLogRefresh').onclick = loadInboundLog;
$('inUrls').addEventListener('click', async (e) => {
  if (!e.target.classList.contains('incopy')) return;
  const input = e.target.parentElement.querySelector('input');
  input.select();
  try { await navigator.clipboard.writeText(input.value); toast('Copied', true); } catch { document.execCommand && document.execCommand('copy'); toast('Selected. Press Ctrl+C to copy.', true); }
});

// ---- Companion buttons for one cue
let coCue = null;
function renderTransportButtons() {
  const co = S && S.show && S.show.companion; if (!co || !$('coBackEdit')) return;
  const txt = (a) => ((a || []).length ? `▸ ${a.length} button${a.length > 1 ? 's' : ''}` : '+ add');
  $('coBackEdit').textContent = txt(co.onBack); $('coResetEdit').textContent = txt(co.onReset);
}
$('coBackEdit').onclick = () => openCo('back');
$('coResetEdit').onclick = () => openCo('reset');
const coPick = () => { const b = (S.show.companion.buttons || []); return b.length ? `<select class="copick" aria-label="Pick a known button"><option value="">Pick…</option>${b.map((x, i) => `<option value="${i}">${esc(x.name || 'Button')} (${x.page}/${x.row}/${x.column})</option>`).join('')}</select>` : ''; };
const coRow = (a = {}) => `<tr><td><input data-k="label" placeholder="Label (optional)" value="${esc(a.label || '')}" style="width:170px"></td>` +
  ['page', 'row', 'column'].map((k) => `<td><input data-k="${k}" type="number" min="${k === 'page' ? 1 : 0}" value="${a[k] ?? (k === 'page' ? 1 : 0)}" style="width:64px" aria-label="${k}"></td>`).join('') +
  `<td><input data-k="delayMs" type="number" min="0" step="100" value="${a.delayMs || 0}" style="width:84px" aria-label="delay ms"></td>` +
  `<td>${coPick()}<button class="btn cotest">Test</button></td><td><button class="btn corm" aria-label="Remove button">✕</button></td></tr>`;
const TRANSPORT = { back: ['onBack', 'Back'], reset: ['onReset', 'Reset'] };
function openCo(id) {
  const t = TRANSPORT[id];
  const c = t ? { label: t[1], name: 'button', actions: S.show.companion[t[0]] || [] } : S.show.cues.find((x) => x.id === id);
  if (!c) return;
  coCue = id; $('coErr').textContent = '';
  $('coTitle').textContent = t ? `Companion buttons pressed on ${t[1]}` : `Companion buttons: ${c.label} ${c.name}`;
  $('coRows').innerHTML = '<tr><th>Label</th><th>Page</th><th>Row</th><th>Col</th><th>Delay ms</th><th></th><th></th></tr>' + (c.actions || []).map(coRow).join('');
  $('coPanel').style.display = 'flex';
}
const closeCo = () => { $('coPanel').style.display = 'none'; coCue = null; };
const readCo = () => [...$('coRows').querySelectorAll('tr')].slice(1).map((tr) => Object.fromEntries([...tr.querySelectorAll('input')].map((i) => [i.dataset.k, i.dataset.k === 'label' ? i.value : (i.value === '' ? '' : Number(i.value))])));
$('coAdd').onclick = () => { $('coRows').insertAdjacentHTML('beforeend', coRow()); };
$('coCancel').onclick = closeCo;
$('coRows').addEventListener('change', (e) => {
  if (!e.target.classList.contains('copick') || e.target.value === '') return;
  const b = (S.show.companion.buttons || [])[Number(e.target.value)]; const tr = e.target.closest('tr'); if (!b || !tr) return;
  const set = (k, v) => { tr.querySelector(`[data-k=${k}]`).value = v; };
  set('page', b.page); set('row', b.row); set('column', b.column);
  if (!tr.querySelector('[data-k=label]').value) set('label', b.name);
  e.target.value = '';
});
$('coRows').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr'); if (!tr) return;
  if (e.target.classList.contains('corm')) tr.remove();
  if (e.target.classList.contains('cotest')) {
    const a = Object.fromEntries([...tr.querySelectorAll('input')].map((i) => [i.dataset.k, i.dataset.k === 'label' ? i.value : Number(i.value)]));
    try {
      const r = await api('POST', '/api/companion/press', a);
      $('coErr').style.color = r.ok ? 'var(--us-success-text)' : 'var(--us-danger-text)';
      $('coErr').textContent = r.ok ? (r.dry ? `Dry run: would press ${r.url}` : 'Pressed') : `Failed: ${r.error}`;
    } catch (err) { $('coErr').style.color = 'var(--us-danger-text)'; $('coErr').textContent = err.message; }
  }
});
$('coSaveCue').onclick = async () => {
  try {
    const t = TRANSPORT[coCue];
    if (t) await api('PUT', '/api/companion/transport', { [t[0]]: readCo() });
    else await api('PATCH', `/api/cues/${coCue}`, { actions: readCo() });
    closeCo();
  }
  catch (err) { $('coErr').style.color = 'var(--us-danger-text)'; $('coErr').textContent = err.message; }
};
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('coPanel').style.display === 'flex') closeCo(); });

// ---- events
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === b.dataset.view));
}));

$('themeBtn').onclick = () => toast(`Theme: ${window.ccTheme.next()}`, true);
$('go').onclick = () => api('POST', '/api/go');
$('back').onclick = () => api('POST', '/api/back');
$('reset').onclick = () => { if (confirm('Reset the show to the top?')) api('POST', '/api/reset'); };
$('runlist').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (tr) api('POST', `/api/standby/${tr.dataset.id}`); // sets standby only; never fires
});

document.addEventListener('keydown', (e) => {
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
  if (!$('run').classList.contains('on')) return;
  if (e.code === 'Space') { e.preventDefault(); $('go').click(); }
  else if (e.code === 'Backspace') { e.preventDefault(); $('back').click(); }
  else if (e.code === 'KeyR' && e.shiftKey) $('reset').click();
});

const coBody = () => ({ dryRun: $('coDry').checked, pushVariables: $('coPush').checked, enabled: $('coOn').checked, host: $('coHost').value, port: $('coPort').value, apiMode: $('coMode').value });
$('coSave').onclick = () => api('PUT', '/api/companion', coBody()).then(() => toast('Companion settings saved', true));
$('coTest').onclick = async () => {
  await api('PUT', '/api/companion', coBody());
  const r = await api('POST', '/api/companion/test');
  $('coMsg').textContent = r.ok ? 'Reachable' : `Not reachable: ${r.error}`;
  const out = [];
  if (r.ok && r.connections) out.push(`Companion's connections: ${r.connections.length ? r.connections.map((c) => `${esc(c.label)}${c.enabled ? '' : ' (disabled)'}${c.health ? ` [${esc(c.health)}]` : ''}`).join(', ') : 'none'}. Use these labels in Status from Companion.`);
  if (r.ok && r.missing && r.missing.length) out.push(`<span style="color:var(--us-accent-text)">Create ${r.missing.length} custom variable${r.missing.length > 1 ? 's' : ''} in Companion (Variables, Custom variables), exactly: <code>${r.missing.map(esc).join('</code>, <code>')}</code>. Companion cannot create them for CueControl. Until then those values are not pushed.</span>`);
  else if (r.ok && r.missing) out.push('All pushed custom variables exist.');
  $('coTestOut').innerHTML = out.join('<br>');
};

// ---- Prompter and Cue Flash settings
const ppBody = () => ({ enabled: $('ppOn').checked, dryRun: $('ppDry').checked, host: $('ppHost').value, port: $('ppPort').value, room: $('ppRoom').value, onGo: $('ppOnGo').value, onBack: $('ppOnBack').value, onReset: $('ppOnReset').value, scriptCues: $('ppScriptCues').checked });
const cfBody = () => ({ enabled: $('cfOn').checked, dryRun: $('cfDry').checked, host: $('cfHost').value, port: $('cfPort').value, token: $('cfToken').value, everyGo: $('cfEvery').checked, everyGoDept: $('cfEveryDept').value, template: $('cfTpl').value, mode: $('cfMode').value, flash: $('cfBlink').checked, clearAfter: $('cfClear').value, onReset: $('cfReset').checked ? 'clear' : '' });
const outMsg = (id, text, bad) => { $(id).textContent = text; $(id).style.color = bad ? 'var(--us-danger-text)' : ''; };
$('ppSave').onclick = () => api('PUT', '/api/outputs/prompter', ppBody()).then(() => { outMsg('ppMsg', ''); toast('Prompter settings saved', true); }).catch(() => {});
$('cfSave').onclick = () => api('PUT', '/api/outputs/cueflash', cfBody()).then(() => { outMsg('cfMsg', ''); toast('Cue Flash settings saved', true); }).catch(() => {});
$('ppTest').onclick = async () => {
  try {
    await api('PUT', '/api/outputs/prompter', ppBody());
    const r = await api('POST', '/api/outputs/prompter/test');
    if (!r.ok) return outMsg('ppMsg', r.error, true);
    outMsg('ppMsg', r.online ? `Prompter server reached. The iPad is online${r.sections ? `, section ${r.section} of ${r.sections}` : ''}${r.playing ? ', playing' : ''}.` : 'Prompter server reached, but no iPad is showing that room code right now.', !r.online);
  } catch { /* shown by api() */ }
};
$('cfTest').onclick = async () => {
  try {
    await api('PUT', '/api/outputs/cueflash', cfBody());
    const r = await api('POST', '/api/outputs/cueflash/test');
    if (!r.ok) return outMsg('cfMsg', r.error, true);
    outMsg('cfMsg', `Cue Flash ${r.version} reached. ${r.displays ? `${r.displays} display${r.displays > 1 ? 's' : ''} open.` : 'No display is open yet.'}`, !r.displays);
  } catch { /* shown by api() */ }
};
$('ppSend').onclick = async () => {
  try { const r = await api('POST', '/api/outputs/prompter/send', { command: $('ppCmd').value }); if (r) outMsg('ppMsg', r.ok ? `Sent ${r.sent || ''}${r.dry ? ' (dry run)' : ''}` : `Not sent: ${r.error}`, !r.ok); } catch { /* shown */ }
};
$('ppScript').onclick = async () => {
  try { await api('PUT', '/api/outputs/prompter', ppBody()); const r = await api('POST', '/api/outputs/prompter/script'); outMsg('ppMsg', `Script sent to the Prompter (${r.words} words).`); } catch { /* shown */ }
};
$('cfSend').onclick = async () => {
  try { const r = await api('POST', '/api/outputs/cueflash/send', { action: 'flash', message: $('cfSendText').value, mode: $('cfMode').value, flash: $('cfBlink').checked, clearAfter: $('cfClear').value }); if (r) outMsg('cfMsg', r.ok ? `Sent${r.dry ? ' (dry run)' : ''}` : `Not sent: ${r.error}`, !r.ok); } catch { /* shown */ }
};
$('cfSendClear').onclick = async () => {
  try { const r = await api('POST', '/api/outputs/cueflash/send', { action: 'clear' }); if (r) outMsg('cfMsg', r.ok ? 'Display cleared' : `Not cleared: ${r.error}`, !r.ok); } catch { /* shown */ }
};
$('outDryShow').onclick = async () => {
  const r = await api('GET', '/api/outputs/dryrun');
  $('outDryOut').textContent = r.calls.length ? r.calls.slice(-20).map((c) => `${new Date(c.t).toLocaleTimeString()} ${c.target === 'prompter' ? 'Prompter' : 'Cue Flash'} ${c.method} ${c.url}${c.body ? ` ${c.body}` : ''}`).join('\n') : 'No dry-run calls yet.';
};

$('impFile').onchange = async (e) => { if (e.target.files[0]) $('impText').value = await e.target.files[0].text(); };
$('impGo').onclick = async () => {
  const mapping = {};
  if ($('mapName').value) mapping.name = $('mapName').value;
  if ($('mapDept').value) mapping.dept = $('mapDept').value;
  const r = await api('POST', '/api/import', { text: $('impText').value, mapping, replace: $('impReplace').checked });
  toast(`Imported ${r.imported} cues`, true);
};

$('scFile').onchange = async (e) => { if (e.target.files[0]) $('scText').value = await e.target.files[0].text(); };
$('scGo').onclick = async () => {
  const r = await api('POST', '/api/import/scenes', { text: $('scText').value });
  const miss = r.missingStartCues && r.missingStartCues.length ? ` (start cues not found: ${r.missingStartCues.join(', ')})` : '';
  $('scMsg').textContent = `Imported ${r.scenes} scenes${miss}`;
  toast(`Imported ${r.scenes} scenes`, true);
};

$('mkshow').onclick = () => $('newshow').value && api('POST', '/api/shows', { name: $('newshow').value });
$('loadshow').onclick = () => api('POST', '/api/shows/load', { name: $('showpick').value });

$('addDept').onclick = () => {
  const tr = document.createElement('tr');
  tr.innerHTML = '<td><input></td><td><input></td><td><input style="width:70px"></td><td><button class="btn rmdept">✕</button></td>';
  $('deptlist').appendChild(tr);
};
$('deptlist').addEventListener('click', (e) => { if (e.target.classList.contains('rmdept')) e.target.closest('tr').remove(); });
$('saveDepts').onclick = () => {
  const depts = [...$('deptlist').querySelectorAll('tr')].slice(1).map((tr) => {
    const [id, name, prefix] = [...tr.querySelectorAll('input')].map((i) => i.value.trim());
    return { id, name, prefix };
  }).filter((d) => d.id);
  api('PUT', '/api/departments', depts).then(() => { setupBuilt = false; toast('Departments saved', true); });
};

// ---- crew join, devices, log, mode
$('modeBtn').onclick = () => api('POST', '/api/mode', { mode: S.show.mode === 'show' ? 'edit' : 'show' });

async function loadJoin() {
  const j = await api('GET', '/api/join-info');
  $('qr').innerHTML = j.qrSvg; $('qr').querySelector('svg').style.cssText = 'width:100%;height:100%';
  $('joinCode').textContent = j.code;
  $('joinUrls').textContent = j.urls.join('  ');
  $('inKey').textContent = j.inboundKey;
  renderInbound(j);
}
function renderDevices(list) {
  const depts = S ? S.show.departments : [];
  $('devlist').innerHTML = '<tr><th>Name</th><th>Role</th><th title="Required for operators. Other roles keep it for reference.">Dept</th><th title="A caller without this cannot call cues that fire Companion buttons">Companion cues</th><th></th></tr>' + (list.length ? list.map((d) =>
    `<tr data-id="${esc(d.id)}"><td>${esc(d.name)}</td>` +
    `<td><select data-f="role">${['viewer', 'operator', 'caller'].map((r) => `<option ${r === d.role ? 'selected' : ''}>${r}</option>`).join('')}</select></td>` +
    `<td><select data-f="dept"><option value="">—</option>${depts.map((x) => `<option value="${esc(x.id)}" ${x.id === d.dept ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></td>` +
    `<td>${d.role === 'caller' ? `<label><input type="checkbox" data-f="companion" ${d.companion === false ? '' : 'checked'}> ${d.companion === false ? 'Booth only' : 'Allowed'}</label>` : '<span class="hint">n/a</span>'}</td>` +
    `<td><button class="btn kick">Remove</button></td></tr>`).join('') : '<tr><td class="hint" colspan="5">No devices yet. Scan the QR code with a phone.</td></tr>');
}
$('devlist').addEventListener('change', (e) => {
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  const role = tr.querySelector('[data-f=role]').value;
  const dept = tr.querySelector('[data-f=dept]').value || null;
  const cb = tr.querySelector('[data-f=companion]');
  api('PATCH', `/api/devices/${tr.dataset.id}`, { role, dept, ...(cb ? { companion: cb.checked } : {}) }).catch((e) => { toast(e.message); api('GET', '/api/devices').then((r) => renderDevices(r.devices)); });
});
$('devlist').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (tr && e.target.classList.contains('kick')) api('DELETE', `/api/devices/${tr.dataset.id}`);
});

let LOG = [];
const fmtTime = (t) => new Date(t).toLocaleTimeString();
function renderLog() {
  $('loglist').innerHTML = '<tr><th>Time</th><th>Action</th><th>Cue / detail</th><th>By</th></tr>' + LOG.slice(-300).reverse().map((e) =>
    `<tr style="${e.type === 'failover' ? 'color:var(--warn);font-weight:700' : ''}"><td>${fmtTime(e.t)}</td><td>${esc(e.type.toUpperCase())}</td><td>${e.cue ? `<span class="dtag">${esc(e.cue.label)}</span> ${esc(e.cue.name)}` : esc(e.detail || '')}</td><td>${esc(e.by)}</td></tr>`).join('');
}
function bootAdmin() {
  loadJoin().catch(() => {});
  api('GET', '/api/devices').then((r) => renderDevices(r.devices)).catch(() => {});
  api('GET', '/api/log').then((r) => { LOG = r.entries; renderLog(); }).catch(() => {});
}
const waitState = setInterval(() => { if (S) { clearInterval(waitState); bootAdmin(); } }, 200);

// ---- failover: role banner, forced failover, hand-off (F7 to F13)
const dur = (ms) => { const t = Math.round(ms / 1000); return `${Math.floor(t / 3600)}:${String(Math.floor(t % 3600 / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };

function renderNode() {
  const n = S.node;
  const bar = $('nodebar'), warn = $('linkwarn');
  const down = n.clustered && n.link === 'down';
  // Words always carry the state; colour only reinforces it.
  bar.className = n.inControl ? (down ? 'down' : 'primary') : (down ? 'down' : 'standby');
  $('nodeText').textContent = n.inControl ? `▲ PRIMARY · IN CONTROL · ${n.name}` : `▽ STANDBY · NOT CALLING · ${n.name}`;
  $('nodeSub').textContent = !n.clustered ? 'single node, no standby configured' : n.inControl ? `epoch ${n.epoch}` : n.noPrimaryYet ? 'waiting to hear from the primary' : `mirroring the primary · epoch ${n.epoch}`;
  $('autoWrap').style.display = n.clustered ? 'flex' : 'none';
  $('autoFo').checked = n.auto;
  const fo = $('foBtn');
  fo.style.display = n.clustered ? '' : 'none';
  fo.textContent = n.inControl ? 'HAND OFF TO OTHER NODE (Shift+F)' : 'FORCE: TAKE CONTROL (Shift+F)';
  fo.style.background = n.inControl ? '' : 'var(--warn)'; fo.style.color = n.inControl ? '' : 'var(--us-on-accent)';
  if (down) {
    warn.style.display = 'block';
    warn.textContent = n.inControl ? '⚠ STANDBY NODE NOT RESPONDING: failover protection is OFF. Check the other machine and the network.'
      : n.noPrimaryYet ? '⚠ NO PRIMARY FOUND: this node has not heard from the other machine. If it is dead, use FORCE: TAKE CONTROL.'
      : (n.auto ? '⚠ LINK TO PRIMARY LOST: this node will take over automatically. You can FORCE it now.' : '⚠ LINK TO PRIMARY LOST and auto failover is OFF: use FORCE: TAKE CONTROL.');
  } else warn.style.display = 'none';
  document.title = `${n.inControl ? '▲' : '▽'} ${n.name} · CueControl`;
  ['go', 'back', 'reset'].forEach((id) => { if (!n.inControl) $(id).disabled = true; });
  $('foInfo').innerHTML = n.clustered
    ? `This node: <b>${esc(n.name)}</b> (${n.inControl ? 'PRIMARY' : 'STANDBY'}, epoch ${n.epoch})<br>Peer: ${esc(n.peerUrl)} — link ${n.link.toUpperCase()}<br>Auto failover: ${n.auto ? 'ON' : 'OFF'} after ${n.timeoutMs} ms of silence`
    : 'No standby node configured. Start a second machine with PEER pointing at this one.';
}

let modalYes = null;
function ask(title, body, yesLabel, onYes) {
  $('mTitle').textContent = title; $('mBody').textContent = body; $('mYes').textContent = yesLabel;
  modalYes = onYes; $('modal').style.display = 'flex'; $('mYes').focus();
}
const closeModal = () => { $('modal').style.display = 'none'; modalYes = null; };
$('mNo').onclick = closeModal;
$('mYes').onclick = () => { const f = modalYes; closeModal(); if (f) f(); };

function failoverPrompt() {
  if (!S || !S.node.clustered) return;
  if (S.node.inControl) {
    ask('Hand control to the other node?', 'This node will become STANDBY and the other node will take over at the current standby cue. Use this for a planned switch.', 'Yes, hand off (Enter)',
      () => api('POST', '/api/failover/handoff').then(() => toast('Control handed over', true)));
  } else {
    ask('Force this node to take control?', 'Use this if automatic failover has not worked. This node becomes PRIMARY at the position it last mirrored. If the other node is still running it will be told to stand down.', 'Yes, take control (Enter)',
      () => api('POST', '/api/failover/force').then(() => toast('This node is now PRIMARY', true)));
  }
}
$('foBtn').onclick = failoverPrompt;
$('autoFo').onchange = (e) => api('PUT', '/api/failover/config', { auto: e.target.checked });
document.addEventListener('keydown', (e) => {
  if ($('modal').style.display === 'flex') {
    if (e.key === 'Enter') { e.preventDefault(); $('mYes').click(); } else if (e.key === 'Escape') closeModal();
    return;
  }
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
  if (e.code === 'KeyF' && e.shiftKey) { e.preventDefault(); failoverPrompt(); }
});

// ---- message presets: send from a Run-view button or from a Companion button
const mgRow = (m = {}) => `<tr class="mgr"><td><input data-f="name" placeholder="Name" value="${esc(m.name || '')}" style="width:130px"></td><td><input data-f="text" placeholder="Message" maxlength="200" value="${esc(m.text || '')}" style="width:100%"></td>` +
  `<td><select data-f="dept"><option value="">Everyone</option>${S.show.departments.map((d) => `<option value="${esc(d.id)}" ${d.id === m.dept ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></td>` +
  `<td><button class="btn mgcopy">Copy address</button></td><td><button class="btn mgrm" aria-label="Remove">✕</button></td></tr>`;
let mgSig = '';
function renderMsgForm(force) {
  if (!S || !S.show) return;
  const list = S.show.messages || [];
  const sig = JSON.stringify(list) + JSON.stringify(S.show.departments.map((d) => d.id));
  const box = $('mgCard');
  // Run view buttons, always current
  $('msgPresets').innerHTML = list.map((m, i) => `<button class="btn mgsend" data-n="${i + 1}" title="${esc(m.text)}">${esc(m.name)}</button>`).join('');
  if (!box || (!force && (sig === mgSig || box.contains(document.activeElement)))) return;
  mgSig = sig;
  $('mgList').innerHTML = list.map(mgRow).join('');
  const cur = $('mgOrigin').value;
  const origins = [...inboundInfo.origins, 'http://localhost:' + (location.port || 80)];
  $('mgOrigin').innerHTML = [...new Set(origins)].map((o) => `<option>${esc(o)}</option>`).join('');
  if (cur) $('mgOrigin').value = cur;
}
const readMg = () => [...$('mgList').querySelectorAll('tr.mgr')].map((tr) => ({ name: tr.querySelector('[data-f=name]').value, text: tr.querySelector('[data-f=text]').value, dept: tr.querySelector('[data-f=dept]').value }));
$('mgAdd').onclick = () => { $('mgList').insertAdjacentHTML('beforeend', mgRow()); };
$('mgSave').onclick = async () => {
  try { await api('PUT', '/api/messages', { messages: readMg() }); mgSig = ''; $('mgMsg').textContent = 'Saved.'; } catch (e) { $('mgMsg').textContent = e.message; }
};
$('mgList').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr'); if (!tr) return;
  if (e.target.classList.contains('mgrm')) tr.remove();
  if (e.target.classList.contains('mgcopy')) {
    const n = [...$('mgList').querySelectorAll('tr.mgr')].indexOf(tr) + 1;
    if (!(S.show.messages || [])[n - 1]) { $('mgMsg').textContent = 'Save first, then copy the address.'; return; }
    const u = `${$('mgOrigin').value}/api/message/preset/${n}?key=${inboundInfo.key}`;
    try { await navigator.clipboard.writeText(u); toast('Copied', true); } catch { $('mgMsg').textContent = u; }
  }
});
$('msgPresets').addEventListener('click', async (e) => {
  const b = e.target.closest('.mgsend'); if (!b) return;
  try { await api('POST', `/api/message/preset/${b.dataset.n}`); toast('Message sent', true); } catch (err) { toast(err.message); }
});

// ---- crew messages, dry run, report
function fillMsgDepts() {
  const sel = $('msgDept'); if (!S) return;
  const cur = sel.value;
  sel.innerHTML = '<option value="">Everyone</option>' + S.show.departments.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');
  sel.value = cur;
}
$('msgSend').onclick = async () => {
  const text = $('msgText').value.trim(); if (!text) return;
  await api('POST', '/api/message', { text, dept: $('msgDept').value || null });
  $('msgText').value = ''; toast('Message sent', true);
};
$('msgText').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('msgSend').click(); });
$('mapCheck').onclick = async () => {
  const r = await api('GET', '/api/companion/map');
  const lines = [];
  lines.push(`${r.rows.length} button press${r.rows.length === 1 ? '' : 'es'} across all cues.`);
  if (r.unnamed.length) lines.push(`Not named with their cue number (${r.unnamed.length}): ` + r.unnamed.slice(0, 12).map((x) => `${x.cue} → ${x.page}/${x.row}/${x.column}${x.buttonLabel ? ` "${x.buttonLabel}"` : ''}`).join('; ') + (r.unnamed.length > 12 ? ' ...' : ''));
  else if (r.rows.length) lines.push('Every button is named with its cue number.');
  if (r.shared.length) lines.push('Shared by several cues (left alone): ' + r.shared.map((x) => `${x.button} (${x.cues.join(', ')})`).join('; '));
  $('mapOut').textContent = lines.join('\n');
};
$('mapLabel').onclick = async () => {
  try {
    const r = await api('POST', '/api/companion/label-buttons');
    $('mapOut').textContent = `Updated ${r.relabelled} cue${r.relabelled === 1 ? '' : 's'}.` + (r.skippedShared.length ? ` Shared buttons skipped: ${r.skippedShared.join(', ')}.` : '');
  } catch (e) { $('mapOut').textContent = e.message; }
};
$('btnFile').onchange = async (e) => { if (e.target.files[0]) $('btnText').value = await e.target.files[0].text(); };
$('btnSave').onclick = async () => {
  try { const r = await api('PUT', '/api/companion/buttons', { text: $('btnText').value, append: $('btnAppend').checked }); $('btnMsg').textContent = `${r.count} buttons in the list.`; $('btnText').value = ''; }
  catch (e) { $('btnMsg').textContent = e.message; }
};
$('btnLearn').onclick = async () => { const r = await api('POST', '/api/companion/buttons/learn'); $('btnMsg').textContent = `Added ${r.added}. ${r.count} buttons in the list.`; };
$('dryShow').onclick = async () => {
  const r = await api('GET', '/api/companion/dryrun');
  $('dryOut').textContent = r.calls.length ? r.calls.slice(-12).map((c) => `${new Date(c.t).toLocaleTimeString()}  ${c.method} ${c.url}`).join('\n') : 'Nothing recorded yet.';
};
async function loadReport() {
  const r = await api('GET', '/api/report');
  if (!r.goCount) { $('report').innerHTML = '<div class="hint">No cues fired in the latest run.</div>'; return; }
  $('report').innerHTML = '<table><tr><th>Item</th><th>Started</th><th>Ended</th><th>Duration</th></tr>' +
    r.acts.map((a) => `<tr><td>${esc(a.name)}${a.note ? ` <span class="hint">(${esc(a.note)})</span>` : ''}</td><td>${fmtTime(a.startedAt)}</td><td>${fmtTime(a.endedAt)}</td><td>${dur(a.durationMs)}</td></tr>`).join('') +
    r.gaps.map((g) => `<tr><td class="hint">Break: ${esc(g.between)}</td><td></td><td></td><td>${dur(g.ms)}</td></tr>`).join('') +
    `<tr><td><b>Run time (acts)</b></td><td></td><td></td><td><b>${dur(r.runTimeMs)}</b></td></tr>` +
    `<tr><td>First to last GO</td><td></td><td></td><td>${dur(r.elapsedMs)}</td></tr><tr><td>GO count</td><td></td><td></td><td>${r.goCount}</td></tr>` +
    Object.entries(r.byWho).map(([w, n]) => `<tr><td class="hint">GOs by ${esc(w)}</td><td></td><td></td><td>${n}</td></tr>`).join('') +
    r.failovers.map((f) => `<tr style="color:var(--warn)"><td>Failover</td><td>${fmtTime(f.t)}</td><td></td><td>${esc(f.detail)}</td></tr>`).join('') + '</table>';
}
$('repRefresh').onclick = loadReport;
document.querySelector('nav button[data-view=log]').addEventListener('click', () => loadReport().catch(() => {}));
const baseRender = render;
render = function () { baseRender(); fillMsgDepts(); };

connect();
