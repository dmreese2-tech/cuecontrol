'use strict';
// Cue engine: standby-then-GO, departments, per-department numbering,
// group cues, manual cues, auto-follow, show mode (edit lock).
// Selecting a cue only moves standby; nothing fires until go().

const EventEmitter = require('node:events');
const { defaultStatus } = require('./status');
const { defaultOutputs, migrateOutputs, normalizePrompterCommand, normalizeFlashCue } = require('./outputs');

const DEFAULT_DEPARTMENTS = [
  { id: 'lx', name: 'Lighting', prefix: 'L' },
  { id: 'sx', name: 'Sound', prefix: 'S' },
  { id: 'vx', name: 'Video', prefix: 'V' },
  { id: 'fly', name: 'Fly', prefix: 'F' },
  { id: 'deck', name: 'Deck', prefix: 'D' },
  { id: 'spot', name: 'Spot', prefix: 'SP' },
];

let idCounter = 0;
const newId = () => `c${Date.now().toString(36)}${(idCounter++).toString(36)}`;

function blankShow(name = 'Untitled show') {
  return {
    version: 2,
    name,
    mode: 'edit', // 'edit' | 'show' (show mode locks editing)
    departments: DEFAULT_DEPARTMENTS.map((d) => ({ ...d })),
    scenes: [], // from the tech desk: { id, act, number, title, notes }
    script: { rev: 0, lines: [] }, // prompt book text, one string per line; cues anchor to a line (and optionally a word)
    cues: [],
    companion: { enabled: false, host: '127.0.0.1', port: 8000, timeoutMs: 1500, pushVariables: false, onBack: [], onReset: [] },
    outputs: defaultOutputs(), // optional Upstage Prompter (teleprompter) and Cue Flash screens
    messages: [], // crew message presets: { name, text, dept } so Companion can send them with one button
    status: defaultStatus(), // read-back boxes from Companion (Lighting, Sound, Video)
    position: { current: -1, standby: 0 },
  };
}

const cueDefaults = (dept) => ({
  name: '', dept, notes: '', fadeSec: 0, followSec: null,
  manual: false, // manual cue: no device, shown as a callout to the department's crew
  parent: null,  // id of a group cue; children fire with the group and are not run steps
  actStart: '',  // e.g. "Act 1": marks the cue whose GO starts an act (for the performance report)
  actEnd: false, // marks the cue whose GO ends an act
  scene: '',     // id of the scene this cue belongs to (from imported tech desk data)
  actions: [],   // Companion actions: { page, row, column, delayMs }
  prompter: '',  // Upstage Prompter command sent on GO, like "next", "section 3" or "play"
  cueflash: null, // Cue Flash action on GO: { action: 'flash'|'timer'|'clear'|'skip', message, mode, flash, clearAfter, seconds }
  anchor: null,  // place in the script: { line, word|null, snip }
});

// Companion button presses a cue fires on GO: { page, row, column, delayMs, label }.
function normalizeActions(list) {
  if (list == null || list === '') return [];
  if (!Array.isArray(list)) throw new Error('Companion actions must be a list');
  return list.map((a, i) => {
    const n = (v, min, name) => {
      const x = Number(v);
      if (!Number.isInteger(x) || x < min || x > 999) throw new Error(`Companion button ${i + 1}: ${name} must be a whole number from ${min} to 999`);
      return x;
    };
    const delay = a.delayMs === '' || a.delayMs == null ? 0 : Number(a.delayMs);
    if (!Number.isFinite(delay) || delay < 0 || delay > 600000) throw new Error(`Companion button ${i + 1}: delay must be 0 to 600000 ms`);
    return { page: n(a.page, 1, 'page'), row: n(a.row, 0, 'row'), column: n(a.column, 0, 'column'), delayMs: Math.round(delay), label: String(a.label || '').slice(0, 60) };
  });
}

// Prompter and Cue Flash fields of a new or imported cue.
function normalizeOutputFields(cue) {
  cue.prompter = normalizePrompterCommand(cue.prompter);
  cue.cueflash = normalizeFlashCue(cue.cueflash);
  return cue;
}

class Engine extends EventEmitter {
  constructor(show = blankShow()) {
    super();
    this.show = { ...blankShow(show.name), ...show };
    this.show.outputs = migrateOutputs(this.show.outputs);
    this.followTimer = null;
    this.normalize();
    this.renumber();
  }

  // ---- helpers
  get cues() { return this.show.cues; }

  normalize() {
    const n = this.cues.length;
    const p = this.show.position;
    p.current = Math.min(Math.max(p.current, -1), n - 1);
    p.standby = this.nextRun(Math.min(Math.max(p.standby, 0), n));
  }

