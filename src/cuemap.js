'use strict';
// K7: one cue number across CueControl and Companion. Builds the map of cue -> Companion button,
// checks that each button is named with the cue number it fires, and lists buttons shared by several cues.

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const carries = (text, label) => !!text && new RegExp(`(^|[^A-Za-z0-9])${esc(label)}([^A-Za-z0-9]|$)`, 'i').test(text);
const key = (a) => `${a.page}/${a.row}/${a.column}`;

function buildMap(cues) {
  const rows = [];
  for (const c of cues) {
    for (const a of c.actions || []) {
      rows.push({
        cue: c.label, name: c.name, dept: c.dept, scene: c.scene || '',
        page: a.page, row: a.row, column: a.column, delayMs: a.delayMs || 0,
        buttonLabel: a.label || '', named: carries(a.label, c.label), button: key(a),
      });
    }
  }
  const by = new Map();
  for (const r of rows) { if (!by.has(r.button)) by.set(r.button, new Set()); by.get(r.button).add(r.cue); }
  const shared = [...by].filter(([, s]) => s.size > 1).map(([button, s]) => ({ button, cues: [...s] }));
  return { rows, unnamed: rows.filter((r) => !r.named), shared };
}

const q = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function mapCsv(map) {
  const head = ['Cue', 'Name', 'Dept', 'Scene', 'Page', 'Row', 'Column', 'Delay ms', 'Button label', 'Named with cue number'];
  return [head, ...map.rows.map((r) => [r.cue, r.name, r.dept, r.scene, r.page, r.row, r.column, r.delayMs, r.buttonLabel, r.named ? 'yes' : 'no'])]
    .map((r) => r.map(q).join(',')).join('\n') + '\n';
}

// New action lists with the cue number written into each button label. Buttons that several cues share are left alone.
function labelled(cues) {
  const { shared } = buildMap(cues);
  const sharedKeys = new Set(shared.map((s) => s.button));
  const changes = [];
  for (const c of cues) {
    if (!c.actions || !c.actions.length) continue;
    let touched = false;
    const actions = c.actions.map((a) => {
      if (carries(a.label, c.label) || sharedKeys.has(key(a))) return a;
      touched = true;
      return { ...a, label: (a.label ? `${c.label} ${a.label}` : `${c.label} ${c.name}`).slice(0, 60).trim() };
    });
    if (touched) changes.push({ id: c.id, actions });
  }
  return { changes, skippedShared: shared.map((s) => s.button) };
}

module.exports = { buildMap, mapCsv, labelled, carries };
