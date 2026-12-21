// Market data engine: simulated feed by default, real data can be pushed in by a provider.
import { mulberry32, hashStr, gauss } from './rng.js';

export const DAY = 864e5;
// Prices, fundamentals and news below are SIMULATED sample values for demonstration.
export const UNIVERSE = [
  { s: 'AAPL', n: 'Apple', type: 'stock', sector: 'Technology', p: 240, vol: 0.24, f: { pe: 31, peg: 2.6, epsG: 0.09, revG: 0.06, margin: 0.26, de: 1.5, roe: 1.4 } },
  { s: 'MSFT', n: 'Microsoft', type: 'stock', sector: 'Technology', p: 470, vol: 0.22, f: { pe: 34, peg: 2.1, epsG: 0.15, revG: 0.14, margin: 0.36, de: 0.3, roe: 0.33 } },
  { s: 'NVDA', n: 'Nvidia', type: 'stock', sector: 'Semiconductors', p: 165, vol: 0.45, f: { pe: 42, peg: 1.1, epsG: 0.48, revG: 0.55, margin: 0.55, de: 0.15, roe: 0.9 } },
  { s: 'AMD', n: 'AMD', type: 'stock', sector: 'Semiconductors', p: 150, vol: 0.48, f: { pe: 38, peg: 1.3, epsG: 0.3, revG: 0.2, margin: 0.1, de: 0.05, roe: 0.05 } },
  { s: 'AMZN', n: 'Amazon', type: 'stock', sector: 'Consumer', p: 215, vol: 0.3, f: { pe: 36, peg: 1.4, epsG: 0.25, revG: 0.11, margin: 0.1, de: 0.6, roe: 0.22 } },
  { s: 'GOOGL', n: 'Alphabet', type: 'stock', sector: 'Communication', p: 190, vol: 0.28, f: { pe: 22, peg: 1.2, epsG: 0.2, revG: 0.13, margin: 0.29, de: 0.1, roe: 0.3 } },
  { s: 'META', n: 'Meta Platforms', type: 'stock', sector: 'Communication', p: 610, vol: 0.34, f: { pe: 26, peg: 1.3, epsG: 0.22, revG: 0.18, margin: 0.38, de: 0.3, roe: 0.35 } },
  { s: 'TSLA', n: 'Tesla', type: 'stock', sector: 'Automotive', p: 330, vol: 0.6, f: { pe: 95, peg: 4.5, epsG: -0.1, revG: 0.02, margin: 0.07, de: 0.2, roe: 0.1 } },
  { s: 'NFLX', n: 'Netflix', type: 'stock', sector: 'Communication', p: 900, vol: 0.33, f: { pe: 40, peg: 1.6, epsG: 0.28, revG: 0.15, margin: 0.24, de: 0.7, roe: 0.36 } },
  { s: 'JPM', n: 'JPMorgan Chase', type: 'stock', sector: 'Financials', p: 255, vol: 0.2, f: { pe: 13, peg: 1.8, epsG: 0.07, revG: 0.08, margin: 0.33, de: 1.3, roe: 0.17 } },
  { s: 'XOM', n: 'Exxon Mobil', type: 'stock', sector: 'Energy', p: 112, vol: 0.22, f: { pe: 14, peg: 3.2, epsG: -0.05, revG: -0.03, margin: 0.1, de: 0.2, roe: 0.13 } },
  { s: 'COST', n: 'Costco', type: 'stock', sector: 'Consumer', p: 960, vol: 0.18, f: { pe: 52, peg: 4.8, epsG: 0.1, revG: 0.07, margin: 0.03, de: 0.3, roe: 0.3 } },
  { s: 'BTC', n: 'Bitcoin', type: 'crypto', sector: 'Crypto', p: 98000, vol: 0.52, f: { rank: 1, dev: 0.8, netG: 0.12, infl: 0.008, inflow: 0.6 } },
  { s: 'ETH', n: 'Ethereum', type: 'crypto', sector: 'Crypto', p: 3600, vol: 0.62, f: { rank: 2, dev: 0.95, netG: 0.1, infl: 0.002, inflow: 0.4 } },
  { s: 'SOL', n: 'Solana', type: 'crypto', sector: 'Crypto', p: 210, vol: 0.8, f: { rank: 5, dev: 0.85, netG: 0.3, infl: 0.05, inflow: 0.3 } },
  { s: 'XRP', n: 'XRP', type: 'crypto', sector: 'Crypto', p: 2.3, vol: 0.85, f: { rank: 4, dev: 0.4, netG: 0.05, infl: 0.03, inflow: 0.2 } },
  { s: 'ADA', n: 'Cardano', type: 'crypto', sector: 'Crypto', p: 0.95, vol: 0.85, f: { rank: 9, dev: 0.7, netG: 0.02, infl: 0.02, inflow: 0.05 } },
  { s: 'DOGE', n: 'Dogecoin', type: 'crypto', sector: 'Crypto', p: 0.38, vol: 0.95, f: { rank: 8, dev: 0.15, netG: 0.04, infl: 0.04, inflow: 0.1 } },
];
export const OPTIONABLE = new Set(['AAPL', 'MSFT', 'NVDA', 'AMD', 'AMZN', 'GOOGL', 'META', 'TSLA', 'NFLX', 'JPM', 'XOM', 'COST', 'BTC', 'ETH']);

