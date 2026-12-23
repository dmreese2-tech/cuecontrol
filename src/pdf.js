'use strict';
// R4: PDF export of the calling script (script text with cue markers) and the performance report.
const PDFDocument = require('pdfkit');
const { fmt } = require('./report');

const path = require('node:path');
// Upstage Systems print palette (light theme tokens) and type: Oswald headings, Inter body, IBM Plex Mono cue numbers.
const AMBER = '#9C6525', AMBER_BAR = '#CC8530', INK = '#1D2127', MUTED = '#5B6472', FAINT = '#8A94A3', RULE = '#D9DDE2', DARK = '#0B0E11', SIGNAL = '#007AA8';
const F = path.join(__dirname, 'fonts');
const HEAD = 'Oswald', HEADM = 'OswaldM', BODY = 'Inter', BODYB = 'InterB', MONO = 'Mono';
const when = (t) => new Date(t).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
// Standard PDF fonts only cover Latin-1 well: swap the usual stage-script punctuation, drop anything else.
const clean = (s) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
  .replace(/[^\x09\x20-\x7e -ÿ]/g, '');

function render(build) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margins: { top: 72, bottom: 64, left: 54, right: 54 }, bufferPages: true });
    doc.registerFont(HEAD, path.join(F, 'Oswald-SemiBold.ttf')); doc.registerFont(HEADM, path.join(F, 'Oswald-Medium.ttf'));
    doc.registerFont(BODY, path.join(F, 'Inter-Regular.ttf')); doc.registerFont(BODYB, path.join(F, 'Inter-SemiBold.ttf')); doc.registerFont(MONO, path.join(F, 'PlexMono-Medium.ttf'));
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try { build(doc); } catch (e) { reject(e); return; }
    footers(doc);
    doc.end();
  });
}

let footerTitle = '';
function footers(doc) {
  const range = doc.bufferedPageRange();
  const w = doc.page.width;
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.page.margins.bottom = 0; // draw in the footer band without adding a page
    // header band: dark, logo left, document kind right, amber rule under it
    doc.save().rect(0, 0, w, 44).fill(DARK).rect(0, 44, w, 2).fill(AMBER_BAR).restore();
    doc.image(path.join(F, 'lockup-dark.png'), 54, 9, { height: 26 });
    doc.font(HEADM).fontSize(9).fillColor('#EDEFF2').text(clean(footerTitle).toUpperCase(), w - 354, 20, { width: 300, align: 'right', characterSpacing: 1.2, lineBreak: false });
    // footer
    const y = doc.page.height - 40;
    doc.save().moveTo(54, y - 8).lineTo(w - 54, y - 8).lineWidth(0.5).stroke(RULE).restore();
    doc.font(BODY).fontSize(8).fillColor(MUTED)
      .text('CueControl by Upstage Systems', 54, y, { width: 260, lineBreak: false })
      .text(`Page ${i + 1} of ${range.count}`, w - 154, y, { width: 100, align: 'right', lineBreak: false });
  }
}

function title(doc, text, sub) {
  doc.font(HEAD).fontSize(24).fillColor(INK).text(clean(text).toUpperCase(), { characterSpacing: 1 });
  if (sub) doc.font(BODY).fontSize(9.5).fillColor(MUTED).text(clean(sub));
  doc.moveDown(0.3);
  doc.save().rect(54, doc.y, 48, 2).fill(AMBER_BAR).restore();
  doc.moveDown(1);
}
const heading = (doc, t) => doc.font(HEADM).fontSize(11.5).fillColor(INK).text(clean(t).toUpperCase(), { characterSpacing: 1.2 });

function cueTag(c, depts) {
  const d = depts.get(c.dept);
  return `${c.label}${c.manual ? ' (manual)' : ''}${c.name ? ' ' + c.name : ''}${d && d.name ? ' [' + d.name + ']' : ''}`;
}

// Cues that carry a group: children are listed under the group in the sheet.
function cueSheet(doc, show, heading_) {
  const depts = new Map(show.departments.map((d) => [d.id, d]));
  heading(doc, heading_);
  doc.moveDown(0.3);
  for (const c of show.cues) {
    if (doc.y > doc.page.height - 100) doc.addPage();
    const d = depts.get(c.dept);
    doc.font(MONO).fontSize(9.5).fillColor(AMBER).text(clean(`${c.parent ? '    ' : ''}${c.label}`), { continued: true })
      .font(BODY).fontSize(10).fillColor(INK).text(clean(`   ${c.name || '(no name)'}${d && d.name ? '  -  ' + d.name : ''}${c.manual ? '  -  manual' : ''}`));
    if (c.notes) doc.font(BODY).fontSize(8.5).fillColor(MUTED).text(clean(c.notes), { indent: c.parent ? 36 : 22 });
  }
}

