// QuantDesk server: market engine + scheduler + REST API + live event stream + subscriptions.
import './env.js'; // load .env first: other modules read settings when they load
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Platform } from '../public/js/engine/platform.js';
import { strategyById } from '../public/js/engine/strategies.js';
import { Store } from './store.js';
import { PLANS, hashPassword, verifyPassword, signToken, readToken } from './auth.js';
import { alpacaConfigured, startAlpacaFeed } from './alpaca.js';
import { PROVIDERS, providerList, Vault, makeApi, ConnectedBroker, DetachedBroker, publicConnection, validateNew } from './brokers.js';
import { PythonSignals } from './python.js';
import { GoogleAuth, googleConfigured } from './google.js';
import { Sandbox, MAX_CODE, codeName, barsOf } from './sandbox.js';
import { Billing } from './billing.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const PORT = +process.env.PORT || 3000;
const TICK_MS = +process.env.TICK_MS || 1500;
const LIVE_ENABLED = process.env.LIVE_TRADING === 'enabled'; // allows real-money broker accounts; paper/testnet accounts always work
const MAX_ORDER_USD = +process.env.MAX_ORDER_USD || 5000; // ceiling for any single order a bot sends to a user's broker
const STRIPE_KEY = process.env.STRIPE_SECRET_KEY, STRIPE_WH = process.env.STRIPE_WEBHOOK_SECRET;
const STRIPE_PRICES = { pro: process.env.STRIPE_PRICE_PRO, elite: process.env.STRIPE_PRICE_ELITE };
const SIGNAL_DELAY = 15 * 60e3, HOOK = process.env.SIGNAL_WEBHOOK_URL, HOOK_MIN = +process.env.SIGNAL_WEBHOOK_MIN || 70;
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`).replace(/\/$/, ""); // Render sets RENDER_EXTERNAL_URL
const MAX_STREAMS = +process.env.MAX_STREAMS || 2000; // live dashboard connections in total

const store = new Store(path.resolve(ROOT, process.env.DATA_DIR || 'data'));
const platform = new Platform({ ticksPerDay: +process.env.TICKS_PER_DAY || 240, scanEveryTicks: +process.env.SCAN_EVERY_TICKS || 0 });

// Users' own bot code (Python), run in a locked-down sandbox process. USER_CODE=off turns it off.
const PY_BIN = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
const USER_CODE = process.env.USER_CODE !== 'off';
const sandbox = new Sandbox({ bin: PY_BIN, maxConcurrent: +process.env.USER_CODE_CONCURRENCY || 4 });
if (USER_CODE) { sandbox.init(); platform.codeRunner = (code, symbols) => sandbox.live(code, symbols); }

// Users' broker connections. Keys are encrypted with BROKER_KEY (or the app secret): keep it stable and private.
store.data.brokers ||= [];
const vault = new Vault(process.env.BROKER_KEY || store.secret);
const connOf = (user, id) => { const c = store.data.brokers.find((x) => x.id === id && x.owner === user.id); if (!c) throw new HttpError(404, 'Broker connection not found'); return c; };
const apiFor = (c) => makeApi(c.provider, c.env, vault.open(c.enc));
function brokerFor(cfg) {
  const c = store.data.brokers.find((x) => x.id === cfg.connectionId && x.owner === cfg.owner);
  if (!c) return new DetachedBroker(cfg.broker, 'Broker connection was removed. Delete this bot or reconnect.');
  if (PROVIDERS[c.provider].envs[c.env].real && !LIVE_ENABLED) return new DetachedBroker(cfg.broker, 'Real-money trading is turned off on this server (LIVE_TRADING).');
  let api; try { api = apiFor(c); } catch { return new DetachedBroker(cfg.broker, 'Stored broker keys cannot be decrypted (BROKER_KEY changed?). Reconnect the broker.'); }
  return new ConnectedBroker(api, { provider: c.provider, env: c.env, capital: +cfg.capital || 10000, maxOrderUsd: c.maxOrderUsd, typeOf: (s) => platform.market.get(s)?.type, state: cfg.broker });
}

// Restore bots saved before a restart.
for (const cfg of store.data.bots) {
  try {
    const broker = cfg.mode !== 'live' ? null : cfg.connectionId ? brokerFor(cfg) : new DetachedBroker(cfg.broker, 'This bot used the old server-wide broker. Connect your broker and create a new bot.');
    const b = platform.createBot(cfg, broker);
    if (broker?.kind === 'detached' && b.status === 'running') { b.status = 'stopped'; b.note('error', broker.why); }
  } catch (e) { console.error('restore bot', e.message); }
}
const saveBots = () => { store.data.bots = [...platform.bots.values()].map((b) => b.toJSON()); store.save(); };
setInterval(saveBots, 30000);

// Python signals: every *.py in SIGNALS_DIR is evaluated on a schedule and fed into the signal engine.
const py = new PythonSignals(path.resolve(ROOT, process.env.SIGNALS_DIR || 'signals'), { bin: PY_BIN });
const pyErrors = new Map();
if (process.env.PYTHON_SIGNALS !== 'off' && py.available()) {
  py.start(); let busy = false;
  const run = async () => {
    if (busy) return; busy = true;
    try {
      const r = await py.eval(platform.market);
      platform.signals.setExternal(r.plugins.filter((x) => !x.error?.startsWith('load failed')), r.values);
      for (const x of r.plugins) {
        if (x.error && pyErrors.get(x.id) !== x.error) platform.log('error', `Python signal ${x.id.slice(3)}: ${x.error}`);
        pyErrors.set(x.id, x.error);
      }
    } catch (e) { if (pyErrors.get('*') !== e.message) platform.log('error', `Python signals: ${e.message}`); pyErrors.set('*', e.message); }
    finally { busy = false; }
  };
  setTimeout(run, 500); setInterval(run, TICK_MS * 6);
}

// Daily scan at a wall-clock time too (default 09:35 server time, i.e. just after a US open in New York).
const SCAN_AT = process.env.SCAN_AT || '09:35'; let lastScanDay = '';
setInterval(() => { const d = new Date(), hm = d.toTimeString().slice(0, 5), day = d.toDateString(); if (hm === SCAN_AT && lastScanDay !== day) { lastScanDay = day; platform.scan('daily schedule'); } }, 20000);

// ---------- helpers ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
class HttpError extends Error { constructor(code, msg, extra) { super(msg); this.code = code; this.extra = extra; } }
const send = (res, code, body, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };
const readBody = (req, raw = false) => new Promise((ok, bad) => {
  const parts = []; let n = 0;
  req.on('data', (c) => { n += c.length; if (n > 1e6) { bad(new HttpError(413, 'Body too large')); req.destroy(); } else parts.push(c); });
  req.on('end', () => { const d = Buffer.concat(parts).toString('utf8'); if (raw) return ok(d); try { ok(d ? JSON.parse(d) : {}); } catch { bad(new HttpError(400, 'Invalid JSON')); } });
});
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
// Behind a reverse proxy (Caddy, nginx, a hosting platform) set TRUST_PROXY=1 so limits see each visitor's own address.
const clientIp = (req) => (process.env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
const windows = new Map();
function rateLimit(key, max, ms, msg) {
  const now = Date.now(), t = (windows.get(key) || []).filter((x) => now - x < ms);
  if (t.length >= max) throw new HttpError(429, msg);
  t.push(now); windows.set(key, t);
}
setInterval(() => { const now = Date.now(); for (const [k, t] of windows) if (!t.some((x) => now - x < 3600e3)) windows.delete(k); }, 600e3).unref();
const HTTPS = PUBLIC_URL.startsWith('https:');
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  ...(HTTPS ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {}),
};
function userOf(req, url) {
  const tok = req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer /, '') || url.searchParams.get('token');
  if (tok && tok.startsWith('qd_')) { // personal API key (Python client and other integrations)
    const h = sha(tok);
    for (const u of store.data.users) { const k = (u.apiKeys || []).find((x) => x.hash === h); if (k) { if (Date.now() - (k.lastUsed || 0) > 60e3) { k.lastUsed = Date.now(); store.save(); } return u; } }
    return null;
  }
  const p = readToken(tok, store.secret); if (!p) return null;
  const u = store.data.users.find((x) => x.id === p.uid);
  return u && (p.tv || 0) === (u.tv || 0) ? u : null; // tv: bumped to sign out every earlier session
}
// OWNER_EMAILS: the site owner's accounts get every feature without paying (comma-separated). Only accounts that signed in
// with Google count, because Google has verified the address; anyone could register a password account with any email.
const OWNERS = new Set(String(process.env.OWNER_EMAILS || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean));
const isOwner = (u) => !!(u && u.googleSub && OWNERS.has(u.email));
const planOf = (u) => (isOwner(u) ? PLANS.elite : PLANS[u?.plan] || PLANS.free);
const need = (u, feature, label) => { if (!planOf(u).features[feature]) throw new HttpError(402, `${label} needs the Pro plan or higher`, { upgrade: true }); };
const publicUser = (u) => u && { id: u.id, email: u.email, plan: isOwner(u) ? "elite" : u.plan, owner: isOwner(u), planName: planOf(u).name, features: planOf(u).features, createdAt: u.createdAt, billing: u.billing || null };

// ---------- live stream (Server-Sent Events) ----------
const clients = new Set();
function broadcast(ev, data, owner, realtimeOnly = false) {
  const msg = `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) if ((!owner || c.uid === owner) && (!realtimeOnly || c.realtime)) c.res.write(msg);
}
platform.on('*', (ev, data) => {
  if (ev === 'bot') return broadcast('bot', data, data.owner);
  if (ev === 'activity') return broadcast('activity', data, data.owner, data.kind === 'signal');
  if (ev === 'signal') { sendHook(data); return broadcast('signal', data, null, true); }
  broadcast(ev, data);
});
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 20000);

