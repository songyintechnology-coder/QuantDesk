// Connects to the QuantDesk server if one is reachable; otherwise runs the same engine in the browser.
import { Platform } from './engine/platform.js';

class Remote {
  constructor(info) { this.mode = 'server'; this.info = info; this.handlers = {}; this.token = null; try { this.token = localStorage.getItem('qd_token'); } catch {} }
  async req(method, p, body) {
    const r = await fetch('api/' + p, { method, headers: { 'content-type': 'application/json', ...(this.token ? { authorization: 'Bearer ' + this.token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({ error: 'Bad response' }));
    if (!r.ok) { const e = new Error(j.error || r.statusText); e.status = r.status; e.upgrade = j.upgrade; throw e; }
    return j;
  }
  setToken(t) { this.token = t; try { t ? localStorage.setItem('qd_token', t) : localStorage.removeItem('qd_token'); } catch {} this.stream(); }
  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); }
  stream() {
    this.es?.close();
    this.es = new EventSource('api/stream' + (this.token ? '?token=' + encodeURIComponent(this.token) : ''));
    for (const ev of ['tick', 'news', 'analysis', 'opportunities', 'activity', 'bot', 'signal', 'signalUpdate']) this.es.addEventListener(ev, (m) => (this.handlers[ev] || []).forEach((f) => f(JSON.parse(m.data))));
    this.es.onerror = () => (this.handlers.status || []).forEach((f) => f('reconnecting'));
    this.es.onopen = () => (this.handlers.status || []).forEach((f) => f('live'));
  }
  snapshot() { return this.req('GET', 'snapshot'); }
  asset(s, bars) { return this.req('GET', `asset/${s}?bars=${bars || 260}`); }
  signals() { return this.req('GET', 'signals'); }
  keys() { return this.req('GET', 'keys'); }
  createKey(name) { return this.req('POST', 'keys', { name }); }
  deleteKey(id) { return this.req('DELETE', `keys/${id}`); }
  options(s) { return this.req('GET', `options/${s}`); }
  unusual() { return this.req('GET', 'options-unusual'); }
  scan() { return this.req('POST', 'scan'); }
  backtest(b) { return this.req('POST', 'backtest', b); }
  optimize(b) { return this.req('POST', 'research/optimize', b); }
  compare(b) { return this.req('POST', 'research/compare', b); }
  monteCarlo(b) { return this.req('POST', 'research/montecarlo', b); }
  bots() { return this.req('GET', 'bots'); }
  bot(id) { return this.req('GET', `bots/${id}`); }
  createBot(c) { return this.req('POST', 'bots', c); }
  testCode(b) { return this.req('POST', 'code/test', b); }
  botAction(id, a) { return this.req('POST', `bots/${id}/${a}`); }
  deleteBot(id) { return this.req('DELETE', `bots/${id}`); }
  brokers() { return this.req('GET', 'brokers'); }
  connectBroker(b) { return this.req('POST', 'brokers', b); }
  testBroker(id) { return this.req('POST', `brokers/${id}/test`); }
  deleteBroker(id) { return this.req('DELETE', `brokers/${id}`); }
  plans() { return this.req('GET', 'plans'); }
  async me() { if (!this.token) return null; try { return (await this.req('GET', 'me')).user; } catch { this.setToken(null); return null; } }
  async login(email, password) { const r = await this.req('POST', 'auth/login', { email, password }); this.setToken(r.token); return r.user; }
  async register(email, password) { const r = await this.req('POST', 'auth/register', { email, password }); this.setToken(r.token); return r.user; }
  logout() { this.setToken(null); }
  subscribe(plan) { return this.req('POST', 'subscribe', { plan }); }
  billingPortal() { return this.req('POST', 'billing/portal', {}); }
}

const ALL = { signalsRealtime: true, api: true, opportunities: 99, options: true, research: true, demoBots: 20, brokers: null, liveBots: 0, backtestDays: 600 };
class Local {
  constructor() {
    this.mode = 'preview'; this.info = { live: false, realData: false };
    this.p = new Platform({ ticksPerDay: 160 }); this.p.start(1500);
    const b = this.p.createBot({ name: 'Momentum sampler', strategy: 'multi_factor', symbols: ['NVDA', 'META', 'BTC', 'ETH', 'SOL'], capital: 25000, maxPositions: 4, evalEvery: 3, cooldown: 12, owner: 'me' });
    b.start();
    const b2 = this.p.createBot({ name: 'Trend follower', strategy: 'sma_cross', params: { fast: 5, slow: 20 }, symbols: ['AAPL', 'MSFT', 'AMZN', 'GOOGL'], capital: 20000, evalEvery: 4, owner: 'me' });
    b2.start();
    const b3 = this.p.createBot({ name: 'Signal follower', source: 'signals', minConfidence: 60, symbols: ['NVDA', 'META', 'AMZN', 'MSFT', 'BTC', 'ETH', 'SOL', 'TSLA'], capital: 25000, maxPositions: 5, owner: 'me' });
    b3.since = Date.now() - 3 * 864e5; b3.start(); // also act on still-open signals from the last 3 days so the demo starts with trades
  }
  on(ev, fn) { if (ev === 'status') return fn('live'); this.p.on(ev, fn); }
  stream() {}
  wrap(f) { return new Promise((ok, bad) => setTimeout(() => { try { ok(structuredClone(f())); } catch (e) { bad(e); } }, 0)); }
  snapshot() { return this.wrap(() => this.p.snapshot('me')); }
  asset(s, bars) { return this.wrap(() => this.p.asset(s, bars)); }
  signals() { return this.wrap(() => this.p.signalList()); }
  keys() { return Promise.resolve([]); }
  createKey() { return Promise.reject(new Error('API keys are issued by the QuantDesk server.')); }
  deleteKey() { return Promise.resolve(); }
  options(s) { return this.wrap(() => this.p.options(s)); }
  unusual() { return this.wrap(() => this.p.unusual()); }
  scan() { return this.wrap(() => this.p.scan('manual')); }
  backtest(b) { return this.wrap(() => this.p.runBacktest(b)); }
  optimize(b) { return this.wrap(() => this.p.optimize(b)); }
  compare(b) { return this.wrap(() => this.p.compare(b)); }
  monteCarlo(b) { return this.wrap(() => this.p.monteCarlo(b)); }
  bots() { return this.wrap(() => this.p.botList('me')); }
  bot(id) { return this.wrap(() => this.p.bot(id).detail(this.p.market)); }
  testCode() { return Promise.reject(new Error('Your own code runs in a sandbox on the QuantDesk server. Start the server to test it.')); }
  createBot(c) { return this.wrap(() => { if (c.mode === 'live') throw new Error('Broker accounts need the QuantDesk server.'); if (c.source === 'code') throw new Error('Your own code runs in a sandbox on the QuantDesk server. Start the server to run it.'); const b = this.p.createBot({ ...c, owner: 'me', evalEvery: 3 }); this.p.botAction(b.id, 'start'); return b.summary(this.p.market); }); }
  botAction(id, a) { return this.wrap(() => this.p.botAction(id, a)); }
  deleteBot(id) { return this.wrap(() => this.p.deleteBot(id)); }
  plans() { return Promise.resolve([{ id: 'free', name: 'Starter', price: 0, blurb: 'Live dashboard and analysis to get started', features: { signalsRealtime: false, api: false, opportunities: 3, options: false, research: false, demoBots: 1, brokers: null, liveBots: 0, backtestDays: 250 } }, { id: 'pro', name: 'Pro', price: 49, blurb: 'Real-time signals, research toolkit, demo bots and broker paper trading', features: { signalsRealtime: true, api: true, opportunities: 99, options: true, research: true, demoBots: 5, brokers: 'paper', liveBots: 2, backtestDays: 600 } }, { id: 'elite', name: 'Elite', price: 149, blurb: 'Everything in Pro plus real-money trading in your own broker account', features: { signalsRealtime: true, api: true, opportunities: 99, options: true, research: true, demoBots: 20, brokers: 'live', liveBots: 5, backtestDays: 600 } }]); }
  // Preview accounts live only in this browser (localStorage), so sign in, sign up and plan changes can be tried without a server.
  // Every feature stays unlocked in the preview whatever the plan; the server enforces plans for real.
  accts() { try { return JSON.parse(localStorage.getItem('qd_preview_accounts')) || {}; } catch { return {}; } }
  saveAccts(a) { try { localStorage.setItem('qd_preview_accounts', JSON.stringify(a)); } catch {} }
  session(email) { try { email ? localStorage.setItem('qd_preview_session', email) : localStorage.removeItem('qd_preview_session'); } catch {} }
  async hash(pw, salt) {
    if (!crypto?.subtle) throw new Error('This browser cannot create a secure preview account here.');
    const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 100000, hash: 'SHA-256' }, k, 256);
    return [...new Uint8Array(bits)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  async plansById() { return Object.fromEntries((await this.plans()).map((p) => [p.id, p])); }
  async userOf(email) { const a = this.accts()[email]; if (!a) return null; const p = (await this.plansById())[a.plan] || (await this.plansById()).free; return { id: 'me', email, plan: p.id, planName: p.name, features: ALL, createdAt: a.createdAt, preview: true }; }
  async me() { let e = null; try { e = localStorage.getItem('qd_preview_session'); } catch {} return e ? this.userOf(e) : null; }
  async login(email, password) {
    const e = String(email || '').trim().toLowerCase(), a = this.accts()[e];
    if (!a || (await this.hash(String(password || ''), a.salt)) !== a.hash) throw new Error('Wrong email or password');
    this.session(e); return this.userOf(e);
  }
  async register(email, password) {
    const e = String(email || '').trim().toLowerCase(), pw = String(password || ''), all = this.accts();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error('Enter a valid email');
    if (pw.length < 8) throw new Error('Password must be at least 8 characters');
    if (all[e]) throw new Error('An account with this email already exists');
    const salt = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
    all[e] = { salt, hash: await this.hash(pw, salt), plan: 'free', createdAt: Date.now() }; this.saveAccts(all);
    this.session(e); return this.userOf(e);
  }
  logout() { this.session(null); }
  async subscribe(plan) {
    const e = (await this.me())?.email; if (!e) throw new Error('Sign in first');
    if (!(await this.plansById())[plan]) throw new Error('Unknown plan');
    const all = this.accts(); all[e].plan = plan; this.saveAccts(all); return { user: await this.userOf(e), demo: true };
  }
}

export async function connect() {
  try {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch('api/health', { signal: ctl.signal }); clearTimeout(tm);
    if (r.ok) { const j = await r.json(); if (j.ok) { const a = new Remote(j); a.stream(); return a; } }
  } catch {}
  return new Local();
}