  changed(kind = 'show') {
    this.normalize();
    this.emit('change', kind);
  }

  dept(id) { return this.show.departments.find((d) => d.id === id); }
  isChild(i) { return !!(this.cues[i] && this.cues[i].parent); }
  // Next/previous index that is a run step (children of a group are not).
  nextRun(i) { while (i < this.cues.length && this.isChild(i)) i++; return i; }
  prevRun(i) { while (i >= 0 && this.isChild(i)) i--; return i; }
  childrenOf(id) { return this.cues.filter((c) => c.parent === id); }

  assertEditable() {
    if (this.show.mode === 'show') throw new Error('Show mode is on: editing is locked');
  }

  // Standby node: take the primary's show wholesale. Never fires anything.
  adopt(show) {
    this.cancelFollow();
    this.show = { ...blankShow(show.name), ...JSON.parse(JSON.stringify(show)) };
    this.show.outputs = migrateOutputs(this.show.outputs);
    this.normalize();
    this.renumber();
    this.changed('sync');
  }

  setMode(mode) {
    if (!['edit', 'show'].includes(mode)) throw new Error('Mode must be "edit" or "show"');
    this.show.mode = mode;
    this.changed('mode');
  }

  // Number cues per department in run order: L1, L2, S1, L3...
  renumber() {
    const counts = {};
    for (const cue of this.cues) {
      counts[cue.dept] = (counts[cue.dept] || 0) + 1;
      const d = this.dept(cue.dept);
      cue.number = counts[cue.dept];
      cue.label = `${d ? d.prefix : '?'}${cue.number}`;
    }
  }

  // Scene the cue at index i belongs to: its own, else carried forward from the last cue that has one.
  sceneIdAt(i) {
    for (let k = Math.min(i, this.cues.length - 1); k >= 0; k--) if (this.cues[k].scene) return this.cues[k].scene;
    return '';
  }

  // Current scene (where the show is now), next scene, and how many run steps until it starts.
  sceneInfo() {
    const { scenes } = this.show;
    if (!scenes.length) return { current: null, next: null, cuesToNext: null };
    const by = (id) => scenes.find((x) => x.id === id) || null;
    const pos = this.show.position;
    const curId = pos.current >= 0 ? this.sceneIdAt(pos.current) : '';
    const current = by(curId);
    let next = null, cuesToNext = null, steps = 0;
    for (let i = Math.max(pos.current, -1) + 1; i < this.cues.length; i++) {
      if (this.isChild(i)) continue;
      steps++;
      const id = this.cues[i].scene;
      if (id && id !== curId) { next = by(id); cuesToNext = steps; break; }
    }
    if (!next && !current) { next = scenes[0]; }
    return { current, next, cuesToNext };
  }

  setScenes(scenes) {
    this.assertEditable();
    if (!Array.isArray(scenes)) throw new Error('Scenes must be a list');
    const ids = new Set();
    for (const sc of scenes) {
      if (!sc.id) throw new Error('Every scene needs an id');
      if (ids.has(sc.id)) throw new Error(`Duplicate scene id "${sc.id}"`);
      ids.add(sc.id);
    }
    this.show.scenes = scenes.map((sc) => ({ id: String(sc.id), act: sc.act || '', number: sc.number || '', title: sc.title || '', notes: sc.notes || '' }));
    for (const c of this.cues) if (c.scene && !ids.has(c.scene)) c.scene = '';
    this.changed('scenes');
  }

  // Tell cues which scene they sit in: [{ sceneId, fromCueId }] sorted by position in the cue list.
  assignScenes(starts) {
    this.assertEditable();
    const idx = new Map(this.cues.map((c, i) => [c.id, i]));
    const marks = starts.filter((m) => idx.has(m.fromCueId)).sort((a, b) => idx.get(a.fromCueId) - idx.get(b.fromCueId));
    for (const c of this.cues) c.scene = '';
    for (const m of marks) this.cues[idx.get(m.fromCueId)].scene = m.sceneId;
    this.changed('scenes');
  }

  snapshot() {
    const { position } = this.show;
    const prevIdx = this.prevRun(position.current - 1);
    const upcoming = [];
    for (let i = this.nextRun(position.standby + 1); i < this.cues.length && upcoming.length < 3; i = this.nextRun(i + 1)) {
      upcoming.push(this.cues[i]);
    }
    return {
      show: this.show,
      position: { ...position },
      previous: this.cues[prevIdx] || null,
      current: this.cues[position.current] || null,
      standby: this.cues[position.standby] || null,
      upcoming,
      scene: this.sceneInfo(),
    };
  }

