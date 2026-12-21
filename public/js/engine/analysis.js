// Multi-factor analysis: technical, fundamental, news sentiment and volume, blended into one score.
import { closes, sma, ema, rsi, macd, bbands, atr, obv, roc, slope } from './indicators.js';
import { ivRank, optionChain } from './options.js';
import { OPTIONABLE } from './market.js';

const clamp = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));
const to100 = (x) => Math.round(50 + 50 * clamp(x));

function technical(cs, c, out) {
  const last = c.at(-1), s20 = sma(c, 20).at(-1), s50 = sma(c, 50).at(-1), s200 = sma(c, 200).at(-1);
  const r = rsi(c, 14).at(-1), m = macd(c), h = m.hist.at(-1), h1 = m.hist.at(-2), bb = bbands(c, 20, 2);
  const bbPos = (last - bb.lower.at(-1)) / (bb.upper.at(-1) - bb.lower.at(-1) || 1), mom = roc(c, 20).at(-1);
  const f = [];
  f.push([last > s50 ? 1 : -1, 1.2, last > s50 ? 'Price above 50-day average' : 'Price below 50-day average']);
  if (s200) f.push([s50 > s200 ? 1 : -1, 1.2, s50 > s200 ? '50-day above 200-day (golden cross regime)' : '50-day below 200-day (death cross regime)']);
  f.push([h > 0 ? (h > h1 ? 1 : 0.4) : (h < h1 ? -1 : -0.4), 1, h > 0 ? 'MACD histogram positive' : 'MACD histogram negative']);
  const rs = r > 75 ? -0.6 : r > 55 ? 0.7 : r > 45 ? 0.1 : r > 30 ? -0.5 : 0.5;
  f.push([rs, 0.9, r > 70 ? `RSI ${r.toFixed(0)} overbought` : r < 30 ? `RSI ${r.toFixed(0)} oversold, bounce setup` : `RSI ${r.toFixed(0)}`]);
  f.push([clamp(mom * 6), 1, `20-day momentum ${(mom * 100).toFixed(1)}%`]);
  f.push([last > s20 ? 0.5 : -0.5, 0.6, '']);
  const w = f.reduce((s, x) => s + x[1], 0), sc = f.reduce((s, x) => s + x[0] * x[1], 0) / w;
  Object.assign(out.ind, { rsi: r, macd: m.line.at(-1), macdSignal: m.signal.at(-1), macdHist: h, sma20: s20, sma50: s50, sma200: s200, bbPos, mom20: mom });
  return { score: to100(sc * 1.25), notes: f.filter((x) => x[2] && Math.abs(x[0]) >= 0.4).map((x) => ({ t: x[2], v: x[0] })) };
}
function volume(cs, c, out) {
  const v = cs.map((b) => b.v), avg50 = sma(v, 50).at(-2) || v.at(-2), rel = (v.slice(-6, -1).reduce((s, x) => s + x, 0) / 5) / avg50;
  let upV = 0, dnV = 0; for (let i = cs.length - 20; i < cs.length; i++) (cs[i].c >= cs[i - 1].c ? (upV += cs[i].v) : (dnV += cs[i].v));
  const ud = upV / (dnV || 1), ob = slope(obv(cs).map((x) => x + 1e12), 20) * 1e3, pr = slope(c, 20) * 100;
  const notes = []; let sc = clamp(Math.log(ud) * 1.2) * 0.6;
  if (rel > 1.4) { sc += pr > 0 ? 0.35 : -0.35; notes.push({ t: `Volume ${rel.toFixed(1)}x 50-day average`, v: pr > 0 ? 1 : -1 }); }
  if (ob > 0 && pr <= 0) { sc += 0.25; notes.push({ t: 'On-balance volume rising while price lags (accumulation)', v: 1 }); }
  if (ob < 0 && pr >= 0) { sc -= 0.25; notes.push({ t: 'On-balance volume falling while price rises (distribution)', v: -1 }); }
  notes.push({ t: `Up/down volume ratio ${ud.toFixed(2)}`, v: ud >= 1 ? 0.5 : -0.5 });
  Object.assign(out.ind, { relVol: rel, upDownVol: ud });
  return { score: to100(sc), notes };
}
function fundamental(a) {
  const f = a.f, notes = [];
  if (a.type === 'stock') {
    const sc = clamp((2 - f.peg) / 1.5) * 0.25 + clamp(f.epsG * 4) * 0.25 + clamp(f.revG * 5) * 0.15 + clamp((f.margin - 0.12) * 4) * 0.15 + clamp((1 - f.de) / 1.2) * 0.1 + clamp((f.roe - 0.12) * 3) * 0.1;
    if (f.peg < 1.5) notes.push({ t: `PEG ${f.peg} — growth at a reasonable price`, v: 1 }); else if (f.peg > 3) notes.push({ t: `PEG ${f.peg} — expensive for its growth`, v: -1 });
    notes.push({ t: `EPS growth ${(f.epsG * 100).toFixed(0)}%, revenue growth ${(f.revG * 100).toFixed(0)}%`, v: f.epsG > 0.1 ? 1 : f.epsG < 0 ? -1 : 0 });
    if (f.margin > 0.25) notes.push({ t: `Net margin ${(f.margin * 100).toFixed(0)}%`, v: 1 });
    return { score: to100(sc * 1.3), notes };
  }
  const sc = clamp((10 - f.rank) / 9) * 0.2 + clamp((f.dev - 0.5) * 2) * 0.25 + clamp(f.netG * 6) * 0.25 + clamp((0.03 - f.infl) * 30) * 0.15 + clamp((f.inflow - 0.2) * 3) * 0.15;
  notes.push({ t: `Network growth ${(f.netG * 100).toFixed(0)}%, developer activity ${(f.dev * 100).toFixed(0)}/100`, v: f.netG > 0.08 ? 1 : 0 });
  if (f.infl > 0.03) notes.push({ t: `Supply inflation ${(f.infl * 100).toFixed(1)}% a year`, v: -1 });
  return { score: to100(sc * 1.3), notes };
}
function sentiment(news) {
  const now = Date.now(); let s = 0, w = 0;
  for (const n of news) { const k = Math.exp(-(now - n.t) / (36 * 36e5)); s += n.sentiment * k; w += k; }
  const avg = w ? s / (w + 0.5) : 0, notes = [];
  const latest = news.at(-1); if (latest) notes.push({ t: `Latest: ${latest.title}`, v: latest.sentiment });
  return { score: to100(avg * 1.6), notes, count: news.length };
}