// Optional outbound alert for each new signal (Slack, Discord or any JSON webhook).
function sendHook(sig) {
  if (!HOOK || sig.confidence < HOOK_MIN) return;
  const text = `${sig.side === 'long' ? 'BUY' : 'SELL'} ${sig.s} @ ${sig.entry.toPrecision(6)} | stop ${sig.stop.toPrecision(6)} | target ${sig.target.toPrecision(6)} | ${sig.triggerName} | confidence ${sig.confidence}`;
  fetch(HOOK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, content: text, signal: sig }) }).catch((e) => console.error('signal webhook:', e.message));
}
const delaySignals = (items, user) => (planOf(user).features.signalsRealtime ? items : items.filter((x) => x.t < Date.now() - SIGNAL_DELAY));

// ---------- Stripe ----------
const billing = new Billing({ key: STRIPE_KEY, webhookSecret: STRIPE_WH, prices: STRIPE_PRICES, portalConfig: process.env.STRIPE_PORTAL_CONFIG, publicUrl: PUBLIC_URL, store, plans: PLANS });
const DEMO_BILLING = !STRIPE_KEY && !['0', 'off'].includes(process.env.DEMO_BILLING);

// ---------- routes ----------
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

route('GET', '/api/health', () => ({ ok: true, name: 'QuantDesk', pythonSignals: platform.signals.external.triggers.length, live: LIVE_ENABLED, brokers: true, google: googleConfigured(), userCode: USER_CODE && sandbox.problem === null, realData: alpacaConfigured(), stripe: !!STRIPE_KEY, demoBilling: DEMO_BILLING, tickMs: TICK_MS }));
route('GET', '/api/plans', () => Object.values(PLANS));
route('POST', '/api/auth/register', async ({ body, req }) => {
  rateLimit('reg:' + clientIp(req), 5, 3600e3, 'Too many new accounts from this network. Try again later.');
  const email = String(body.email || '').trim().toLowerCase(), pw = String(body.password || '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid email');
  if (pw.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (store.data.users.some((u) => u.email === email)) throw new HttpError(409, 'An account with this email already exists');
  const { salt, hash } = hashPassword(pw);
  const u = { id: crypto.randomUUID(), email, salt, hash, plan: 'free', createdAt: Date.now() };
  store.data.users.push(u); store.save();
  return { token: signToken({ uid: u.id, tv: u.tv || 0 }, store.secret), user: publicUser(u) };
});
// Sign in with Google (needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET; see README).
const google = new GoogleAuth(PUBLIC_URL);
const back = (hash) => ({ redirect: '/#' + hash, cookie: google.clearCookie() });
route('GET', '/api/auth/google', () => {
  if (!googleConfigured()) return back('autherror=' + encodeURIComponent('Google sign-in is not set up on this server yet. The owner adds GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (see README).'));
  const { url, cookie } = google.start(); return { redirect: url, cookie };
});
route('GET', '/api/auth/google/callback', async ({ req, url }) => {
  try {
    if (!googleConfigured()) throw new Error('Google sign-in is not set up on this server');
    const g = await google.finish(url, req.headers.cookie);
    let u = store.data.users.find((x) => x.googleSub === g.sub);
    if (!u) {
      u = store.data.users.find((x) => x.email === g.email); // Google verified this email: link it to the existing account
      if (u) {
        u.googleSub = g.sub;
        // Nobody verified a password account's email, so whoever registered it may not own the address. Google has
        // verified it: the Google user takes the account over, and the old password, sessions and API keys stop working.
        if (u.hash) { u.salt = u.hash = null; u.apiKeys = []; u.tv = (u.tv || 0) + 1; }
      }
      else { u = { id: crypto.randomUUID(), email: g.email, salt: null, hash: null, googleSub: g.sub, plan: 'free', createdAt: Date.now() }; store.data.users.push(u); }
    }
    if (g.name && !u.name) u.name = g.name.slice(0, 80);
    store.save();
    return back('auth=' + signToken({ uid: u.id, tv: u.tv || 0 }, store.secret));
  } catch (e) { return back('autherror=' + encodeURIComponent(e.message)); }
});
route('POST', '/api/auth/login', async ({ body, req }) => {
  const email = String(body.email || '').trim().toLowerCase();
  rateLimit('login:' + clientIp(req), 30, 900e3, 'Too many sign-in attempts. Wait 15 minutes and try again.');
  rateLimit('login:' + email, 10, 900e3, 'Too many sign-in attempts for this account. Wait 15 minutes and try again.');
  const u = store.data.users.find((x) => x.email === email);
  if (u && !u.hash && u.googleSub) throw new HttpError(401, 'This account uses Sign in with Google. Click "Continue with Google".');
  if (!u || !u.hash || !verifyPassword(String(body.password || ''), u.salt, u.hash)) throw new HttpError(401, 'Wrong email or password');
  return { token: signToken({ uid: u.id, tv: u.tv || 0 }, store.secret), user: publicUser(u) };
});
route('GET', '/api/me', ({ user }) => ({ user: publicUser(user), plan: planOf(user) }));
route('POST', '/api/subscribe', async ({ user, body, req }) => {
  if (!user) throw new HttpError(401, 'Sign in first');
  if (STRIPE_KEY) sessionUser(user, req); // billing changes need a signed-in session, not an API key
  const plan = PLANS[body.plan]; if (!plan) throw new HttpError(400, 'Unknown plan');
  if (STRIPE_KEY) { // real billing: Checkout, plan changes and cancellations go through Stripe
    rateLimit('bill:' + user.id, 10, 600e3, 'Too many billing changes. Try again in a few minutes.');
    const r = await billing.choose(user, plan.id); store.save();
    return { ...r, user: publicUser(user) };
  }
  if (plan.price === 0) { user.plan = 'free'; store.save(); return { user: publicUser(user) }; }
  if (!DEMO_BILLING) throw new HttpError(503, 'Payments are not set up yet. Please check back soon.');
  user.plan = plan.id; store.save(); // demo billing: activate instantly when Stripe is not configured
  return { user: publicUser(user), demo: true };
});
route('POST', '/api/billing/portal', async ({ user, req }) => {
  sessionUser(user, req);
  if (!STRIPE_KEY) throw new HttpError(400, 'Billing is not set up on this server');
  return { url: await billing.portal(user) };
});
route('POST', '/api/stripe/webhook', async ({ raw, req }) => {
  if (!billing.verify(raw, req.headers['stripe-signature'])) throw new HttpError(400, 'Bad signature');
  return billing.handle(JSON.parse(raw)); // a failure answers 5xx, so Stripe retries the event
});

route('GET', '/api/snapshot', ({ user }) => {
  const s = platform.snapshot(user?.id ?? null), f = planOf(user).features;
  s.signals = delaySignals(s.signals, user); s.signalsDelayed = !f.signalsRealtime;
  if (!f.signalsRealtime) s.activity = s.activity.filter((e) => e.kind !== 'signal' || e.t < Date.now() - SIGNAL_DELAY);
  s.opps = { ...s.opps, items: s.opps.items.filter((o) => f.options || o.kind !== 'option').slice(0, f.opportunities), locked: Math.max(0, s.opps.items.length - f.opportunities) };
  return s;
});
route('GET', '/api/asset/:s', ({ params, url }) => platform.asset(params.s.toUpperCase(), Math.min(600, +url.searchParams.get('bars') || 260)));
route('GET', '/api/signals', ({ user, url }) => {
  const q = url.searchParams, r = platform.signalList(300);
  let items = delaySignals(r.items, user);
  if (q.get('active') === '1') items = items.filter((x) => x.status === 'active');
  if (q.get('symbol')) { const set = new Set(q.get('symbol').toUpperCase().split(',')); items = items.filter((x) => set.has(x.s)); }
  if (q.get('min')) items = items.filter((x) => x.confidence >= +q.get('min'));
  if (q.get('since')) items = items.filter((x) => x.t > +q.get('since') || (x.closedAt || 0) > +q.get('since'));
  return { ...r, items: items.slice(0, Math.min(300, +q.get('limit') || 150)), delayed: !planOf(user).features.signalsRealtime };
});
// Personal API keys for the Python client. The key is shown once; only its hash is stored.
route('GET', '/api/keys', ({ user }) => { if (!user) throw new HttpError(401, 'Sign in first'); return (user.apiKeys || []).map(({ id, name, prefix, createdAt, lastUsed }) => ({ id, name, prefix, createdAt, lastUsed })); });
route('POST', '/api/keys', ({ user, body }) => {
  if (!user) throw new HttpError(401, 'Sign in first');
  if (!planOf(user).features.api) throw new HttpError(402, 'API access needs the Pro plan or higher', { upgrade: true });
  user.apiKeys ||= []; if (user.apiKeys.length >= 5) throw new HttpError(400, 'You can have at most 5 API keys; revoke one first');
  const key = 'qd_' + crypto.randomBytes(24).toString('base64url'), k = { id: crypto.randomUUID(), name: String(body.name || 'Python client').slice(0, 40), prefix: key.slice(0, 9), hash: sha(key), createdAt: Date.now(), lastUsed: 0 };
  user.apiKeys.push(k); store.save();
  return { id: k.id, name: k.name, prefix: k.prefix, createdAt: k.createdAt, key };
});
route('DELETE', '/api/keys/:id', ({ user, params }) => { if (!user) throw new HttpError(401, 'Sign in first'); const n = (user.apiKeys || []).length; user.apiKeys = (user.apiKeys || []).filter((k) => k.id !== params.id); if (user.apiKeys.length === n) throw new HttpError(404, 'Key not found'); store.save(); return { ok: true }; });
route('GET', '/api/options/:s', ({ user, params }) => { need(user, 'options', 'Options analytics'); return platform.options(params.s.toUpperCase()); });
route('GET', '/api/options-unusual', ({ user }) => { need(user, 'options', 'Options analytics'); return platform.unusual(); });
route('POST', '/api/scan', ({ user }) => { need(user, 'research', 'On-demand scans'); return platform.scan('manual'); });
route('POST', '/api/backtest', ({ user, body }) => platform.runBacktest({ ...body, days: Math.min(+body.days || 250, planOf(user).features.backtestDays) }));
route('POST', '/api/research/optimize', ({ user, body }) => { need(user, 'research', 'The strategy research centre'); return platform.optimize(body); });
route('POST', '/api/research/compare', ({ user, body }) => { need(user, 'research', 'The strategy research centre'); return platform.compare(body); });
route('POST', '/api/research/montecarlo', ({ user, body }) => { need(user, 'research', 'The strategy research centre'); return platform.monteCarlo(body); });

// ---------- broker connections ----------
// Only a signed-in session (not a Python API key) can view or change broker connections.
const sessionUser = (user, req) => {
  if (!user) throw new HttpError(401, 'Sign in first');
  const t = req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer /, '') || '';
  if (t.startsWith('qd_') || new URL(req.url, 'http://x').searchParams.get('token')) throw new HttpError(403, 'Broker connections and billing can only be managed from the website');
  return user;
};
const tries = new Map(); // simple rate limit on key checks: 10 per user per 10 minutes
const limit = (u) => { const now = Date.now(), t = (tries.get(u.id) || []).filter((x) => now - x < 600e3); if (t.length >= 10) throw new HttpError(429, 'Too many broker checks. Try again in a few minutes.'); t.push(now); tries.set(u.id, t); };
const check = async (c, api) => {
  try { const a = await api.account(); c.lastCheck = { ok: true, t: Date.now(), cash: a.cash, equity: a.equity, currency: a.currency, account: a.id ? '…' + a.id.slice(-4) : '' }; }
  catch (e) { c.lastCheck = { ok: false, t: Date.now(), error: e.message }; }
  return c.lastCheck;
};
route('GET', '/api/brokers', ({ user, req }) => {
  sessionUser(user, req); const f = planOf(user).features;
  return { providers: providerList(), connections: store.data.brokers.filter((c) => c.owner === user.id).map(publicConnection), access: f.brokers || null, realMoney: LIVE_ENABLED, maxOrderUsd: MAX_ORDER_USD };
});
route('POST', '/api/brokers', async ({ user, req, body }) => {
  sessionUser(user, req); const f = planOf(user).features;
  if (!f.brokers) throw new HttpError(402, 'Connecting a broker needs the Pro plan or higher', { upgrade: true });
  if (store.data.brokers.filter((c) => c.owner === user.id).length >= 5) throw new HttpError(400, 'You can connect up to 5 broker accounts');
  let v; try { v = validateNew(body, { realAllowed: LIVE_ENABLED, planAllowsReal: f.brokers === 'live', serverMax: MAX_ORDER_USD }); } catch (e) { throw new HttpError(e.status || 400, e.message, e.upgrade ? { upgrade: true } : undefined); }
  limit(user);
  const api = makeApi(v.provider, v.env, v.creds), c = { id: 'brk_' + crypto.randomBytes(6).toString('hex'), owner: user.id, provider: v.provider, env: v.env, label: v.label, keyHint: v.keyHint, maxOrderUsd: v.maxOrderUsd, createdAt: Date.now() };
  const r = await check(c, api);
  if (!r.ok) throw new HttpError(400, `Could not connect: ${r.error}`);
  c.enc = vault.seal(v.creds); store.data.brokers.push(c); store.save();
  platform.log('info', `Broker connected: ${PROVIDERS[c.provider].name} (${PROVIDERS[c.provider].envs[c.env].label})`, user.id);
  return publicConnection(c);
});
route('POST', '/api/brokers/:id/test', async ({ user, req, params }) => { sessionUser(user, req); const c = connOf(user, params.id); limit(user); let api; try { api = apiFor(c); } catch { throw new HttpError(400, 'Stored keys cannot be decrypted. Remove and reconnect this broker.'); } await check(c, api); store.save(); return publicConnection(c); });
route('DELETE', '/api/brokers/:id', ({ user, req, params }) => {
  sessionUser(user, req); const c = connOf(user, params.id);
  const using = [...platform.bots.values()].filter((b) => b.cfg.connectionId === c.id);
  if (using.length) throw new HttpError(409, `Delete the bots using this connection first: ${using.map((b) => b.cfg.name).join(', ')}`);
  store.data.brokers = store.data.brokers.filter((x) => x !== c); store.save(); return { ok: true };
});

