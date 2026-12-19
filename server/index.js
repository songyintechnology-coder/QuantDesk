// QuantDesk API server. Serves the dashboard and the /api routes that js/api.js calls, using the same
// engine (js/engine) the browser preview runs. No dependencies: Node 20+ only.
//
//   node server/index.js            # http://localhost:8080
//   PORT=3000 QD_SECRET=... node server/index.js
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Platform } from '../js/engine/platform.js';
import { strategyById, defaults } from '../js/engine/strategies.js';
import { providerById, publicProviders, seal, open, checkAccount } from './brokers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.resolve(process.env.QD_DATA_DIR || path.join(ROOT, 'data'));
const PORT = +process.env.PORT || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const REAL_MONEY = process.env.QD_REAL_MONEY === '1';
const MAX_ORDER_USD = +process.env.QD_MAX_ORDER_USD || 25000;
const SIGNAL_DELAY_MS = 15 * 60 * 1000;
const VERSION = '1.0.0';

fs.mkdirSync(DATA, { recursive: true });
const SECRET = process.env.QD_SECRET || (() => {
  const f = path.join(DATA, 'secret');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch {}
  const s = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, s, { mode: 0o600 }); return s;
})();

// ---------- plans ----------
export const PLANS = [
  { id: 'free', name: 'Starter', price: 0, blurb: 'Live dashboard and analysis to get started', features: { signalsRealtime: false, api: false, opportunities: 3, options: false, research: false, demoBots: 1, brokers: null, liveBots: 0, backtestDays: 250 } },
  { id: 'pro', name: 'Pro', price: 49, blurb: 'Real-time signals, research toolkit, demo bots and broker paper trading', features: { signalsRealtime: true, api: true, opportunities: 99, options: true, research: true, demoBots: 5, brokers: 'paper', liveBots: 2, backtestDays: 600 } },
  { id: 'elite', name: 'Elite', price: 149, blurb: 'Everything in Pro plus real-money trading in your own broker account', features: { signalsRealtime: true, api: true, opportunities: 99, options: true, research: true, demoBots: 20, brokers: 'live', liveBots: 5, backtestDays: 600 } },
];
const planOf = (u) => PLANS.find((p) => p.id === u?.plan) || PLANS[0];
const featOf = (u) => planOf(u).features;

// ---------- storage (one JSON file, written atomically) ----------
const DB_FILE = path.join(DATA, 'db.json');
let db = { users: {}, keys: [], brokers: [], bots: [] };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch {}
let saveTimer = null;
function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  db.bots = [...platform.bots.values()].map((b) => b.toJSON());
  const tmp = DB_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 }); fs.renameSync(tmp, DB_FILE);
}
const save = () => { if (!saveTimer) saveTimer = setTimeout(saveNow, 500); };

// ---------- engine ----------
const platform = new Platform({ ticksPerDay: +process.env.QD_TICKS_PER_DAY || 160 });
for (const b of db.bots) { try { platform.createBot(b); } catch (e) { console.error('Could not restore bot', b.id, e.message); } }
platform.start(+process.env.QD_TICK_MS || 1500);
setInterval(save, 30000).unref();

// ---------- auth ----------
const b64u = (s) => Buffer.from(s).toString('base64url');
const hmac = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function issueToken(uid) { const body = b64u(JSON.stringify({ u: uid, exp: Date.now() + 30 * 864e5 })); return body + '.' + hmac(body); }
function readToken(t) {
  if (typeof t !== 'string') return null;
  if (t.startsWith('qd_')) { // API key for the Python client
    const k = db.keys.find((x) => x.hash === sha(t)); if (!k) return null;
    k.lastUsed = Date.now(); save(); return db.users[k.userId] ? { id: k.userId, ...db.users[k.userId] } : null;
  }
  const [body, sig] = t.split('.'); if (!body || !sig) return null;
  const a = Buffer.from(hmac(body)), b = Buffer.from(sig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { const { u, exp } = JSON.parse(Buffer.from(body, 'base64url').toString()); return exp > Date.now() && db.users[u] ? { id: u, ...db.users[u] } : null; } catch { return null; }
}
const hashPw = (pw, salt) => new Promise((ok, bad) => crypto.scrypt(pw, salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? bad(e) : ok(k.toString('hex')))));
const publicUser = (u) => { const p = planOf(u); return { id: u.id, email: u.email, plan: p.id, planName: p.name, features: p.features, createdAt: u.createdAt }; };

const attempts = new Map(); // ip -> [timestamps], for login and sign-up throttling
function throttle(ip) {
  const now = Date.now(), a = (attempts.get(ip) || []).filter((t) => now - t < 5 * 60e3); a.push(now); attempts.set(ip, a);
  if (a.length > 20) throw err(429, 'Too many attempts. Wait a few minutes and try again.');
}