export function analyze(a, news) {
  const cs = a.candles, c = closes(cs), last = c.at(-1), prev = a.prevClose ?? c.at(-2);
  const out = { s: a.s, n: a.n, type: a.type, sector: a.sector, price: last, chg: last - prev, pct: last / prev - 1, ind: {}, t: Date.now() };
  const T = technical(cs, c, out), V = volume(cs, c, out), F = fundamental(a), S = sentiment(news);
  const w = a.type === 'crypto' ? { t: 0.4, f: 0.15, s: 0.2, v: 0.25 } : { t: 0.35, f: 0.25, s: 0.2, v: 0.2 };
  const comp = Math.round(T.score * w.t + F.score * w.f + S.score * w.s + V.score * w.v);
  out.scores = { technical: T.score, fundamental: F.score, sentiment: S.score, volume: V.score, composite: comp };
  out.signal = comp >= 68 ? 'Strong buy' : comp >= 58 ? 'Buy' : comp > 42 ? 'Hold' : comp > 32 ? 'Sell' : 'Strong sell';
  out.notes = { technical: T.notes, fundamental: F.notes, sentiment: S.notes, volume: V.notes };
  const A = atr(cs, 14).at(-1), dir = comp >= 50 ? 1 : -1;
  out.levels = { atr: A, entry: last, stop: last - dir * 2 * A, target: last + dir * 3.5 * A, rr: 1.75, dir };
  out.ind.ema21 = ema(c, 21).at(-1);
  return out;
}

