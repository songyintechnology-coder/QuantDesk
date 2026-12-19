// Options chain built with Black-Scholes from the underlying's realised volatility.
import { histVol } from './indicators.js';
import { mulberry32, hashStr } from './rng.js';

const R = 0.04;
const cdf = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)); const d = 0.3989423 * Math.exp((-x * x) / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
const pdf = (x) => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);

export function blackScholes(type, S, K, T, iv, r = R) {
  const sq = iv * Math.sqrt(T), d1 = (Math.log(S / K) + (r + (iv * iv) / 2) * T) / sq, d2 = d1 - sq;
  const call = type === 'call';
  const price = call ? S * cdf(d1) - K * Math.exp(-r * T) * cdf(d2) : K * Math.exp(-r * T) * cdf(-d2) - S * cdf(-d1);
  return {
    price, delta: call ? cdf(d1) : cdf(d1) - 1, gamma: pdf(d1) / (S * sq), vega: (S * pdf(d1) * Math.sqrt(T)) / 100,
    theta: ((-S * pdf(d1) * iv) / (2 * Math.sqrt(T)) - (call ? 1 : -1) * r * K * Math.exp(-r * T) * cdf(call ? d2 : -d2)) / 365,
  };
}
function niceStep(p) { const raw = p * 0.025; const mag = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map((x) => x * mag).find((x) => x >= raw); }

// IV rank: where today's 20-day vol sits in the last year's range of 20-day vol.
export function ivRank(cs, ppy) {
  const vals = []; for (let i = Math.max(30, cs.length - 252); i <= cs.length; i += 5) vals.push(histVol(cs.slice(0, i), 20, ppy));
  const now = vals.at(-1), lo = Math.min(...vals), hi = Math.max(...vals);
  return hi > lo ? (now - lo) / (hi - lo) : 0.5;
}

export function optionChain(m, expiries = [7, 21, 45, 90]) {
  const cs = m.candles, S = cs.at(-1).c, ppy = m.type === 'crypto' ? 365 : 252;
  const hv = Math.max(0.12, histVol(cs, 20, ppy)), step = niceStep(S), atm = Math.round(S / step) * step;
  const r = mulberry32(hashStr(m.s) ^ Math.floor(cs.at(-1).t / 864e5));
  const out = expiries.map((d) => {
    const T = d / 365, rows = [];
    for (let k = -6; k <= 6; k++) {
      const K = +(atm + k * step).toFixed(6); if (K <= 0) continue;
      const mny = Math.log(K / S), iv = hv * (1.05 + 0.9 * Math.max(0, -mny) + 1.8 * mny * mny) * (1 + 0.08 / Math.sqrt(d / 30));
      const mk = (type) => {
        const g = blackScholes(type, S, K, T, iv); const near = Math.exp(-Math.abs(mny) * 12);
        const oi = Math.round((200 + r() * 4000) * near * (m.type === 'crypto' ? 0.3 : 1));
        const vol = Math.round(oi * (0.05 + r() * (r() < 0.06 ? 3 : 0.7)));
        return { ...g, iv, oi, vol, bid: Math.max(0, g.price * 0.98), ask: g.price * 1.02 + 0.01, unusual: vol > 400 && vol > oi * 1.4 };
      };
      rows.push({ K, call: mk('call'), put: mk('put'), atm: K === atm });
    }
    return { days: d, rows };
  });
  return { s: m.s, spot: S, hv, ivRank: ivRank(cs, ppy), expiries: out };
}
