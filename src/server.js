'use strict';
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');
const { Engine, blankShow, normalizeActions } = require('./engine');
const { buildMap, mapCsv, labelled } = require('./cuemap');
const { parseButtons, buttonsCsv, scriptLines, pdfText } = require('./importer');
const { Store } = require('./store');
const { Companion } = require('./companion');
const outputsLib = require('./outputs');
const { Devices } = require('./devices');
const { Cluster } = require('./cluster');
const { importCues, exportCsv, parseScenes, resolveSceneRef, exportScenesCsv } = require('./importer');
const { buildReport, reportCsv } = require('./report');
const { callingScriptPdf, reportPdf } = require('./pdf');
const updates = require('./updates');
const { StatusPoller, normalizeStatus, defaultStatus, migrateNeo } = require('./status');
const APP_VERSION = require('../package.json').version;

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const defaultIsLocal = (req) => LOOPBACK.has(req.socket.remoteAddress);

// A page on another website open in the booth browser must not be able to drive the show.
const crossSite = (req) => {
  const sfs = req.headers['sec-fetch-site'];
  if (sfs && !['same-origin', 'none'].includes(sfs)) return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try { return new URL(origin).host !== req.headers.host; } catch { return true; }
};

const stripCue = ({ actions, ...rest }) => ({ ...rest, hasActions: !!(actions && actions.length) });
const same = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function lanIps() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  return out;
}

