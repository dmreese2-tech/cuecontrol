'use strict';
// Performance report built from the GO log: act times, run time, who called what.
// Acts are marked on cues: actStart ("Act 1") on the cue whose GO opens the act,
// actEnd on the cue whose GO closes it. Only the latest run (since the last RESET) is used.

function buildReport(entries, cues) {
  const byId = new Map(cues.map((c) => [c.id, c]));
  let from = 0;
  entries.forEach((e, i) => { if (e.type === 'reset') from = i + 1; });
  const run = entries.slice(from);
  const goes = run.filter((e) => e.type === 'go' && e.cue);

  const acts = [];
  let open = null;
  const close = (t, noEnd) => {
    if (!open) return;
    acts.push({ name: open.name, startedAt: open.t, endedAt: t, durationMs: t - open.t, ...(noEnd ? { note: 'no end cue, closed at next act or last GO' } : {}) });
    open = null;
  };
  for (const e of goes) {
    const cue = byId.get(e.cue.id) || {};
    if (cue.actStart) { close(e.t, true); open = { name: cue.actStart, t: e.t }; }
    if (cue.actEnd && open) close(e.t, false);
  }
  if (goes.length) close(goes[goes.length - 1].t, true);

  const gaps = [];
  for (let i = 1; i < acts.length; i++) gaps.push({ between: `${acts[i - 1].name} / ${acts[i].name}`, ms: acts[i].startedAt - acts[i - 1].endedAt });

  const byWho = {};
  for (const e of goes) byWho[e.by] = (byWho[e.by] || 0) + 1;

  return {
    from: goes.length ? goes[0].t : null,
    to: goes.length ? goes[goes.length - 1].t : null,
    goCount: goes.length,
    elapsedMs: goes.length ? goes[goes.length - 1].t - goes[0].t : 0,
    runTimeMs: acts.reduce((n, a) => n + a.durationMs, 0),
    acts,
    gaps,
    byWho,
    failovers: run.filter((e) => e.type === 'failover').map((e) => ({ t: e.t, detail: e.detail, by: e.by })),
  };
}

const fmt = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

function reportCsv(report) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Item', 'Start', 'End', 'Duration']];
  report.acts.forEach((a) => rows.push([a.name, new Date(a.startedAt).toISOString(), new Date(a.endedAt).toISOString(), fmt(a.durationMs)]));
  report.gaps.forEach((g) => rows.push([`Break: ${g.between}`, '', '', fmt(g.ms)]));
  rows.push(['Run time (acts)', '', '', fmt(report.runTimeMs)], ['Elapsed first to last GO', '', '', fmt(report.elapsedMs)], ['GO count', '', '', report.goCount]);
  for (const [who, n] of Object.entries(report.byWho)) rows.push([`GOs by ${who}`, '', '', n]);
  report.failovers.forEach((f) => rows.push(['Failover', new Date(f.t).toISOString(), '', f.detail]));
  return rows.map((r) => r.map(esc).join(',')).join('\n') + '\n';
}

module.exports = { buildReport, reportCsv, fmt };
