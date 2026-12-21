// Platform: wires the market feed, analysis, automated scans and bots together.
// Used by the Node server and, unchanged, by the browser in standalone preview mode.
import { Emitter } from './emitter.js';
import { Market, UNIVERSE, OPTIONABLE } from './market.js';
import { analyze, dailyOpportunities, unusualOptions } from './analysis.js';
import { optionChain } from './options.js';
import { STRATEGIES, strategyById } from './strategies.js';
import { backtest, drawdown } from './backtest.js';
import { optimize, compare, monteCarlo } from './research.js';
import { Bot, PaperBroker } from './bot.js';
import { closes, sma, bbands, rsi, macd, ema } from './indicators.js';
import { SignalEngine, SIGNAL_TRIGGERS } from './signals.js';

const ppyOf = (m) => (m.type === 'crypto' ? 365 : 252);

export class Platform extends Emitter {
  constructor(o = {}) {
    super();
    this.market = new Market(o); this.analyses = {}; this.opps = { items: [], t: 0, id: 0, reason: '' };
    this.bots = new Map(); this.activity = []; this.scanEvery = o.scanEveryTicks || 0;
    this.refresh(); this.signals = new SignalEngine(this.market); this.signals.seed(this.analyses); this.scan('startup');
  }
  start(ms = 1500) { if (!this.timer) this.timer = setInterval(() => this.tick().catch((e) => console.error(e)), ms); this.intervalMs = ms; }
  stop() { clearInterval(this.timer); this.timer = null; }

  async tick() {
    const ev = this.market.tick(), n = this.market.tickN;
    this.emit('tick', { t: Date.now(), n, quotes: this.quotes() });
    for (const x of ev.news) this.emit('news', x);
    if (n % 6 === 0 || ev.rolled) {
      this.refresh(); this.emit('analysis', this.summaries());
      const fresh = this.signals.scan(this.analyses);
      for (const s of fresh) { this.emit('signal', s); this.log('signal', `${s.side === 'long' ? 'Buy' : 'Sell'} signal: ${s.s} (${s.triggerName}), confidence ${s.confidence}`); }
      for (const s of fresh.closed || []) this.emit('signalUpdate', s);
    }
    for (const s of this.signals.update()) this.emit('signalUpdate', s);
    if (ev.rolled) { this.log('session', `New trading session opened (simulated day ${Math.floor(n / this.market.ticksPerDay)})`); this.scan('new session'); }
    else if (this.scanEvery && n % this.scanEvery === 0) this.scan('scheduled');
    for (const b of this.bots.values()) {
      const out = await b.step(this.market, this.signals);
      for (const e of out) { this.log(e.kind === 'error' ? 'error' : 'bot', `${b.cfg.name}: ${e.msg}`, b.owner); }
      if (b.status === 'running' && (out.length || n % 2 === 0)) this.emit('bot', b.summary(this.market));
    }
  }
  log(kind, msg, owner = null) { const e = { t: Date.now(), kind, msg, owner }; this.activity.unshift(e); if (this.activity.length > 150) this.activity.pop(); this.emit('activity', e); return e; }

  quotes() {
    return this.market.list().map((m) => { const c = m.candles.at(-1), pc = m.prevClose; return { s: m.s, p: c.c, chg: c.c - pc, pct: c.c / pc - 1, v: c.v, t: c.t, h: c.h, l: c.l, o: c.o, real: m.real }; });
  }
  refresh() { for (const m of this.market.list()) this.analyses[m.s] = analyze(m, this.market.newsFor(m.s)); }
  summaries() { return Object.values(this.analyses).map(({ s, scores, signal, price, pct, levels, ind }) => ({ s, scores, signal, price, pct, rsi: ind.rsi, relVol: ind.relVol, atr: levels.atr })); }
  scan(reason = 'manual') {
    this.opps = { items: dailyOpportunities(this.market, this.analyses), t: Date.now(), id: this.opps.id + 1, reason };
    this.log('scan', `Opportunity scan (${reason}): ${this.opps.items.length} ideas, top pick ${this.opps.items[0]?.s ?? '—'}`);
    this.emit('opportunities', this.opps); return this.opps;
  }
  stats() {
    const q = this.quotes(), a = Object.values(this.analyses);
    const adv = q.filter((x) => x.pct > 0).length, avg = (f) => a.reduce((s, x) => s + f(x), 0) / a.length;
    const fg = Math.round(0.3 * (adv / q.length) * 100 + 0.25 * avg((x) => x.ind.rsi) + 0.25 * avg((x) => x.scores.technical) + 0.2 * avg((x) => x.scores.sentiment));
    const sig = {}; for (const x of a) sig[x.signal] = (sig[x.signal] || 0) + 1;
    return { advancers: adv, decliners: q.length - adv, total: q.length, fearGreed: fg, avgComposite: Math.round(avg((x) => x.scores.composite)), signals: sig, simulated: q.some((x) => !x.real) };
  }
  snapshot(owner) {
    return {
      t: Date.now(), tickMs: this.intervalMs || 1500, ticksPerDay: this.market.ticksPerDay, tickN: this.market.tickN,
      assets: this.market.list().map((m) => ({ s: m.s, n: m.n, type: m.type, sector: m.sector, real: m.real, optionable: OPTIONABLE.has(m.s), spark: m.candles.slice(-40).map((c) => c.c) })),
      quotes: this.quotes(), analyses: this.summaries(), news: this.market.news.slice(-40), opps: this.opps,
      activity: this.activity.filter((e) => !e.owner || e.owner === owner).slice(0, 40), stats: this.stats(),
      signals: this.signals.recent(120), signalStats: this.signals.stats(), triggers: this.signals.triggers(),
      strategies: STRATEGIES.map(({ id, name, family, desc, params }) => ({ id, name, family, desc, params })),
    };
  }
  asset(s, bars = 260) {
    const m = this.market.get(s); if (!m) throw new Error('Unknown symbol');
    const all = m.candles, c = closes(all), cut = Math.max(0, all.length - bars), sl = (a) => a.slice(cut);
    const bb = bbands(c), md = macd(c);
    return {
      meta: { s: m.s, n: m.n, type: m.type, sector: m.sector, f: m.f, real: m.real, optionable: OPTIONABLE.has(s) },
      candles: sl(all), analysis: this.analyses[s], news: this.market.newsFor(s, 20),
      ind: { sma20: sl(sma(c, 20)), sma50: sl(sma(c, 50)), sma200: sl(sma(c, 200)), ema21: sl(ema(c, 21)), bbU: sl(bb.upper), bbL: sl(bb.lower), rsi: sl(rsi(c)), macd: sl(md.line), macdSig: sl(md.signal), macdHist: sl(md.hist) },
    };
  }
  signalList(k = 150) { return { items: this.signals.recent(k), stats: this.signals.stats(), triggers: this.signals.triggers() }; }