function createApp({
  showsDir = path.join(__dirname, '..', 'shows'),
  showName = 'Untitled show',
  fetchImpl,
  updateFetch = fetch, // used only by the optional update check
  isLocal = defaultIsLocal, // the booth computer: full control, no join needed
  onQuit = null, // set by the tray launcher so its menu can stop CueControl cleanly (saves first)
  joinCode,
  node = {}, // { name, role: 'primary'|'standby', peerUrl, secret, selfUrl, timeoutMs, heartbeatMs, auto }
} = {}) {
  if (node.peerUrl && !node.secret) throw new Error('PEER_SECRET is required when a peer node is configured');
  const store = new Store(showsDir);
  let lastUpdate = null; // result of the latest update check, if any
  const devices = new Devices({ code: joinCode });
  let engine;
  let logEntries = [];
  let lastVars = {};
  let saveTimer = null;
  let infoSig = '';
  let closing = null;

  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  const selfUrl = () => {
    if (node.selfUrl) return node.selfUrl;
    const addr = server.address();
    return addr ? `http://${lanIps()[0] || 'localhost'}:${addr.port}` : null;
  };

  // ---- cluster (failover)
  const cluster = new Cluster({
    dir: showsDir, name: node.name, role: node.role, peerUrl: node.peerUrl, secret: node.secret,
    timeoutMs: node.timeoutMs, heartbeatMs: node.heartbeatMs, auto: node.auto, fetchImpl,
    hooks: {
      logCount: () => logEntries.length,
      buildPayload: ({ logFrom, version }) => {
        const replace = logFrom === 0 || logFrom > logEntries.length;
        const from = replace ? 0 : logFrom;
        return { version, show: engine.show, devices: devices.dump(), code: devices.code, logFrom: from, replace, log: logEntries.slice(from) };
      },
      applyPayload: (p) => {
        const sameShow = p.show.name === engine.show.name;
        engine.adopt(p.show);
        devices.restore(p.devices, p.code);
        if (p.replace || !sameShow) {
          if (!p.replace) { logEntries = []; store.writeLog(engine.show.name, []); return { need: 'full', logCount: 0 }; }
          logEntries = p.log.slice();
          store.writeLog(engine.show.name, logEntries);
          broadcastAdmin({ type: 'log-reset', entries: logEntries });
        } else if (p.logFrom === logEntries.length) {
          for (const e of p.log) { logEntries.push(e); store.appendLog(engine.show.name, e); broadcastAdmin({ type: 'log', entry: e }); }
        } else {
          return { need: 'full', logCount: logEntries.length };
        }
        broadcastState();
        return { version: p.version, logCount: logEntries.length };
      },
    },
  });

  const recordLog = (e) => {
    const entry = { t: Date.now(), ...e };
    logEntries.push(entry);
    try { store.appendLog(engine.show.name, entry); } catch { /* logging must never stop a show */ }
    broadcastAdmin({ type: 'log', entry });
    cluster.bump();
  };

  cluster.on('role', ({ role, epoch, reason, changed }) => {
    if (!changed) return;
    engine.cancelFollow();
    lastVars = {}; // a new primary re-pushes everything to Companion
    if (role === 'primary') recordLog({ type: 'failover', by: cluster.name, cue: null, detail: `${cluster.name} is now PRIMARY (epoch ${epoch}): ${reason}` });
    broadcastState();
    pushVars();
  });

  const useEngine = (show) => {
    if (engine) engine.removeAllListeners();
    engine = new Engine(show);
    engine.show.inboundKey ||= crypto.randomBytes(6).toString('hex'); // lets Companion buttons call GO from another machine
    engine.show.status ||= defaultStatus(); // shows saved before read-back existed
    logEntries = store.readLog(engine.show.name);
    wire();
  };
  const companion = new Companion(() => engine.show.companion, fetchImpl);
  // Optional Upstage screens: the Prompter (teleprompter) and Cue Flash. Same rule as Companion: never in the way of GO.
  const outputs = new outputsLib.Outputs(() => engine.show.outputs, fetchImpl);
  const outputExtra = (cue) => {
    const d = engine.dept(cue.dept);
    const sceneId = cue.scene || engine.sceneIdAt(engine.cues.indexOf(cue));
    const sc = (engine.show.scenes || []).find((x) => x.id === sceneId);
    return { dept: d ? d.name : '', scene: sc ? `${sc.number || ''} ${sc.title || ''}`.trim() : '' };
  };
  const poller = new StatusPoller({ getCfg: () => migrateNeo(engine.show.status || (engine.show.status = defaultStatus())), getCompanion: () => engine.show.companion, isPrimary: () => cluster.isPrimary, fetchImpl });

  // ---- middleware
  app.use((req, res, next) => { // phones talk to either node directly, so allow cross-origin with a token
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '5mb' }));
  app.use(express.text({ type: ['text/csv', 'text/plain'], limit: '5mb' }));
  app.get('/favicon.ico', (req, res) => res.sendStatus(204));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  // Recent calls to the run controls from anything that is not the booth or a joined phone (i.e. Companion), so a wrong key,
  // wrong address or wrong method can be seen in Setup instead of guessed at.
  const inboundLog = [];
  app.use((req, res, next) => {
    if (!/^\/api\/(go|back|reset|variables|message)\b/.test(req.path)) return next();
    res.on('finish', () => {
      const hasKey = new URL(req.url, 'http://x').searchParams.has('key');
      const local = (() => { try { return isLocal(req); } catch { return false; } })();
      if (local && !hasKey) return; // the booth itself
      if (req.headers.authorization || new URL(req.url, 'http://x').searchParams.has('token')) return; // a joined phone
      inboundLog.unshift({ t: Date.now(), method: req.method, path: req.path, from: String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''), keyGiven: hasKey, status: res.statusCode });
      if (inboundLog.length > 30) inboundLog.pop();
    });
    next();
  });

  // ---- who is asking
  const tokenOf = (req) => {
    const h = req.headers.authorization;
    if (h && h.startsWith('Bearer ')) return h.slice(7);
    return new URL(req.url, 'http://x').searchParams.get('token');
  };
  const whoIs = (req) => {
    if (isLocal(req) && !crossSite(req)) return { kind: 'admin' };
    const device = devices.fromToken(tokenOf(req));
    if (device) return { kind: 'device', deviceId: device.id };
    const key = new URL(req.url, 'http://x').searchParams.get('key');
    if (key && same(key, engine.show.inboundKey)) return { kind: 'key' };
    return null;
  };
  const deviceOf = (who) => (who && who.kind === 'device' ? devices.byId.get(who.deviceId) : null);
  const byName = (who) => (who.kind === 'admin' ? 'booth' : who.kind === 'key' ? 'companion' : (deviceOf(who) || {}).name || 'device');
  const allowed = (level, who) => {
    if (!who) return false;
    if (who.kind === 'admin') return true;
    const dev = deviceOf(who);
    if (level === 'read') return !!dev;
    if (level === 'call') return who.kind === 'key' || (!!dev && dev.role === 'caller');
    if (level === 'vars') return who.kind === 'key' || !!dev;
    return false; // 'admin'
  };
  const needPrimary = () => {
    if (cluster.isPrimary) return;
    throw Object.assign(new Error('This node is STANDBY and cannot make changes'), { status: 409, code: 'NOT_PRIMARY', primary: cluster.peerUrl });
  };

  // K10: a caller can be barred from calling cues that fire Companion buttons (the booth or a permitted caller does that)
  const goFiresCompanion = () => {
    const c = engine.cues[engine.nextRun(engine.show.position.standby)];
    if (!c) return false;
    const has = (x) => !!(x.actions && x.actions.length);
    return has(c) || engine.childrenOf(c.id).some(has);
  };
  const companionDenied = (who) => { const d = deviceOf(who); return !!d && d.companion === false && goFiresCompanion(); };

  const pending = () => engine.manualPending().map((c) => ({ id: c.id, label: c.label, name: c.name, dept: c.dept, notes: c.notes }));

  // ---- what each kind of device is allowed to see
  const vars = () => {
    const s = engine.snapshot();
    return {
      cc_current_label: s.current ? s.current.label : '', cc_current_name: s.current ? s.current.name : '',
      cc_standby_label: s.standby ? s.standby.label : '', cc_standby_name: s.standby ? s.standby.name : '',
      cc_scene: s.scene.current ? `${s.scene.current.number} ${s.scene.current.title}`.trim() : '',
      cc_next_scene: s.scene.next ? `${s.scene.next.number} ${s.scene.next.title}`.trim() : '',
      cc_mode: engine.show.mode,
      cc_node_role: cluster.isPrimary ? 'PRIMARY' : 'STANDBY', // what the node you asked is
      cc_in_control: cluster.name,                             // pushed by whichever node is primary
    };
  };
  const pushVars = () => {
    const c = engine.show.companion;
    if (!cluster.isPrimary || !c.enabled || !c.pushVariables) return;
    const now = vars();
    for (const [k, v] of Object.entries(now)) if (lastVars[k] !== v) companion.setVariable(k, v);
    lastVars = now;
  };

  const nodeInfo = () => cluster.info(selfUrl());

  function viewFor(who) {
    const snap = engine.snapshot();
    const { show } = snap;
    if (who.kind === 'admin') {
      return { ...snap, status: poller.view(), show: { ...snap.show, script: { rev: (engine.show.script || {}).rev || 0, count: engine.scriptLines.length } }, role: 'admin', manualPending: pending(), node: nodeInfo(), currentId: snap.current && snap.current.id, standbyId: snap.standby && snap.standby.id, companionStatus: companion.status, outputStatus: outputs.status, shows: store.list() };
    }
    const dev = deviceOf(who);
    const base = { name: show.name, mode: show.mode, departments: show.departments, scenes: show.scenes };
    const cueIdx = (c) => engine.cues.indexOf(c);
    if (dev.role === 'operator') {
      const mine = (c) => (c && c.dept === dev.dept ? stripCue(c) : null);
      const standbyI = snap.position.standby;
      const nextMine = engine.cues.find((c, i) => c.dept === dev.dept && i >= standbyI && (!c.parent || cueIdx(engine.cues.find((p) => p.id === c.parent)) >= standbyI));
      return {
        status: poller.view(), role: 'operator', dept: dev.dept, deviceName: dev.name, node: nodeInfo(), companionBlocked: companionDenied(who), manualPending: pending().filter((c) => c.dept === dev.dept),
        show: { ...base, cues: engine.cues.filter((c) => c.dept === dev.dept).map(stripCue) },
        previous: mine(snap.previous), current: mine(snap.current), standby: mine(snap.standby),
        currentId: mine(snap.current) && snap.current.id, standbyId: mine(snap.standby) && snap.standby.id,
        currentLabel: snap.current ? snap.current.label : null, standbyLabel: snap.standby ? snap.standby.label : null,
        nextMine: nextMine ? stripCue(nextMine) : null, scene: snap.scene,
      };
    }
    return {
      status: poller.view(), role: dev.role, deviceName: dev.name, node: nodeInfo(), companionBlocked: companionDenied(who), manualPending: pending(),
      show: { ...base, cues: engine.cues.map(stripCue) },
      previous: snap.previous && stripCue(snap.previous), current: snap.current && stripCue(snap.current),
      standby: snap.standby && stripCue(snap.standby), upcoming: snap.upcoming.map(stripCue),
      currentId: snap.current && snap.current.id, standbyId: snap.standby && snap.standby.id, scene: snap.scene, manualPending: pending(),
    };
  }

  // ---- sockets
  const whoOfSocket = (ws) => {
    if (ws.admin) return { kind: 'admin' };
    return devices.byId.has(ws.deviceId) ? { kind: 'device', deviceId: ws.deviceId } : null;
  };
  const eachClient = (fn) => {
    for (const ws of wss.clients) {
      if (ws.readyState !== 1) continue;
      const who = whoOfSocket(ws);
      if (!who) { ws.close(4401, 'removed'); continue; }
      fn(ws, who);
    }
  };
  const send = (ws, msg) => ws.send(JSON.stringify(msg));
  const broadcastState = () => eachClient((ws, who) => send(ws, { type: 'state', state: viewFor(who) }));
  poller.on('update', (view) => eachClient((ws) => send(ws, { type: 'status', status: view })));
  const broadcastAdmin = (msg) => eachClient((ws, who) => { if (who.kind === 'admin') send(ws, msg); });

  wss.on('connection', (ws, req) => {
    const who = whoIs(req);
    if (!who || who.kind === 'key') return ws.close(4401, 'unauthorized');
    if (who.kind === 'admin') ws.admin = true; else ws.deviceId = who.deviceId;
    send(ws, { type: 'state', state: viewFor(who) });
  });

  // Tell every screen when the node link changes (heartbeat lost, restored, role flipped).
  const linkWatch = setInterval(() => {
    const i = cluster.info();
    const sig = JSON.stringify([i.role, i.epoch, i.link, i.peer.reachable, i.peer.role, i.auto, i.noPrimaryYet]);
    if (sig !== infoSig) { infoSig = sig; broadcastState(); }
  }, 250);
  linkWatch.unref();

  // ---- engine wiring (re-run when the show is swapped)
  function wire() {
    engine.on('change', () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => store.save(engine.show), 200);
      if (cluster.isPrimary) cluster.bump(); // standby replicates; only the primary originates changes
      broadcastState();
      pushVars();
    });
    engine.on('log', (e) => {
      recordLog(e);
      // Back and Reset can press Companion buttons too (Setup, Companion). Primary only, and never in the way of the action itself.
      if ((e.type === 'back' || e.type === 'reset') && cluster.isPrimary) {
        try { companion.fireList(e.type === 'back' ? engine.show.companion.onBack : engine.show.companion.onReset, { id: e.type, label: e.type === 'back' ? 'Back' : 'Reset' }); } catch (err) { broadcastAdmin({ type: 'companion-result', ok: false, error: err.message }); }
        try { if (e.type === 'back') outputs.back(); else outputs.reset(); } catch (err) { broadcastAdmin({ type: 'output-result', ok: false, error: err.message }); }
      }
    });
    engine.on('fire', (cue, meta) => {
      const msg = { type: 'fired', cue: { id: cue.id, label: cue.label, name: cue.name, dept: cue.dept, manual: !!cue.manual, notes: cue.notes }, group: meta && meta.group ? meta.group.label : null };
      eachClient((ws, who) => {
        const dev = deviceOf(who);
        if (!dev || dev.role !== 'operator' || dev.dept === cue.dept) send(ws, msg);
      });
      // Companion is optional and asynchronous: it can never delay or break GO.
      try { companion.fire(cue); } catch (err) { broadcastAdmin({ type: 'companion-result', ok: false, error: err.message }); }
      // Prompter and Cue Flash: primary only, asynchronous, never in the way of GO.
      if (cluster.isPrimary) { try { outputs.fireCue(cue, meta || {}, outputExtra(cue)); } catch (err) { broadcastAdmin({ type: 'output-result', ok: false, error: err.message }); } }
    });
  }

  useEngine(store.exists(showName) ? store.load(showName) : blankShow(showName));
  companion.on('result', (r) => broadcastAdmin({ type: 'companion-result', ...r }));
  companion.on('status', () => broadcastAdmin({ type: 'state', state: viewFor({ kind: 'admin' }) }));
  outputs.on('result', (r) => broadcastAdmin({ type: 'output-result', ...r }));
  outputs.on('status', () => broadcastAdmin({ type: 'state', state: viewFor({ kind: 'admin' }) }));

  // ---- routes
  const h = (level, fn, opts = {}) => async (req, res) => {
    try {
      const who = whoIs(req);
      if (!allowed(level, who)) return res.status(who ? 403 : 401).json({ error: who ? 'Not allowed for this device' : 'Join the show first' });
      if (!opts.standbyOk) needPrimary();
      const out = await fn(req, res, who);
      if (!res.headersSent) res.json(out === undefined ? { ok: true } : out);
    } catch (e) {
      const status = e.status || (/^Show mode/.test(e.message) ? 409 : 400);
      if (!res.headersSent) res.status(status).json({ error: e.message, ...(e.code && { code: e.code, primary: e.primary }) });
    }
  };
  const ok = { standbyOk: true };

  // Join (public, rate limited by IP; must happen on the primary so tokens are issued there)
  app.post('/api/join', async (req, res) => {
    try {
      needPrimary();
      const device = devices.join(req.body.code, req.body.name, req.socket.remoteAddress);
      cluster.bump();
      broadcastAdmin({ type: 'devices', devices: devices.list() });
      const { token, ...pub } = device;
      res.json({ token, device: pub, node: nodeInfo() });
    } catch (e) { res.status(e.status || 400).json({ error: e.message, ...(e.code && { code: e.code, primary: e.primary }) }); }
  });

  // Used only by the Windows tray launcher (it starts CueControl with CUECONTROL_TRAY=1): save and exit cleanly.
  app.post('/api/quit', h('admin', (req, res) => {
    if (!onQuit) throw Object.assign(new Error('Not available'), { status: 404 });
    setImmediate(onQuit);
    return { ok: true };
  }, ok));

  // Public: which node is this and is it in control? (phones use this to find the primary)
  app.get('/api/node', (req, res) => res.json({ name: cluster.name, role: cluster.role, epoch: cluster.epoch, selfUrl: selfUrl(), peerUrl: cluster.peerUrl }));

  app.get('/api/me', h('read', (req, res, who) => {
    if (who.kind === 'admin') return { role: 'admin', node: nodeInfo() };
    const d = deviceOf(who);
    return { role: d.role, dept: d.dept, name: d.name, companion: d.companion !== false, node: nodeInfo() };
  }, ok));
  app.get('/api/state', h('read', (req, res, who) => viewFor(who), ok));
  app.get('/api/variables', h('vars', () => vars(), ok));

  // Run controls. GET and POST both work so a Companion Generic HTTP button can call them.
  for (const m of ['get', 'post']) {
    app[m]('/api/go', h('call', (req, res, who) => {
      if (companionDenied(who)) throw Object.assign(new Error('This cue triggers Companion buttons. Ask the booth to call it.'), { status: 403, code: 'COMPANION_DENIED' });
      return { fired: engine.go(byName(who)) };
    }));
    app[m]('/api/back', h('call', (req, res, who) => ({ standby: engine.back(byName(who)) })));
    app[m]('/api/reset', h('call', (req, res, who) => { engine.reset(byName(who)); }));
  }
  // A8: any joined device can confirm a manual cue is done (it changes no cue position)
  app.post('/api/done/:id', h('read', (req, res, who) => ({ done: engine.markDone(req.params.id, byName(who)).id })));
  app.post('/api/standby/:id', h('call', (req, res, who) => ({ standby: engine.setStandby(req.params.id, byName(who)) })));

  // Messages to the crew (all, or one department). GET and POST both work, and the text can be in the query
  // (/api/message?key=...&text=Standby&dept=lx), so a Companion button needs no body. Presets are numbered 1, 2, 3...
  const sendMessage = (rawText, rawDept, from) => {
    const text = String(rawText || '').trim().slice(0, 200);
    if (!text) throw new Error('Message is empty');
    const dept = rawDept || null;
    if (dept && !engine.dept(dept)) throw new Error(`Unknown department "${dept}"`);
    recordLog({ type: 'message', by: from, cue: null, detail: `${dept || 'all'}: ${text}` });
    eachClient((ws, w) => {
      const dev = deviceOf(w);
      if (dept && dev && dev.role === 'operator' && dev.dept !== dept) return;
      send(ws, { type: 'message', text, from, dept });
    });
  };
  for (const m of ['get', 'post']) {
    app[m]('/api/message', h('call', (req, res, who) => { const q = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) }; sendMessage(q.text, q.dept, byName(who)); }));
    app[m]('/api/message/preset/:n', h('call', (req, res, who) => {
      const list = engine.show.messages || [];
      const p = list[Number(req.params.n) - 1];
      if (!p) throw new Error(`There is no message preset ${req.params.n}. Presets are numbered from 1 in Setup, Messages from Companion.`);
      sendMessage(p.text, p.dept, byName(who));
      return { sent: p.name || p.text };
    }));
  }
  app.put('/api/messages', h('admin', (req) => {
    const list = Array.isArray(req.body && req.body.messages) ? req.body.messages : null;
    if (!list) throw new Error('Messages must be a list');
    if (list.length > 20) throw new Error('At most 20 message presets');
    engine.show.messages = list.map((x, i) => {
      const text = String(x.text || '').trim().slice(0, 200);
      if (!text) throw new Error(`Preset ${i + 1}: the message is empty`);
      const dept = x.dept || '';
      if (dept && !engine.dept(dept)) throw new Error(`Preset ${i + 1}: unknown department "${dept}"`);
      return { name: String(x.name || '').trim().slice(0, 40) || text.slice(0, 24), text, dept };
    });
    engine.changed('messages');
    return engine.show.messages;
  }));

  // Editing (booth only; locked in show mode)
  app.post('/api/cues', h('admin', (req) => ({ cue: engine.addCue(req.body.fields, req.body.index) })));
  app.patch('/api/cues/:id', h('admin', (req) => ({ cue: engine.updateCue(req.params.id, req.body) })));
  app.delete('/api/cues/:id', h('admin', (req) => { engine.removeCue(req.params.id); }));
  app.post('/api/cues/:id/move', h('admin', (req) => { engine.moveCue(req.params.id, Number(req.body.index)); }));
  // Press one Companion button now (the editor's Test button). Honours dry run. Nothing is saved.
  // K7: cue numbers shared with the Companion buttons they fire
  app.get('/api/companion/map', h('admin', () => buildMap(engine.cues), ok));
  app.get('/api/companion/map.csv', h('admin', (req, res) => { res.type('text/csv').send(mapCsv(buildMap(engine.cues))); }, ok));
  app.post('/api/companion/label-buttons', h('admin', () => {
    const { changes, skippedShared } = labelled(engine.cues);
    for (const c of changes) engine.updateCue(c.id, { actions: c.actions });
    return { relabelled: changes.length, skippedShared };
  }));
  // S1 to S3: script prompt book
  app.get('/api/script', h('admin', () => engine.show.script || { rev: 0, lines: [] }, ok));
  app.put('/api/script', h('admin', async (req) => {
    let text = req.body.text;
    if (req.body.pdfBase64) text = await pdfText(Buffer.from(String(req.body.pdfBase64), 'base64'));
    if (typeof text !== 'string' || !text.trim()) throw new Error('Paste the script text or choose a .txt or .pdf file');
    return engine.setScript(scriptLines(text));
  }));
  app.delete('/api/script', h('admin', () => engine.setScript([])));

  // K9: library of known Companion buttons
  app.get('/api/companion/buttons.csv', h('admin', (req, res) => { res.type('text/csv').send(buttonsCsv(engine.show.companion.buttons || [])); }, ok));
  app.put('/api/companion/buttons', h('admin', (req) => {
    const incoming = parseButtons(req.body.text);
    const key = (b) => `${b.page}/${b.row}/${b.column}`;
    let list = incoming;
    if (req.body.append) { const have = new Set(incoming.map(key)); list = [...incoming, ...(engine.show.companion.buttons || []).filter((b) => !have.has(key(b)))]; }
    list.sort((a, b) => a.page - b.page || a.row - b.row || a.column - b.column);
    engine.show.companion.buttons = list;
    engine.changed('companion');
    return { count: list.length };
  }));
  // add every button position the cues already use that the list does not know yet
  app.post('/api/companion/buttons/learn', h('admin', () => {
    const list = [...(engine.show.companion.buttons || [])];
    const key = (b) => `${b.page}/${b.row}/${b.column}`;
    const have = new Set(list.map(key));
    let added = 0;
    for (const c of engine.cues) for (const a of c.actions || []) {
      if (have.has(key(a))) continue;
      have.add(key(a)); added++;
      list.push({ page: a.page, row: a.row, column: a.column, name: String(a.label || '').slice(0, 60) });
    }
    list.sort((a, b) => a.page - b.page || a.row - b.row || a.column - b.column);
    engine.show.companion.buttons = list;
    engine.changed('companion');
    return { added, count: list.length };
  }));
  app.post('/api/companion/press', h('admin', async (req) => companion.press(normalizeActions([req.body || {}])[0])));
  app.put('/api/departments', h('admin', (req) => { engine.setDepartments(req.body); }));
  app.post('/api/mode', h('admin', (req) => { engine.setMode(req.body.mode); }));
  // Scenes come from the tech desk. Link them to cues by each scene's "start cue" label (e.g. L12),
  // the cue column "Scene", or leave cues alone and keep existing links that are still valid.
  const linkScenes = (scenes) => {
    const starts = scenes.filter((sc) => sc.startCue).map((sc) => {
      const cue = engine.cues.find((c) => c.label.toLowerCase() === sc.startCue.toLowerCase());
      return cue ? { sceneId: sc.id, fromCueId: cue.id } : null;
    }).filter(Boolean);
    const missing = scenes.filter((sc) => sc.startCue && !starts.some((m) => m.sceneId === sc.id)).map((sc) => sc.startCue);
    if (starts.length) engine.assignScenes(starts);
    return missing;
  };
  const strip = (scenes) => scenes.map(({ startCue, ...rest }) => rest);
  app.post('/api/import', h('admin', (req) => {
    const { text, format, mapping, replace = true, scenesText } = req.body;
    let scenes = null;
    if (scenesText) scenes = parseScenes(scenesText, req.body.scenesFormat);
    else if (/^\s*\{/.test(text || '')) { try { const d = JSON.parse(text); if (Array.isArray(d.scenes)) scenes = parseScenes(JSON.stringify(d.scenes), 'json'); } catch { /* importCues reports it */ } }
    const cues = importCues(text, { format, mapping, departments: engine.show.departments });
    const known = scenes || engine.show.scenes;
    for (const c of cues) c.scene = resolveSceneRef(c.scene, known);
    if (scenes) engine.setScenes(strip(scenes));
    if (replace) engine.replaceCues(cues); else cues.forEach((c) => engine.addCue(c));
    let missingStartCues = [];
    if (scenes && !cues.some((c) => c.scene)) missingStartCues = linkScenes(scenes);
    return { imported: cues.length, scenes: scenes ? scenes.length : undefined, missingStartCues };
  }));
  app.post('/api/import/scenes', h('admin', (req) => {
    const scenes = parseScenes(req.body.text, req.body.format);
    engine.setScenes(strip(scenes));
    const missingStartCues = linkScenes(scenes);
    return { scenes: scenes.length, missingStartCues };
  }));
  app.put('/api/scenes', h('admin', (req) => { engine.setScenes(req.body); }));
  app.get('/api/scenes.csv', h('admin', (req, res) => { res.type('text/csv').send(exportScenesCsv(engine.show)); }, ok));
  app.get('/api/export.csv', h('admin', (req, res) => { res.type('text/csv').send(exportCsv(engine.show)); }, ok));
  app.get('/api/export.json', h('admin', (req, res) => { res.json(engine.show); }, ok));

  // GO log and performance report
  app.get('/api/log', h('admin', () => ({ entries: logEntries }), ok));
  app.get('/api/log.csv', h('admin', (req, res) => {
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = logEntries.map((e) => [new Date(e.t).toISOString(), e.type, e.cue ? e.cue.label : '', e.cue ? e.cue.name : e.detail || '', e.by].map(esc).join(','));
    res.type('text/csv').send(['Time,Action,Cue,Name or detail,By', ...rows].join('\n') + '\n');
  }, ok));
  app.get('/api/report', h('admin', () => buildReport(logEntries, engine.cues), ok));
  app.get('/api/report.pdf', h('admin', async (req, res) => {
    res.type('application/pdf').set('Content-Disposition', 'attachment; filename="performance-report.pdf"').send(await reportPdf(engine.show, buildReport(logEntries, engine.cues)));
  }, ok));
  app.get('/api/script.pdf', h('admin', async (req, res) => {
    res.type('application/pdf').set('Content-Disposition', 'attachment; filename="calling-script.pdf"').send(await callingScriptPdf(engine.show));
  }, ok));
  app.get('/api/report.csv', h('admin', (req, res) => { res.type('text/csv').send(reportCsv(buildReport(logEntries, engine.cues))); }, ok));

  // O5: optional update check (off by default; node-local, not part of the show)
  app.get('/api/update', h('admin', () => ({ ...updates.loadSettings(showsDir), version: APP_VERSION, last: lastUpdate }), ok));
  app.put('/api/update', h('admin', (req) => { const s = updates.normalize(req.body || {}); updates.saveSettings(showsDir, s); return { ...s, version: APP_VERSION }; }, ok));
  app.post('/api/update/check', h('admin', async (req) => {
    const s = updates.loadSettings(showsDir);
    const url = req.body && req.body.url ? String(req.body.url).trim() : s.url;
    lastUpdate = await updates.check({ url, current: APP_VERSION, fetchImpl: updateFetch });
    return lastUpdate;
  }, ok));

  const checkForUpdate = async () => { lastUpdate = await updates.check({ url: updates.loadSettings(showsDir).url, current: APP_VERSION, fetchImpl: updateFetch }); return lastUpdate; };

  // Read-back from Companion: config, live view and a test that shows exactly what Companion answered
  app.get('/api/status', h('read', () => poller.view(), ok));
  app.put('/api/status', h('admin', (req) => {
    engine.show.status = normalizeStatus(req.body, engine.show.status);
    engine.changed('status');
    poller.tick();
    return engine.show.status;
  }));
  app.post('/api/status/test', h('admin', async () => ({ ...(await poller.test(await companion.connections())), neo: poller.neoOn() ? poller.neo.view() : null }), ok));

  // Companion settings (optional output)
  app.put('/api/companion', h('admin', (req) => {
    const { enabled, host, port, apiMode, timeoutMs, pushVariables, dryRun } = req.body;
    Object.assign(engine.show.companion, {
      ...(enabled !== undefined && { enabled: !!enabled }),
      ...(host && { host: String(host) }),
      ...(port && { port: Number(port) }),
      ...(apiMode && { apiMode }),
      ...(timeoutMs && { timeoutMs: Number(timeoutMs) }),
      ...(pushVariables !== undefined && { pushVariables: !!pushVariables }),
      ...(dryRun !== undefined && { dryRun: !!dryRun }),
    });
    lastVars = {};
    engine.changed('companion');
  }));
  // Companion buttons pressed whenever Back or Reset is used in CueControl: { onBack: [...], onReset: [...] }
  app.put('/api/companion/transport', h('admin', (req) => {
    const b = req.body || {};
    const next = {};
    if ('onBack' in b) next.onBack = normalizeActions(b.onBack);
    if ('onReset' in b) next.onReset = normalizeActions(b.onReset);
    Object.assign(engine.show.companion, next);
    engine.changed('companion');
    return { onBack: engine.show.companion.onBack || [], onReset: engine.show.companion.onReset || [] };
  }));
  app.post('/api/companion/test', h('admin', () => companion.test(engine.show.companion.pushVariables ? Object.keys(vars()) : []), ok));
  app.get('/api/companion/dryrun', h('admin', () => ({ calls: companion.dryLog }), ok));

  // Upstage Prompter and Cue Flash settings (optional outputs)
  app.put('/api/outputs/prompter', h('admin', (req) => {
    const o = engine.show.outputs;
    o.prompter = outputsLib.normalizePrompterSettings(o.prompter, req.body || {});
    engine.changed('outputs');
    return o.prompter;
  }));
  app.put('/api/outputs/cueflash', h('admin', (req) => {
    const o = engine.show.outputs;
    const b = { ...(req.body || {}) };
    if (b.everyGoDept && !engine.dept(b.everyGoDept)) throw new Error(`Unknown department "${b.everyGoDept}"`);
    o.cueflash = outputsLib.normalizeFlashSettings(o.cueflash, b);
    engine.changed('outputs');
    return o.cueflash;
  }));
  app.post('/api/outputs/:target/test', h('admin', (req) => {
    if (!['prompter', 'cueflash'].includes(req.params.target)) throw Object.assign(new Error('Unknown output'), { status: 404 });
    return outputs.test(req.params.target);
  }, ok));
  // Send one Prompter command or Cue Flash message now, from Setup. Works with the output switched off, so it can be tried first.
  app.post('/api/outputs/prompter/send', h('admin', async (req) => {
    outputsLib.parsePrompterCommand((req.body || {}).command); // a plain error for a typo
    return outputs.prompter((req.body || {}).command, { id: 'test', label: 'Test' }, { force: true });
  }, ok));
  app.post('/api/outputs/cueflash/send', h('admin', async (req) => {
    const b = req.body || {};
    const action = b.action === 'clear' ? { action: 'clear' } : outputsLib.normalizeFlashCue({ action: b.action || 'flash', ...b });
    return outputs.cueflash(action, { id: 'test', label: 'Test' }, { force: true });
  }, ok));
  // The show's prompt book, sent to the Prompter as its script. Act and scene lines become Prompter sections.
  app.post('/api/outputs/prompter/script', h('admin', async () => {
    const p = engine.show.outputs.prompter;
    const isHead = (t) => /^\s*(act|scene|prologue|epilogue|interlude|intermission)\b/i.test(t);
    const text = outputsLib.scriptForPrompter(engine.scriptLines, engine.cues, { withCues: !!p.scriptCues, isHead });
    const r = await outputs.sendScript(engine.show.name, text);
    if (!r.ok) throw new Error(r.error);
    return { ok: true, words: (r.data && r.data.words) || 0 };
  }, ok));
  app.get('/api/outputs/dryrun', h('admin', () => ({ calls: outputs.dryLog }), ok));

  app.get('/api/inbound/log', h('admin', () => ({ calls: inboundLog }), ok));

  // Crew devices
  app.get('/api/join-info', h('admin', async () => {
    const addr = server.address();
    const ips = lanIps();
    const urls = (ips.length ? ips : ['localhost']).map((ip) => `http://${ip}:${addr.port}/crew.html?code=${devices.code}`);
    return { code: devices.code, urls, qrSvg: await QRCode.toString(urls[0], { type: 'svg', margin: 1 }), inboundKey: engine.show.inboundKey };
  }, ok));
  app.get('/api/devices', h('admin', () => ({ devices: devices.list() }), ok));
  app.patch('/api/devices/:id', h('admin', (req) => {
    devices.update(req.params.id, req.body, (d) => !!engine.dept(d));
    cluster.bump();
    broadcastAdmin({ type: 'devices', devices: devices.list() });
    broadcastState();
  }));
  app.delete('/api/devices/:id', h('admin', (req) => {
    devices.remove(req.params.id);
    cluster.bump();
    broadcastAdmin({ type: 'devices', devices: devices.list() });
    broadcastState(); // closes the removed device's sockets
  }));

  // Shows
  app.get('/api/shows', h('admin', () => ({ shows: store.list() }), ok));
  app.post('/api/shows', h('admin', (req) => {
    engine.assertEditable();
    store.save(engine.show);
    useEngine(blankShow(req.body.name));
    store.save(engine.show);
    engine.changed('show');
  }));
  app.post('/api/shows/load', h('admin', (req) => {
    engine.assertEditable();
    store.save(engine.show);
    useEngine(store.load(req.body.name));
    engine.changed('show');
  }));

  // ---- failover controls (booth of either node)
  app.post('/api/failover/force', h('admin', async () => {
    await cluster.force();
    return { node: nodeInfo() };
  }, ok));
  app.post('/api/failover/handoff', h('admin', async () => {
    await cluster.handoff();
    return { node: nodeInfo() };
  }, ok));
  app.put('/api/failover/config', h('admin', (req) => {
    if (req.body.auto !== undefined) cluster.auto = !!req.body.auto;
    if (req.body.timeoutMs) cluster.timeoutMs = Math.max(500, Number(req.body.timeoutMs));
    broadcastState();
    return { node: nodeInfo() };
  }, ok));

  // ---- peer protocol (shared secret, never exposed to phones)
  const peer = (fn) => (req, res) => {
    if (!cluster.enabled) return res.status(404).json({ error: 'No peer configured' });
    if (!same(req.headers['x-peer-secret'] || '', cluster.secret)) return res.status(401).json({ error: 'Bad peer secret' });
    try { const r = fn(req.body || {}); res.status(r.status).json(r.body); } catch (e) { res.status(400).json({ error: e.message }); }
  };
  app.get('/peer/status', peer(() => cluster.handleStatus()));
  app.post('/peer/sync', peer((b) => cluster.handleSync(b)));
  app.post('/peer/demote', peer((b) => cluster.handleDemote(b)));
  app.post('/peer/promote', peer((b) => cluster.handlePromote(b)));

  return {
    app, server, wss, companion, outputs, poller, store, devices, cluster, showsDir, checkForUpdate,
    get engine() { return engine; },
    get logEntries() { return logEntries; },
    start: () => { poller.start(); return cluster.start(); }, // call after server.listen
    close: () => (closing ||= new Promise((resolve) => {
      clearTimeout(saveTimer);
      clearInterval(linkWatch);
      cluster.stop();
      poller.stop();
      engine.cancelFollow();
      try { store.save(engine.show); } catch { /* ignore on shutdown */ }
      for (const ws of wss.clients) ws.terminate();
      wss.close(() => { server.closeAllConnections && server.closeAllConnections(); server.close(resolve); });
    })),
  };
}

