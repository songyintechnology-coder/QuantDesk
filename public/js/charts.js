// Lightweight canvas charts (candles, lines, histograms) with hover and draw-in animation.
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let probe;
export function palette() {
  if (!probe) { probe = document.createElement('i'); probe.style.display = 'none'; document.body.append(probe); }
  const get = (v) => { probe.style.color = `var(${v})`; return getComputedStyle(probe).color; };
  return { ink: get('--ink'), mute: get('--mute'), line: get('--line'), up: get('--up'), dn: get('--dn'), acc: get('--acc'), bg: get('--bg'), c1: get('--c1'), c2: get('--c2'), c3: get('--c3') };
}
const fmtP = (v) => (Math.abs(v) >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : Math.abs(v) >= 10 ? v.toFixed(2) : Math.abs(v) >= 1 ? v.toFixed(3) : v.toFixed(4));
const fmtD = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const alpha = (rgb, a) => rgb.replace('rgb(', 'rgba(').replace(')', `,${a})`);

class Base {
  constructor(canvas) {
    this.c = canvas; this.ctx = canvas.getContext('2d'); this.hover = null; this.t0 = performance.now();
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(canvas);
    canvas.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); this.hover = { x: e.clientX - r.left, y: e.clientY - r.top }; this.draw(); });
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
  }
  size() {
    const d = devicePixelRatio || 1, w = this.c.clientWidth, h = this.c.clientHeight;
    if (this.c.width !== Math.round(w * d) || this.c.height !== Math.round(h * d)) { this.c.width = Math.round(w * d); this.c.height = Math.round(h * d); }
    this.ctx.setTransform(d, 0, 0, d, 0, 0); this.ctx.clearRect(0, 0, w, h); return { w, h };
  }
  progress() { if (reduced()) return 1; const p = Math.min(1, (performance.now() - this.t0) / 800); if (p < 1) requestAnimationFrame(() => this.draw()); return 1 - (1 - p) ** 3; }
  replay() { this.t0 = performance.now(); }
  axisY(ctx, w, top, bot, lo, hi, P, fmt = fmtP, right = 58) {
    ctx.font = '12px "Hanken Grotesk", system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (let k = 0; k <= 4; k++) {
      const v = lo + ((hi - lo) * k) / 4, y = bot - ((bot - top) * k) / 4;
      ctx.strokeStyle = alpha(P.line, 0.6); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(8, Math.round(y) + 0.5); ctx.lineTo(w - right, Math.round(y) + 0.5); ctx.stroke();
      ctx.fillStyle = P.mute; ctx.fillText(fmt(v), w - right + 6, y);
    }
  }
  destroy() { this.ro.disconnect(); }
}