async function callingScriptPdf(show) {
  const lines = (show.script && show.script.lines) || [];
  const depts = new Map(show.departments.map((d) => [d.id, d]));
  footerTitle = `${show.name || 'Show'} - calling script`;
  return render((doc) => {
    title(doc, show.name || 'Show', `Calling script - printed ${when(Date.now())}`);
    if (!lines.length) {
      doc.font(BODY).fontSize(10).fillColor(MUTED).text('No script has been imported, so this is the cue sheet.');
      doc.moveDown(0.6);
      cueSheet(doc, show, 'Cue sheet');
      return;
    }
    const at = new Map();
    for (const c of show.cues) if (c.anchor && c.anchor.line < lines.length) { if (!at.has(c.anchor.line)) at.set(c.anchor.line, []); at.get(c.anchor.line).push(c); }
    const gutter = 150, left = doc.page.margins.left, textX = left + gutter;
    const width = doc.page.width - doc.page.margins.right - textX;
    lines.forEach((raw, i) => {
      const t = clean(raw.replace(/\s+$/, ''));
      const here = at.get(i) || [];
      const start = here.filter((c) => c.anchor.word == null);
      const words = here.filter((c) => c.anchor.word != null);
      doc.font(BODY).fontSize(10.5);
      const h = Math.max(t.trim() ? doc.heightOfString(t, { width }) : 8, start.length * 11);
      if (doc.y + h > doc.page.height - doc.page.margins.bottom - 20) doc.addPage();
      const y = doc.y;
      // cue column
      start.forEach((c, k) => doc.font(MONO).fontSize(7.5).fillColor(AMBER).text(cueTag(c, depts), left, y + k * 11, { width: gutter - 10, lineBreak: false, ellipsis: true }));
      // script text, with word anchors shown as bold amber tags just before the word
      if (t.trim()) {
        const toks = t.split(/(\s+)/);
        let n = -1, first = true;
        const out = [];
        for (const tok of toks) {
          if (/^\s*$/.test(tok)) { out.push({ s: tok }); continue; }
          n++;
          for (const c of words.filter((w) => w.anchor.word === n)) out.push({ s: `[${c.label}] `, tag: true });
          out.push({ s: tok });
        }
        out.forEach((p, k) => {
          const last = k === out.length - 1;
          doc.font(p.tag ? MONO : BODY).fontSize(p.tag ? 8.5 : 10.5).fillColor(p.tag ? AMBER : INK);
          if (first) { doc.text(p.s, textX, y, { width, continued: !last, lineGap: 1 }); first = false; } else doc.text(p.s, { continued: !last });
        });
      } else doc.y = y + h;
      doc.x = left;
      if (doc.y < y + h) doc.y = y + h;
      doc.moveDown(0.15);
    });
    const loose = show.cues.filter((c) => !c.anchor);
    if (loose.length) {
      doc.addPage();
      cueSheet(doc, { ...show, cues: loose }, `Cues not anchored to the script (${loose.length})`);
    }
  });
}

async function reportPdf(show, report) {
  footerTitle = `${show.name || 'Show'} - performance report`;
  return render((doc) => {
    title(doc, show.name || 'Show', 'Performance report');
    if (!report.goCount) { doc.font(BODY).fontSize(11).fillColor(MUTED).text('No cues have been called in the latest run.'); return; }
    const row = (k, v, bold) => {
      const y = doc.y;
      doc.font(bold ? BODYB : BODY).fontSize(10).fillColor(bold ? AMBER : INK).text(clean(k), 54, y, { width: 300 });
      doc.font(bold ? BODYB : MONO).fontSize(bold ? 10 : 9.5).fillColor(bold ? AMBER : INK).text(clean(v), 360, y, { width: 198, align: 'right' });
      doc.x = 54;
      doc.moveDown(0.25);
      doc.save().moveTo(54, doc.y).lineTo(558, doc.y).lineWidth(0.4).stroke(RULE).restore();
      doc.moveDown(0.25);
    };
    row('First GO', when(report.from)); row('Last GO', when(report.to));
    row('Elapsed, first to last GO', fmt(report.elapsedMs)); row('Run time (acts)', fmt(report.runTimeMs), true); row('GO count', String(report.goCount));
    doc.moveDown(0.6);
    heading(doc, 'Acts'); doc.moveDown(0.4);
    if (!report.acts.length) doc.font(BODY).fontSize(10).fillColor(MUTED).text('No act start cues are marked.');
    for (const a of report.acts) {
      row(`${a.name}  (${new Date(a.startedAt).toLocaleTimeString('en-US', { timeStyle: 'short' })} to ${new Date(a.endedAt).toLocaleTimeString('en-US', { timeStyle: 'short' })})${a.note ? '  - ' + a.note : ''}`, fmt(a.durationMs));
    }
    for (const g of report.gaps) row(`Break: ${g.between}`, fmt(g.ms));
    doc.moveDown(0.6);
    heading(doc, 'GOs by caller'); doc.moveDown(0.4);
    for (const [who, n] of Object.entries(report.byWho)) row(who, String(n));
    if (report.failovers.length) {
      doc.moveDown(0.6); heading(doc, 'Failovers'); doc.moveDown(0.4);
      for (const f of report.failovers) row(`${when(f.t)}  ${f.detail || ''}`, f.by || '');
    }
  });
}

module.exports = { callingScriptPdf, reportPdf };
