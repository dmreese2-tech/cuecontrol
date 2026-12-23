'use strict';
(function () {
  const D = window.__ccDemo;
  const $ = (id) => document.getElementById(id);
  $('ver').textContent = D.version;
  $('restart').onclick = () => location.reload();

  const call = async (who, method, url, body) => {
    const r = await D.request({ who, method, url, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = JSON.parse(r.body || '{}');
    if (r.status >= 400) throw new Error(data.error || `Error ${r.status}`);
    return data;
  };

  // Old tokens from an earlier visit belong to a server that no longer exists.
  for (const k of ['cc_token', 'cc_bases', 'cc_bs_token', 'cc_bs_bases']) localStorage.removeItem(k);

  let phoneId = null;
  async function setRole() {
    const [role, dept] = $('role').value.split(':');
    await call('booth', 'PATCH', `/api/devices/${phoneId}`, { role, dept: dept || null });
  }
  (async () => {
    $('booth').src = 'app/index.html';
    const j = await call('phone', 'POST', '/api/join', { code: D.joinCode(), name: 'Stage manager phone' });
    phoneId = j.device.id;
    localStorage.setItem('cc_token', j.token);
    localStorage.setItem('cc_name', 'Stage manager phone');
    await setRole();
    $('phone').src = 'app/crew.html';
    $('wall').src = `app/backstage.html?code=${D.joinCode()}&theme=night`;
  })().catch((e) => console.error(e));

  const NAMES = { caller: 'Stage manager phone', 'operator:lx': 'Lighting operator phone', 'operator:deck': 'Deck crew phone', 'operator:fly': 'Fly rail phone', viewer: 'Watching phone' };
  $('role').onchange = async () => {
    await setRole();
    await call('booth', 'PATCH', `/api/devices/${phoneId}`, { name: NAMES[$('role').value] });
  };

  document.querySelectorAll('.tabs button').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
      document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.id === `pane-${b.dataset.tab}`));
    };
  });

  let vars = 0;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  D.onCompanion((c) => {
    if (c.kind === 'var') { vars++; $('varcount').textContent = `CueControl also updated ${vars} Companion variable${vars === 1 ? '' : 's'} (current cue, next cue, scene) for Stream Deck buttons to show.`; return; }
    const li = document.createElement('li');
    li.innerHTML = `<time>${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</time> <b>${esc(c.name)}</b> <code>${esc(c.method)} ${esc(c.path)}</code>`;
    $('log').prepend(li);
    while ($('log').children.length > 60) $('log').lastChild.remove();
  });
})();