export class CandleChart extends Base {
  set(o) { const first = !this.o; this.o = o; if (first || o.replay) this.replay(); this.draw(); return this; }
  draw() {
    if (!this.o || !this.c.isConnected) return;
    const { ctx } = this, { w, h } = this.size(), P = palette(), o = this.o, cs = o.candles; if (!cs?.length || w < 50) return;
    const prog = this.progress(), R = 58, L = 8, top = 22, volH = o.volume === false ? 0 : h * 0.18, bot = h - 22 - volH;
    const n = cs.length, bw = (w - R - L) / n, X = (i) => L + i * bw + bw / 2;
    let lo = Infinity, hi = -Infinity;
    for (const c of cs) { lo = Math.min(lo, c.l); hi = Math.max(hi, c.h); }
    for (const ov of o.overlays || []) for (const v of ov.data) if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pad = (hi - lo) * 0.06; lo -= pad; hi += pad; const Y = (v) => bot - ((v - lo) / (hi - lo)) * (bot - top);
    this.axisY(ctx, w, top, bot, lo, hi, P);
    const shown = Math.max(1, Math.floor(n * prog));
    if (volH) { const vmax = Math.max(...cs.map((c) => c.v)); for (let i = 0; i < shown; i++) { const c = cs[i], vh = (c.v / vmax) * (volH - 6); ctx.fillStyle = alpha(c.c >= c.o ? P.up : P.dn, 0.35); ctx.fillRect(X(i) - bw * 0.35, h - 22 - vh, Math.max(1, bw * 0.7), vh); } }
    for (const ov of o.overlays || []) {
      ctx.strokeStyle = ov.color || P.c1; ctx.lineWidth = ov.w || 1.5; ctx.setLineDash(ov.dash ? [4, 4] : []); ctx.beginPath(); let st = false;
      for (let i = 0; i < shown; i++) { const v = ov.data[i]; if (v == null) { st = false; continue; } st ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)); st = true; }
      ctx.stroke(); ctx.setLineDash([]);
    }
    for (let i = 0; i < shown; i++) {
      const c = cs[i], col = c.c >= c.o ? P.up : P.dn; ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(X(i)) + 0.5, Y(c.h)); ctx.lineTo(Math.round(X(i)) + 0.5, Y(c.l)); ctx.stroke();
      const y1 = Y(Math.max(c.o, c.c)), y2 = Y(Math.min(c.o, c.c)); ctx.fillRect(X(i) - bw * 0.36, y1, Math.max(1, bw * 0.72), Math.max(1, y2 - y1));
    }
    for (const m of o.markers || []) {
      if (m.i >= shown) continue; const c = cs[m.i]; if (!c) continue; const up = m.type === 'buy', y = up ? Y(c.l) + 12 : Y(c.h) - 12;
      ctx.fillStyle = up ? P.up : P.dn; ctx.beginPath(); ctx.moveTo(X(m.i), y + (up ? -7 : 7)); ctx.lineTo(X(m.i) - 6, y + (up ? 4 : -4)); ctx.lineTo(X(m.i) + 6, y + (up ? 4 : -4)); ctx.fill();
    }
    ctx.font = '12px "Hanken Grotesk", system-ui, sans-serif'; ctx.fillStyle = P.mute; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'center';
    for (let k = 0; k < 5; k++) { const i = Math.floor(((n - 1) * (k + 0.5)) / 5); ctx.fillText(fmtD(cs[i].t), X(i), h - 6); }
    const last = cs.at(-1), ly = Y(last.c); ctx.fillStyle = P.acc; ctx.fillRect(w - R + 2, ly - 10, R - 4, 20); ctx.fillStyle = '#111'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = '600 12px "Hanken Grotesk", system-ui'; ctx.fillText(fmtP(last.c), w - R + 6, ly);
    ctx.strokeStyle = alpha(P.acc, 0.7); ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(L, ly); ctx.lineTo(w - R, ly); ctx.stroke(); ctx.setLineDash([]);
    const hv = this.hover; let i = n - 1;
    if (hv && hv.x < w - R) { i = Math.max(0, Math.min(n - 1, Math.floor((hv.x - L) / bw))); ctx.strokeStyle = P.mute; ctx.beginPath(); ctx.moveTo(X(i), top); ctx.lineTo(X(i), h - 22); ctx.stroke(); }
    const c = cs[i]; ctx.fillStyle = P.ink; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.font = '13px "Hanken Grotesk", system-ui';
    ctx.fillText(`${fmtD(c.t)}  O ${fmtP(c.o)}  H ${fmtP(c.h)}  L ${fmtP(c.l)}  C ${fmtP(c.c)}`, L + 2, 2);
  }
}

