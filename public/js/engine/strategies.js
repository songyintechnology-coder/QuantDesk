// Strategy library. signals() returns 1 (bullish), -1 (bearish) or 0 (flat) for each bar,
// decided at that bar's close; the backtester trades it on the next bar's open.
import { closes, sma, ema, rsi, macd, bbands, highest, lowest } from './indicators.js';

const P = (k, label, min, max, step, def) => ({ k, label, min, max, step, def });
export const STRATEGIES = [
  {
    id: 'sma_cross', name: 'SMA crossover', family: 'Trend',
    desc: 'Long while the fast moving average is above the slow one; short (if allowed) below it. Classic trend following.',
    params: [P('fast', 'Fast SMA', 5, 60, 5, 20), P('slow', 'Slow SMA', 20, 220, 10, 50)],
    valid: (p) => p.fast < p.slow,
    signals(cs, p) { const c = closes(cs), f = sma(c, p.fast), s = sma(c, p.slow); return c.map((_, i) => (f[i] == null || s[i] == null ? 0 : f[i] > s[i] ? 1 : -1)); },
  },
  {
    id: 'rsi_reversion', name: 'RSI mean reversion', family: 'Mean reversion',
    desc: 'Buy when RSI drops below the oversold line, exit when it recovers past the exit line. Works in ranging markets.',
    params: [P('period', 'RSI period', 2, 30, 1, 14), P('low', 'Oversold', 10, 45, 5, 30), P('exit', 'Exit above', 50, 85, 5, 60)],
    signals(cs, p) {
      const r = rsi(closes(cs), p.period); let st = 0;
      return r.map((x) => { if (x == null) return 0; if (st === 0 && x < p.low) st = 1; else if (st === 0 && x > 100 - p.low) st = -1; else if (st === 1 && x > p.exit) st = 0; else if (st === -1 && x < 100 - p.exit) st = 0; return st; });
    },
  },
  {
    id: 'macd_trend', name: 'MACD momentum', family: 'Momentum',
    desc: 'Long while the MACD histogram is positive, optionally filtered by price above a long EMA.',
    params: [P('fast', 'Fast EMA', 5, 20, 1, 12), P('slow', 'Slow EMA', 20, 50, 2, 26), P('signal', 'Signal', 5, 15, 1, 9), P('filter', 'Trend EMA (0 = off)', 0, 200, 50, 0)],
    valid: (p) => p.fast < p.slow,
    signals(cs, p) { const c = closes(cs), m = macd(c, p.fast, p.slow, p.signal), e = p.filter ? ema(c, p.filter) : null; return c.map((x, i) => { const h = m.hist[i]; if (h == null) return 0; if (e && e[i] == null) return 0; if (h > 0 && (!e || x > e[i])) return 1; if (h < 0 && (!e || x < e[i])) return -1; return 0; }); },
  },
  {
    id: 'bb_reversion', name: 'Bollinger band reversion', family: 'Mean reversion',
    desc: 'Buy closes below the lower band and exit at the middle band. Short the upper band when allowed.',
    params: [P('period', 'Period', 10, 50, 5, 20), P('mult', 'Std devs', 1.5, 3, 0.25, 2)],
    signals(cs, p) {
      const c = closes(cs), b = bbands(c, p.period, p.mult); let st = 0;
      return c.map((x, i) => { if (b.mid[i] == null) return 0; if (st === 0 && x < b.lower[i]) st = 1; else if (st === 0 && x > b.upper[i]) st = -1; else if (st === 1 && x >= b.mid[i]) st = 0; else if (st === -1 && x <= b.mid[i]) st = 0; return st; });
    },
  },
  {
    id: 'donchian', name: 'Donchian breakout', family: 'Breakout',
    desc: 'Turtle-style: buy a close above the prior N-day high, exit on a close below the prior M-day low.',
    params: [P('entry', 'Entry lookback', 10, 80, 5, 20), P('exit', 'Exit lookback', 5, 40, 5, 10)],
    signals(cs, p) {
      const c = closes(cs), hi = highest(cs.map((b) => b.h), p.entry), lo = lowest(cs.map((b) => b.l), p.exit), lo2 = lowest(cs.map((b) => b.l), p.entry), hi2 = highest(cs.map((b) => b.h), p.exit); let st = 0;
      return c.map((x, i) => { if (i < p.entry + 1) return 0; if (x > hi[i - 1]) st = 1; else if (x < lo2[i - 1]) st = -1; else if (st === 1 && x < lo[i - 1]) st = 0; else if (st === -1 && x > hi2[i - 1]) st = 0; return st; });
    },
  },
  {
    id: 'multi_factor', name: 'Trend + volume confirmation', family: 'Multi-factor',
    desc: 'Long when price is above its trend EMA, RSI shows momentum and volume confirms; exits when price loses the EMA.',
    params: [P('ema', 'Trend EMA', 20, 100, 10, 50), P('rsiMin', 'RSI minimum', 45, 65, 5, 55), P('vol', 'Volume ratio', 0.8, 2, 0.1, 1.1)],
    signals(cs, p) {
      const c = closes(cs), e = ema(c, p.ema), r = rsi(c, 14), v = cs.map((b) => b.v), va = sma(v, 20); let st = 0;
      return c.map((x, i) => { if (e[i] == null || va[i] == null || r[i] == null) return 0; const conf = v[i] / va[i] >= p.vol; if (st !== 1 && x > e[i] && r[i] > p.rsiMin && conf) st = 1; else if (st !== -1 && x < e[i] && r[i] < 100 - p.rsiMin && conf) st = -1; else if ((st === 1 && x < e[i]) || (st === -1 && x > e[i])) st = 0; return st; });
    },
  },
];
export const strategyById = (id) => STRATEGIES.find((s) => s.id === id);
export const defaults = (s) => Object.fromEntries(s.params.map((p) => [p.k, p.def]));
