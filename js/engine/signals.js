// Trading signals: fire when a strategy or pattern flips direction on an asset, confirmed over several
// checks to avoid flicker. Each signal carries entry, stop, target and confidence, and is tracked to its outcome.
import { STRATEGIES, defaults } from './strategies.js';
import { atr, sma, closes } from './indicators.js';
import { rid } from './rng.js';

const TRIGGERS = [
  ...STRATEGIES.map((s) => ({ id: s.id, name: s.name, desc: s.desc, fn: (cs) => s.signals(cs, defaults(s)) })),
  { id: 'golden_cross', name: 'Golden / death cross', desc: '50-day average crossing the 200-day average.', fn: (cs) => { const c = closes(cs), a = sma(c, 50), b = sma(c, 200); return c.map((_, i) => (a[i] == null || b[i] == null ? 0 : a[i] > b[i] ? 1 : -1)); } },
];
export const SIGNAL_TRIGGERS = TRIGGERS.map(({ id, name, desc }) => ({ id, name, desc }));
const STOP_ATR = 2, TARGET_ATR = 3.5, TTL_BARS = 10;

export class SignalEngine {
  constructor(market, { confirm = 3, cooldown = 20 } = {}) {
    this.m = market; this.list = []; this.state = {}; this.pending = {}; this.cool = {}; this.checks = 0;
    this.confirm = confirm; this.cooldown = cooldown;
    this.external = { triggers: [], values: {} }; // signals computed outside the engine, e.g. Python plugins
  }
  // ext: [{ id, name, desc, lang }], values: { [triggerId]: { [symbol]: 1 | -1 | 0 } }
  setExternal(triggers, values) { this.external = { triggers: triggers.map((t) => ({ ...t, external: true })), values: values || {} }; }
  triggers() { return [...SIGNAL_TRIGGERS, ...this.external.triggers.map(({ id, name, desc, lang }) => ({ id, name, desc, lang }))]; }
  make(m, trig, side, price, A, conf, reasons, t, tick) {
    return { id: rid('sig_'), s: m.s, n: m.n, type: m.type, trigger: trig.id, triggerName: trig.name, side: side > 0 ? 'long' : 'short', entry: price,
      stop: price - side * STOP_ATR * A, target: price + side * TARGET_ATR * A, confidence: Math.max(5, Math.min(99, Math.round(conf))), reasons, t, tick,
      expiresTick: tick + TTL_BARS * this.m.ticksPerDay, status: 'active', ret: 0, closedAt: null, exit: null };
  }
  confidence(a, side) {
    if (!a) return 50;
    let c = side > 0 ? a.scores.composite : 100 - a.scores.composite;
    if (a.ind.relVol > 1.2) c += 5;
    if ((side > 0 && a.ind.rsi > 78) || (side < 0 && a.ind.rsi < 22)) c -= 8; // stretched
    return c;
  }
  reasons(trig, a, side) {
    const notes = a ? Object.values(a.notes).flat().filter((n) => (side > 0 ? n.v > 0 : n.v < 0)).slice(0, 2).map((n) => n.t) : [];
    return [`${trig.name} turned ${side > 0 ? 'bullish' : 'bearish'}`, ...notes];
  }