  options(s) { const m = this.market.get(s); if (!m || !OPTIONABLE.has(s)) throw new Error('No options for this symbol'); return optionChain(m); }
  unusual() { return unusualOptions(this.market); }
  runBacktest({ symbol, strategy, params, capital = 10000, fee = 0.1, slippage = 0.05, allowShort = false, stopAtr = 0, takeAtr = 0, days = 500 }) {
    const m = this.market.get(symbol), st = strategyById(strategy); if (!m || !st) throw new Error('Unknown symbol or strategy');
    const cs = m.candles.slice(-Math.min(+days + 220, m.candles.length)), start = Math.max(1, cs.length - days);
    const r = backtest(cs, st, params, { capital: +capital, fee: fee / 100, slippage: slippage / 100, allowShort, stopAtr: +stopAtr, takeAtr: +takeAtr, start, ppy: ppyOf(m) });
    return { ...r, dd: drawdown(r.equity), candles: cs.slice(r.start - 1), offset: r.start - 1, signals: undefined, symbol, strategy, params, capital: +capital };
  }
  optimize({ symbol, strategy, ranges, metric = 'sharpe', split = 0.7, fee = 0.1, allowShort = false }) {
    const m = this.market.get(symbol), st = strategyById(strategy); if (!m || !st) throw new Error('Unknown symbol or strategy');
    return optimize(m.candles, st, ranges, { metric, split, fee: fee / 100, allowShort, ppy: ppyOf(m) });
  }
  compare({ symbols, strategies, fee = 0.1 } = {}) {
    const sts = (strategies?.length ? strategies.map(strategyById).filter(Boolean) : STRATEGIES);
    return { strategies: sts.map((s) => ({ id: s.id, name: s.name })), rows: compare(this.market, sts, symbols?.length ? symbols : UNIVERSE.map((u) => u.s), { fee: fee / 100 }) };
  }
  monteCarlo(req) { const r = this.runBacktest(req); return { mc: monteCarlo(r.trades, +req.capital || 10000, +req.runs || 1000), metrics: r.metrics }; }

  // --- bots ---
  createBot(cfg, broker) {
    const syms = (cfg.symbols || []).filter((s) => this.market.get(s)); if (!syms.length) throw new Error('Pick at least one symbol');
    const b = new Bot({ ...cfg, symbols: syms }, broker || new PaperBroker(+cfg.capital || 10000, cfg.broker));
    if (b.cfg.source === 'code') b.runner = this.codeRunner || null;
    b.onAsync = (out) => { for (const e of out) this.log(e.kind === 'error' ? 'error' : 'bot', `${b.cfg.name}: ${e.msg}`, b.owner); this.emit('bot', b.summary(this.market)); };
    this.bots.set(b.id, b); if (!cfg.status) this.log('bot', `Bot "${b.cfg.name}" created (${b.cfg.mode})`, b.owner); return b;
  }
  botList(owner) { return [...this.bots.values()].filter((b) => owner === undefined || b.owner === owner).map((b) => b.summary(this.market)); }
  bot(id) { const b = this.bots.get(id); if (!b) throw new Error('Bot not found'); return b; }
  botAction(id, action) { const b = this.bot(id); const e = action === 'start' ? b.start() : b.stop(); this.log('bot', `${b.cfg.name}: ${e.msg}`, b.owner); this.emit('bot', b.summary(this.market)); return b.summary(this.market); }
  deleteBot(id) { const b = this.bot(id); b.stop(); this.bots.delete(id); this.log('bot', `Bot "${b.cfg.name}" deleted`, b.owner); return { ok: true }; }
}
