'use strict';
// Shows are plain JSON files in a folder. No database, no account, no license.
// Writes are atomic (temp file then rename) so a crash never corrupts a show.

const fs = require('node:fs');
const path = require('node:path');
const { blankShow } = require('./engine');

const slug = (name) =>
  String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'show';

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  file(name) {
    return path.join(this.dir, `${slug(name)}.json`);
  }

  list() {
    return fs.readdirSync(this.dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
  }

  load(name) {
    const raw = fs.readFileSync(this.file(name), 'utf8');
    return { ...blankShow(name), ...JSON.parse(raw) };
  }

  save(show) {
    const target = this.file(show.name);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(show, null, 2));
    fs.renameSync(tmp, target);
    return target;
  }

  logFile(name) {
    return path.join(this.dir, 'logs', `${slug(name)}.jsonl`);
  }

  // Append-only GO log, one JSON object per line.
  appendLog(name, entry) {
    fs.mkdirSync(path.join(this.dir, 'logs'), { recursive: true });
    fs.appendFileSync(this.logFile(name), JSON.stringify(entry) + '\n');
  }

  writeLog(name, entries) {
    fs.mkdirSync(path.join(this.dir, 'logs'), { recursive: true });
    fs.writeFileSync(this.logFile(name), entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : ''));
  }

  readLog(name) {
    try {
      return fs.readFileSync(this.logFile(name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch { return []; }
  }

  exists(name) {
    return fs.existsSync(this.file(name));
  }
}

module.exports = { Store, slug };
