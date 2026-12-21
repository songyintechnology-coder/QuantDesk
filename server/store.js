// Tiny JSON file store (users, bots). Swap for Postgres/Redis in production.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class Store {
  constructor(dir) {
    this.dir = dir; fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'db.json');
    this.data = { users: [], bots: [] };
    try { this.data = { ...this.data, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) }; } catch {}
    const sf = path.join(dir, 'secret');
    const given = process.env.APP_SECRET && !/change-me/i.test(process.env.APP_SECRET) ? process.env.APP_SECRET : '';
    this.secret = given || (fs.existsSync(sf) ? fs.readFileSync(sf, 'utf8') : (() => { const s = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(sf, s, { mode: 0o600 }); return s; })());
    this.timer = null;
  }
  save() { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 300); }
  flush() { const tmp = this.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(this.data)); fs.renameSync(tmp, this.file); }
}
