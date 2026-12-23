// Status boxes read back from Companion (Lighting, Sound, Video). Shared by the booth and the crew phones.
// statusHtml(status, receivedAt) returns the markup; the server decides what each box holds.
(function () {
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const val = (f) => (!f ? '' : f.ok ? (f.text === '' ? '<span class="stdim">—</span>' : esc(f.text)) : `<span class="stbad" title="${esc(f.error || '')}">—</span>`);
  const has = (f) => !!f;
  const MSG = {
    'companion-off': 'Status: Companion is switched off.',
    dry: 'Status: dry run is on, so Companion is not being read.',
    standby: 'Status: this is the standby node. Readings come from the primary.',
    waiting: 'Status: reading Companion…',
  };
  window.statusHtml = function (st, receivedAt) {
    if (!st || st.state === 'disabled' || st.state === 'empty') return '';
    if (MSG[st.state]) return `<div class="card stnote">${MSG[st.state]}</div>`;
    const stale = receivedAt && Date.now() - receivedAt > Math.max(5000, 4 * (st.pollMs || 1000));
    const down = st.state === 'error' || stale;
    const lx = st.lighting, sx = st.sound, vx = st.video;
    const boxes = [];
    if (has(lx.cue) || has(lx.name)) {
      boxes.push(`<div class="stbox"><h3>Lighting</h3><div class="stbig"><span class="stcue">${val(lx.cue)}</span> ${val(lx.name)}</div></div>`);
    }
    if (has(sx.effect) || has(sx.next) || has(sx.nextNum) || sx.channels.length) {
      const rows = sx.channels.map((c) => {
        const m = c.mute;
        const chip = !m ? '' : !m.ok ? '<span class="stbad">—</span>' : m.state === 'muted' ? '<span class="stchip mute">MUTED</span>' : m.state === 'live' ? '<span class="stchip live">LIVE</span>' : `<span class="stchip">${esc(m.text)}</span>`;
        return `<tr class="${m && m.state === 'muted' ? 'stmuted' : ''}"><td class="stlab">${esc(c.label)}</td><td>${val(c.name)}</td><td class="stfader">${val(c.fader)}</td><td>${chip}</td></tr>`;
      }).join('');
      boxes.push(`<div class="stbox stwide"><h3>Sound</h3>${has(sx.effect) ? `<div class="stline"><span class="stk live">Playing</span> <span class="stbig">${val(sx.effect)}</span></div>` : ''}${has(sx.next) || has(sx.nextNum) ? `<div class="stline stnext"><span class="stk nxt">Next</span> <span class="stbig">${has(sx.nextNum) ? `<span class="stcue">${val(sx.nextNum)}</span> ` : ''}${has(sx.next) ? val(sx.next) : ''}</span></div>` : ''}${rows ? `<table class="stchans">${rows}</table>` : ''}</div>`);
    }
    if (has(vx.active) || has(vx.preview)) {
      boxes.push(`<div class="stbox"><h3>Video</h3>${has(vx.active) ? `<div class="stline"><span class="stk live">Program</span> <span class="stbig">${val(vx.active)}</span></div>` : ''}${has(vx.preview) ? `<div class="stline"><span class="stk">Preview</span> <span class="stbig">${val(vx.preview)}</span></div>` : ''}</div>`);
    }
    if (!boxes.length) return '';
    const note = down ? `<div class="stwarn">${stale && st.state !== 'error' ? 'No recent update from CueControl.' : 'Companion is not reachable. Values may be out of date.'}</div>` : st.state === 'partial' ? '<div class="stwarn">Some values could not be read. Check Setup, Status from Companion.</div>' : '';
    return `<div class="stwrap ${down ? 'stale' : ''}">${note}<div class="stgrid">${boxes.join('')}</div></div>`;
  };
})();
