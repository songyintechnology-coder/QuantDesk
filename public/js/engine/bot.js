// Trading bots. A bot runs a strategy over its symbols and sends orders to a broker:
// PaperBroker (demo, simulated fills) or a user's connected broker account (server/brokers.js).
import { atr } from './indicators.js';
import { strategyById, defaults } from './strategies.js';
import { rid } from './rng.js';

export class PaperBroker {
  constructor(cash = 10000, state = null) {
    this.kind = 'paper'; this.fee = 0.001; this.slip = 0.0005;
    Object.assign(this, { cash, start: cash, positions: {} }, state || {});
  }
  async submit({ symbol, side, qty, price }) {
    const px = price * (1 + (side === 'buy' ? 1 : -1) * this.slip), f = px * qty * this.fee;
    if (side === 'buy') {
      if (px * qty + f > this.cash + 1e-6) throw new Error('Insufficient buying power');
      this.cash -= px * qty + f;
      const p = this.positions[symbol] || { qty: 0, avg: 0 };
      p.avg = (p.avg * p.qty + px * qty) / (p.qty + qty); p.qty += qty; this.positions[symbol] = p;
    } else {
      const p = this.positions[symbol]; if (!p || p.qty < qty - 1e-9) throw new Error('No position to sell');
      this.cash += px * qty - f; p.qty -= qty; if (p.qty <= 1e-9) delete this.positions[symbol];
    }
    return { id: rid('o_'), symbol, side, qty, price: px, fee: f, status: 'filled', t: Date.now() };
  }
  equity(prices) { return this.cash + Object.entries(this.positions).reduce((s, [k, p]) => s + p.qty * (prices[k] ?? p.avg), 0); }
  state() { return { cash: this.cash, start: this.start, positions: this.positions }; }
}

export class Bot {
  constructor(cfg, broker) {
    const st = strategyById(cfg.strategy) || strategyById('sma_cross');
    this.id = cfg.id || rid('bot_'); this.owner = cfg.owner || null;
    this.cfg = { name: 'Bot', mode: 'demo', source: 'strategy', minConfidence: 65, triggers: [], capital: 10000, riskPct: 1, maxPositions: 3, stopAtr: 2, takeAtr: 4, evalEvery: 4, cooldown: 24, ...cfg, strategy: st.id, params: { ...defaults(st), ...(cfg.params || {}) } };
    this.strat = st; this.broker = broker; this.status = cfg.status || 'stopped';
    this.log = cfg.log || []; this.trades = cfg.trades || []; this.curve = cfg.curve || []; this.meta = cfg.meta || {}; this.n = 0; this.busy = false; this.errs = 0; this.codeErrs = 0; this.runner = null;
    this.createdAt = cfg.createdAt || Date.now();
    this.taken = new Set(cfg.taken || []); this.since = cfg.since || 0; // signal ids already traded, earliest signal time accepted
  }
  note(kind, msg) { const e = { t: Date.now(), kind, msg }; this.log.unshift(e); if (this.log.length > 200) this.log.pop(); return e; }
  get label() {
    if (this.cfg.source === 'code') return `My code: ${this.cfg.codeName || 'Python'}`;
    if (this.cfg.source === 'idea') { const d = this.cfg.idea || {}, f = (x) => (+x).toFixed(x < 5 ? 4 : 2); return `Trade idea: ${d.s} long, stop ${f(d.stop)}, target ${f(d.target)}`; }
    return this.cfg.source === 'signals' ? `Signal follower (confidence ${this.cfg.minConfidence}+)` : this.strat.name;
  }
  start() { if (!this.since) this.since = Date.now(); this.status = 'running'; return this.note('info', `Started in ${this.cfg.mode} mode with ${this.label}`); }
  stop() { this.status = 'stopped'; return this.note('info', 'Stopped'); }
  prices(market) { return Object.fromEntries(this.cfg.symbols.map((s) => [s, market.get(s)?.candles.at(-1).c])); }