  // ---- validation
  validateCue(cue, selfId) {
    if (!this.dept(cue.dept)) throw new Error(`Unknown department "${cue.dept}"`);
    if (cue.parent) {
      const parent = this.cues.find((c) => c.id === cue.parent);
      if (!parent) throw new Error('Group cue not found');
      if (parent.id === selfId) throw new Error('A cue cannot be its own group');
      if (parent.parent) throw new Error('Groups cannot be nested');
      if (selfId && this.childrenOf(selfId).length) throw new Error('A cue that holds a group cannot join another group');
    }
  }

  // ---- cue editing
  addCue(fields = {}, index = this.cues.length) {
    this.assertEditable();
    const cue = { id: newId(), ...cueDefaults(this.show.departments[0].id), ...fields };
    cue.actions = normalizeActions(cue.actions);
    normalizeOutputFields(cue);
    this.validateCue(cue, cue.id);
    this.cues.splice(index, 0, cue);
    const p = this.show.position;
    if (index <= p.current) p.current++;
    if (index < p.standby) p.standby++;
    this.renumber();
    this.changed('cues');
    return cue;
  }

  updateCue(id, fields) {
    this.assertEditable();
    const cue = this.cues.find((c) => c.id === id);
    if (!cue) throw new Error(`No cue ${id}`);
    const { id: _i, number: _n, label: _l, ...rest } = fields;
    if ('actions' in rest) rest.actions = normalizeActions(rest.actions);
    if ('anchor' in rest) rest.anchor = this.normalizeAnchor(rest.anchor);
    if ('prompter' in rest) rest.prompter = normalizePrompterCommand(rest.prompter);
    if ('cueflash' in rest) rest.cueflash = normalizeFlashCue(rest.cueflash);
    const next = { ...cue, ...rest };
    this.validateCue(next, id);
    if (next.parent && this.show.position.standby === this.cues.indexOf(cue)) {
      // a cue turned into a child cannot stay on standby; normalize() will move on
    }
    Object.assign(cue, rest);
    this.renumber();
    this.changed('cues');
    return cue;
  }

  // ---- script prompt book (S1 to S3)
  get scriptLines() { return (this.show.script && this.show.script.lines) || []; }

  normalizeAnchor(a) {
    if (a == null || a === '') return null;
    const lines = this.scriptLines;
    const line = Number(a.line), word = a.word == null || a.word === '' ? null : Number(a.word);
    if (!Number.isInteger(line) || line < 0 || line >= lines.length) throw new Error('That script line does not exist');
    if (!lines[line].trim()) throw new Error('Anchor a cue to a line with text');
    if (word !== null) {
      const n = lines[line].trim().split(/\s+/).length;
      if (!Number.isInteger(word) || word < 0 || word >= n) throw new Error('That word is not in the line');
    }
    return { line, word, snip: lines[line].trim().slice(0, 30) };
  }

  // Replace the script. Cue anchors follow their line when the text is still there, otherwise they are cleared.
  setScript(lines) {
    this.assertEditable();
    if (!Array.isArray(lines) || lines.some((l) => typeof l !== 'string')) throw new Error('Script must be a list of lines');
    const rev = ((this.show.script && this.show.script.rev) || 0) + 1;
    const where = new Map();
    lines.forEach((l, i) => { const k = l.trim().slice(0, 30); if (k) where.set(k, where.has(k) ? -1 : i); });
    let kept = 0, moved = 0, cleared = 0;
    for (const c of this.cues) {
      if (!c.anchor) continue;
      const a = c.anchor;
      if (lines[a.line] !== undefined && lines[a.line].trim().slice(0, 30) === a.snip) { kept++; continue; }
      const to = where.get(a.snip);
      if (to !== undefined && to >= 0) { c.anchor = { ...a, line: to }; moved++; } else { c.anchor = null; cleared++; }
    }
    this.show.script = { rev, lines };
    this.changed('script');
    return { lines: lines.length, kept, moved, cleared };
  }

  removeCue(id) {
    this.assertEditable();
    const i = this.cues.findIndex((c) => c.id === id);
    if (i < 0) throw new Error(`No cue ${id}`);
    for (const child of this.childrenOf(id)) child.parent = null; // orphaned children become normal cues
    this.cues.splice(i, 1);
    const p = this.show.position;
    if (i <= p.current) p.current--;
    if (i < p.standby) p.standby--;
    this.renumber();
    this.changed('cues');
  }