// --- Headline sentiment (lexicon based; also used to score real headlines) ---
const POS = 'beat beats upgrade upgrades record surge surges buyback wins win growth raises raised inflows approval approves partnership strong bullish rally rallies outperform expands launch launches breakout soars jumps profit tops accelerates adoption'.split(' ');
const NEG = 'miss misses downgrade downgrades probe lawsuit cut cuts falls fall plunge plunges outflows hack hacked recall weak bearish delay delays investigation layoffs warning warns slump drops sinks fraud ban halts loss losses slows dump selloff'.split(' ');
export function headlineSentiment(text) {
  const w = String(text).toLowerCase().match(/[a-z]+/g) || [];
  let s = 0; for (const x of w) { if (POS.includes(x)) s++; if (NEG.includes(x)) s--; }
  return Math.max(-1, Math.min(1, s / 2));
}

const TPL = {
  stock: {
    pos: ['{n} beats earnings estimates as revenue rises {x}%', 'Analyst upgrades {n} to Buy with ${t} target', '{n} announces ${b}B share buyback', 'Unusual call buying spotted in {s} options', '{n} wins multi-year enterprise contract', '{n} raises full-year guidance on strong demand', '{n} shares rally after product launch'],
    neg: ['{n} misses revenue estimates, shares slip', 'Analyst downgrades {n} on valuation concerns', 'Regulators open probe into {n} business practices', '{n} warns of slowing demand next quarter', '{n} faces lawsuit over supply agreement', 'Heavy put buying hits {s} ahead of earnings'],
    neu: ['{n} to present at investor conference next week', '{n} schedules quarterly earnings call', '{n} names new chief financial officer', 'Options market prices {x}% move for {s}'],
  },
  crypto: {
    pos: ['{n} ETF inflows hit ${b}00M this week', '{n} network activity reaches record high', 'Large wallets accumulate {s} as exchange supply falls', '{n} upgrade launches on mainnet', 'Major payments firm adds {n} support'],
    neg: ['{n} slides as exchange outflows reverse', 'Large holder moves {s} to exchange, traders brace for selloff', 'Regulator warns on {n} derivatives risk', 'Bridge hack hits {n} ecosystem', '{n} funding rates turn negative as longs liquidate'],
    neu: ['{n} developers publish roadmap update', '{n} options open interest builds before expiry', 'Analysts debate {n} supply schedule'],
  },
};

function genHistory(a, days, end, seed) {
  const r = mulberry32(hashStr(a.s) ^ seed);
  const sd = a.vol / Math.sqrt(252);
  let px = 1, mu = 0; const out = [];
  const baseV = ((a.type === 'crypto' ? 4e9 : 6e9) / a.p) * (0.4 + r());
  for (let i = 0; i < days; i++) {
    if (i % 45 === 0 || r() < 0.012) mu = [-0.45, -0.15, 0.05, 0.25, 0.55][Math.floor(r() * 5)] * a.vol * 1.4;
    const jump = r() < 0.02 ? gauss(r) * sd * 2.5 : 0;
    const ret = mu / 252 + sd * gauss(r) + jump;
    const o = px * (1 + gauss(r) * sd * 0.2), c = px * Math.exp(ret);
    const h = Math.max(o, c) * (1 + Math.abs(gauss(r)) * sd * 0.45), l = Math.min(o, c) * (1 - Math.abs(gauss(r)) * sd * 0.45);
    const v = baseV * (0.55 + (Math.abs(ret) / sd) * 0.45) * Math.exp(gauss(r) * 0.25);
    out.push({ t: end - (days - 1 - i) * DAY, o, h, l, c, v }); px = c;
  }
  const k = a.p / px;
  for (const b of out) { b.o *= k; b.h *= k; b.l *= k; b.c *= k; }
  return { candles: out, baseV, mu };
}