route('GET', '/api/bots', ({ user }) => (user ? platform.botList(user.id) : []));
route('GET', '/api/bots/:id', ({ user, params }) => { const b = platform.bot(params.id); if (b.owner !== user?.id) throw new HttpError(404, 'Bot not found'); return b.detail(platform.market); });
route('POST', '/api/bots', ({ user, body, req }) => {
  if (!user) throw new HttpError(401, 'Sign in to create bots');
  const f = planOf(user).features, mine = platform.botList(user.id), mode = body.mode === 'live' ? 'live' : 'demo';
  const source = ['signals', 'idea', 'code'].includes(body.source) ? body.source : 'strategy';
  let code; // the user's own Python
  if (source === 'code') {
    code = checkCode(user, body.code);
    if (!(body.symbols || []).length) throw new HttpError(400, 'Pick at least one symbol for your code to trade');
  }
  let idea; // "Run now": buy one asset at once, sell at a fixed stop or target
  if (source === 'idea') {
    const s = String(body.idea?.s || ''), m = platform.market.get(s), price = m?.candles.at(-1).c, stop = +body.idea?.stop, target = +body.idea?.target;
    if (!m) throw new HttpError(400, 'Unknown symbol');
    if (!(stop > 0 && target > stop)) throw new HttpError(400, 'The idea needs a stop below its target');
    if (!(price > stop && price < target)) throw new HttpError(400, `${s} at ${price.toFixed(2)} is already outside the stop and target`);
    if (mode === 'live') throw new HttpError(400, 'Run now uses demo money');
    idea = { s, stop, target }; body.symbols = [s]; body.maxPositions = 1;
  }
  if (source === 'strategy' && !strategyById(body.strategy)) throw new HttpError(400, 'Unknown strategy');
  if (source === 'signals' && !f.signalsRealtime) throw new HttpError(402, 'Signal bots need real-time signals (Pro plan or higher)', { upgrade: true });
  let broker = null, extra = {};
  if (mode === 'live') {
    sessionUser(user, req);
    if (!f.brokers) throw new HttpError(402, 'Broker bots need the Pro plan or higher', { upgrade: true });
    const c = connOf(user, String(body.connectionId || '')), p = PROVIDERS[c.provider], e = p.envs[c.env];
    if (mine.filter((b) => b.mode === 'live').length >= f.liveBots) throw new HttpError(402, `Your plan allows ${f.liveBots} broker bot(s)`, { upgrade: true });
    if (e.real && (f.brokers !== 'live' || !LIVE_ENABLED)) throw new HttpError(403, f.brokers !== 'live' ? 'Real-money bots need the Elite plan' : 'Real-money trading is turned off on this server');
    const syms = (body.symbols || []).map(String);
    const wrong = syms.filter((s) => !p.assets.includes(platform.market.get(s)?.type));
    if (wrong.length) throw new HttpError(400, `${p.name} does not trade ${wrong.join(', ')} here (${p.assets.join(' and ')} only)`);
    const sim = syms.filter((s) => !platform.market.get(s)?.real);
    if (e.real && sim.length) throw new HttpError(400, `Real-money bots need real market data, which these symbols do not have yet: ${sim.join(', ')}`);
    if (e.real && body.confirmLive !== true) throw new HttpError(400, 'Confirm that this bot will place real orders');
    extra = { connectionId: c.id, brokerLabel: `${p.name} · ${e.real ? 'real money' : e.label.toLowerCase()}`, real: e.real };
    broker = brokerFor({ connectionId: c.id, owner: user.id, capital: Math.min(1e7, +body.capital || 10000) });
    if (sim.length) extra.simWarning = `Prices for ${sim.join(', ')} are simulated on this server, so this bot's decisions will not match the broker's real prices.`;
  } else if (mine.filter((b) => b.mode === 'demo').length >= f.demoBots) throw new HttpError(402, `Your plan allows ${f.demoBots} demo bot(s)`, { upgrade: true });
  const b = platform.createBot({ name: String(body.name || 'Bot').slice(0, 40), mode, source, minConfidence: Math.max(0, Math.min(99, +body.minConfidence || 65)), triggers: Array.isArray(body.triggers) ? body.triggers.map(String).slice(0, 10) : [], strategy: strategyById(body.strategy) ? body.strategy : 'sma_cross', params: body.params, symbols: body.symbols, capital: Math.min(1e7, +body.capital || 10000), riskPct: Math.min(5, +body.riskPct || 1), maxPositions: Math.min(10, +body.maxPositions || 3), stopAtr: Math.min(10, +body.stopAtr || 2), takeAtr: Math.min(20, +body.takeAtr || 4), owner: user.id, idea, ...(code ? { code, codeName: codeName(code), evalEvery: Math.max(2, Math.min(40, +body.evalEvery || 4)) } : {}), ...extra, simWarning: undefined }, broker);
  if (extra.simWarning) b.note('info', extra.simWarning);
  if (body.autostart !== false) platform.botAction(b.id, 'start');
  saveBots(); return b.summary(platform.market);
});
// Test pasted code on one symbol's history before running it as a bot.
const codeTries = new Map();
function checkCode(user, raw) {
  if (!USER_CODE) throw new HttpError(403, 'Custom bot code is turned off on this server');
  if (!planOf(user).features.customCode) throw new HttpError(402, 'Your own bot code needs the Pro plan or higher', { upgrade: true });
  if (sandbox.problem) throw new HttpError(503, sandbox.problem);
  const code = String(raw ?? '').replace(/\r\n?/g, '\n');
  if (!code.trim()) throw new HttpError(400, 'Paste your Python code first');
  if (code.length > MAX_CODE) throw new HttpError(400, `Code is limited to ${MAX_CODE / 1000} KB`);
  return code;
}
route('POST', '/api/code/test', async ({ user, body }) => {
  if (!user) throw new HttpError(401, 'Sign in to test code');
  const code = checkCode(user, body.code), now = Date.now(), t = (codeTries.get(user.id) || []).filter((x) => now - x < 60e3);
  if (t.length >= 12) throw new HttpError(429, 'Too many tests in a minute. Wait a moment and try again.');
  t.push(now); codeTries.set(user.id, t);
  const m = platform.market.get(String(body.symbol || '')); if (!m) throw new HttpError(400, 'Unknown symbol');
  const bars = Math.max(150, Math.min(planOf(user).features.backtestDays, +body.bars || 400));
  const r = await sandbox.test(code, { bars: barsOf(m, bars), info: { symbol: m.s, name: m.n, type: m.type }, type: m.type, riskPct: Math.min(5, +body.riskPct || 1) });
  return { symbol: m.s, name: codeName(code), ...r };
});
route('POST', '/api/bots/:id/:action', ({ user, params }) => { const b = platform.bot(params.id); if (b.owner !== user?.id) throw new HttpError(404, 'Bot not found'); if (!['start', 'stop'].includes(params.action)) throw new HttpError(400, 'Unknown action'); const r = platform.botAction(b.id, params.action); saveBots(); return r; });
route('DELETE', '/api/bots/:id', ({ user, params }) => { const b = platform.bot(params.id); if (b.owner !== user?.id) throw new HttpError(404, 'Bot not found'); const r = platform.deleteBot(b.id); saveBots(); return r; });

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  try {
    if (url.pathname === '/api/stream') {
      const ip = clientIp(req);
      if (clients.size >= MAX_STREAMS || [...clients].filter((c) => c.ip === ip).length >= 8) throw new HttpError(429, 'Too many open connections');
      const user = userOf(req, url);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write('retry: 3000\n\n'); const c = { res, ip, uid: user?.id ?? null, realtime: !!planOf(user).features.signalsRealtime }; clients.add(c); req.on('close', () => clients.delete(c)); return;
    }
    if (url.pathname.startsWith('/api/')) {
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!r) throw new HttpError(404, 'Not found');
      const isHook = url.pathname === '/api/stripe/webhook';
      const raw = req.method === 'GET' || req.method === 'DELETE' ? '' : await readBody(req, true);
      let body = {}; if (raw && !isHook) { try { body = JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid JSON'); } }
      const user = userOf(req, url), sent = req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer /, '');
      if (!user && sent.startsWith('qd_')) throw new HttpError(401, 'Invalid or revoked API key');
      const out = await r.fn({ req, url, raw, body, user, params: url.pathname.match(r.re).groups || {} });
      if (out?.redirect) { res.writeHead(302, { location: out.redirect, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...(out.cookie ? { 'set-cookie': out.cookie } : {}) }); return res.end(); }
      return send(res, 200, out);
    }
    let file = path.normalize(path.join(PUBLIC, decodeURIComponent(url.pathname)));
    if (!file.startsWith(PUBLIC + path.sep) && file !== PUBLIC) throw new HttpError(403, 'Forbidden');
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) file = path.join(PUBLIC, 'index.html');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    const code = e.code && Number.isInteger(e.code) ? e.code : /Unknown|not found|No options|Pick/.test(e.message) ? 400 : 500;
    if (code === 500) console.error(e);
    send(res, code, { error: e.message, ...(e.extra || {}) });
  }
});

