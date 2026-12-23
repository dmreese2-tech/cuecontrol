'use strict';
// CSV / TSV / JSON cue import with column mapping.

function parseDelimited(text) {
  const delim = text.split('\n', 1)[0].includes('\t') ? '\t' : ',';
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

const GUESS = {
  name: ['name', 'cue', 'description', 'title'],
  dept: ['dept', 'department', 'type'],
  notes: ['notes', 'note', 'comment'],
  fadeSec: ['fade', 'fadesec', 'fade time'],
  followSec: ['follow', 'followsec', 'auto follow', 'autofollow'],
  scene: ['scene', 'scene id', 'scene number', 'scene no'],
  actions: ['companion', 'buttons', 'companion buttons', 'actions'],
};

// mapping: { name: 'Cue Name', dept: 'Dept', ... } -> source column header
// Compact Companion syntax: "1.0.2, 1.0.3@500" = page.row.column[@delayMs]
function parseActionsText(txt) {
  return String(txt || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = x.match(/^(\d+)\.(\d+)\.(\d+)(?:@(\d+))?$/);
    if (!m) throw new Error(`Bad Companion button "${x}" (use page.row.column, optional @delayMs)`);
    return { page: +m[1], row: +m[2], column: +m[3], delayMs: m[4] ? +m[4] : 0 };
  });
}
const actionsText = (c) => (c.actions || []).map((a) => `${a.page}.${a.row}.${a.column}${a.delayMs ? '@' + a.delayMs : ''}`).join(', ');

function mapRows(rows, mapping = {}) {
  const [header, ...body] = rows;
  const lower = header.map((h) => h.trim().toLowerCase());
  const colFor = (field) => {
    if (mapping[field]) return lower.indexOf(String(mapping[field]).toLowerCase());
    return lower.findIndex((h) => GUESS[field].includes(h));
  };
  const cols = Object.fromEntries(Object.keys(GUESS).map((f) => [f, colFor(f)]));
  return body.map((r) => {
    const get = (f) => (cols[f] >= 0 ? (r[cols[f]] || '').trim() : '');
    return {
      name: get('name'),
      dept: get('dept'),
      notes: get('notes'),
      fadeSec: Number(get('fadeSec')) || 0,
      followSec: get('followSec') === '' ? null : Number(get('followSec')),
      scene: get('scene'),
      actions: parseActionsText(get('actions')),
    };
  });
}

// Match a department by id, name or prefix (case-insensitive); fall back to first.
function resolveDept(value, departments) {
  const v = String(value || '').trim().toLowerCase();
  const hit = departments.find(
    (d) => d.id.toLowerCase() === v || d.name.toLowerCase() === v || d.prefix.toLowerCase() === v,
  );
  return hit ? hit.id : departments[0].id;
}

function importCues(text, { format, mapping, departments }) {
  let cues;
  const fmt = format || (text.trimStart().startsWith('[') || text.trimStart().startsWith('{') ? 'json' : 'csv');
  if (fmt === 'json') {
    const data = JSON.parse(text);
    cues = Array.isArray(data) ? data : data.cues;
    if (!Array.isArray(cues)) throw new Error('JSON must be an array of cues or { cues: [...] }');
    cues = cues.map((c) => ({ ...c }));
  } else {
    const rows = parseDelimited(text);
    if (rows.length < 2) throw new Error('Need a header row and at least one cue');
    cues = mapRows(rows, mapping);
  }
  return cues.map((c) => ({ ...c, dept: resolveDept(c.dept, departments) }));
}

// ---- tech desk scene data
const SCENE_GUESS = {
  act: ['act'],
  number: ['scene', 'scene number', 'scene no', 'number', 'no', '#'],
  title: ['title', 'scene title', 'name', 'scene name', 'description'],
  notes: ['notes', 'note', 'comment', 'comments', 'cast', 'characters'],
  startCue: ['start cue', 'startcue', 'cue', 'first cue', 'starts at'],
  id: ['id', 'scene id'],
};
const slug = (s) => String(s).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function normalizeScene(raw, i) {
  const act = String(raw.act ?? '').trim();
  const number = String(raw.number ?? '').trim();
  const title = String(raw.title ?? '').trim();
  const id = String(raw.id || '').trim() || slug([act, number].filter(Boolean).join('-')) || slug(title) || `scene-${i + 1}`;
  return { id, act, number, title, notes: String(raw.notes ?? '').trim(), startCue: String(raw.startCue ?? '').trim() };
}

function parseScenes(text, format) {
  const fmt = format || (text.trimStart().startsWith('[') || text.trimStart().startsWith('{') ? 'json' : 'csv');
  let list;
  if (fmt === 'json') {
    const data = JSON.parse(text);
    list = Array.isArray(data) ? data : data.scenes;
    if (!Array.isArray(list)) throw new Error('JSON must be an array of scenes or { scenes: [...] }');
  } else {
    const rows = parseDelimited(text);
    if (rows.length < 2) throw new Error('Need a header row and at least one scene');
    const lower = rows[0].map((h) => h.trim().toLowerCase());
    const col = Object.fromEntries(Object.entries(SCENE_GUESS).map(([f, names]) => [f, lower.findIndex((h) => names.includes(h))]));
    list = rows.slice(1).map((r) => Object.fromEntries(Object.keys(SCENE_GUESS).map((f) => [f, col[f] >= 0 ? (r[col[f]] || '').trim() : ''])));
  }
  const scenes = list.map(normalizeScene);
  const seen = new Set();
  for (const sc of scenes) {
    if (seen.has(sc.id)) throw new Error(`Duplicate scene "${sc.id}": give each scene a unique act and number`);
    seen.add(sc.id);
  }
  return scenes;
}