  moveCue(id, toIndex) {
    this.assertEditable();
    const from = this.cues.findIndex((c) => c.id === id);
    if (from < 0) throw new Error(`No cue ${id}`);
    const p = this.show.position;
    const standbyId = (this.cues[p.standby] || {}).id;
    const currentId = (this.cues[p.current] || {}).id;
    const [cue] = this.cues.splice(from, 1);
    this.cues.splice(Math.min(Math.max(toIndex, 0), this.cues.length), 0, cue);
    if (standbyId) p.standby = this.cues.findIndex((c) => c.id === standbyId);
    if (currentId) p.current = this.cues.findIndex((c) => c.id === currentId);
    this.renumber();
    this.changed('cues');
  }

  replaceCues(cues) {
    this.assertEditable();
    const next = cues.map((c) => ({ id: newId(), ...cueDefaults(this.show.departments[0].id), ...c }));
    for (const c of next) {
      c.actions = normalizeActions(c.actions);
      normalizeOutputFields(c);
      if (!this.dept(c.dept)) throw new Error(`Unknown department "${c.dept}"`);
    }
    this.cancelFollow();
    this.show.cues = next;
    this.show.position = { current: -1, standby: 0 };
    this.renumber();
    this.changed('cues');
  }

  setDepartments(departments) {
    this.assertEditable();
    if (!Array.isArray(departments) || !departments.length) throw new Error('Need at least one department');
    const ids = new Set(departments.map((d) => d.id));
    if (ids.size !== departments.length) throw new Error('Duplicate department id');
    for (const c of this.cues) {
      if (!ids.has(c.dept)) throw new Error(`Department "${c.dept}" is still used by cue ${c.label}`);
    }
    this.show.departments = departments;
    this.renumber();
    this.changed('departments');
  }

  // ---- running (allowed in show mode)
  cancelFollow() {
    if (this.followTimer) { clearTimeout(this.followTimer); this.followTimer = null; }
  }

  log(type, cue, by) {
    this.emit('log', { type, by: by || 'booth', cue: cue ? { id: cue.id, label: cue.label, name: cue.name } : null });
  }

  // Selecting only moves standby. It never fires.
  setStandby(id, by) {
    const i = this.cues.findIndex((c) => c.id === id);
    if (i < 0) throw new Error(`No cue ${id}`);
    if (this.cues[i].parent) throw new Error('Select the group cue, not a cue inside it');
    this.cancelFollow();
    this.show.position.standby = i;
    this.log('standby', this.cues[i], by);
    this.changed('position');
    return this.cues[i];
  }

  go(by) {
    this.cancelFollow();
    const p = this.show.position;
    const i = this.nextRun(p.standby);
    const cue = this.cues[i];
    if (!cue) return null; // end of show: nothing to fire
    p.current = i;
    p.standby = this.nextRun(i + 1);
    if (p.done) { delete p.done[cue.id]; for (const ch of this.childrenOf(cue.id)) delete p.done[ch.id]; }
    this.log('go', cue, by);
    this.emit('fire', cue);
    for (const child of this.childrenOf(cue.id)) this.emit('fire', child, { group: cue });
    if (typeof cue.followSec === 'number' && cue.followSec >= 0 && this.cues[p.standby]) {
      this.followTimer = setTimeout(() => { this.followTimer = null; this.go('auto-follow'); }, cue.followSec * 1000);
      if (this.followTimer.unref) this.followTimer.unref();
    }
    this.changed('position');
    return cue;
  }

  // A8: crew confirm a manual cue is done. Only manual cues can be marked, and only once they have been called.
  markDone(id, by) {
    const cue = this.cues.find((c) => c.id === id);
    if (!cue) throw new Error('No such cue');
    if (!cue.manual) throw new Error('Only manual cues can be marked done');
    if (!this.manualPending().some((c) => c.id === id)) throw new Error('That cue is not waiting for the crew');
    const p = this.show.position;
    p.done = { ...(p.done || {}), [id]: { by: by || 'crew', t: Date.now() } };
    this.log('done', cue, by);
    this.changed('position');
    return cue;
  }

  // Manual cues the crew should be doing now: the current cue (and its group children) if manual and not yet marked done.
  manualPending() {
    const p = this.show.position;
    const cur = this.cues[p.current];
    if (!cur) return [];
    const done = p.done || {};
    return [cur, ...this.childrenOf(cur.id)].filter((c) => c.manual && !done[c.id]);
  }

  back(by) {
    this.cancelFollow();
    const p = this.show.position;
    if (p.current < 0) return null;
    p.standby = p.current;
    p.current = this.prevRun(p.current - 1);
    this.log('back', this.cues[p.standby], by);
    this.changed('position');
    return this.cues[p.standby];
  }

  reset(by) {
    this.cancelFollow();
    this.show.position = { current: -1, standby: 0 };
    this.log('reset', null, by);
    this.changed('position');
  }
}

module.exports = { Engine, blankShow, DEFAULT_DEPARTMENTS, normalizeActions };