  async step(market, signals) {
    if (this.status !== 'running' || this.busy) return [];
    if (this.cfg.source === 'idea') return this.stepIdea(market);
    if (this.cfg.source === 'code') return this.stepCode(market);
    if (this.cfg.source === 'signals') return this.stepSignals(market, signals);
    this.n++; const ev = [], prices = this.prices(market);
    if (this.n % 2 === 0) { this.curve.push({ t: Date.now(), v: this.broker.equity(prices) }); if (this.curve.length > 600) this.curve.splice(0, this.curve.length - 600); }
    if (this.n % this.cfg.evalEvery) return ev;
    this.busy = true;
    try {
      await this.syncBroker(ev);
      for (const s of this.cfg.symbols) {
        const m = market.get(s); if (!m) continue;
        const cs = m.candles.slice(-260), price = cs.at(-1).c, sig = this.strat.signals(cs, this.cfg.params).at(-1), a = atr(cs, 14).at(-1) || price * 0.02;
        const pos = this.broker.positions[s], mt = (this.meta[s] ||= {});
        if (pos && pos.qty > 0) {
          const reason = price <= mt.stop ? 'stop loss' : price >= mt.take ? 'take profit' : sig <= 0 ? 'signal exit' : null;
          if (reason) {
            const o = await this.order(s, 'sell', pos.qty, price, ev, reason);
            if (o) { const pnl = (o.price - pos.avg) * o.qty - o.fee; this.trades.unshift({ s, entry: pos.avg, exit: o.price, qty: o.qty, pnl, ret: o.price / pos.avg - 1, reason, t: o.t }); if (this.trades.length > 300) this.trades.pop(); mt.cool = this.n + this.cfg.cooldown; mt.stop = mt.take = null; }
          } else mt.stop = Math.max(mt.stop ?? 0, price - this.cfg.stopAtr * a); // trailing stop
        } else if (sig > 0 && !(mt.cool > this.n)) {
          const open = Object.keys(this.broker.positions).filter((k) => this.cfg.symbols.includes(k)).length;
          if (open >= this.cfg.maxPositions) continue;
          const eq = this.broker.equity(prices), byRisk = (eq * this.cfg.riskPct) / 100 / (this.cfg.stopAtr * a), byAlloc = eq / this.cfg.maxPositions / price;
          let qty = Math.min(byRisk, byAlloc, (this.broker.cash * 0.98) / price);
          qty = m.type === 'stock' ? Math.floor(qty) : Math.floor(qty * 1e4) / 1e4;
          if (qty * price < 10) continue;
          const o = await this.order(s, 'buy', qty, price, ev, 'signal entry');
          if (o) { mt.stop = price - this.cfg.stopAtr * a; mt.take = price + this.cfg.takeAtr * a; mt.entry = o.price; }
        }
      }
      this.errs = 0;
    } catch (e) { this.fail(e, ev); }
    finally { this.busy = false; }
    return ev;
  }
  // Signal-following mode: buy confirmed buy signals on the bot's symbols, using each signal's own stop and
  // target; exit when the stop or target is hit, the signal closes, or a qualifying sell signal fires.
  wants(sig) { return sig.confidence >= this.cfg.minConfidence && this.cfg.symbols.includes(sig.s) && (!this.cfg.triggers?.length || this.cfg.triggers.includes(sig.trigger)); }
  async stepSignals(market, eng) {
    this.n++; const ev = [], prices = this.prices(market);
    if (this.n % 2 === 0) { this.curve.push({ t: Date.now(), v: this.broker.equity(prices) }); if (this.curve.length > 600) this.curve.splice(0, this.curve.length - 600); }
    if (!eng || this.n % 2) return ev;
    this.busy = true;
    try {
      await this.syncBroker(ev);
      const list = eng.recent(200);
      for (const [s, pos] of Object.entries(this.broker.positions)) {
        if (!this.cfg.symbols.includes(s) || !(pos.qty > 0)) continue;
        const mt = this.meta[s] || {}, price = prices[s], sig = list.find((x) => x.id === mt.sigId);
        const against = list.find((x) => x.s === s && x.side === 'short' && x.status === 'active' && x.t > (mt.at || 0) && this.wants(x));
        const reason = price <= mt.stop ? 'stop loss' : price >= mt.take ? 'take profit' : against ? `sell signal (${against.triggerName})` : sig && sig.status !== 'active' ? `signal closed: ${sig.status}` : null;
        if (!reason) continue;
        const o = await this.order(s, 'sell', pos.qty, price, ev, reason);
        if (o) { const pnl = (o.price - pos.avg) * o.qty - o.fee; this.trades.unshift({ s, entry: pos.avg, exit: o.price, qty: o.qty, pnl, ret: o.price / pos.avg - 1, reason, t: o.t, sigId: mt.sigId }); if (this.trades.length > 300) this.trades.pop(); delete this.meta[s]; }
      }
      const fresh = list.filter((x) => x.status === 'active' && x.side === 'long' && x.t >= this.since && !this.taken.has(x.id) && this.wants(x)).sort((a, b) => b.confidence - a.confidence);
      for (const sig of fresh) {
        this.taken.add(sig.id);
        const s = sig.s, price = prices[s], m = market.get(s);
        if (this.broker.positions[s]?.qty > 0 || !(price > sig.stop && price < sig.target)) continue;
        const open = Object.keys(this.broker.positions).filter((k) => this.cfg.symbols.includes(k)).length;
        if (open >= this.cfg.maxPositions) { ev.push(this.note('info', `Skipped ${s} signal: ${open} positions already open`)); continue; }
        const eq = this.broker.equity(prices), byRisk = (eq * this.cfg.riskPct) / 100 / (price - sig.stop), byAlloc = eq / this.cfg.maxPositions / price;
        let qty = Math.min(byRisk, byAlloc, (this.broker.cash * 0.98) / price);
        qty = m.type === 'stock' ? Math.floor(qty) : Math.floor(qty * 1e4) / 1e4;
        if (qty * price < 10) continue;
        const o = await this.order(s, 'buy', qty, price, ev, `${sig.triggerName} signal, confidence ${sig.confidence}`);
        if (o) this.meta[s] = { stop: sig.stop, take: sig.target, entry: o.price, sigId: sig.id, at: Date.now() };
      }
      if (this.taken.size > 500) this.taken = new Set([...this.taken].slice(-300));
      this.errs = 0;
    } catch (e) { this.fail(e, ev); }
    finally { this.busy = false; }
    return ev;
  }
  // Idea mode ("Run now" on a daily opportunity): buy the idea straight away with the bot's capital,
  // then sell when the price reaches the idea's stop or target, and stop the bot.
  async stepIdea(market) {
    this.n++; const ev = [], prices = this.prices(market), { s, stop, target } = this.cfg.idea || {};
    if (this.n % 2 === 0) { this.curve.push({ t: Date.now(), v: this.broker.equity(prices) }); if (this.curve.length > 600) this.curve.splice(0, this.curve.length - 600); }
    const m = market.get(s), price = prices[s]; if (!m || !(price > 0)) return ev;
    this.busy = true;
    try {
      await this.syncBroker(ev);
      const pos = this.broker.positions[s], mt = (this.meta[s] ||= {});
      if (pos?.qty > 0) {
        const reason = price <= mt.stop ? 'stop loss' : price >= mt.take ? 'take profit' : null;
        if (reason) {
          const o = await this.order(s, 'sell', pos.qty, price, ev, reason);
          if (o) {
            const pnl = (o.price - pos.avg) * o.qty - o.fee;
            this.trades.unshift({ s, entry: pos.avg, exit: o.price, qty: o.qty, pnl, ret: o.price / pos.avg - 1, reason, t: o.t });
            this.meta[s] = { done: true }; this.status = 'stopped'; ev.push(this.note('info', `Idea closed by ${reason}; bot stopped`));
          }
        }
      } else if (!mt.done) {
        if (!(price > stop && price < target)) {
          this.meta[s] = { done: true }; this.status = 'stopped';
          ev.push(this.note('info', `Not bought: ${s} at ${price.toFixed(2)} is already ${price <= stop ? 'at or below the stop' : 'at or above the target'}; bot stopped`));
        } else {
          let qty = (Math.min(this.cfg.capital, this.broker.cash) * 0.98) / price;
          qty = m.type === 'stock' ? Math.floor(qty) : Math.floor(qty * 1e4) / 1e4;
          if (qty * price < 10) { this.status = 'stopped'; ev.push(this.note('error', `Capital is too small to buy ${s}; bot stopped`)); }
          else { const o = await this.order(s, 'buy', qty, price, ev, 'trade idea, run now'); if (o) this.meta[s] = { stop, take: target, entry: o.price, at: Date.now() }; }
        }
      }
      this.errs = 0;
    } catch (e) { this.fail(e, ev); }
    finally { this.busy = false; }
    return ev;
  }
  // Code mode: the user's own Python decides (run by the server's sandbox through this.runner).
  // The bot sizes orders, enforces the stop and target the code gives (or ATR defaults) and keeps the code's state.
  // The code runs in the background so a slow run never holds up the market tick; its events arrive through onAsync.
  stepCode(market) {
    this.n++; const ev = [], prices = this.prices(market);
    if (this.n % 2 === 0) { this.curve.push({ t: Date.now(), v: this.broker.equity(prices) }); if (this.curve.length > 600) this.curve.splice(0, this.curve.length - 600); }
    if (this.n % this.cfg.evalEvery) return ev;
    if (!this.runner) { if (!this.meta._norun) { this.meta._norun = 1; ev.push(this.note('error', 'Python code runs on the QuantDesk server only. Start the server to run this bot.')); } return ev; }
    this.busy = true;
    this.lastRun = this.runCode(market).then((out) => { this.onAsync?.(out); return out; });
    return ev;
  }
  async runCode(market) {
    const ev = [], prices = this.prices(market);
    try {
      await this.syncBroker(ev);
      const close = async (s, pos, price, reason) => {
        const o = await this.order(s, 'sell', pos.qty, price, ev, reason);
        if (o) { const pnl = (o.price - pos.avg) * o.qty - o.fee; this.trades.unshift({ s, entry: pos.avg, exit: o.price, qty: o.qty, pnl, ret: o.price / pos.avg - 1, reason, t: o.t }); if (this.trades.length > 300) this.trades.pop(); const st = this.meta[s]?.state; this.meta[s] = { state: st }; }
      };
      for (const s of this.cfg.symbols) { // stops and targets first, between code runs as well
        const pos = this.broker.positions[s], mt = this.meta[s] || {}, price = prices[s];
        if (pos?.qty > 0 && price > 0) { const r = price <= mt.stop ? 'stop loss' : price >= mt.take ? 'take profit' : null; if (r) await close(s, pos, price, r); }
      }
      const eq = this.broker.equity(prices), req = {};
      for (const s of this.cfg.symbols) {
        const m = market.get(s); if (!m) continue;
        const pos = this.broker.positions[s], mt = this.meta[s] || {};
        req[s] = { info: { name: m.n, type: m.type, cash: this.broker.cash, equity: eq }, bars: m.candles.slice(-260).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]),
          position: pos?.qty > 0 ? { qty: pos.qty, avg: pos.avg, stop: mt.stop ?? null, target: mt.take ?? null } : null, state: mt.state || {} };
      }
      let out; try { out = await this.runner(this.cfg.code, req); } catch (e) { out = { error: e.message }; }
      if (this.status !== 'running') return ev; // stopped or deleted while the code ran
      for (const line of (out.prints || []).slice(0, 5)) ev.push(this.note('info', `print: ${line}`));
      const errs = [out.error, ...Object.entries(out.decisions || {}).filter(([, d]) => d.error).map(([s, d]) => `${s}: ${d.error}`)].filter(Boolean);
      if (errs.length) {
        const msg = errs.join(' | ').slice(0, 400);
        if (msg !== this.meta._lastErr) ev.push(this.note('error', `Code error: ${msg}`));
        this.meta._lastErr = msg;
        if (++this.codeErrs >= 20) { this.status = 'stopped'; ev.push(this.note('error', 'Stopped after 20 code errors in a row. Fix the code, then start the bot again.')); }
      } else { this.codeErrs = 0; this.meta._lastErr = null; }
      for (const [s, d] of Object.entries(out.decisions || {})) {
        if (d.error || !req[s]) continue;
        const mt = (this.meta[s] ||= {}); if (d.state && typeof d.state === 'object') mt.state = d.state;
        const m = market.get(s), price = prices[s], pos = this.broker.positions[s];
        if (pos?.qty > 0) {
          if (d.action === 'sell') await close(s, pos, price, 'your code: sell');
          else { if (d.stop > 0 && d.stop < price) mt.stop = d.stop; if (d.target > price) mt.take = d.target; }
        } else if (d.action === 'buy' && price > 0) {
          const open = Object.keys(this.broker.positions).filter((k) => this.cfg.symbols.includes(k)).length;
          if (open >= this.cfg.maxPositions) { ev.push(this.note('info', `Skipped ${s} buy: ${open} positions already open`)); continue; }
          const a = atr(m.candles.slice(-60), 14).at(-1) || price * 0.02;
          const stop = d.stop > 0 && d.stop < price ? d.stop : price - this.cfg.stopAtr * a, take = d.target > price ? d.target : price + this.cfg.takeAtr * a;
          let qty = d.size > 0 ? (eq * Math.min(1, d.size)) / price : Math.min((eq * this.cfg.riskPct) / 100 / (price - stop), eq / this.cfg.maxPositions / price);
          qty = Math.min(qty, (Math.min(this.broker.cash, this.cfg.capital) * 0.98) / price);
          qty = m.type === 'stock' ? Math.floor(qty) : Math.floor(qty * 1e4) / 1e4;
          if (qty * price < 10) { ev.push(this.note('info', `Skipped ${s} buy: order would be under $10`)); continue; }
          const o = await this.order(s, 'buy', qty, price, ev, 'your code: buy');
          if (o) Object.assign(mt, { stop, take, entry: o.price, at: Date.now() });
        }
      }
      this.errs = 0;
    } catch (e) { this.fail(e, ev); }
    finally { this.busy = false; }
    return ev;
  }
  async syncBroker(ev) {
    if (!this.broker.sync) return;
    await this.broker.sync();
    for (const n of this.broker.notes?.splice(0) || []) ev.push(this.note('info', n));
  }
  // A broker that keeps failing (revoked key, account blocked) stops the bot instead of retrying forever.
  fail(e, ev) {
    ev.push(this.note('error', e.message));
    if (this.broker.kind !== 'paper' && ++this.errs >= 5) { this.status = 'stopped'; ev.push(this.note('error', 'Stopped after 5 broker errors in a row. Check the broker connection, then start the bot again.')); }
  }
  async order(s, side, qty, price, ev, reason) {
    try {
      const o = await this.broker.submit({ symbol: s, side, qty, price });
      ev.push(this.note(side, `${side === 'buy' ? 'Bought' : 'Sold'} ${+qty.toFixed(4)} ${s} at ${o.price.toFixed(o.price < 5 ? 4 : 2)} (${reason})`)); return o;
    } catch (e) { ev.push(this.note('error', `${side} ${s} failed: ${e.message}`)); return null; }
  }
  summary(market) {
    const prices = this.prices(market), eq = this.broker.equity(prices), start = this.broker.start || this.cfg.capital;
    const wins = this.trades.filter((t) => t.pnl > 0).length;
    return {
      id: this.id, owner: this.owner, name: this.cfg.name, mode: this.cfg.mode, status: this.status, strategy: this.strat.id, strategyName: this.label, source: this.cfg.source, params: this.cfg.params,
      symbols: this.cfg.symbols, equity: eq, cash: this.broker.cash, pnl: eq - start, pnlPct: eq / start - 1, trades: this.trades.length, winRate: this.trades.length ? wins / this.trades.length : 0,
      positions: Object.entries(this.broker.positions).map(([s, p]) => ({ s, qty: p.qty, avg: p.avg, price: prices[s] ?? p.avg, upl: ((prices[s] ?? p.avg) - p.avg) * p.qty, stop: this.meta[s]?.stop, take: this.meta[s]?.take })),
      curve: this.curve.filter((_, i, a) => i % Math.ceil(a.length / 120) === 0 || i === a.length - 1), lastLog: this.log[0] || null, createdAt: this.createdAt, cfg: this.cfg.code ? { ...this.cfg, code: undefined } : this.cfg,
    };
  }
  detail(market) { return { ...this.summary(market), code: this.cfg.code, curve: this.curve, log: this.log.slice(0, 100), tradeList: this.trades.slice(0, 100) }; }
  toJSON() { return { ...this.cfg, id: this.id, owner: this.owner, status: this.status, log: this.log.slice(0, 100), trades: this.trades.slice(0, 200), curve: this.curve.slice(-400), meta: this.meta, createdAt: this.createdAt, taken: [...this.taken].slice(-300), since: this.since, broker: this.broker.state ? this.broker.state() : null }; }
}