// A cue's Scene column may hold an id, "act-scene", a scene number or a title.
function resolveSceneRef(value, scenes) {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return '';
  const hit = scenes.find((s) => s.id.toLowerCase() === v || slug(s.title) === slug(v) || s.number.toLowerCase() === v
    || slug(`${s.act}-${s.number}`) === slug(v));
  return hit ? hit.id : '';
}

function exportScenesCsv(show) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Id', 'Act', 'Scene', 'Title', 'Notes', 'Start cue'].map(esc).join(',')];
  for (const sc of show.scenes || []) {
    const first = show.cues.find((c) => c.scene === sc.id);
    lines.push([sc.id, sc.act, sc.number, sc.title, sc.notes, first ? first.label : ''].map(esc).join(','));
  }
  return lines.join('\n') + '\n';
}

function exportCsv(show) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Label', 'Name', 'Department', 'Notes', 'Fade', 'Follow', 'Scene', 'Companion'].map(esc).join(',')];
  for (const c of show.cues) {
    const d = show.departments.find((x) => x.id === c.dept);
    lines.push([c.label, c.name, d ? d.name : c.dept, c.notes, c.fadeSec, c.followSec ?? '', c.scene || '', actionsText(c)].map(esc).join(','));
  }
  return lines.join('\n') + '\n';
}

module.exports = { parseActionsText, actionsText, importCues, exportCsv, parseDelimited, parseScenes, resolveSceneRef, exportScenesCsv };

// ---- K9: a list of known Companion buttons, so cues can pick from it instead of typing positions
const BTN_GUESS = { page: ['page', 'pg'], row: ['row'], column: ['column', 'col', 'c'], name: ['name', 'label', 'text', 'button', 'title'] };
function parseButtons(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  let list;
  if (t.startsWith('[') || t.startsWith('{')) {
    const data = JSON.parse(t);
    list = Array.isArray(data) ? data : data.buttons;
    if (!Array.isArray(list)) throw new Error('JSON must be an array of buttons or { buttons: [...] }');
  } else {
    const rows = parseDelimited(t);
    const lower = rows[0].map((h) => h.trim().toLowerCase());
    const hasHeader = ['page', 'row'].every((n) => lower.some((h) => BTN_GUESS[n].includes(h)));
    if (hasHeader) {
      const col = Object.fromEntries(Object.entries(BTN_GUESS).map(([f, names]) => [f, lower.findIndex((h) => names.includes(h))]));
      list = rows.slice(1).map((r) => Object.fromEntries(Object.keys(BTN_GUESS).map((f) => [f, col[f] >= 0 ? (r[col[f]] || '').trim() : ''])));
    } else { // no header: page,row,column,name
      list = rows.map((r) => ({ page: r[0], row: r[1], column: r[2], name: r.slice(3).join(',') }));
    }
  }
  const out = []; const seen = new Set();
  list.forEach((b, i) => {
    const page = Number(b.page), row = Number(b.row), column = Number(b.column ?? b.col);
    if (![page, row, column].every((n) => Number.isInteger(n) && n >= 0)) throw new Error(`Button ${i + 1}: page, row and column must be whole numbers`);
    const k = `${page}/${row}/${column}`;
    if (seen.has(k)) return; // the first name for a position wins
    seen.add(k);
    out.push({ page, row, column, name: String(b.name ?? b.label ?? '').trim().slice(0, 60) });
  });
  if (out.length > 600) throw new Error('At most 600 buttons');
  return out;
}
const buttonsCsv = (buttons) => 'Page,Row,Column,Name\n' + buttons.map((b) => [b.page, b.row, b.column, `"${String(b.name).replace(/"/g, '""')}"`].join(',')).join('\n') + '\n';
module.exports.parseButtons = parseButtons;
module.exports.buttonsCsv = buttonsCsv;

// ---- S1: script text, one string per line; blank lines kept as paragraph breaks, never two in a row
function scriptLines(text) {
  const raw = String(text || '').replace(/\r\n?/g, '\n').replace(/\f/g, '\n').split('\n').map((l) => l.replace(/\s+$/, '').replace(/\t/g, '    ').slice(0, 600));
  const out = [];
  for (const l of raw) { if (!l.trim() && (!out.length || !out[out.length - 1].trim())) continue; out.push(l); }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  if (out.length > 30000) throw new Error('Script is too long (30,000 lines at most)');
  return out;
}
async function pdfText(buffer) {
  let parse;
  try { parse = require('pdf-parse/lib/pdf-parse.js'); } catch { throw new Error('PDF reading is not installed here. Paste the script text instead.'); }
  let r;
  // pdf.js reads the underlying ArrayBuffer. A small Node Buffer is a slice of a shared pool, so hand it its own copy.
  try { r = await parse(new Uint8Array(buffer)); } catch { throw new Error('That PDF could not be read. Export it again as a text PDF, or paste the script text instead.'); }
  if (!r.text || !r.text.trim()) throw new Error('No text found in that PDF (a scan needs OCR first). Paste the script text instead.');
  return r.text;
}
module.exports.scriptLines = scriptLines;
module.exports.pdfText = pdfText;