platform.start(TICK_MS);
if (alpacaConfigured() && process.env.DATA_PROVIDER !== 'sim') startAlpacaFeed(platform);
const HOST = process.env.HOST || '127.0.0.1'; // this computer only; set HOST=0.0.0.0 on a server that others reach
server.listen(PORT, HOST, () => {
  console.log(`QuantDesk running at http://localhost:${PORT}`);
  if (HOST !== '127.0.0.1' && !HTTPS) console.log('  note: PUBLIC_URL is not https. On the internet, put QuantDesk behind HTTPS (see README "Put it online").');
  if (STRIPE_KEY && (!STRIPE_WH || !STRIPE_PRICES.pro || !STRIPE_PRICES.elite)) console.log('  note: Stripe is missing STRIPE_WEBHOOK_SECRET or a price id. Run: node scripts/stripe-setup.mjs');
  if (HOST !== '127.0.0.1' && DEMO_BILLING) console.log('  note: demo billing is on, so anyone can switch to a paid plan for free. Set up Stripe or DEMO_BILLING=off.');
  console.log(`  market feed: ${alpacaConfigured() ? 'Alpaca (real)' : 'simulated'} · real-money broker trading: ${LIVE_ENABLED ? 'ENABLED' : 'off (paper/testnet only)'} · billing: ${STRIPE_KEY ? 'Stripe' : 'demo'}`);
});
const shutdown = () => { py.stop(); saveBots(); store.flush(); process.exit(0); };
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