if (require.main === module) {
  const e = process.env;
  const port = Number(e.PORT) || 3000;
  let ctl;
  ctl = createApp({
    onQuit: e.CUECONTROL_TRAY === '1' ? () => ctl.close().then(() => process.exit(0)) : null,
    showsDir: e.SHOWS_DIR || undefined,
    showName: e.SHOW || 'Untitled show',
    node: {
      name: e.NODE_NAME, role: e.ROLE === 'standby' ? 'standby' : 'primary', peerUrl: e.PEER || null, secret: e.PEER_SECRET || '',
      selfUrl: e.SELF_URL || null, timeoutMs: Number(e.FAILOVER_TIMEOUT_MS) || 3000, heartbeatMs: Number(e.HEARTBEAT_MS) || 500,
      auto: e.AUTO_FAILOVER !== 'off',
    },
  });
  ctl.server.listen(port, '0.0.0.0', async () => {
    await ctl.start();
    console.log(`CueControl booth: http://localhost:${port}  [${ctl.cluster.name}, ${ctl.cluster.role.toUpperCase()}, epoch ${ctl.cluster.epoch}]`);
    console.log(`Crew join code ${ctl.devices.code} (changes every launch)`);
    for (const ip of lanIps()) console.log(`Crew URL: http://${ip}:${port}/crew.html?code=${ctl.devices.code}`);
    console.log(`Companion inbound key: ${ctl.engine.show.inboundKey}  e.g. http://<this-machine>:${port}/api/go?key=${ctl.engine.show.inboundKey}`);
    // Optional update check: only when switched on in Setup, once, a few seconds after start. Failure is silent.
    const upd = updates.loadSettings(ctl.showsDir);
    if (upd.enabled && upd.url) {
      setTimeout(async () => {
        const r = await ctl.checkForUpdate();
        if (r && r.ok && r.available) console.log(`Update available: CueControl ${r.latest} (this is ${r.current}). ${r.url || ''}`);
      }, 8000).unref();
    }
    if (ctl.cluster.enabled) console.log(`Peer: ${ctl.cluster.peerUrl}  auto failover ${ctl.cluster.auto ? 'ON' : 'OFF'} after ${ctl.cluster.timeoutMs}ms`);
  });
  const stop = () => ctl.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = { createApp };
