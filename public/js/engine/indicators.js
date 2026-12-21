// Technical indicators. All return arrays aligned with the input (null during warm-up).
const blank = (n) => new Array(n).fill(null);
export const closes = (cs) => cs.map((c) => c.c);

export function sma(a, n) {
  const o = blank(a.length); let s = 0;
  for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) o[i] = s / n; }
  return o;
}
export function ema(a, n) {
  const o = blank(a.length), k = 2 / (n + 1); let e = null, cnt = 0, sum = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]; if (x == null) continue;
    if (e == null) { sum += x; if (++cnt === n) { e = sum / n; o[i] = e; } }
    else { e = x * k + e * (1 - k); o[i] = e; }
  }
  return o;
}
export function rollingStd(a, n) {
  const o = blank(a.length);
  for (let i = n - 1; i < a.length; i++) {
    let m = 0; for (let j = i - n + 1; j <= i; j++) m += a[j]; m /= n;
    let v = 0; for (let j = i - n + 1; j <= i; j++) v += (a[j] - m) ** 2;
    o[i] = Math.sqrt(v / n);
  }
  return o;
}
export function rsi(c, n = 14) {
  const o = blank(c.length); let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } }
    else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
  }
  return o;
}
export function macd(c, f = 12, s = 26, sig = 9) {
  const ef = ema(c, f), es = ema(c, s);
  const line = c.map((_, i) => (ef[i] != null && es[i] != null ? ef[i] - es[i] : null));
  const signal = ema(line, sig);
  const hist = line.map((x, i) => (x != null && signal[i] != null ? x - signal[i] : null));
  return { line, signal, hist };
}
export function bbands(c, n = 20, k = 2) {
  const mid = sma(c, n), sd = rollingStd(c, n);
  return { mid, upper: mid.map((m, i) => (m == null ? null : m + k * sd[i])), lower: mid.map((m, i) => (m == null ? null : m - k * sd[i])) };
}
export function atr(cs, n = 14) {
  const o = blank(cs.length); let a = 0;
  for (let i = 1; i < cs.length; i++) {
    const tr = Math.max(cs[i].h - cs[i].l, Math.abs(cs[i].h - cs[i - 1].c), Math.abs(cs[i].l - cs[i - 1].c));
    if (i <= n) { a += tr; if (i === n) { a /= n; o[i] = a; } } else { a = (a * (n - 1) + tr) / n; o[i] = a; }
  }
  return o;
}
export function obv(cs) {
  const o = [0];
  for (let i = 1; i < cs.length; i++) o.push(o[i - 1] + (cs[i].c > cs[i - 1].c ? cs[i].v : cs[i].c < cs[i - 1].c ? -cs[i].v : 0));
  return o;
}
export function highest(a, n) { const o = blank(a.length); for (let i = n - 1; i < a.length; i++) { let m = -Infinity; for (let j = i - n + 1; j <= i; j++) m = Math.max(m, a[j]); o[i] = m; } return o; }
export function lowest(a, n) { const o = blank(a.length); for (let i = n - 1; i < a.length; i++) { let m = Infinity; for (let j = i - n + 1; j <= i; j++) m = Math.min(m, a[j]); o[i] = m; } return o; }
export function roc(a, n) { return a.map((x, i) => (i >= n ? x / a[i - n] - 1 : null)); }
export function histVol(cs, n = 20, ppy = 252) {
  const r = []; for (let i = cs.length - n; i < cs.length; i++) if (i > 0) r.push(Math.log(cs[i].c / cs[i - 1].c));
  const m = r.reduce((s, x) => s + x, 0) / r.length;
  return Math.sqrt(r.reduce((s, x) => s + (x - m) ** 2, 0) / r.length) * Math.sqrt(ppy);
}
export function slope(a, n) { // linear regression slope of last n values, normalised by mean
  const ys = a.slice(-n); const k = ys.length; if (k < 2) return 0;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  ys.forEach((y, x) => { sx += x; sy += y; sxy += x * y; sxx += x * x; });
  const b = (k * sxy - sx * sy) / (k * sxx - sx * sx);
  return b / (Math.abs(sy / k) || 1);
}