  // Back-fill recent signals from closed daily bars so the feed and track record are populated at start.
  seed(analyses, bars = 25) {
    const out = [];
    for (const m of this.m.list()) {
      const cs = m.candles, closed = cs.slice(0, -1), A = atr(closed, 14), c = closes(closed), s50 = sma(c, 50);
      const vAvg = sma(closed.map((b) => b.v), 20);
      for (const trig of TRIGGERS) {
        const v = trig.fn(closed); this.state[`${m.s}|${trig.id}`] = trig.fn(cs).at(-1);
        for (let i = closed.length - bars; i < closed.length; i++) {
          if (v[i] === v[i - 1] || v[i] === 0 || A[i] == null) continue;
          const side = v[i], trend = c[i] > (s50[i] ?? c[i]) ? 1 : -1;
          const conf = 55 + (trend === side ? 14 : -10) + (closed[i].v > 1.2 * (vAvg[i] || Infinity) ? 5 : 0);
          const sig = this.make(m, trig, side, c[i], A[i], conf, [`${trig.name} turned ${side > 0 ? 'bullish' : 'bearish'}`], closed[i].t + 16 * 36e5, 0);
          let k = i + 1;
          for (; k < cs.length && k <= i + TTL_BARS; k++) {
            const b = cs[k], hitS = side > 0 ? b.l <= sig.stop : b.h >= sig.stop, hitT = side > 0 ? b.h >= sig.target : b.l <= sig.target;
            if (hitS) { this.close(sig, 'stopped', sig.stop, b.t + 16 * 36e5); break; }
            if (hitT) { this.close(sig, 'target', sig.target, b.t + 16 * 36e5); break; }
          }
          if (sig.status === 'active') {
            if (k > i + TTL_BARS) this.close(sig, 'expired', cs[i + TTL_BARS].c, cs[i + TTL_BARS].t + 16 * 36e5);
            else { sig.expiresTick = this.m.tickN + (TTL_BARS - (cs.length - 1 - i)) * this.m.ticksPerDay; sig.ret = side * (cs.at(-1).c / sig.entry - 1); }
          }
          out.push(sig);
        }
      }
    }
    this.list = out.sort((a, b) => b.t - a.t).slice(0, 150);
  }
  close(sig, status, price, t = Date.now()) {
    const side = sig.side === 'long' ? 1 : -1;
    Object.assign(sig, { status, exit: price, ret: side * (price / sig.entry - 1), closedAt: t });
    return sig;
  }
  // Live check: returns newly confirmed signals.
  scan(analyses) {
    this.checks++; const fresh = [];
    for (const m of this.m.list()) {
      const cs = m.candles.slice(-260), price = cs.at(-1).c, A = atr(cs, 14).at(-1);
      for (const trig of [...TRIGGERS, ...this.external.triggers]) {
        const raw = trig.fn ? trig.fn(cs).at(-1) : this.external.values[trig.id]?.[m.s];
        if (raw == null || Number.isNaN(+raw)) continue;
        const key = `${m.s}|${trig.id}`, v = Math.sign(+raw);
        if (this.state[key] === undefined) { this.state[key] = v; continue; }
        if (v === this.state[key]) { delete this.pending[key]; continue; }
        const p = this.pending[key]?.v === v ? this.pending[key] : (this.pending[key] = { v, n: 0 });
        if (++p.n < this.confirm) continue;
        delete this.pending[key]; const prev = this.state[key]; this.state[key] = v;
        // An exit (strategy goes flat or reverses) closes any open signal from the same trigger.
        for (const s of this.list) if (s.status === 'active' && s.s === m.s && s.trigger === trig.id && (s.side === 'long' ? 1 : -1) === prev) { this.close(s, 'exited', price); fresh.closed = (fresh.closed || []).concat(s); }
        if (v === 0 || (this.cool[key] || 0) > this.checks) continue;
        this.cool[key] = this.checks + this.cooldown;
        const a = analyses[m.s], sig = this.make(m, trig, v, price, A, this.confidence(a, v), this.reasons(trig, a, v), Date.now(), this.m.tickN);
        this.list.unshift(sig); fresh.push(sig);
      }
    }
    if (this.list.length > 300) this.list.length = 300;
    return fresh;
  }
  // Per tick: mark open signals to market and close those that hit stop, target or expiry.
  update() {
    const closed = [];
    for (const s of this.list) {
      if (s.status !== 'active') continue;
      const m = this.m.get(s.s), p = m.candles.at(-1).c, side = s.side === 'long' ? 1 : -1;
      s.ret = side * (p / s.entry - 1);
      if (side * (p - s.target) >= 0) closed.push(this.close(s, 'target', p));
      else if (side * (p - s.stop) <= 0) closed.push(this.close(s, 'stopped', p));
      else if (this.m.tickN >= s.expiresTick) closed.push(this.close(s, 'expired', p));
    }
    return closed;
  }
  recent(k = 100) { return this.list.slice(0, k); }
  stats() {
    const done = this.list.filter((s) => s.status !== 'active'), wins = done.filter((s) => s.ret > 0);
    const by = this.triggers().map((t) => { const d = done.filter((s) => s.trigger === t.id); return { id: t.id, name: t.name, n: d.length, winRate: d.length ? d.filter((s) => s.ret > 0).length / d.length : 0, avgRet: d.length ? d.reduce((x, s) => x + s.ret, 0) / d.length : 0 }; });
    return { total: this.list.length, active: this.list.length - done.length, closed: done.length, winRate: done.length ? wins.length / done.length : 0, avgRet: done.length ? done.reduce((x, s) => x + s.ret, 0) / done.length : 0, byTrigger: by };
  }
}
