// Bar-by-bar backtester with fees, slippage, ATR stops/targets and full performance metrics.
import { atr } from './indicators.js';

export function backtest(cs, strat, params, o = {}) {
  const { capital = 10000, fee = 0.001, slippage = 0.0005, allowShort = false, stopAtr = 0, takeAtr = 0, start = 0, ppy = 252 } = o;
  const sig = strat.signals(cs, params), A = stopAtr || takeAtr ? atr(cs, 14) : null;
  let cash = capital, pos = 0, qty = 0, entry = 0, entryI = 0, stop = null, take = null, blocked = 0;
  const trades = [], equity = [], s0 = Math.max(start, 1);
  const open = (dir, px, i) => {
    entry = px * (1 + dir * slippage); qty = cash / entry; cash -= qty * entry * fee; pos = dir; entryI = i;
    const a = A ? A[i - 1] : null;
    stop = stopAtr && a ? entry - dir * stopAtr * a : null; take = takeAtr && a ? entry + dir * takeAtr * a : null;
  };
  const close = (px, i, reason) => {
    const exit = px * (1 - pos * slippage), f = qty * exit * fee, pnl = pos * qty * (exit - entry) - f;
    cash += pnl;
    trades.push({ side: pos > 0 ? 'long' : 'short', entryT: cs[entryI].t, exitT: cs[i].t, entryI, exitI: i, entry, exit, qty, pnl, ret: pnl / (qty * entry), bars: i - entryI, reason });
    pos = 0; qty = 0; stop = take = null;
  };
  for (let i = s0; i < cs.length; i++) {
    const b = cs[i]; let want = sig[i - 1] > 0 ? 1 : sig[i - 1] < 0 && allowShort ? -1 : 0;
    if (blocked && want !== blocked) blocked = 0;
    if (blocked) want = 0;
    if (want !== pos) { if (pos) close(b.o, i, 'signal'); if (want) open(want, b.o, i); }
    if (pos > 0) {
      if (stop != null && b.l <= stop) { close(Math.min(stop, b.o), i, 'stop'); blocked = 1; }
      else if (take != null && b.h >= take) { close(Math.max(take, b.o), i, 'target'); blocked = 1; }
    } else if (pos < 0) {
      if (stop != null && b.h >= stop) { close(Math.max(stop, b.o), i, 'stop'); blocked = -1; }
      else if (take != null && b.l <= take) { close(Math.min(take, b.o), i, 'target'); blocked = -1; }
    }
    equity.push({ t: b.t, v: cash + (pos ? pos * qty * (b.c - entry) : 0) });
  }
  if (pos) { const i = cs.length - 1; close(cs[i].c, i, 'end'); equity[equity.length - 1].v = cash; }
  const base = cs[s0]?.o ?? cs[0].c;
  const bh = cs.slice(s0).map((b) => ({ t: b.t, v: (capital * b.c) / base }));
  return { trades, equity, bh, metrics: metrics(equity, trades, capital, ppy, bh), start: s0, signals: sig };
}

export function metrics(equity, trades, capital, ppy = 252, bh = null) {
  const v = equity.map((e) => e.v), n = v.length;
  if (n < 2) return { totalReturn: 0, cagr: 0, sharpe: 0, sortino: 0, maxDD: 0, trades: 0, winRate: 0, profitFactor: 0, exposure: 0, expectancy: 0, avgWin: 0, avgLoss: 0, calmar: 0, final: capital, bhReturn: 0 };
  const rets = []; for (let i = 1; i < n; i++) rets.push(v[i] / v[i - 1] - 1);
  const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((s, x) => s + (x - mean) ** 2, 0) / rets.length);
  const dsd = Math.sqrt(rets.reduce((s, x) => s + Math.min(0, x) ** 2, 0) / rets.length);
  let peak = v[0], maxDD = 0; for (const x of v) { peak = Math.max(peak, x); maxDD = Math.min(maxDD, x / peak - 1); }
  const wins = trades.filter((t) => t.pnl > 0), losses = trades.filter((t) => t.pnl <= 0);
  const gw = wins.reduce((s, t) => s + t.pnl, 0), gl = -losses.reduce((s, t) => s + t.pnl, 0);
  const totalReturn = v[n - 1] / capital - 1, cagr = (v[n - 1] / capital) ** (ppy / n) - 1;
  const inMkt = trades.reduce((s, t) => s + t.bars, 0);
  return {
    totalReturn, cagr, sharpe: sd ? (mean / sd) * Math.sqrt(ppy) : 0, sortino: dsd ? (mean / dsd) * Math.sqrt(ppy) : 0, maxDD,
    calmar: maxDD ? cagr / -maxDD : 0, trades: trades.length, winRate: trades.length ? wins.length / trades.length : 0,
    profitFactor: gl ? gw / gl : gw ? 99 : 0, avgWin: wins.length ? wins.reduce((s, t) => s + t.ret, 0) / wins.length : 0,
    avgLoss: losses.length ? losses.reduce((s, t) => s + t.ret, 0) / losses.length : 0,
    expectancy: trades.length ? trades.reduce((s, t) => s + t.ret, 0) / trades.length : 0,
    exposure: inMkt / n, final: v[n - 1], bhReturn: bh ? bh.at(-1).v / capital - 1 : 0,
  };
}
export function drawdown(equity) { let p = -Infinity; return equity.map((e) => { p = Math.max(p, e.v); return { t: e.t, v: e.v / p - 1 }; }); }
