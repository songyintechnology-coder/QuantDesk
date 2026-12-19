// Strategy research: parameter optimisation with out-of-sample testing, cross-asset matrix, Monte Carlo.
import { backtest } from './backtest.js';
import { mulberry32 } from './rng.js';

export function grid(strat, ranges, cap = 500) {
  let combos = [{}];
  for (const p of strat.params) {
    const r = ranges[p.k]; const vals = [];
    if (r && r.from != null) { for (let x = +r.from; x <= +r.to + 1e-9 && vals.length < 40; x += +r.step || 1) vals.push(+x.toFixed(4)); }
    else vals.push(r?.value ?? p.def);
    combos = combos.flatMap((c) => vals.map((x) => ({ ...c, [p.k]: x })));
    if (combos.length > cap * 4) break;
  }
  return combos.filter((c) => !strat.valid || strat.valid(c)).slice(0, cap);
}
const pickM = (m) => ({ totalReturn: m.totalReturn, sharpe: m.sharpe, maxDD: m.maxDD, winRate: m.winRate, trades: m.trades, profitFactor: m.profitFactor, cagr: m.cagr });

export function optimize(cs, strat, ranges, o = {}) {
  const { split = 0.7, metric = 'sharpe', ...bt } = o;
  const combos = grid(strat, ranges), cut = Math.floor(cs.length * split);
  const warm = Math.min(cut - 20, Math.max(30, ...combos.flatMap((c) => Object.values(c))) + 10);
  const train = cs.slice(0, cut), testCs = cs.slice(cut - warm);
  const rows = combos.map((p) => {
    const a = backtest(train, strat, p, bt).metrics, b = backtest(testCs, strat, p, { ...bt, start: warm }).metrics;
    return { params: p, train: pickM(a), test: pickM(b) };
  });
  rows.sort((x, y) => y.train[metric] - x.train[metric]);
  const top = rows.slice(0, Math.max(1, Math.ceil(rows.length * 0.1)));
  const robust = top.reduce((s, r) => s + (r.test[metric] > 0 ? 1 : 0), 0) / top.length;
  return { rows, combos: combos.length, metric, splitT: cs[cut].t, robustness: robust };
}

export function compare(market, strategies, symbols, o = {}) {
  return symbols.map((s) => {
    const m = market.get(s), ppy = m.type === 'crypto' ? 365 : 252;
    return {
      s, cells: strategies.map((st) => { const p = Object.fromEntries(st.params.map((x) => [x.k, x.def])); const r = backtest(m.candles, st, p, { ...o, ppy }); return { id: st.id, ...pickM(r.metrics), bh: r.metrics.bhReturn }; }),
    };
  });
}

export function monteCarlo(trades, capital = 10000, runs = 1000, seed = 1) {
  const rets = trades.map((t) => t.ret); if (!rets.length) return null;
  const r = mulberry32(seed), finals = [], dds = [], paths = [];
  for (let k = 0; k < runs; k++) {
    let eq = capital, peak = capital, dd = 0; const path = [eq];
    for (let i = 0; i < rets.length; i++) { eq *= 1 + rets[Math.floor(r() * rets.length)]; peak = Math.max(peak, eq); dd = Math.min(dd, eq / peak - 1); if (k < 40) path.push(eq); }
    finals.push(eq); dds.push(dd); if (k < 40) paths.push(path);
  }
  const srt = [...finals].sort((a, b) => a - b), q = (p) => srt[Math.floor(p * (srt.length - 1))];
  const ddS = [...dds].sort((a, b) => a - b);
  const lo = srt[0], hi = srt.at(-1), bins = new Array(30).fill(0);
  for (const f of finals) bins[Math.min(29, Math.floor(((f - lo) / (hi - lo || 1)) * 30))]++;
  return { runs, p5: q(0.05), p25: q(0.25), p50: q(0.5), p75: q(0.75), p95: q(0.95), probLoss: finals.filter((f) => f < capital).length / runs, dd50: ddS[Math.floor(runs / 2)], dd5: ddS[Math.floor(runs * 0.05)], bins, lo, hi, paths, capital };
}