export function dailyOpportunities(market, analyses, k = 12) {
  const all = Object.values(analyses);
  const longs = all.filter((x) => x.scores.composite >= 58).sort((a, b) => b.scores.composite - a.scores.composite);
  const shorts = all.filter((x) => x.scores.composite <= 36).sort((a, b) => a.scores.composite - b.scores.composite);
  const pick = (x, side) => {
    const notes = Object.values(x.notes).flat().filter((n) => (side === 'long' ? n.v > 0 : n.v < 0)).slice(0, 4).map((n) => n.t);
    const L = x.levels, stop = x.price - (side === 'long' ? 1 : -1) * 2 * L.atr, target = x.price + (side === 'long' ? 1 : -1) * 3.5 * L.atr;
    return { id: `${x.s}-${side}`, kind: 'trade', s: x.s, n: x.n, type: x.type, side, confidence: side === 'long' ? x.scores.composite : 100 - x.scores.composite, entry: x.price, stop, target, rr: 1.75, scores: x.scores, reasons: notes, horizon: '5–20 days' };
  };
  const items = [...longs.slice(0, 7).map((x) => pick(x, 'long')), ...shorts.slice(0, 3).map((x) => pick(x, 'short'))];
  for (const x of longs.concat(shorts).filter((x) => OPTIONABLE.has(x.s)).slice(0, 4)) {
    const m = market.get(x.s), ch = optionChain(m, [30, 45]), rank = ch.ivRank, bull = x.scores.composite >= 50;
    const e = ch.expiries[1], atmI = e.rows.findIndex((r) => r.atm), atmRow = e.rows[atmI];
    let strat, legs, cost;
    if (rank < 0.45) {
      const far = e.rows[atmI + (bull ? 2 : -2)] || atmRow, leg = bull ? 'call' : 'put';
      strat = bull ? 'Bull call debit spread' : 'Bear put debit spread';
      legs = [`Buy ${atmRow.K} ${leg}`, `Sell ${far.K} ${leg}`]; cost = atmRow[leg].ask - far[leg].bid;
    } else {
      const sh = e.rows[atmI + (bull ? -2 : 2)] || atmRow, lg = e.rows[atmI + (bull ? -4 : 4)] || sh, leg = bull ? 'put' : 'call';
      strat = bull ? 'Bull put credit spread' : 'Bear call credit spread';
      legs = [`Sell ${sh.K} ${leg}`, `Buy ${lg.K} ${leg}`]; cost = -(sh[leg].bid - lg[leg].ask);
    }
    items.push({ id: `${x.s}-opt`, kind: 'option', s: x.s, n: x.n, type: x.type, side: bull ? 'long' : 'short', confidence: bull ? x.scores.composite : 100 - x.scores.composite, strategy: strat, legs, expiry: `${e.days} days`, netPremium: cost, ivRank: rank, iv: atmRow.call.iv, scores: x.scores, reasons: [`IV rank ${(rank * 100).toFixed(0)}% — ${rank < 0.45 ? 'options cheap, buy premium' : 'options rich, sell premium'}`, `Composite score ${x.scores.composite}`] });
  }
  return items.sort((a, b) => b.confidence - a.confidence).slice(0, k + 4);
}

export function unusualOptions(market) {
  const out = [];
  for (const s of OPTIONABLE) {
    const mult = market.get(s).type === 'crypto' ? 1 : 100;
    const ch = optionChain(market.get(s), [7, 21, 45]);
    for (const e of ch.expiries) for (const r of e.rows) for (const side of ['call', 'put']) {
      const o = r[side]; if (o.unusual) out.push({ s, side, K: r.K, days: e.days, vol: o.vol, oi: o.oi, ratio: o.vol / Math.max(1, o.oi), iv: o.iv, premium: o.vol * o.price * mult, spot: ch.spot });
    }
  }
  return out.sort((a, b) => b.premium - a.premium).slice(0, 25);
}
export { ivRank };