export class LineChart extends Base {
  set(o) { const first = !this.o; this.o = o; if (first || o.replay) this.replay(); this.draw(); return this; }
  draw() {
    if (!this.o || !this.c.isConnected) return;
    const { ctx } = this, { w, h } = this.size(), P = palette(), o = this.o, S = o.series.filter((s) => s.v?.length); if (!S.length || w < 50) return;
    const prog = this.progress(), R = o.right ?? 62, L = 8, top = o.top ?? 10, bot = h - (o.t ? 22 : 8);
    const n = Math.max(...S.map((s) => s.v.length));
    let lo = o.min ?? Infinity, hi = o.max ?? -Infinity;
    if (o.min == null || o.max == null) for (const s of S) for (const v of s.v) if (v != null) { if (o.min == null) lo = Math.min(lo, v); if (o.max == null) hi = Math.max(hi, v); }
    if (o.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    if (hi === lo) { hi += 1; lo -= 1; }
    const pd = o.min == null ? (hi - lo) * 0.08 : 0; lo -= pd; hi += o.max == null ? pd : 0;
    const X = (i) => L + (n === 1 ? 0 : (i / (n - 1)) * (w - R - L)), Y = (v) => bot - ((v - lo) / (hi - lo)) * (bot - top);
    this.axisY(ctx, w, top, bot, lo, hi, P, o.fmt || fmtP, R);
    for (const b of o.bands || []) { ctx.fillStyle = alpha(P.mute, 0.12); ctx.fillRect(L, Y(b[1]), w - R - L, Y(b[0]) - Y(b[1])); }
    if (o.zero) { ctx.strokeStyle = P.mute; ctx.beginPath(); ctx.moveTo(L, Y(0)); ctx.lineTo(w - R, Y(0)); ctx.stroke(); }
    const shown = Math.max(2, Math.ceil(n * prog));
    for (const s of S) {
      const col = s.color || P.c1;
      if (s.bars) { const bw = (w - R - L) / n; for (let i = 0; i < Math.min(shown, s.v.length); i++) { const v = s.v[i]; if (v == null) continue; ctx.fillStyle = s.colorFn ? s.colorFn(v, i, P) : col; const y0 = Y(Math.max(0, lo)), y = Y(v); ctx.fillRect(L + i * bw + bw * 0.12, Math.min(y, y0), Math.max(1, bw * 0.76), Math.abs(y0 - y)); } continue; }
      ctx.beginPath(); let st = false, first = null, lastX = 0;
      for (let i = 0; i < Math.min(shown, s.v.length); i++) { const v = s.v[i]; if (v == null) { st = false; continue; } const x = X(i), y = Y(v); st ? ctx.lineTo(x, y) : ctx.moveTo(x, y); if (first == null) first = x; lastX = x; st = true; }
      ctx.strokeStyle = col; ctx.lineWidth = s.w || 2; ctx.setLineDash(s.dash ? [5, 4] : []); ctx.globalAlpha = s.alpha ?? 1; ctx.stroke(); ctx.setLineDash([]);
      if (s.fill && first != null) { const base = Y(o.fillBase ?? Math.max(lo, Math.min(0, hi))); ctx.lineTo(lastX, base); ctx.lineTo(first, base); ctx.closePath(); const g = ctx.createLinearGradient(0, top, 0, bot); g.addColorStop(0, alpha(col, 0.28)); g.addColorStop(1, alpha(col, 0.02)); ctx.fillStyle = g; ctx.fill(); }
      ctx.globalAlpha = 1;
    }
    if (o.t) { ctx.font = '12px "Hanken Grotesk", system-ui'; ctx.fillStyle = P.mute; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; for (let k = 0; k < 4; k++) { const i = Math.floor(((n - 1) * (k + 0.5)) / 4); if (o.t[i] != null) ctx.fillText(o.tFmt ? o.tFmt(o.t[i]) : fmtD(o.t[i]), X(i), h - 6); } }
    if (this.hover && this.hover.x < w - R) {
      const i = Math.max(0, Math.min(n - 1, Math.round(((this.hover.x - L) / (w - R - L)) * (n - 1))));
      ctx.strokeStyle = P.mute; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(X(i), top); ctx.lineTo(X(i), bot); ctx.stroke();
      const parts = S.filter((s) => s.label && s.v[i] != null).map((s) => `${s.label} ${(o.fmt || fmtP)(s.v[i])}`); if (o.t?.[i] != null) parts.unshift(o.tFmt ? o.tFmt(o.t[i]) : fmtD(o.t[i]));
      ctx.font = '13px "Hanken Grotesk", system-ui'; const txt = parts.join('   '), tw = ctx.measureText(txt).width + 14, tx = Math.min(Math.max(L, X(i) - tw / 2), w - R - tw);
      ctx.fillStyle = P.bg; ctx.globalAlpha = 0.92; ctx.fillRect(tx, top, tw, 22); ctx.globalAlpha = 1; ctx.fillStyle = P.ink; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(txt, tx + 7, top + 11);
    }
  }
}

export function spark(vals, w = 110, h = 30, up = true) {
  const lo = Math.min(...vals), hi = Math.max(...vals), k = hi - lo || 1;
  const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * w).toFixed(1)},${(h - 2 - ((v - lo) / k) * (h - 4)).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="var(${up ? '--up' : '--dn'})" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`;
}
export function gauge(v, label) {
  const a = Math.PI * (1 - v / 100), x = 60 + 46 * Math.cos(a), y = 60 - 46 * Math.sin(a);
  return `<svg viewBox="0 0 120 70" class="gauge" role="img" aria-label="Fear and greed ${v}"><path d="M14 60 A46 46 0 0 1 106 60" fill="none" stroke="var(--line)" stroke-width="10" stroke-linecap="round"/><path d="M14 60 A46 46 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}" fill="none" stroke="${v >= 55 ? 'var(--up)' : v <= 45 ? 'var(--dn)' : 'var(--acc)'}" stroke-width="10" stroke-linecap="round"/><text x="60" y="56" text-anchor="middle" font-size="22" font-weight="700" fill="var(--ink)">${v}</text></svg>`;
}
export function ring(v, size = 54) {
  const r = size / 2 - 5, C = 2 * Math.PI * r, col = v >= 58 ? 'var(--up)' : v <= 42 ? 'var(--dn)' : 'var(--acc)';
  return `<svg class="ring" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="Score ${v}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--line)" stroke-width="5"/><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${col}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - v / 100)}" transform="rotate(-90 ${size / 2} ${size / 2})"/><text x="50%" y="50%" dy=".35em" text-anchor="middle" font-size="${size * 0.3}" font-weight="700" fill="var(--ink)">${v}</text></svg>`;
}