// ---------- http helpers ----------
const err = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const need = (u) => { if (!u) throw err(401, 'Sign in first'); return u; };
const upgrade = (msg) => err(403, msg, { upgrade: true });
const send = (res, status, obj) => { const s = JSON.stringify(obj); res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(s); };
function readBody(req) {
  return new Promise((ok, bad) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > 100_000) { bad(err(413, 'Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!chunks.length) return ok({}); try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { bad(err(400, 'Body must be JSON')); } });
    req.on('error', bad);
  });
}
// Plan limit on history length, and the strategy's default settings for any the request leaves out.
const clampDays = (b, u) => {
  const st = strategyById(b.strategy);
  return { ...b, days: Math.min(+b.days || 500, featOf(u).backtestDays), ...(st ? { params: { ...defaults(st), ...(b.params || {}) } } : {}) };
};
const visibleSignal = (s, u) => featOf(u).signalsRealtime || Date.now() - s.t >= SIGNAL_DELAY_MS;
const ownBot = (id, u) => { const b = platform.bot(id); if (b.owner !== u.id) throw err(404, 'Bot not found'); return b; };
function connView(c) {
  const p = providerById(c.provider), env = p?.envs.find((e) => e.id === c.env) || {};
  return { id: c.id, label: c.label, provider: c.provider, providerName: p?.name || c.provider, env: c.env, envLabel: env.label || c.env, real: !!env.real, keyHint: c.keyHint, maxOrderUsd: c.maxOrderUsd, lastCheck: c.lastCheck || null, createdAt: c.createdAt };
}
const ownConn = (id, u) => { const c = db.brokers.find((x) => x.id === id && x.userId === u.id); if (!c) throw err(404, 'Broker connection not found'); return c; };

// ---------- routes ----------
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

route('GET', 'health', () => ({ ok: true, live: true, realData: false, realMoney: REAL_MONEY, version: VERSION, tickMs: platform.intervalMs }));
route('GET', 'plans', () => PLANS);

route('POST', 'auth/register', async ({ body, ip }) => {
  throttle(ip);
  const email = String(body.email || '').trim().toLowerCase(), pw = String(body.password || '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) throw err(400, 'Enter a valid email');
  if (pw.length < 8) throw err(400, 'Password must be at least 8 characters');
  if (pw.length > 200) throw err(400, 'Password is too long');
  if (Object.values(db.users).some((u) => u.email === email)) throw err(409, 'An account with this email already exists');
  const id = 'u_' + crypto.randomBytes(8).toString('hex'), salt = crypto.randomBytes(16).toString('hex');
  db.users[id] = { email, salt, hash: await hashPw(pw, salt), plan: 'free', createdAt: Date.now() }; save();
  return { token: issueToken(id), user: publicUser({ id, ...db.users[id] }) };
});
route('POST', 'auth/login', async ({ body, ip }) => {
  throttle(ip);
  const email = String(body.email || '').trim().toLowerCase(), pw = String(body.password || '');
  const entry = Object.entries(db.users).find(([, u]) => u.email === email);
  const h = await hashPw(pw, entry ? entry[1].salt : 'no-such-user');
  if (!entry || !crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(entry[1].hash, 'hex'))) throw err(401, 'Wrong email or password');
  return { token: issueToken(entry[0]), user: publicUser({ id: entry[0], ...entry[1] }) };
});
route('GET', 'me', ({ user }) => ({ user: publicUser(need(user)) }));
// No payment provider is wired in yet, so a plan change is applied straight away and flagged as a demo.
route('POST', 'subscribe', ({ user, body }) => {
  need(user); const p = PLANS.find((x) => x.id === body.plan); if (!p) throw err(400, 'Unknown plan');
  db.users[user.id].plan = p.id; save(); return { user: publicUser({ ...user, plan: p.id }), demo: true };
});

route('GET', 'snapshot', ({ user }) => {
  const s = platform.snapshot(user?.id || '__anon__'), f = featOf(user);
  s.signals = s.signals.filter((x) => visibleSignal(x, user));
  s.opps = { ...s.opps, items: s.opps.items.slice(0, f.opportunities) };
  return s;
});
route('GET', 'asset/:s', ({ params, query }) => platform.asset(decodeURIComponent(params.s).toUpperCase(), Math.min(2000, +query.get('bars') || 260)));
route('GET', 'signals', ({ user }) => { const l = platform.signalList(); l.items = l.items.filter((x) => visibleSignal(x, user)); return l; });
route('GET', 'options/:s', ({ user, params }) => { if (!featOf(user).options) throw upgrade('Option chains are part of the Pro plan.'); return platform.options(decodeURIComponent(params.s).toUpperCase()); });
route('GET', 'options-unusual', ({ user }) => { if (!featOf(user).options) throw upgrade('Unusual options activity is part of the Pro plan.'); return platform.unusual(); });
route('POST', 'scan', ({ user }) => { const o = platform.scan('manual'); return { ...o, items: o.items.slice(0, featOf(user).opportunities) }; });
route('POST', 'backtest', ({ user, body }) => platform.runBacktest(clampDays(body, user)));
const research = (fn) => ({ user, body }) => { if (!featOf(user).research) throw upgrade('The research centre is part of the Pro plan.'); return fn(clampDays(body, user)); };
route('POST', 'research/optimize', research((b) => platform.optimize(b)));
route('POST', 'research/compare', research((b) => platform.compare(b)));
route('POST', 'research/montecarlo', research((b) => platform.monteCarlo({ ...b, runs: Math.min(5000, +b.runs || 1000) })));

route('GET', 'keys', ({ user }) => db.keys.filter((k) => k.userId === need(user).id).map(({ id, name, prefix, createdAt, lastUsed }) => ({ id, name, prefix, createdAt, lastUsed })));
route('POST', 'keys', ({ user, body }) => {
  need(user); if (!featOf(user).api) throw upgrade('API access is part of the Pro plan.');
  if (db.keys.filter((k) => k.userId === user.id).length >= 10) throw err(400, 'You can have up to 10 keys; revoke one first');
  const key = 'qd_' + crypto.randomBytes(24).toString('hex');
  const k = { id: 'k_' + crypto.randomBytes(6).toString('hex'), userId: user.id, name: String(body.name || 'Python client').slice(0, 40), prefix: key.slice(0, 10), hash: sha(key), createdAt: Date.now(), lastUsed: null };
  db.keys.push(k); save(); return { id: k.id, name: k.name, prefix: k.prefix, key };
});
route('DELETE', 'keys/:id', ({ user, params }) => { need(user); db.keys = db.keys.filter((k) => !(k.id === params.id && k.userId === user.id)); save(); return { ok: true }; });

route('GET', 'bots', ({ user }) => (user ? platform.botList(user.id) : []));
route('GET', 'bots/:id', ({ user, params }) => ownBot(params.id, need(user)).detail(platform.market));
route('POST', 'bots', ({ user, body }) => {
  need(user); const f = featOf(user);
  if (body.mode === 'live') {
    ownConn(body.connectionId, user);
    // QuantDesk's prices are simulated, so orders sent to a real broker account would not match its market.
    throw err(400, 'Bots on broker accounts are turned off on this server because its market data is simulated. Run the bot in demo mode, or connect a real market-data feed first.');
  }
  if (platform.botList(user.id).length >= f.demoBots) throw upgrade(`Your plan allows ${f.demoBots} demo bot${f.demoBots === 1 ? '' : 's'}. Upgrade for more.`);
  const capital = Math.min(1e7, Math.max(100, +body.capital || 10000));
  const { id, owner, status, log, trades, curve, meta, taken, since, broker, createdAt, ...cfg } = body; // only settings come from the browser
  if (cfg.source === 'idea') { // "Run now" on a daily opportunity: one long trade with its own stop and target
    const s = String(cfg.idea?.s || '').toUpperCase(), stop = +cfg.idea?.stop, target = +cfg.idea?.target;
    if (!platform.market.get(s) || !(stop > 0) || !(target > stop)) throw err(400, 'That trade idea is not valid any more; run a new scan');
    Object.assign(cfg, { idea: { s, stop, target }, symbols: [s], maxPositions: 1 });
  }
  const b = platform.createBot({ ...cfg, name: String(cfg.name || 'Bot').slice(0, 40), capital, mode: 'demo', owner: user.id, evalEvery: 3 });
  platform.botAction(b.id, 'start'); save(); return b.summary(platform.market);
});
route('POST', 'bots/:id/:action', ({ user, params }) => {
  ownBot(params.id, need(user)); if (!['start', 'stop'].includes(params.action)) throw err(400, 'Unknown action');
  const r = platform.botAction(params.id, params.action); save(); return r;
});
route('DELETE', 'bots/:id', ({ user, params }) => { ownBot(params.id, need(user)); const r = platform.deleteBot(params.id); save(); return r; });

route('GET', 'brokers', ({ user }) => {
  need(user);
  return { access: featOf(user).brokers, realMoney: REAL_MONEY, maxOrderUsd: MAX_ORDER_USD, providers: publicProviders(), connections: db.brokers.filter((c) => c.userId === user.id).map(connView) };
});
route('POST', 'brokers', async ({ user, body }) => {
  need(user); const access = featOf(user).brokers;
  if (!access) throw upgrade('Broker connections are part of the Pro plan.');
  const p = providerById(body.provider), env = p?.envs.find((e) => e.id === body.env);
  if (!env) throw err(400, 'Pick a broker and account type');
  if (env.real && access !== 'live') throw upgrade('Real-money accounts are part of the Elite plan.');
  if (env.real && !REAL_MONEY) throw err(400, 'Real-money accounts are turned off on this server.');
  const creds = {};
  for (const f of p.fields) {
    const v = String(body.creds?.[f.id] || '').trim();
    if (v.length < (f.min ?? 8) || v.length > (f.max ?? 256)) throw err(400, `${f.label} looks wrong`);
    creds[f.id] = v;
  }
  if (db.brokers.filter((c) => c.userId === user.id).length >= 10) throw err(400, 'You can connect up to 10 accounts');
  const check = await checkAccount(p.id, env.id, creds);
  if (!check.ok) throw err(400, `${p.name} rejected the connection: ${check.error}`);
  const c = {
    id: 'brk_' + crypto.randomBytes(6).toString('hex'), userId: user.id, provider: p.id, env: env.id,
    label: String(body.label || `${p.name} ${env.label}`).slice(0, 40), maxOrderUsd: Math.min(MAX_ORDER_USD, Math.max(10, +body.maxOrderUsd || 1000)),
    keyHint: '…' + creds.key.slice(-4), box: seal(creds, SECRET), lastCheck: check, createdAt: Date.now(),
  };
  db.brokers.push(c); save(); return connView(c);
});
route('POST', 'brokers/:id/test', async ({ user, params }) => {
  const c = ownConn(params.id, need(user));
  c.lastCheck = await checkAccount(c.provider, c.env, open(c.box, SECRET)); save(); return connView(c);
});
route('DELETE', 'brokers/:id', ({ user, params }) => { ownConn(params.id, need(user)); db.brokers = db.brokers.filter((c) => c.id !== params.id); save(); return { ok: true }; });

// ---------- live stream (server-sent events) ----------
const clients = new Set();
function openStream(req, res, user) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.write('retry: 3000\n\n');
  const c = { res, user }; clients.add(c);
  req.on('close', () => clients.delete(c));
}
function broadcast(ev, data, allow = () => true) {
  let msg = null;
  for (const c of clients) if (allow(c.user)) c.res.write(msg ||= `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
}
for (const ev of ['tick', 'news', 'analysis']) platform.on(ev, (d) => broadcast(ev, d));
platform.on('signal', (s) => broadcast('signal', s, (u) => visibleSignal(s, u)));
platform.on('signalUpdate', (s) => broadcast('signalUpdate', s, (u) => visibleSignal(s, u)));
platform.on('activity', (e) => broadcast('activity', e, (u) => !e.owner || e.owner === u?.id));
platform.on('bot', (b) => broadcast('bot', b, (u) => b.owner === u?.id));
platform.on('opportunities', (o) => {
  for (const c of clients) c.res.write(`event: opportunities\ndata: ${JSON.stringify({ ...o, items: o.items.slice(0, featOf(c.user).opportunities) })}\n\n`);
});
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25000).unref();

// ---------- static files ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(ROOT, rel);
  const allowed = file === path.join(ROOT, 'index.html') || ['css', 'js'].some((d) => file.startsWith(path.join(ROOT, d) + path.sep));
  if (!allowed) return send(res, 404, { error: 'Not found' });
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

// ---------- server ----------
export const server = http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('referrer-policy', 'same-origin'); res.setHeader('x-frame-options', 'SAMEORIGIN');
  const url = new URL(req.url, 'http://x');
  const i = url.pathname.indexOf('/api/');
  if (i < 0) return req.method === 'GET' || req.method === 'HEAD' ? serveStatic(req, res, url.pathname) : send(res, 405, { error: 'Method not allowed' });
  const p = url.pathname.slice(i + 5);
  const auth = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : url.searchParams.get('token');
  const user = auth ? readToken(auth) : null;
  try {
    if (req.method === 'GET' && p === 'stream') return openStream(req, res, user);
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(p); if (!m) continue;
      const body = req.method === 'POST' ? await readBody(req) : {};
      const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
      return send(res, 200, await r.fn({ req, user, body, params: m.groups || {}, query: url.searchParams, ip }));
    }
    send(res, 404, { error: 'Unknown API route' });
  } catch (e) {
    const status = e.status || (/^(Unknown|No |Pick|Bot not found)/.test(e.message) ? 400 : 500);
    if (status === 500) console.error(e);
    send(res, status, { error: status === 500 ? 'Server error' : e.message, ...(e.upgrade ? { upgrade: true } : {}) });
  }
});

const shutdown = () => { try { saveNow(); } catch (e) { console.error(e); } process.exit(0); };
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
server.listen(PORT, HOST, () => console.log(`QuantDesk server on http://localhost:${PORT} (data in ${DATA})`));