export class Market {
  constructor({ seed = 7, days = 600, ticksPerDay = 120 } = {}) {
    this.r = mulberry32(seed ^ 99);
    this.ticksPerDay = ticksPerDay; this.tickN = 0; this.maxBars = days + 200;
    this.assets = new Map(); this.news = []; this.newsId = 0;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    for (const a of UNIVERSE) {
      const { candles, baseV, mu } = genHistory(a, days, today.getTime(), seed);
      this.assets.set(a.s, { ...a, candles, baseV, mu, bias: 0, real: false, prevClose: candles.at(-2).c });
    }
    this.seedNews(36);
  }
  get(s) { return this.assets.get(s); }
  list() { return [...this.assets.values()]; }

  seedNews(n) {
    const now = Date.now();
    for (let i = 0; i < n; i++) { const item = this.makeNews(false); item.t = now - (n - i) * 7.3 * 60e3 * (1 + this.r()); }
    this.news.sort((a, b) => a.t - b.t);
  }
  makeNews(apply = true) {
    const list = this.list(); const m = list[Math.floor(this.r() * list.length)];
    const cs = m.candles; const trend = cs.at(-1).c / cs.at(-20).c - 1;
    const x = this.r() + trend * 2; const kind = x > 0.62 ? 'pos' : x < 0.3 ? 'neg' : 'neu';
    const pool = TPL[m.type][kind];
    const title = pool[Math.floor(this.r() * pool.length)]
      .replace('{n}', m.n).replace('{s}', m.s).replace('{x}', (3 + this.r() * 12).toFixed(0))
      .replace('{t}', Math.round(cs.at(-1).c * (1.15 + this.r() * 0.2)).toLocaleString('en-US'))
      .replace('{b}', (1 + this.r() * 9).toFixed(0));
    const sentiment = kind === 'pos' ? 0.4 + this.r() * 0.6 : kind === 'neg' ? -(0.4 + this.r() * 0.6) : (this.r() - 0.5) * 0.3;
    return this.addNews({ s: m.s, title, sentiment, source: 'SimWire', sim: true }, apply);
  }
  addNews(item, apply = true) {
    const n = { id: ++this.newsId, t: Date.now(), sentiment: headlineSentiment(item.title), ...item };
    this.news.push(n); if (this.news.length > 400) this.news.shift();
    const m = this.get(n.s); if (apply && m && !m.real) m.bias += n.sentiment * 0.00025;
    return n;
  }
  newsFor(s, k = 25) { return this.news.filter((n) => n.s === s).slice(-k); }

  tick() {
    this.tickN++; const ev = { news: [], rolled: false };
    for (const m of this.assets.values()) {
      if (m.real) continue;
      const last = m.candles.at(-1);
      const sd = (m.vol / Math.sqrt(252) / Math.sqrt(this.ticksPerDay)) * 1.1;
      m.bias *= 0.985;
      const ret = m.bias + m.mu / 252 / this.ticksPerDay + sd * gauss(this.r);
      const p = last.c * Math.exp(ret);
      last.c = p; last.h = Math.max(last.h, p); last.l = Math.min(last.l, p);
      last.v += (m.baseV / this.ticksPerDay) * (0.5 + this.r()) * (1 + (Math.abs(ret) / sd) * 0.3);
    }
    if (this.r() < 0.07) ev.news.push(this.makeNews());
    if (this.tickN % this.ticksPerDay === 0) { this.rollDay(); ev.rolled = true; }
    return ev;
  }
  rollDay() {
    for (const m of this.assets.values()) {
      if (m.real) continue;
      const last = m.candles.at(-1); m.prevClose = last.c;
      if (this.r() < 0.03) m.mu = [-0.45, -0.15, 0.05, 0.25, 0.55][Math.floor(this.r() * 5)] * m.vol * 1.4;
      m.candles.push({ t: last.t + DAY, o: last.c, h: last.c, l: last.c, c: last.c, v: 0 });
      if (m.candles.length > this.maxBars) m.candles.shift();
    }
  }
  // --- hooks for real data providers ---
  setHistory(s, candles) {
    const m = this.get(s); if (!m || candles.length < 60) return false;
    m.candles = candles; m.real = true; m.prevClose = candles.at(-2).c; m.bias = 0; return true;
  }
  applyQuote(s, price, size = 0, t = Date.now()) {
    const m = this.get(s); if (!m || !m.real || !(price > 0)) return;
    const last = m.candles.at(-1); const day = new Date(t); day.setHours(0, 0, 0, 0);
    if (day.getTime() > last.t) { m.prevClose = last.c; m.candles.push({ t: day.getTime(), o: price, h: price, l: price, c: price, v: size }); if (m.candles.length > this.maxBars) m.candles.shift(); }
    else { last.c = price; last.h = Math.max(last.h, price); last.l = Math.min(last.l, price); last.v += size; }
  }
}
