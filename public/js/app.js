import { connect } from './api.js';
import { CODE_TEMPLATES, CODE_HELP, codeName } from './code-templates.js';
import { CandleChart, LineChart, spark, gauge, ring, palette } from './charts.js';

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fp = (v) => (v == null || isNaN(v) ? '—' : Math.abs(v) >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : Math.abs(v) >= 10 ? v.toFixed(2) : Math.abs(v) >= 1 ? v.toFixed(3) : v.toFixed(4));
const pct = (v, d = 2) => (v == null || isNaN(v) ? '—' : (v >= 0 ? '+' : '') + (v * 100).toFixed(d) + '%');
const money = (v) => (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) < 100 ? 2 : 0 });
const big = (v) => (v >= 1e9 ? (v / 1e9).toFixed(1) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(0) + 'K' : v.toFixed(0));
const ud = (v) => (v >= 0 ? 'up' : 'dn');
const sigC = (s) => ({ 'Strong buy': 'sb', Buy: 'b', Hold: '', Sell: 's', 'Strong sell': 'ss' })[s] ?? '';
const scoreCol = (v) => (v >= 58 ? 'var(--up)' : v <= 42 ? 'var(--dn)' : 'var(--acc)');
const hhmm = (t) => new Date(t).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`; };
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('qd_' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('qd_' + k, JSON.stringify(v)); } catch {} } };
const tileBg = (p) => { const k = Math.min(1, Math.abs(p) / 0.035); return `color-mix(in srgb, var(${p >= 0 ? '--up' : '--dn'}) ${Math.round(18 + k * 70)}%, #262624)`; };
// Back from Stripe Checkout: the plan switches when Stripe confirms the payment (a webhook), usually within seconds.
async function afterCheckout(result) {
  if (result !== 'success') return setTimeout(() => toast('Checkout cancelled. You have not been charged.'), 300);
  setTimeout(() => toast('Payment received. Activating your plan…'), 300);
  const was = S.user.plan;
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const u = await S.api.me().catch(() => null);
    if (u && u.plan !== was) { S.user = u; renderAccount(); toast(`${u.planName} is active. Thank you!`); if (S.view === 'plans') route(); return; }
  }
  toast('Your payment is being confirmed. Your plan will switch shortly; refresh this page in a minute.');
}
function toast(msg) { const d = document.createElement('div'); d.textContent = msg; $('#toast').append(d); setTimeout(() => d.remove(), 4200); }

const S = { unseen: 0, api: null, user: null, snap: null, q: {}, a: {}, meta: {}, view: null, hooks: {}, charts: [], forms: store.get('forms', {}), feat: store.get('feat', 'BTC'), lastBt: null };
const track = (c) => (S.charts.push(c), c);

function onError(e, el) {
  if (e.upgrade || e.status === 402) {
    const html = `<div class="locked"><h2>Upgrade to unlock</h2><p>${esc(e.message)}</p><a class="btn" href="#plans">See plans</a></div>`;
    if (el) el.innerHTML = html; else toast(e.message);
  } else { toast(e.message || 'Something went wrong'); if (el) el.innerHTML = `<p class="dn">${esc(e.message)}</p>`; }
}
function formVals(form) { const o = {}; for (const el of form.elements) { if (!el.name) continue; if (el.type === 'checkbox') { if (el.dataset.multi) (o[el.name] ||= []), el.checked && o[el.name].push(el.value); else o[el.name] = el.checked; } else o[el.name] = el.type === 'number' ? +el.value : el.value; } return o; }
function remember(id, form) { S.forms[id] = formVals(form); store.set('forms', S.forms); }
const F = (id, k, d) => S.forms[id]?.[k] ?? d;

// ---------- boot ----------
async function boot() {
  S.api = await connect();
  // Back from Google: the server put our session token (or an error) in the URL fragment, which never reaches a server log.
  const back = location.hash.match(/^#(auth|autherror)=(.*)$/); let authErr = '';
  if (back) {
    history.replaceState(null, '', location.pathname + location.search + '#dashboard');
    if (back[1] === 'auth' && S.api.setToken) S.api.setToken(decodeURIComponent(back[2])); else authErr = decodeURIComponent(back[2]);
  }
  S.user = await S.api.me();
  if (back?.[1] === 'auth' && S.user) setTimeout(() => toast(`Signed in as ${S.user.email}`), 300);
  if (authErr) setTimeout(() => accountDialog(authErr), 300);
  const paid = new URLSearchParams(location.search).get('checkout');
  if (paid) { history.replaceState(null, '', location.pathname + location.hash); if (S.user) afterCheckout(paid); }
  S.snap = await S.api.snapshot();
  index();
  const api = S.api;
  api.on('status', (s) => { $('#dot').classList.toggle('off', s !== 'live'); $('#feed').textContent = s === 'live' ? feedLabel() : 'Reconnecting'; });
  api.on('tick', (d) => { for (const q of d.quotes) { const o = S.q[q.s]; q.prev = o?.p; S.q[q.s] = q; } S.snap.tickN = d.n; updateTape(); S.hooks.tick?.(d); });
  api.on('news', (n) => { S.snap.news.push(n); if (S.snap.news.length > 60) S.snap.news.shift(); S.hooks.news?.(n); });
  api.on('analysis', (list) => { for (const x of list) S.a[x.s] = x; S.hooks.analysis?.(); });
  api.on('opportunities', async (o) => { if (api.mode === 'server') { try { S.snap.opps = (await api.snapshot()).opps; } catch {} } else S.snap.opps = o; S.hooks.opps?.(); });
  api.on('activity', (e) => { S.snap.activity.unshift(e); S.snap.activity.length = Math.min(S.snap.activity.length, 60); S.hooks.activity?.(e); });
  api.on('bot', (b) => S.hooks.bot?.(b));
  api.on('signal', (x) => { S.snap.signals.unshift(x); if (S.snap.signals.length > 200) S.snap.signals.pop(); if (S.view !== 'signals') { S.unseen++; badge(); } alertSignal(x); S.hooks.signal?.(x); });
  api.on('signalUpdate', (x) => { const i = S.snap.signals.findIndex((s) => s.id === x.id); if (i >= 0) S.snap.signals[i] = x; S.hooks.signalUpdate?.(x); });
  $('#feed').textContent = feedLabel();
  $('#feedNote').textContent = S.snap.stats.simulated ? 'Prices, fundamentals and news shown are simulated until a market data provider is connected.' : '';
  renderTape(); renderAccount();
  $('#acct').onclick = () => accountDialog();
  addEventListener('hashchange', route); route();
}
function index() { for (const q of S.snap.quotes) S.q[q.s] = q; for (const a of S.snap.analyses) S.a[a.s] = a; for (const m of S.snap.assets) S.meta[m.s] = m; }
function feedLabel() { const sim = S.snap.stats.simulated; return `${S.api.mode === 'preview' ? 'Preview engine' : 'Server'} · ${sim ? 'simulated feed' : 'real-time feed'}`; }

function renderTape() {
  const items = S.snap.assets.map((m) => `<span data-s="${esc(m.s)}"><b>${esc(m.s)}</b><em class="num">${fp(S.q[m.s].p)}</em> <i class="num ${ud(S.q[m.s].pct)}">${pct(S.q[m.s].pct)}</i></span>`).join('');
  $('#tape').innerHTML = items + items;
}
function updateTape() {
  for (const sp of $$('#tape span')) { const q = S.q[sp.dataset.s]; if (!q) continue; sp.querySelector('em').textContent = fp(q.p); const i = sp.querySelector('i'); i.textContent = pct(q.pct); i.className = 'num ' + ud(q.pct); }
}
function renderAccount() {
  const u = S.user, box = $('#planBox');
  $('#acct').textContent = u ? u.email : 'Sign in';
  box.innerHTML = u ? `<b>${esc(u.planName)}</b>${S.api.mode === 'preview' ? `${esc(u.email)}<br>Preview account, saved in this browser only.` : esc(u.email)}${u.plan === 'free' ? '<a class="btn sm" href="#plans">Upgrade</a>' : ''}` : '<b>Guest</b>Sign in to run bots and unlock plans.<a class="btn sm" href="#plans">See plans</a>';
}
const GOOGLE_G = '<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
function accountDialog(err = '') {
  const d = $('#dlg');
  if (S.user) {
    d.innerHTML = `<form method="dialog"><h2>Account</h2><p>${esc(S.user.email)}<br><span class="mute">Plan: ${esc(S.user.planName)}</span></p>${S.api.mode === 'server' ? '' : '<p class="mute">This is a preview account, saved only in this browser. Every feature is unlocked in the preview. On the QuantDesk server, accounts, billing and 24/7 bots are real.</p>'}<button class="btn ghost" id="logout" type="button">Sign out</button><button class="btn" value="close">Close</button></form>`;
    d.showModal(); const lo = $('#logout', d); if (lo) lo.onclick = () => { S.api.logout(); S.user = null; renderAccount(); d.close(); route(); };
    return;
  }
  let mode = 'login';
  const draw = () => {
    d.innerHTML = `<form id="authF"><h2>${mode === 'login' ? 'Sign in' : 'Create your account'}</h2>
      ${S.api.mode === 'server' ? '<a class="btn gbtn" href="api/auth/google" id="gBtn">' + GOOGLE_G + '<span>Continue with Google</span></a>' : '<button class="btn gbtn" type="button" id="gBtn">' + GOOGLE_G + '<span>Continue with Google</span></button>'}
      <div class="or"><span>or use email</span></div><label>Email<input id="au-email" name="email" type="email" autocomplete="email" required></label><label>Password<input id="au-pass" name="password" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" minlength="8" required></label>${S.api.mode === 'preview' ? '<p class="mute" style="font-size:14px;margin:0">Preview: the account is saved only in this browser. Use a password you do not use anywhere else.</p>' : ''}<div class="err" id="authErr"></div><button class="btn" type="submit">${mode === 'login' ? 'Sign in' : 'Create account'}</button><button class="btn ghost" type="button" id="swap">${mode === 'login' ? 'New here? Create an account' : 'Have an account? Sign in'}</button><button class="btn ghost" type="button" id="cls">Cancel</button></form>`;
    $('#swap', d).onclick = () => { mode = mode === 'login' ? 'register' : 'login'; err = ''; draw(); };
    if (err) $('#authErr', d).textContent = err;
    if (S.api.mode !== 'server') $('#gBtn', d).onclick = () => { $('#authErr', d).textContent = 'Sign in with Google works when QuantDesk runs on its server (for example on your own computer). This browser preview only has email accounts.'; };
    $('#cls', d).onclick = () => d.close();
    $('#authF', d).onsubmit = async (e) => {
      e.preventDefault(); const v = formVals(e.target);
      try { S.user = await (mode === 'login' ? S.api.login(v.email, v.password) : S.api.register(v.email, v.password)); d.close(); renderAccount(); toast(`Signed in as ${S.user.email}`); S.snap = await S.api.snapshot(); index(); route(); }
      catch (err) { $('#authErr', d).textContent = err.message; }
    };
  };
  draw(); d.showModal();
}

// ---------- signal alerts ----------
const alertPrefs = () => store.get('alerts', { toast: true, notify: false, min: 60, watch: [] });
const sideWord = (s) => (s.side === 'long' ? 'Buy' : 'Sell');
function badge() { const b = $('#sigBadge'); b.hidden = !S.unseen; b.textContent = S.unseen > 99 ? '99+' : S.unseen; }
function alertSignal(x) {
  const a = alertPrefs(); if (x.confidence < a.min || (a.watch.length && !a.watch.includes(x.s))) return;
  const msg = `${sideWord(x)} signal: ${x.s} at ${fp(x.entry)} (${x.triggerName}), confidence ${x.confidence}`;
  if (a.toast) toast(msg);
  if (a.notify) { try { if (Notification.permission === 'granted') new Notification('QuantDesk signal', { body: msg }); } catch {} }
}
const liveRet = (x) => { if (x.status !== 'active') return x.ret; const q = S.q[x.s]; return q ? (x.side === 'long' ? 1 : -1) * (q.p / x.entry - 1) : x.ret; };
const ST_LABEL = { active: 'Active', target: 'Target hit', stopped: 'Stopped out', expired: 'Expired', exited: 'Exit signal' };

// ---------- router ----------
const VIEWS = {};
function route() {
  for (const c of S.charts) c.destroy(); S.charts = []; S.hooks = {};
  const h = (location.hash || '#dashboard').slice(1), [name, arg] = h.split(/-(.+)/);
  const v = VIEWS[name] ? name : 'dashboard';
  for (const a of $$('#nav a')) { a.classList.toggle('on', a.dataset.v === ({ asset: 'markets', connect: 'bots' }[v] || v)); }
  if (v === 'signals') { S.unseen = 0; badge(); }
  const el = $('#view'); el.innerHTML = ''; S.view = v; scrollTo(0, 0);
  Promise.resolve(VIEWS[v](el, arg)).catch((e) => onError(e, el));
}

// Live panels: redraw only when the content changed, and play entry animations on the first draw only.
const setHTML = (el, html) => { if (!el || el._html === html) return; if (el._html !== undefined) el.classList.add('settled'); el._html = html; el.innerHTML = html; };
const setText = (el, t) => { if (el && el.textContent !== t) el.textContent = t; };

// ---------- dashboard ----------
VIEWS.dashboard = async (el) => {
  const feats = ['BTC', 'NVDA', 'AAPL', 'ETH', 'TSLA', 'META'];
  el.innerHTML = `
  <div class="head"><div><h1 id="finding"></h1><p id="findSub"></p></div></div>
  <div class="kpis" id="kpis"></div>
  <div class="hero">
    <section class="card"><div class="row between"><h2 id="featT"></h2><div class="tabs" id="featTabs">${feats.map((s) => `<button type="button" data-s="${s}" class="${s === S.feat ? 'on' : ''}">${s}</button>`).join('')}</div></div>
      <div class="chartbox"><canvas id="featC" aria-label="Live price chart"></canvas></div></section>
    <section class="card"><div class="row between"><h2>Daily opportunities</h2><a class="mute" href="#opportunities">View all</a></div><div class="list" id="dOpps"></div></section>
  </div>
  <div class="grid g2" style="margin-bottom:16px">
    <section class="card"><h2>Market heatmap <span class="mute">today's change</span></h2><div class="heat" id="heat"></div></section>
    <section class="card"><h2>Live news and sentiment</h2><div class="news" id="news"></div></section>
  </div>
  <div class="grid g3">
    <section class="card"><div class="row between"><h2>Latest trading signals</h2><a class="mute" href="#signals">All signals</a></div><div class="mini" id="dSig"></div></section>
    <section class="card"><h2>Signal distribution</h2><div id="sigs"></div><h3 style="margin-top:18px">Top movers</h3><div id="movers"></div></section>
    <section class="card"><h2>Automation log</h2><div class="act" id="act"></div></section>
  </div>`;
  const chart = track(new CandleChart($('#featC')));
  let feat = null, bots = [];
  const loadFeat = async (replay) => { feat = await S.api.asset(S.feat, 120); $('#featT').innerHTML = `${esc(feat.meta.n)} <span class="mute">${esc(S.feat)} · daily</span>`; drawFeat(replay); };
  const drawFeat = (replay) => { const P = palette(); chart.set({ candles: feat.candles, overlays: [{ data: feat.ind.sma20, color: P.c1 }, { data: feat.ind.sma50, color: P.c2 }], replay }); };
  $('#featTabs').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; S.feat = b.dataset.s; store.set('feat', S.feat); $$('#featTabs button').forEach((x) => x.classList.toggle('on', x === b)); loadFeat(true); };
  const kpis = () => {
    const qs = Object.values(S.q), adv = qs.filter((q) => q.pct > 0).length, A = Object.values(S.a);
    const fg = Math.round(0.3 * (adv / qs.length) * 100 + 0.25 * avg(A.map((x) => x.rsi)) + 0.25 * avg(A.map((x) => x.scores.technical)) + 0.2 * avg(A.map((x) => x.scores.sentiment)));
    const top = S.snap.opps.items[0], comp = Math.round(avg(A.map((x) => x.scores.composite)));
    const botPnl = bots.reduce((s, b) => s + b.pnl, 0), botEq = bots.reduce((s, b) => s + b.equity - b.pnl, 0);
    const lead = [...qs].sort((a, b) => b.pct - a.pct)[0], lag = [...qs].sort((a, b) => a.pct - b.pct)[0];
    const mood = adv / qs.length >= 0.6 ? 'Risk-on' : adv / qs.length <= 0.4 ? 'Risk-off' : 'Mixed session';
    setText($('#finding'), `${mood}: ${adv} of ${qs.length} assets rising, ${lead.s} leads at ${pct(lead.pct)}`);
    setText($('#findSub'), `Weakest is ${lag.s} at ${pct(lag.pct)}. This summary updates every 15 seconds; prices and charts stream live.`);
    setHTML($('#kpis'), `
      <div class="kpi"><small>Market breadth</small><b>${adv}/${qs.length}</b><div class="bar" style="margin-top:8px"><i style="width:${(adv / qs.length) * 100}%;background:var(--up)"></i></div><span class="sub mute">assets advancing</span></div>
      <div class="kpi"><small>Fear and greed</small>${gauge(fg)}<span class="sub mute">${fg >= 70 ? 'Extreme greed' : fg >= 55 ? 'Greed' : fg > 45 ? 'Neutral' : fg > 30 ? 'Fear' : 'Extreme fear'}</span></div>
      <div class="kpi"><small>Average composite score</small><b style="color:${scoreCol(comp)}">${comp}</b><span class="sub mute">technical, fundamental, news, volume</span></div>
      <a class="kpi acc" href="#asset-${top ? esc(top.s) : ''}" style="text-decoration:none"><small>Top opportunity</small><b>${top ? esc(top.s) : '—'}</b><span class="sub">${top ? `${top.kind === 'option' ? esc(top.strategy) : top.side === 'long' ? 'Long' : 'Short'} · confidence ${top.confidence}` : 'Scanning…'}</span></a>
      <a class="kpi" href="#bots" style="text-decoration:none"><small>Bot P&amp;L (${bots.filter((b) => b.status === 'running').length} running)</small><b class="${ud(botPnl)}">${bots.length ? money(botPnl) : '—'}</b><span class="sub mute">${bots.length ? pct(botEq ? botPnl / botEq : 0) + ' on allocated capital' : 'No bots yet'}</span></a>`);
  };
  const opps = () => { setHTML($('#dOpps'), S.snap.opps.items.slice(0, 7).map((o, i) => `<a class="opp" href="#asset-${esc(o.s)}" style="animation-delay:${i * 60}ms">${ring(o.confidence, 46)}<div><b>${esc(o.s)}</b> <span class="tag ${o.side}">${o.kind === 'option' ? 'Option' : o.side === 'long' ? 'Long' : 'Short'}</span><br><span class="mute" style="font-size:14px">${esc(o.kind === 'option' ? o.strategy : o.reasons[0] || '')}</span></div><span class="num" style="font-size:14px">${o.kind === 'option' ? esc(o.expiry) : fp(o.entry)}</span></a>`).join('') || '<p class="mute">Scanning…</p>'); };
  const heat = () => { $('#heat').innerHTML = S.snap.assets.map((m) => `<a class="tile" href="#asset-${esc(m.s)}" data-s="${esc(m.s)}" style="background:${tileBg(S.q[m.s].pct)}"><b>${esc(m.s)}</b><span>${pct(S.q[m.s].pct)}</span></a>`).join(''); };
  const heatUpd = () => { for (const t of $$('#heat .tile')) { const q = S.q[t.dataset.s]; t.style.background = tileBg(q.pct); t.querySelector('span').textContent = pct(q.pct); } };
  const newsRow = (n) => `<div><i class="${n.sentiment > 0.2 ? 'p' : n.sentiment < -0.2 ? 'n' : ''}"></i><span>${n.url ? `<a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.title)}</a>` : esc(n.title)}<small>${esc(n.s)} · ${esc(n.source)} · ${ago(n.t)} · sentiment ${n.sentiment > 0 ? '+' : ''}${(+n.sentiment).toFixed(2)}</small></span></div>`;
  const news = () => { $('#news').innerHTML = S.snap.news.slice(-25).reverse().map(newsRow).join(''); };
  const sigs = () => {
    const order = ['Strong buy', 'Buy', 'Hold', 'Sell', 'Strong sell'], cnt = Object.fromEntries(order.map((k) => [k, 0])); for (const a of Object.values(S.a)) cnt[a.signal]++;
    const n = Object.values(S.a).length;
    $('#sigs').innerHTML = order.map((k) => `<div class="score"><span>${k}</span><div class="bar"><i style="width:${(cnt[k] / n) * 100}%;background:${k.includes('buy') || k === 'Buy' ? 'var(--up)' : k === 'Hold' ? 'var(--acc)' : 'var(--dn)'}"></i></div><b class="num">${cnt[k]}</b></div>`).join('');
    const mv = Object.values(S.q).sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)).slice(0, 5);
    $('#movers').innerHTML = `<table><tbody>${mv.map((q) => `<tr class="click" data-s="${esc(q.s)}"><td><b>${esc(q.s)}</b></td><td class="r num">${fp(q.p)}</td><td class="r num ${ud(q.pct)}">${pct(q.pct)}</td><td class="r"><span class="tag ${sigC(S.a[q.s].signal)}">${S.a[q.s].signal}</span></td></tr>`).join('')}</tbody></table>`;
    $$('#movers tr').forEach((r) => (r.onclick = () => (location.hash = 'asset-' + r.dataset.s)));
  };
  const actRow = (e) => `<div><time>${hhmm(e.t)}</time><span>${esc(e.msg)}</span></div>`;
  const act = () => { $('#act').innerHTML = S.snap.activity.slice(0, 40).map(actRow).join('') || '<p class="mute">Waiting for events…</p>'; };
  const loadBots = async () => { try { bots = await S.api.bots(); } catch { bots = []; } kpis(); };
  const dsig = () => { setHTML($('#dSig'), S.snap.signals.slice(0, 7).map((x, i) => `<a href="#signals" style="animation-delay:${i * 50}ms">${ring(x.confidence, 38)}<span><b>${esc(x.s)}</b> <span class="tag ${x.side}">${sideWord(x)}</span><br><span class="mute">${esc(x.triggerName)} · ${ago(x.t)}</span></span><span class="r"><span class="st ${x.status}">${ST_LABEL[x.status]}</span><br><span class="num ${ud(liveRet(x))}" style="font-size:13px">${pct(liveRet(x))}</span></span></a>`).join('') || `<p class="mute">${S.snap.signalsDelayed ? 'Signals appear here 15 minutes after they fire on the Starter plan.' : 'Waiting for the first signal…'}</p>`); };
  kpis(); opps(); heat(); news(); sigs(); act(); dsig(); loadFeat(); loadBots();
  S.hooks.signal = dsig; S.hooks.signalUpdate = dsig;
  let n = 0;
  S.hooks.tick = () => {
    heatUpd(); n++;
    if (feat) { const q = S.q[S.feat], last = feat.candles.at(-1); if (q.t !== last.t) loadFeat(); else { last.c = q.p; last.h = Math.max(last.h, q.p); last.l = Math.min(last.l, q.p); last.v = q.v; chart.draw(); } }
    if (n % 10 === 0) loadBots(); // refreshes the summary cards too, about every 15 seconds
    if (n % 5 === 0) dsig();
  };
  S.hooks.analysis = () => { if (n % 4 === 0) sigs(); };
  S.hooks.news = (x) => { $('#news').insertAdjacentHTML('afterbegin', newsRow(x)); const k = $('#news').children; if (k.length > 30) k[k.length - 1].remove(); };
  S.hooks.opps = () => { opps(); kpis(); };
  S.hooks.activity = (e) => { $('#act').insertAdjacentHTML('afterbegin', actRow(e)); };
};
const avg = (a) => a.reduce((s, x) => s + (x || 0), 0) / (a.length || 1);

// ---------- markets ----------
VIEWS.markets = (el) => {
  let filter = store.get('mfilter', 'all'), sort = { k: 'composite', d: -1 }, q = '';
  el.innerHTML = `<div class="head"><div><h1>Markets</h1><p>Every asset is scored 0–100 on technicals, fundamentals, news sentiment and volume. Click a row for the full analysis.</p></div>
    <div class="row"><input id="mq" type="search" placeholder="Search symbol or name" style="width:220px" aria-label="Search"><div class="tabs" id="mtabs">${['all', 'stock', 'crypto', 'options'].map((k) => `<button type="button" data-k="${k}" class="${k === filter ? 'on' : ''}">${{ all: 'All', stock: 'Stocks', crypto: 'Crypto', options: 'Options' }[k]}</button>`).join('')}</div></div></div>
    <div id="mopt"></div>
    <section class="card" id="mtable"><div class="scroll"><table id="mt"><thead><tr>${[['s', 'Asset'], ['p', 'Price', 'r'], ['pct', 'Change', 'r'], ['', '40 days'], ['technical', 'Technical'], ['fundamental', 'Fundamental'], ['sentiment', 'News'], ['volume', 'Volume'], ['composite', 'Score', 'r'], ['signal', 'Signal']].map(([k, l, c]) => `<th class="${c || ''}" ${k ? `data-k="${k}" style="cursor:pointer"` : ''}>${l}</th>`).join('')}</tr></thead><tbody></tbody></table></div></section>`;
  const bar = (v) => `<div class="bar" title="${v}"><i style="width:${v}%;background:${scoreCol(v)}"></i></div>`;
  const rows = () => {
    let list = S.snap.assets.filter((m) => (filter === 'all' || m.type === filter) && (!q || (m.s + m.n).toLowerCase().includes(q)));
    const val = (m) => (sort.k === 's' ? m.s : sort.k === 'p' ? S.q[m.s].p : sort.k === 'pct' ? S.q[m.s].pct : sort.k === 'signal' ? S.a[m.s].scores.composite : S.a[m.s].scores[sort.k]);
    list.sort((a, b) => (val(a) > val(b) ? 1 : -1) * sort.d);
    $('#mt tbody').innerHTML = list.map((m) => { const a = S.a[m.s], qq = S.q[m.s]; return `<tr class="click" data-s="${esc(m.s)}"><td><b>${esc(m.s)}</b><br><span class="mute" style="font-size:13px">${esc(m.n)}</span></td><td class="r num" data-p>${fp(qq.p)}</td><td class="r num ${ud(qq.pct)}" data-c>${pct(qq.pct)}</td><td>${spark(m.spark, 100, 28, m.spark.at(-1) >= m.spark[0])}</td><td>${bar(a.scores.technical)}</td><td>${bar(a.scores.fundamental)}</td><td>${bar(a.scores.sentiment)}</td><td>${bar(a.scores.volume)}</td><td class="r"><b style="color:${scoreCol(a.scores.composite)}">${a.scores.composite}</b></td><td><span class="tag ${sigC(a.signal)}">${a.signal}</span></td></tr>`; }).join('');
  };
  const mode = () => {
    const opt = filter === 'options';
    $('#mq').style.display = opt ? 'none' : ''; $('#mtable').style.display = opt ? 'none' : '';
    if (opt) optionsPanel($('#mopt')); else { for (const c of S.charts) c.destroy(); S.charts = []; $('#mopt').innerHTML = ''; rows(); }
  };
  mode();
  $('#mt tbody').onclick = (e) => { const r = e.target.closest('tr'); if (r) location.hash = 'asset-' + r.dataset.s; };
  $('#mt thead').onclick = (e) => { const k = e.target.closest('th')?.dataset.k; if (!k) return; sort = { k, d: sort.k === k ? -sort.d : -1 }; rows(); };
  $('#mtabs').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; filter = b.dataset.k; store.set('mfilter', filter); $$('#mtabs button').forEach((x) => x.classList.toggle('on', x === b)); mode(); };
  $('#mq').oninput = (e) => { q = e.target.value.toLowerCase(); rows(); };
  S.hooks.tick = () => { if (filter === 'options') return; for (const r of $$('#mt tbody tr')) { const qq = S.q[r.dataset.s], p = r.querySelector('[data-p]'), c = r.querySelector('[data-c]'); p.textContent = fp(qq.p); c.textContent = pct(qq.pct); c.className = 'r num ' + ud(qq.pct); if (qq.prev && qq.prev !== qq.p) { p.classList.remove('flash-up', 'flash-dn'); void p.offsetWidth; p.classList.add(qq.p > qq.prev ? 'flash-up' : 'flash-dn'); } } };
  S.hooks.analysis = () => filter !== 'options' && rows();
};

// Options analytics, shown under Markets > Options.
async function optionsPanel(box) {
  const syms = S.snap.assets.filter((m) => m.optionable).map((m) => m.s);
  let sym = syms.includes(store.get('optSym', 'AAPL')) ? store.get('optSym', 'AAPL') : syms[0], ei = 1, ch;
  box.innerHTML = `<div class="row between" style="margin-bottom:16px"><p class="mute" style="margin:0;max-width:70ch">Chains priced with Black-Scholes from realised volatility with skew. Unusual activity flags contracts trading far above their open interest.</p><label style="width:200px">Underlying<select id="osym">${syms.map((s) => `<option ${s === sym ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div>
    <div class="kpis" id="okpi" style="grid-template-columns:repeat(4,minmax(0,1fr))"></div>
    <div class="hero"><section class="card"><div class="row between"><h2>Option chain</h2><div class="tabs" id="exp"></div></div><div class="scroll"><table class="chain" id="chain"></table></div></section>
    <section class="card"><h2>Volatility smile</h2><div class="chartbox md"><canvas id="smile"></canvas></div><p class="mute" style="font-size:14px;margin-top:8px">Implied volatility by strike for the selected expiry. A steeper left side means downside protection is in demand.</p></section></div>
    <section class="card"><h2>Unusual options activity <span class="mute">all underlyings</span></h2><div class="scroll" id="unu"></div></section>`;
  const sm = track(new LineChart($('#smile')));
  const draw = () => {
    const e = ch.expiries[ei];
    $('#okpi').innerHTML = `<div class="kpi"><small>Spot</small><b>${fp(ch.spot)}</b></div><div class="kpi"><small>Realised vol (20d)</small><b>${(ch.hv * 100).toFixed(1)}%</b></div><div class="kpi ${ch.ivRank > 0.6 ? 'acc' : ''}"><small>IV rank</small><b>${(ch.ivRank * 100).toFixed(0)}%</b><span class="sub">${ch.ivRank > 0.6 ? 'Rich: favour selling premium' : ch.ivRank < 0.35 ? 'Cheap: favour buying premium' : 'Neutral'}</span></div><div class="kpi"><small>Put/call volume</small><b>${(e.rows.reduce((s, r) => s + r.put.vol, 0) / e.rows.reduce((s, r) => s + r.call.vol, 0)).toFixed(2)}</b></div>`;
    $('#exp').innerHTML = ch.expiries.map((x, i) => `<button type="button" data-i="${i}" class="${i === ei ? 'on' : ''}">${x.days}d</button>`).join('');
    const c = (o, itm) => `<td class="r ${itm ? 'itm' : ''}">${fp(o.bid)}</td><td class="r ${itm ? 'itm' : ''}">${fp(o.ask)}</td><td class="r ${itm ? 'itm' : ''}">${o.delta.toFixed(2)}</td><td class="r ${itm ? 'itm' : ''}">${(o.iv * 100).toFixed(0)}%</td><td class="r ${itm ? 'itm' : ''} ${o.unusual ? 'hot' : ''}">${o.vol.toLocaleString()}</td>`;
    const H = ['Bid', 'Ask', 'Delta', 'IV', 'Volume'].map((h) => `<th class="r">${h}</th>`).join('');
    $('#chain').innerHTML = `<thead><tr><th colspan="5" style="text-align:center">Calls</th><th></th><th colspan="5" style="text-align:center">Puts</th></tr><tr>${H}<th style="text-align:center">Strike</th>${H}</tr></thead><tbody>${e.rows.map((r) => `<tr class="${r.atm ? 'atm' : ''}">${c(r.call, r.K < ch.spot)}<td class="k">${fp(r.K)}</td>${c(r.put, r.K > ch.spot)}</tr>`).join('')}</tbody>`;
    sm.set({ series: [{ v: e.rows.map((r) => r.put.iv * 100), color: palette().c2, label: 'IV %', fill: true }], t: e.rows.map((r) => r.K), tFmt: fp, fmt: (v) => v.toFixed(0) + '%', replay: true });
  };
  const load = async () => { try { ch = await S.api.options(sym); draw(); } catch (e) { onError(e, box); } };
  $('#osym', box).onchange = (e) => { sym = e.target.value; store.set('optSym', sym); load(); };
  $('#exp', box).onclick = (e) => { const b = e.target.closest('button'); if (!b) return; ei = +b.dataset.i; draw(); };
  await load();
  try { const u = await S.api.unusual(); const t = $('#unu', box); if (t) t.innerHTML = `<table><thead><tr><th>Contract</th><th class="r">Spot</th><th class="r">Volume</th><th class="r">Open int.</th><th class="r">Vol/OI</th><th class="r">IV</th><th class="r">Premium</th></tr></thead><tbody>${u.map((x) => `<tr><td><b>${esc(x.s)}</b> ${fp(x.K)} <span class="tag ${x.side === 'call' ? 'long' : 'short'}">${x.side}</span> <span class="mute">${x.days}d</span></td><td class="r">${fp(x.spot)}</td><td class="r">${x.vol.toLocaleString()}</td><td class="r">${x.oi.toLocaleString()}</td><td class="r hot">${x.ratio.toFixed(1)}x</td><td class="r">${(x.iv * 100).toFixed(0)}%</td><td class="r">$${big(x.premium)}</td></tr>`).join('')}</tbody></table>`; } catch {}
}

// ---------- asset detail ----------
VIEWS.asset = async (el, sym) => {
  sym = String(sym || 'BTC').toUpperCase();
  if (!S.meta[sym]) { location.hash = 'markets'; return; }
  let range = store.get('range', 252), ov = store.get('ov', { sma20: true, sma50: true, sma200: false, bb: false }), d;
  el.innerHTML = `<div class="head"><div><a class="mute" href="#markets">← Markets</a><h1 id="aTitle"></h1><p id="aSub"></p></div><div class="row" id="aRing"></div></div>
  <div class="hero"><section class="card"><div class="row between"><div class="tabs" id="rng">${[[63, '3M'], [126, '6M'], [252, '1Y'], [500, '2Y']].map(([v, l]) => `<button type="button" data-v="${v}" class="${v === range ? 'on' : ''}">${l}</button>`).join('')}</div><div class="tabs" id="ovs">${[['sma20', 'SMA 20'], ['sma50', 'SMA 50'], ['sma200', 'SMA 200'], ['bb', 'Bollinger']].map(([k, l]) => `<button type="button" data-k="${k}" class="${ov[k] ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="chartbox"><canvas id="aC" aria-label="Price chart"></canvas></div><h3 style="margin-top:12px">RSI 14</h3><div class="chartbox sm"><canvas id="rC"></canvas></div><h3 style="margin-top:12px">MACD histogram</h3><div class="chartbox sm"><canvas id="mC"></canvas></div></section>
    <section class="card" id="aSide"></section></div>
  <div class="grid g2"><section class="card" id="aNotes"></section><section class="card"><h2>News for ${esc(sym)}</h2><div class="news" id="aNews"></div></section></div>`;
  const cc = track(new CandleChart($('#aC'))), rc = track(new LineChart($('#rC'))), mc = track(new LineChart($('#mC')));
  const draw = (replay) => {
    const P = palette(), n = Math.min(range, d.candles.length), sl = (a) => a.slice(-n), o = [];
    if (ov.sma20) o.push({ data: sl(d.ind.sma20), color: P.c1 }); if (ov.sma50) o.push({ data: sl(d.ind.sma50), color: P.c2 }); if (ov.sma200) o.push({ data: sl(d.ind.sma200), color: P.c3 });
    if (ov.bb) { o.push({ data: sl(d.ind.bbU), color: P.mute, dash: true, w: 1 }); o.push({ data: sl(d.ind.bbL), color: P.mute, dash: true, w: 1 }); }
    const t = sl(d.candles).map((c) => c.t);
    cc.set({ candles: sl(d.candles), overlays: o, replay });
    rc.set({ series: [{ v: sl(d.ind.rsi), color: P.c3, label: 'RSI' }], min: 0, max: 100, bands: [[30, 70]], fmt: (v) => v.toFixed(0), t, replay });
    mc.set({ series: [{ v: sl(d.ind.macdHist), bars: true, label: 'Hist', colorFn: (v, i, P) => (v >= 0 ? P.up : P.dn) }, { v: sl(d.ind.macd), color: P.c1, w: 1.5, label: 'MACD' }, { v: sl(d.ind.macdSig), color: P.c2, w: 1.5, label: 'Signal' }], zero: true, fmt: (v) => v.toFixed(2), t, replay });
  };
  const head = () => {
    const a = d.analysis, q = S.q[sym];
    $('#aTitle').innerHTML = `${esc(d.meta.n)} <span class="mute">${esc(sym)}</span>`;
    $('#aSub').innerHTML = `<span class="num" style="font-size:26px;font-weight:700;color:var(--ink)">${fp(q.p)}</span> <span class="num ${ud(q.pct)}" style="font-size:18px">${pct(q.pct)}</span> · ${esc(d.meta.sector)} · ${d.meta.real ? 'real-time data' : 'simulated data'}`;
    $('#aRing').innerHTML = `${ring(a.scores.composite, 72)}<div><span class="tag ${sigC(a.signal)}" style="font-size:15px">${a.signal}</span><br><span class="mute" style="font-size:14px">composite score</span></div>`;
  };
  const side = () => {
    const a = d.analysis, L = a.levels, f = d.meta.f, stock = d.meta.type === 'stock';
    const fr = stock ? [['P/E', f.pe], ['PEG', f.peg], ['EPS growth', pct(f.epsG, 0)], ['Revenue growth', pct(f.revG, 0)], ['Net margin', (f.margin * 100).toFixed(0) + '%'], ['Debt / equity', f.de], ['ROE', (f.roe * 100).toFixed(0) + '%']] : [['Market cap rank', '#' + f.rank], ['Developer activity', (f.dev * 100).toFixed(0) + '/100'], ['Network growth', pct(f.netG, 0)], ['Supply inflation', (f.infl * 100).toFixed(1) + '%'], ['Fund inflow score', (f.inflow * 100).toFixed(0)]];
    $('#aSide').innerHTML = `<h2>Score breakdown</h2><div class="scores">${['technical', 'fundamental', 'sentiment', 'volume'].map((k) => `<div class="score"><span>${{ technical: 'Technical', fundamental: 'Fundamental', sentiment: 'News sentiment', volume: 'Volume' }[k]}</span><div class="bar"><i style="width:${a.scores[k]}%;background:${scoreCol(a.scores[k])}"></i></div><b class="num">${a.scores[k]}</b></div>`).join('')}</div>
      <h2 style="margin-top:22px">${L.dir > 0 ? 'Long' : 'Short'} trade plan</h2><div class="levels"><div><small>Entry</small><b>${fp(L.entry)}</b></div><div><small>Stop (2 ATR)</small><b class="dn">${fp(L.stop)}</b></div><div><small>Target (3.5 ATR)</small><b class="up">${fp(L.target)}</b></div><div><small>Reward / risk</small><b>${L.rr.toFixed(2)}</b></div></div>
      <div class="row" style="margin-top:14px"><a class="btn sm" href="#backtest" id="toBt">Backtest ${esc(sym)}</a>${d.meta.optionable ? `<a class="btn sm ghost" href="#markets" id="toOpt">Options</a>` : ''}<button class="btn sm go" type="button" id="runNow" ${L.dir > 0 ? 'title="Start a demo bot that buys now and sells at the stop or target"' : 'disabled title="Bots buy only; this trade plan is short"'}>${PLAY}Run now</button></div>
      <h2 style="margin-top:22px">${stock ? 'Fundamentals' : 'On-chain and tokenomics'}</h2><table><tbody>${fr.map(([k, v]) => `<tr><td class="mute">${k}</td><td class="r num">${esc(v)}</td></tr>`).join('')}</tbody></table>`;
    const to = $('#toOpt'); if (to) to.onclick = () => { store.set('mfilter', 'options'); store.set('optSym', sym); };
    $('#runNow').onclick = (e) => runIdea({ s: sym, n: d.meta.n, entry: L.entry, stop: L.stop, target: L.target }, e.currentTarget);
    $('#toBt').onclick = () => { S.forms.bt = { ...(S.forms.bt || {}), symbol: sym }; store.set('forms', S.forms); };
    const N = a.notes, li = (n) => `<li class="${n.v > 0.2 ? 'p' : n.v < -0.2 ? 'n' : ''}">${esc(n.t)}</li>`;
    $('#aNotes').innerHTML = `<h2>Why the score is ${a.scores.composite}</h2><div class="grid g2">${[['Technical', N.technical], ['Volume', N.volume], ['Fundamental', N.fundamental], ['News', N.sentiment]].map(([h, l]) => `<div><h3>${h}</h3><ul class="notes">${l.map(li).join('') || '<li>No strong signal</li>'}</ul></div>`).join('')}</div>`;
    $('#aNews').innerHTML = d.news.slice().reverse().map((n) => `<div><i class="${n.sentiment > 0.2 ? 'p' : n.sentiment < -0.2 ? 'n' : ''}"></i><span>${esc(n.title)}<small>${esc(n.source)} · ${ago(n.t)}</small></span></div>`).join('') || '<p class="mute">No recent headlines.</p>';
  };
  const load = async (replay) => { d = await S.api.asset(sym, 520); head(); side(); draw(replay); };
  await load(true);
  $('#rng').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; range = +b.dataset.v; store.set('range', range); $$('#rng button').forEach((x) => x.classList.toggle('on', x === b)); draw(true); };
  $('#ovs').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; ov[b.dataset.k] = !ov[b.dataset.k]; store.set('ov', ov); b.classList.toggle('on'); draw(); };
  let n = 0;
  S.hooks.tick = () => { const q = S.q[sym], last = d.candles.at(-1); n++; if (q.t !== last.t || n % 8 === 0) { load(); return; } last.c = q.p; last.h = Math.max(last.h, q.p); last.l = Math.min(last.l, q.p); last.v = q.v; head(); cc.draw(); };
};

// ---------- opportunities ----------
VIEWS.opportunities = (el) => {
  let f = 'all';
  el.innerHTML = `<div class="head"><div><h1>Daily opportunities</h1><p id="oSub"></p></div><div class="row"><button class="btn" id="scanNow" type="button">Run scan now</button></div></div>
    <div class="row between" style="margin-bottom:16px"><div class="tabs" id="otabs">${[['all', 'All'], ['long', 'Long'], ['short', 'Short'], ['option', 'Options'], ['stock', 'Stocks'], ['crypto', 'Crypto']].map(([k, l]) => `<button type="button" data-k="${k}" class="${k === f ? 'on' : ''}">${l}</button>`).join('')}</div><span class="mute" id="nextScan"></span></div>
    <div class="opps" id="ol"></div>`;
  const card = (o, i) => `<article class="oc" style="animation-delay:${i * 50}ms"><header>${ring(o.confidence, 58)}<div><b>${esc(o.s)}</b><span class="mute">${esc(o.n)}</span></div><span class="tag ${o.side}">${o.kind === 'option' ? 'Option' : o.side === 'long' ? 'Long' : 'Short'}</span></header>
    ${o.kind === 'option' ? `<div><b>${esc(o.strategy)}</b> · ${esc(o.expiry)}<br><span class="mute">${o.legs.map(esc).join(' / ')}</span></div><div class="levels" style="grid-template-columns:repeat(3,minmax(0,1fr))"><div><small>${o.netPremium >= 0 ? 'Net debit' : 'Net credit'}</small><b>${fp(Math.abs(o.netPremium))}</b></div><div><small>IV</small><b>${(o.iv * 100).toFixed(0)}%</b></div><div><small>IV rank</small><b>${(o.ivRank * 100).toFixed(0)}%</b></div></div>`
      : `<div class="levels" style="grid-template-columns:repeat(3,minmax(0,1fr))"><div><small>Entry</small><b>${fp(o.entry)}</b></div><div><small>Stop</small><b class="dn">${fp(o.stop)}</b></div><div><small>Target</small><b class="up">${fp(o.target)}</b></div></div>`}
    <ul>${o.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
    <div class="row"><a class="btn sm" href="#asset-${esc(o.s)}">Analyse</a><a class="btn sm ghost" href="#backtest" data-bt="${esc(o.s)}">Backtest</a>${o.kind !== 'option' && o.side === 'long' ? `<button class="btn sm go" type="button" data-run="${esc(o.id)}" title="Start a demo bot that buys now and sells at the stop or target"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/></svg>Run now</button>` : ''}</div></article>`;
  const draw = () => {
    const O = S.snap.opps, list = O.items.filter((o) => f === 'all' || o.side === f || o.kind === f || o.type === f);
    $('#oSub').textContent = `${O.items.length} ideas from the scan at ${hhmm(O.t)} (${O.reason}). Ranked by confidence across technical, fundamental, news and volume factors.`;
    $('#ol').innerHTML = list.map(card).join('') + (O.locked ? `<div class="locked"><h3>${O.locked} more ideas</h3><p>Pro unlocks every opportunity and options strategy.</p><a class="btn" href="#plans">Upgrade</a></div>` : '') || '<p class="mute">No ideas match this filter.</p>';
    $$('[data-bt]', el).forEach((a) => (a.onclick = () => { S.forms.bt = { ...(S.forms.bt || {}), symbol: a.dataset.bt }; store.set('forms', S.forms); }));
    $$('[data-run]', el).forEach((b) => (b.onclick = () => { const o = S.snap.opps.items.find((x) => x.id === b.dataset.run); if (o) runIdea(o, b); }));
  };
  const next = () => { const left = (S.snap.ticksPerDay - (S.snap.tickN % S.snap.ticksPerDay)) * S.snap.tickMs; $('#nextScan').textContent = `Next automatic scan in ${Math.floor(left / 60000)}m ${Math.floor((left % 60000) / 1000)}s`; };
  draw(); next();
  $('#otabs').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; f = b.dataset.k; $$('#otabs button').forEach((x) => x.classList.toggle('on', x === b)); draw(); };
  $('#scanNow').onclick = async () => { try { const o = await S.api.scan(); if (S.api.mode !== 'server') S.snap.opps = o; else S.snap.opps = (await S.api.snapshot()).opps; draw(); toast('Scan complete'); } catch (e) { onError(e); } };
  S.hooks.tick = next; S.hooks.opps = draw;
};

const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/></svg>';
// "Run now": confirm, then start a demo bot that buys the idea at once and sells at its stop or target.
// o = { s, n, entry, stop, target }; b = the button, which then links to the running bot.
async function runIdea(o, b) {
  if (b.dataset.bot) { location.hash = '#bots'; return; }
  if (S.api.mode === 'server' && !S.user) return accountDialog();
  const capital = await confirmRun(o); if (!capital) return;
  const label = b.innerHTML; b.disabled = true; b.textContent = 'Starting…';
  try {
    const bot = await S.api.createBot({ name: `${o.s} idea`, mode: 'demo', source: 'idea', idea: { s: o.s, stop: o.stop, target: o.target }, symbols: [o.s], capital, maxPositions: 1, strategy: 'multi_factor' });
    toast(`${bot.name} is running with ${money(capital)} demo money; it buys ${o.s} now and sells at ${fp(o.stop)} or ${fp(o.target)}`);
    b.dataset.bot = bot.id; b.classList.add('live'); b.innerHTML = '<i></i>Running · view bot';
  } catch (err) { onError(err); b.innerHTML = label; }
  b.disabled = false;
}

// Confirmation before "Run now": shows the trade the bot will make and lets the capital be changed.
// Resolves to the capital to use, or null if cancelled.
function confirmRun(o) {
  return new Promise((resolve) => {
    const d = $('#dlg'), q = (x) => +x.toFixed(4);
    let done = false; const finish = (v) => { if (done) return; done = true; d.onclose = null; d.close(); resolve(v); };
    d.innerHTML = `<form id="runF"><h2>Run ${esc(o.s)} idea now?</h2>
      <p class="mute" style="margin:0;font-size:14px">A demo bot buys ${esc(o.n)} at the current price, then sells automatically at the stop or the target.</p>
      <label>Demo capital ($)<input id="run-cap" type="number" min="100" max="10000000" step="100" value="${+F('bot', 'capital', 10000) || 10000}" required></label>
      <div class="cf" id="runSum"></div>
      <p class="mute" style="margin:0;font-size:13px">Simulated money only. Nothing is sent to a broker.</p>
      <div class="row" style="justify-content:flex-end"><button class="btn ghost" type="button" id="runNo">Cancel</button><button class="btn go" type="submit" id="runYes"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/></svg>Confirm and run</button></div></form>`;
    const sum = () => {
      const cap = +$('#run-cap', d).value || 0, price = S.q[o.s]?.p ?? o.entry, crypto = S.meta[o.s]?.type === 'crypto';
      let qty = (cap * 0.98) / price; qty = crypto ? Math.floor(qty * 1e4) / 1e4 : Math.floor(qty);
      const ok = qty * price >= 10;
      $('#runSum', d).innerHTML = `<span>Buys</span><b>${ok ? `${q(qty)} ${esc(o.s)} ≈ ${money(qty * price)}` : '—'}</b><span>Price now</span><b>${fp(price)}</b>
        <span>Stop</span><b class="dn">${fp(o.stop)} (${ok ? money((o.stop - price) * qty) : '—'})</b><span>Target</span><b class="up">${fp(o.target)} (${ok ? '+' + money((o.target - price) * qty) : '—'})</b>`;
      $('#runYes', d).disabled = !ok || cap < 100;
    };
    $('#run-cap', d).oninput = sum; sum();
    $('#runNo', d).onclick = () => finish(null);
    d.onclose = () => finish(null);
    $('#runF', d).onsubmit = (e) => { e.preventDefault(); const cap = Math.round(+$('#run-cap', d).value); finish(cap >= 100 ? cap : null); };
    d.showModal(); $('#runYes', d).focus();
  });
}

// ---------- trading signals ----------
VIEWS.signals = (el) => {
  const f = store.get('sigf', { side: 'all', status: 'all', trig: 'all', min: 0 });
  let al = alertPrefs(); const T = S.snap.triggers || [];
  el.innerHTML = `<div class="head"><div><h1 id="sgT"></h1><p id="sgSub">Signals fire when a strategy or pattern flips direction on an asset and holds for several checks. Each comes with an ATR-based stop and target and is tracked until it hits one, reverses, or expires after 10 sessions.</p></div></div>
  ${S.snap.signalsDelayed ? '<div class="banner"><b>Delayed 15 minutes</b> Your plan shows signals 15 minutes after they fire. Pro delivers them the moment they trigger, with alerts. <a class="btn sm dark" href="#plans">Upgrade</a></div>' : ''}
  <div class="kpis" id="sgK" style="grid-template-columns:repeat(4,minmax(0,1fr))"></div>
  <div class="banner" style="background:var(--panel);color:var(--ink)"><span>Let a bot trade these signals for you, with each signal's stop and target.</span><a class="btn sm" href="#bots" id="toSigBot">Create a signal bot</a></div>
  <div class="hero sghero">
    <section class="card"><div class="row between" style="margin-bottom:8px"><h2 style="margin:0">Live signal feed</h2><div class="row">
      <div class="tabs" id="sgSide">${[['all', 'All'], ['long', 'Buy'], ['short', 'Sell']].map(([k, l]) => `<button type="button" data-k="${k}" class="${f.side === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <select id="sg-status" aria-label="Status" style="width:auto">${[['all', 'Any status'], ['active', 'Active'], ['closed', 'Closed']].map(([k, l]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select id="sg-trig" aria-label="Trigger" style="width:auto"><option value="all">All triggers</option>${T.map((t) => `<option value="${t.id}" ${f.trig === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
      <select id="sg-min" aria-label="Minimum confidence" style="width:auto">${[0, 50, 60, 70, 80].map((x) => `<option value="${x}" ${+f.min === x ? 'selected' : ''}>${x ? `Confidence ${x}+` : 'Any confidence'}</option>`).join('')}</select></div></div>
      <div class="sig sighead"><span>Time</span><span>Asset</span><span>Signal</span><span class="r hide">Entry</span><span class="r hide">Stop</span><span class="r hide">Target</span><span class="hide">Confidence</span><span class="r">Status · return</span></div>
      <div id="sgL"></div></section>
    <div class="grid" style="align-content:start">
      <section class="card"><h2>Track record by trigger</h2><div id="sgBy"></div><p class="mute" style="font-size:13px;margin:10px 0 0">Win rate of closed signals; bar length shows it, the figure on the right is the average return per signal.</p></section>
      <section class="card"><h2>Alerts</h2><form id="alF" style="display:flex;flex-direction:column;gap:10px">
        <label class="chk"><input type="checkbox" id="al-toast" ${al.toast ? 'checked' : ''}>Pop-up alert in the app</label>
        <label class="chk"><input type="checkbox" id="al-notify" ${al.notify ? 'checked' : ''}>Desktop notification</label>
        <label>Only signals with confidence of at least<select id="al-min">${[0, 50, 60, 70, 80].map((x) => `<option value="${x}" ${al.min === x ? 'selected' : ''}>${x || 'any'}</option>`).join('')}</select></label>
        <span class="mute" style="font-size:14px">Watchlist (none ticked = every asset)</span>
        <div class="chips">${S.snap.assets.map((m) => `<label><input type="checkbox" name="watch" value="${esc(m.s)}" ${al.watch.includes(m.s) ? 'checked' : ''}>${esc(m.s)}</label>`).join('')}</div>
        <p class="mute" style="font-size:13px;margin:0">${S.api.mode === 'server' ? 'The server can also post every signal to Slack, Discord or any webhook (SIGNAL_WEBHOOK_URL).' : 'In the full server version, signals can also be posted to Slack, Discord or any webhook.'}</p></form></section>
      <section class="card" id="pyApi"></section>
    </div></div>`;
  const keep = () => store.set('sigf', f);
  const match = (x) => (f.side === 'all' || x.side === f.side) && (f.status === 'all' || (f.status === 'active' ? x.status === 'active' : x.status !== 'active')) && (f.trig === 'all' || x.trigger === f.trig) && x.confidence >= +f.min;
  const when = (t) => { const d = new Date(t), today = new Date(); return d.toDateString() === today.toDateString() ? hhmm(t) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
  const row = (x, isNew) => { const r = liveRet(x); return `<div class="sig ${isNew ? 'new' : ''}" data-id="${esc(x.id)}"><span class="mute">${when(x.t)}<small>${ago(x.t)}</small></span><a href="#asset-${esc(x.s)}" style="text-decoration:none"><b>${esc(x.s)}</b><small>${esc(x.n)}</small></a><span><span class="tag ${x.side}">${sideWord(x)}</span> ${esc(x.triggerName)}<small title="${esc(x.reasons.join(' · '))}">${esc(x.reasons.slice(1).join(' · ') || x.reasons[0])}</small></span><span class="r hide">${fp(x.entry)}</span><span class="r hide dn">${fp(x.stop)}</span><span class="r hide up">${fp(x.target)}</span><span class="hide">${ring(x.confidence, 40)}</span><span class="r"><span class="st ${x.status}">${ST_LABEL[x.status]}</span><small class="${ud(r)}" data-ret>${pct(r)}</small></span></div>`; };
  let shown = 40;
  const list = () => {
    const L = S.snap.signals.filter(match);
    $('#sgL').innerHTML = (L.slice(0, shown).map((x) => row(x)).join('') || '<p class="mute" style="padding:16px 0">No signals match these filters yet.</p>') + (L.length > shown ? `<button class="btn ghost" type="button" id="sgMore" style="margin-top:14px;width:100%">Show ${Math.min(40, L.length - shown)} more of ${L.length - shown}</button>` : '');
    const m = $('#sgMore'); if (m) m.onclick = () => { shown += 40; list(); };
  };
  const stats = () => {
    const all = S.snap.signals, done = all.filter((x) => x.status !== 'active'), act = all.length - done.length, win = done.length ? done.filter((x) => x.ret > 0).length / done.length : 0;
    const avgR = done.length ? done.reduce((a, x) => a + x.ret, 0) / done.length : 0, hour = all.filter((x) => x.t > Date.now() - 36e5).length, openR = avg(all.filter((x) => x.status === 'active').map(liveRet));
    $('#sgT').textContent = `${act} active signals, ${(win * 100).toFixed(0)}% of closed signals profitable`;
    $('#sgK').innerHTML = `<div class="kpi acc"><small>Active now</small><b>${act}</b><span class="sub">open return ${pct(openR)} on average</span></div><div class="kpi"><small>Win rate (closed)</small><b>${(win * 100).toFixed(0)}%</b><span class="sub mute">${done.length} closed signals</span></div><div class="kpi"><small>Average return per signal</small><b class="${ud(avgR)}">${pct(avgR)}</b><span class="sub mute">before fees</span></div><div class="kpi"><small>Fired in the last hour</small><b>${hour}</b><span class="sub mute">${S.snap.signalsDelayed ? '15-minute delay' : 'real time'}</span></div>`;
    const by = T.map((t) => { const d = done.filter((x) => x.trigger === t.id); return { ...t, n: d.length, w: d.length ? d.filter((x) => x.ret > 0).length / d.length : 0, r: avg(d.map((x) => x.ret)) }; }).sort((a, b) => b.w - a.w);
    $('#sgBy').innerHTML = `<div class="scores">${by.map((t) => `<div class="score" style="grid-template-columns:minmax(0,1fr) 70px 64px"><span>${esc(t.name)}${t.lang === 'python' ? ' <span class="tag acc">Python</span>' : ''} <span class="mute" style="font-size:13px">${t.n}</span><div class="bar" style="margin-top:4px"><i style="width:${t.w * 100}%;background:${t.w >= 0.5 ? 'var(--up)' : 'var(--dn)'}"></i></div></span><b class="num">${(t.w * 100).toFixed(0)}%</b><span class="num r ${ud(t.r)}">${pct(t.r, 1)}</span></div>`).join('')}</div>`;
  };
  list(); stats(); pyCard($('#pyApi'));
  $('#toSigBot').onclick = () => { S.forms.bot = { ...(S.forms.bot || {}), source: 'signals', name: 'Signal follower', minConfidence: Math.max(60, +f.min || 0), triggers: f.trig === 'all' ? [] : [f.trig], symbols: al.watch.length ? al.watch : S.snap.assets.map((m) => m.s) }; store.set('forms', S.forms); };
  $('#sgSide').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; f.side = b.dataset.k; $$('#sgSide button').forEach((x) => x.classList.toggle('on', x === b)); keep(); list(); };
  $('#sg-status').onchange = (e) => { f.status = e.target.value; keep(); list(); };
  $('#sg-trig').onchange = (e) => { f.trig = e.target.value; keep(); list(); };
  $('#sg-min').onchange = (e) => { f.min = +e.target.value; keep(); list(); };
  $('#alF').onchange = async (e) => {
    al = { toast: $('#al-toast').checked, notify: $('#al-notify').checked, min: +$('#al-min').value, watch: $$('#alF input[name=watch]:checked').map((x) => x.value) };
    if (e.target.id === 'al-notify' && al.notify) {
      try { if ((await Notification.requestPermission()) !== 'granted') throw 0; } catch { al.notify = false; $('#al-notify').checked = false; toast('Desktop notifications are blocked here; in-app alerts still work.'); }
    }
    store.set('alerts', al);
  };
  S.hooks.signal = (x) => { if (match(x)) { $('#sgL').insertAdjacentHTML('afterbegin', row(x, true)); $('#sgL > p')?.remove(); } stats(); };
  S.hooks.signalUpdate = (x) => { const r = $(`#sgL [data-id="${CSS.escape(x.id)}"]`); if (r) r.outerHTML = match(x) ? row(x) : ''; stats(); };
  let n = 0;
  S.hooks.tick = () => {
    for (const r of $$('#sgL .sig')) { const x = S.snap.signals.find((s) => s.id === r.dataset.id); if (!x || x.status !== 'active') continue; const v = liveRet(x), c = r.querySelector('[data-ret]'); c.textContent = pct(v); c.className = ud(v); }
    if (++n % 10 === 0) stats();
  };
};

// ---------- Python API card ----------
const PY_SNIPPET = (url) => `pip install ./clients/python

from quantdesk import Client
qd = Client(api_key="YOUR_KEY", base_url="${url}")

for s in qd.signals(active=True, min_confidence=70):
    print(s)

for s in qd.stream_signals(min_confidence=70):  # live
    print("NEW", s.symbol, s.side, s.entry, s.stop, s.target)`;
async function pyCard(box) {
  const url = location.origin + location.pathname.replace(/\/$/, ''), server = S.api.mode === 'server';
  const draw = async (fresh) => {
    let keys = []; if (server && S.user) { try { keys = await S.api.keys(); } catch {} }
    box.innerHTML = `<h2>Python API</h2><p class="mute" style="font-size:14px">Pull and stream these signals into your own Python code with the <b>quantdesk</b> client.</p>
      <pre id="pySnip" style="background:var(--bg);border-radius:10px;padding:12px;font-size:13px;margin:0 0 8px;overflow-x:auto;max-width:100%">${esc(PY_SNIPPET(url))}</pre>
      <button class="btn sm ghost" type="button" id="pyCopy">Copy code</button>
      ${fresh ? `<div class="banner" style="margin:12px 0 0;display:block"><b>Your new key</b>, shown only once:<pre style="margin:8px 0;white-space:pre-wrap;word-break:break-all">${esc(fresh)}</pre><button class="btn sm dark" type="button" id="keyCopy">Copy key</button></div>` : ''}
      <h3 style="margin-top:16px">Your API keys</h3>
      ${!server ? '<p class="mute" style="font-size:14px">Keys are issued by the QuantDesk server, which this browser preview is not connected to.</p>'
        : !S.user ? '<p class="mute" style="font-size:14px">Sign in to create a key.</p>'
        : `<div class="act">${keys.map((k) => `<div style="grid-template-columns:minmax(0,1fr) auto"><span>${esc(k.name)} <span class="mute">${esc(k.prefix)}… · ${k.lastUsed ? 'used ' + ago(k.lastUsed) : 'never used'}</span></span><button class="btn sm danger" type="button" data-key="${esc(k.id)}">Revoke</button></div>`).join('') || '<p class="mute" style="font-size:14px">No keys yet.</p>'}</div>
          <form id="keyF" class="row" style="margin-top:10px"><input id="key-name" placeholder="Key name, e.g. laptop" maxlength="40" style="flex:1"><button class="btn sm" type="submit">Create key</button></form>`}`;
    $('#pyCopy', box).onclick = async () => { try { await navigator.clipboard.writeText(PY_SNIPPET(url)); toast('Code copied'); } catch { toast('Copy blocked; select the code instead'); } };
    const kc = $('#keyCopy', box); if (kc) kc.onclick = async () => { try { await navigator.clipboard.writeText(fresh); toast('Key copied'); } catch { toast('Copy blocked; select the key instead'); } };
    const f = $('#keyF', box); if (f) f.onsubmit = async (e) => { e.preventDefault(); try { const k = await S.api.createKey($('#key-name', box).value || 'Python client'); draw(k.key); } catch (err) { onError(err); } };
    $$('[data-key]', box).forEach((b) => (b.onclick = async () => { if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Confirm'; return; } try { await S.api.deleteKey(b.dataset.key); draw(); } catch (err) { onError(err); } }));
  };
  draw();
}

// ---------- broker connections (bots page) ----------
async function brokerCard(box, bk, changed) {
  const head = '<h2>Broker accounts</h2>';
  if (S.api.mode !== 'server') {
    box.innerHTML = `${head}<div class="act" style="max-height:none"><div class="brow"><span><b>Demo account</b> <span class="tag">simulated money</span><br><small class="mute">Ready now. Pick Demo money as the account in New bot and it starts trading at once.</small></span><button class="btn sm" type="button" id="demoGo">Create demo bot</button></div><div class="brow"><span><b>Live broker account</b> <span class="tag acc">paper or real money</span><br><small class="mute">Key in your Alpaca, Tiger Brokers or Binance API key and bots place orders in that account.</small></span></div></div>
    <form class="form" style="margin-top:12px" autocomplete="off" onsubmit="return false"><label>Broker<select disabled><option>Alpaca</option><option>Tiger Brokers</option><option>Binance</option></select></label><label>Account<select disabled><option>Paper or testnet</option><option>Live (real money)</option></select></label><label>API key<input disabled placeholder="Your API key"></label><label>Secret key<input type="password" disabled placeholder="Your secret key"></label><button class="btn" type="button" disabled>Test and connect</button></form>
    <p class="mute" style="font-size:14px;margin:10px 0 0">Live accounts unlock when QuantDesk runs on its server: sign in there and this form takes your API key and secret key. The server tests your key, stores it encrypted and places the orders. This browser preview only runs demo bots.</p>`;
    $('#demoGo', box).onclick = () => { if (!$('#botF')) { location.hash = '#bots'; return; } const m = $('#bot-mode'); if (m) m.value = 'demo'; $('#botF')?.scrollIntoView({ behavior: 'smooth' }); $('#bot-name')?.focus({ preventScroll: true }); };
    return;
  }
  if (!S.user) { box.innerHTML = `${head}<div class="row between"><p class="mute" style="font-size:14px;margin:0;flex:1">Sign in, then key in your Alpaca, Tiger Brokers or Binance API key here. They are tested, encrypted on the server and never shown again.</p><button class="btn sm" type="button" id="brkIn">Sign in to connect</button></div>`; $('#brkIn', box).onclick = () => $('#acct')?.click(); return; }
  if (!bk) { box.innerHTML = `${head}<p class="mute" style="font-size:14px;margin:0">Broker connections could not be loaded.</p>`; return; }
  if (!bk.access) { box.innerHTML = `${head}<div class="banner" style="margin:0"><b>Pro plan</b> Connect an Alpaca paper account or Binance testnet and run bots on it. Elite adds real-money accounts. <a class="btn sm dark" href="#plans">Upgrade</a></div>`; return; }
  const P = Object.fromEntries(bk.providers.map((p) => [p.id, p]));
  const envOpts = (p) => p.envs.map((e) => { const why = !e.real ? '' : bk.access !== 'live' ? ' (Elite plan)' : !bk.realMoney ? ' (off on this server)' : ''; return `<option value="${e.id}" ${why ? 'disabled' : ''}>${esc(e.label)}${why}</option>`; }).join('');
  const fields = (p) => p.fields.map((f) => f.multiline
    ? `<label style="grid-column:1/-1">${esc(f.label)}<textarea name="${f.id}" rows="4" autocomplete="off" spellcheck="false" required minlength="${f.min ?? 8}" maxlength="${f.max ?? 256}" class="${f.secret ? 'masked' : ''}" placeholder="Paste the whole key"></textarea></label>`
    : `<label>${esc(f.label)}<input name="${f.id}" type="${f.secret ? 'password' : 'text'}" autocomplete="off" spellcheck="false" required minlength="${f.min ?? 8}" maxlength="${f.max ?? 256}"></label>`).join('');
  const status = (c) => !c.lastCheck ? '<span class="mute">not checked</span>' : c.lastCheck.ok ? `<span class="up">Connected</span> <span class="mute">· cash ${money(c.lastCheck.cash)} ${esc(c.lastCheck.currency || '')}${c.lastCheck.account ? ' · acct ' + esc(c.lastCheck.account) : ''} · checked ${ago(c.lastCheck.t)}</span>` : `<span class="dn">${esc(c.lastCheck.error)}</span>`;
  box.innerHTML = `${head}<p class="mute" style="font-size:14px">Your bots can trade in your own broker account. Keys are tested, then encrypted on the server and never shown again.</p>
    <div class="act">${bk.connections.map((c) => `<div class="brow"><span><b>${esc(c.label)}</b> <span class="tag ${c.real ? 'acc' : ''}">${esc(c.providerName)} · ${c.real ? 'real money' : esc(c.envLabel.toLowerCase())}</span> <span class="mute">key ${esc(c.keyHint)} · max $${c.maxOrderUsd.toLocaleString()} per order</span><br><small>${status(c)}</small></span><span class="row"><button class="btn sm ghost" type="button" data-bt="${esc(c.id)}">Check</button><button class="btn sm danger" type="button" data-bx="${esc(c.id)}">Remove</button></span></div>`).join('') || '<p class="mute" style="font-size:14px">No broker connected yet.</p>'}</div>
    <details style="margin-top:12px" ${bk.connections.length ? '' : 'open'}><summary style="cursor:pointer;font-weight:600">Connect a broker</summary>
    <form id="brkF" class="form" style="margin-top:12px" autocomplete="off">
      <label>Broker<select name="provider" id="brk-prov">${bk.providers.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
      <label>Account<select name="env" id="brk-env"></select></label>
      <label>Name<input name="label" id="brk-label" maxlength="40" placeholder="e.g. My paper account"></label>
      <span id="brkFields" style="display:contents"></span>
      <label>Max per order ($)<input type="number" name="maxOrderUsd" id="brk-max" value="${Math.min(1000, bk.maxOrderUsd)}" min="10" max="${bk.maxOrderUsd}" step="10"></label>
      <p class="mute" id="brkBlurb" style="grid-column:1/-1;margin:0;font-size:14px"></p>
      <p style="grid-column:1/-1;margin:0;font-size:14px"><b>Use a key that can trade but cannot withdraw.</b> Start with a paper or testnet account. You can remove the connection at any time, and you should also revoke the key at your broker.</p>
      <button class="btn" type="submit">Test and connect</button></form></details>`;
  const f = $('#brkF', box), prov = () => P[$('#brk-prov', box).value];
  const sync = () => { const p = prov(); $('#brk-env', box).innerHTML = envOpts(p); $('#brkFields', box).innerHTML = fields(p); $('#brkBlurb', box).textContent = `${p.blurb} Trades ${p.assets.join(' and ')}.`; };
  $('#brk-prov', box).onchange = sync; sync();
  f.onsubmit = async (e) => {
    e.preventDefault(); const v = formVals(f), p = prov(), btn = f.querySelector('[type=submit]');
    btn.disabled = true; btn.textContent = 'Testing…';
    try { const c = await S.api.connectBroker({ provider: v.provider, env: v.env, label: v.label, maxOrderUsd: v.maxOrderUsd, creds: Object.fromEntries(p.fields.map((x) => [x.id, v[x.id]])) }); f.reset(); toast(`${c.providerName} connected`); changed(); }
    catch (err) { onError(err); btn.disabled = false; btn.textContent = 'Test and connect'; }
  };
  $$('[data-bt]', box).forEach((b) => (b.onclick = async () => { b.disabled = true; b.textContent = 'Checking…'; try { const c = await S.api.testBroker(b.dataset.bt); toast(c.lastCheck?.ok ? 'Connection works' : 'Connection failed'); changed(); } catch (err) { onError(err); b.disabled = false; b.textContent = 'Check'; } }));
  $$('[data-bx]', box).forEach((b) => (b.onclick = async () => { if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Confirm remove'; return; } try { await S.api.deleteBroker(b.dataset.bx); toast('Broker removed'); changed(); } catch (err) { onError(err); } }));
}

// ---------- shared strategy form ----------
const symOpts = (sel) => S.snap.assets.map((m) => `<option value="${esc(m.s)}" ${m.s === sel ? 'selected' : ''}>${esc(m.s)} · ${esc(m.n)}</option>`).join('');
const stratOpts = (sel) => S.snap.strategies.map((s) => `<option value="${s.id}" ${s.id === sel ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
const paramInputs = (fid, st) => st.params.map((p) => `<label>${esc(p.label)}<input type="number" name="p_${p.k}" id="${fid}-p-${p.k}" value="${F(fid, 'p_' + p.k, p.def)}" min="${p.min}" max="${p.max}" step="${p.step}"></label>`).join('');
const paramsOf = (v, st) => Object.fromEntries(st.params.map((p) => [p.k, +v['p_' + p.k]]));
const stratBy = (id) => S.snap.strategies.find((s) => s.id === id) || S.snap.strategies[0];

// ---------- backtest ----------
VIEWS.backtest = (el) => {
  let st = stratBy(F('bt', 'strategy', 'sma_cross'));
  el.innerHTML = `<div class="head"><div><h1>Backtest</h1><p>Replay a strategy bar by bar with fees, slippage and optional ATR stops. Trades execute on the next day's open, so no look-ahead.</p></div></div>
  <section class="card" style="margin-bottom:16px"><form id="btF" class="form">
    <label>Asset<select name="symbol" id="bt-symbol">${symOpts(F('bt', 'symbol', 'NVDA'))}</select></label>
    <label>Strategy<select name="strategy" id="bt-strategy">${stratOpts(st.id)}</select></label>
    <span id="btP" style="display:contents">${paramInputs('bt', st)}</span>
    <label>Days<input type="number" name="days" id="bt-days" value="${F('bt', 'days', 400)}" min="60" max="600" step="10"></label>
    <label>Capital ($)<input type="number" name="capital" id="bt-capital" value="${F('bt', 'capital', 10000)}" min="100" step="100"></label>
    <label>Fee per side (%)<input type="number" name="fee" id="bt-fee" value="${F('bt', 'fee', 0.1)}" min="0" max="2" step="0.05"></label>
    <label>Stop (ATR, 0 = off)<input type="number" name="stopAtr" id="bt-stop" value="${F('bt', 'stopAtr', 0)}" min="0" max="10" step="0.5"></label>
    <label>Target (ATR, 0 = off)<input type="number" name="takeAtr" id="bt-take" value="${F('bt', 'takeAtr', 0)}" min="0" max="20" step="0.5"></label>
    <label class="chk"><input type="checkbox" name="allowShort" id="bt-short" ${F('bt', 'allowShort', false) ? 'checked' : ''}>Allow shorts</label>
    <button class="btn" type="submit">Run backtest</button></form><p class="mute" id="btDesc" style="margin:12px 0 0;font-size:14px">${esc(st.desc)}</p></section>
  <div id="btOut"></div>`;
  const form = $('#btF');
  form.oninput = () => remember('bt', form);
  $('#bt-strategy').onchange = (e) => { st = stratBy(e.target.value); $('#btP').innerHTML = paramInputs('bt', st); $('#btDesc').textContent = st.desc; remember('bt', form); };
  form.onsubmit = async (e) => {
    e.preventDefault(); remember('bt', form); const v = formVals(form), out = $('#btOut');
    out.innerHTML = '<div class="boot" style="min-height:200px"><div class="pulse-bar"></div></div>';
    try { const r = await S.api.backtest({ ...v, params: paramsOf(v, st) }); S.lastBt = { req: { ...v, params: paramsOf(v, st) }, r }; renderBt(out, r, v); } catch (err) { onError(err, out); }
  };
  form.requestSubmit();
};
function renderBt(out, r, v) {
  const m = r.metrics, M = [['Total return', pct(m.totalReturn), ud(m.totalReturn)], ['Buy and hold', pct(m.bhReturn), ud(m.bhReturn)], ['CAGR', pct(m.cagr), ud(m.cagr)], ['Sharpe', m.sharpe.toFixed(2)], ['Sortino', m.sortino.toFixed(2)], ['Max drawdown', pct(m.maxDD), 'dn'], ['Trades', m.trades], ['Win rate', (m.winRate * 100).toFixed(0) + '%'], ['Profit factor', m.profitFactor >= 99 ? '∞' : m.profitFactor.toFixed(2)], ['Expectancy', pct(m.expectancy)], ['Exposure', (m.exposure * 100).toFixed(0) + '%'], ['Final equity', money(m.final)]];
  const beat = m.totalReturn - m.bhReturn;
  out.innerHTML = `<h2>${esc(v.symbol)}: strategy ${pct(m.totalReturn)} vs buy and hold ${pct(m.bhReturn)} <span class="${ud(beat)}" style="font-weight:600">(${beat >= 0 ? 'beat' : 'lagged'} by ${pct(Math.abs(beat)).slice(1)})</span></h2>
    <div class="metrics" style="margin-bottom:16px">${M.map(([k, val, c], i) => `<div style="animation-delay:${i * 30}ms"><small>${k}</small><b class="${c || ''}">${val}</b></div>`).join('')}</div>
    <div class="grid g2" style="margin-bottom:16px"><section class="card"><h2>Equity curve</h2><div class="chartbox md"><canvas id="eqC"></canvas></div></section><section class="card"><h2>Drawdown</h2><div class="chartbox md"><canvas id="ddC"></canvas></div></section></div>
    <section class="card" style="margin-bottom:16px"><h2>Trades on the chart</h2><div class="chartbox"><canvas id="trC"></canvas></div></section>
    <section class="card"><div class="row between"><h2>Trade list <span class="mute">${r.trades.length} trades</span></h2><a class="btn sm ghost" href="#research" id="toMc">Stress test with Monte Carlo</a></div><div class="scroll"><table class="stack"><thead><tr><th>Side</th><th>Entry date</th><th class="r">Entry</th><th>Exit date</th><th class="r">Exit</th><th class="r">Return</th><th class="r">P&amp;L</th><th>Bars</th><th>Exit reason</th></tr></thead><tbody>${r.trades.slice().reverse().slice(0, 80).map((t) => `<tr><td><span class="tag ${t.side}">${t.side}</span></td><td>${new Date(t.entryT).toLocaleDateString()}</td><td class="r">${fp(t.entry)}</td><td>${new Date(t.exitT).toLocaleDateString()}</td><td class="r">${fp(t.exit)}</td><td class="r ${ud(t.ret)}">${pct(t.ret)}</td><td class="r ${ud(t.pnl)}">${money(t.pnl)}</td><td>${t.bars}</td><td>${t.reason}</td></tr>`).join('')}</tbody></table></div></section>`;
  const P = palette(), t = r.equity.map((e) => e.t);
  track(new LineChart($('#eqC'))).set({ series: [{ v: r.bh.map((e) => e.v), color: P.mute, w: 1.5, dash: true, label: 'Buy & hold' }, { v: r.equity.map((e) => e.v), color: P.c1, fill: true, label: 'Strategy' }], t, fmt: (x) => money(x), fillBase: +v.capital });
  track(new LineChart($('#ddC'))).set({ series: [{ v: r.dd.map((e) => e.v * 100), color: P.dn, fill: true, label: 'Drawdown' }], t, fmt: (x) => x.toFixed(1) + '%', max: 0, fillBase: 0 });
  const mk = []; for (const x of r.trades) { mk.push({ i: x.entryI - r.offset, type: x.side === 'long' ? 'buy' : 'sell' }); mk.push({ i: x.exitI - r.offset, type: x.side === 'long' ? 'sell' : 'buy' }); }
  track(new CandleChart($('#trC'))).set({ candles: r.candles, markers: mk, volume: false });
  $('#toMc').onclick = () => store.set('rtab', 'mc');
}

// ---------- research centre ----------
VIEWS.research = (el) => {
  let tab = store.get('rtab', 'opt');
  el.innerHTML = `<div class="head"><div><h1>Strategy research centre</h1><p>Find robust parameters, compare every strategy across every asset, and stress-test results before risking capital.</p></div><div class="tabs" id="rtabs">${[['opt', 'Optimizer'], ['matrix', 'Strategy matrix'], ['mc', 'Monte Carlo'], ['lib', 'Library']].map(([k, l]) => `<button type="button" data-k="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div></div><div id="rOut"></div>`;
  const show = () => { for (const c of S.charts) c.destroy(); S.charts = []; const o = $('#rOut'); o.innerHTML = ''; ({ opt: rOpt, matrix: rMatrix, mc: rMc, lib: rLib })[tab](o); };
  $('#rtabs').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; tab = b.dataset.k; store.set('rtab', tab); $$('#rtabs button').forEach((x) => x.classList.toggle('on', x === b)); show(); };
  show();
};
function rOpt(o) {
  let st = stratBy(F('opt', 'strategy', 'sma_cross'));
  const rangeIn = (s) => s.params.map((p) => { const lo = F('opt', `f_${p.k}`, p.min), hi = F('opt', `t_${p.k}`, p.max), stp = F('opt', `s_${p.k}`, p.step * 2); return `<fieldset style="border:1px solid var(--line);border-radius:10px;padding:8px 10px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin:0"><legend class="mute" style="font-size:13px">${esc(p.label)}</legend><input aria-label="${esc(p.label)} from" type="number" name="f_${p.k}" id="op-f-${p.k}" value="${lo}" step="${p.step}"><input aria-label="${esc(p.label)} to" type="number" name="t_${p.k}" id="op-t-${p.k}" value="${hi}" step="${p.step}"><input aria-label="${esc(p.label)} step" type="number" name="s_${p.k}" id="op-s-${p.k}" value="${stp}" step="${p.step}" min="${p.step}"></fieldset>`; }).join('');
  o.innerHTML = `<section class="card" style="margin-bottom:16px"><form id="opF" class="form" style="grid-template-columns:repeat(auto-fill,minmax(220px,1fr))">
    <label>Asset<select name="symbol" id="op-symbol">${symOpts(F('opt', 'symbol', 'BTC'))}</select></label><label>Strategy<select name="strategy" id="op-strategy">${stratOpts(st.id)}</select></label>
    <label>Optimise for<select name="metric" id="op-metric">${[['sharpe', 'Sharpe ratio'], ['totalReturn', 'Total return'], ['profitFactor', 'Profit factor'], ['cagr', 'CAGR']].map(([k, l]) => `<option value="${k}" ${F('opt', 'metric', 'sharpe') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>In-sample share<select name="split" id="op-split">${[0.6, 0.7, 0.8].map((x) => `<option value="${x}" ${+F('opt', 'split', 0.7) === x ? 'selected' : ''}>${x * 100}% train / ${100 - x * 100}% test</option>`).join('')}</select></label>
    <span id="opR" style="display:contents">${rangeIn(st)}</span><button class="btn" type="submit">Run optimisation</button></form><p class="mute" style="font-size:14px;margin:10px 0 0">Each parameter row is from / to / step. Every combination is fitted on the training window, then checked on unseen test data to expose overfitting.</p></section><div id="opOut"></div>`;
  const form = $('#opF'); form.oninput = () => remember('opt', form);
  $('#op-strategy').onchange = (e) => { st = stratBy(e.target.value); $('#opR').innerHTML = rangeIn(st); remember('opt', form); };
  form.onsubmit = async (e) => {
    e.preventDefault(); remember('opt', form); const v = formVals(form), out = $('#opOut');
    const ranges = Object.fromEntries(st.params.map((p) => [p.k, { from: v['f_' + p.k], to: v['t_' + p.k], step: v['s_' + p.k] }]));
    out.innerHTML = '<div class="boot" style="min-height:200px"><div class="pulse-bar"></div><p>Testing combinations…</p></div>';
    try {
      const r = await S.api.optimize({ symbol: v.symbol, strategy: st.id, ranges, metric: v.metric, split: +v.split });
      const mf = (x) => (v.metric === 'sharpe' || v.metric === 'profitFactor' ? x.toFixed(2) : pct(x)), best = r.rows[0];
      const [k1, k2] = st.params.map((p) => p.k);
      let heat = '';
      if (k2) {
        const xs = [...new Set(r.rows.map((x) => x.params[k1]))].sort((a, b) => a - b), ys = [...new Set(r.rows.map((x) => x.params[k2]))].sort((a, b) => a - b), cell = {};
        for (const x of r.rows) { const key = x.params[k1] + '|' + x.params[k2]; cell[key] = Math.max(cell[key] ?? -Infinity, x.test[v.metric]); }
        const vals = Object.values(cell), mx = Math.max(...vals.map(Math.abs)) || 1;
        heat = `<section class="card"><h2>Out-of-sample ${esc(v.metric)} by ${esc(k1)} × ${esc(k2)}</h2><p class="mute" style="font-size:14px">Broad bright areas suggest robust settings; a lone bright cell is usually luck.</p><div class="scroll"><table class="mat"><thead><tr><th>${esc(k2)} \\ ${esc(k1)}</th>${xs.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>${ys.map((y) => `<tr><td>${y}</td>${xs.map((x) => { const c = cell[x + '|' + y]; return c == null ? '<td></td>' : `<td style="background:${tileBg((c / mx) * 0.035)}">${mf(c)}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div></section>`;
      }
      out.innerHTML = `<div class="kpis" style="grid-template-columns:repeat(4,minmax(0,1fr))"><div class="kpi acc"><small>Best in-sample</small><b>${Object.entries(best.params).map(([k, x]) => x).join(' / ')}</b><span class="sub">${Object.keys(best.params).join(' / ')}</span></div><div class="kpi"><small>In-sample ${esc(v.metric)}</small><b>${mf(best.train[v.metric])}</b></div><div class="kpi"><small>Out-of-sample ${esc(v.metric)}</small><b class="${ud(best.test[v.metric])}">${mf(best.test[v.metric])}</b></div><div class="kpi"><small>Robustness</small><b>${(r.robustness * 100).toFixed(0)}%</b><span class="sub mute">of top 10% stay profitable out of sample</span></div></div>
        <div class="grid ${k2 ? 'g2' : ''}"><section class="card"><h2>Top results <span class="mute">${r.combos} combinations tested</span></h2><div class="scroll"><table><thead><tr><th>Parameters</th><th class="r">Train ${esc(v.metric)}</th><th class="r">Train return</th><th class="r">Test ${esc(v.metric)}</th><th class="r">Test return</th><th class="r">Trades</th></tr></thead><tbody>${r.rows.slice(0, 15).map((x) => `<tr><td>${Object.entries(x.params).map(([k, val]) => `${esc(k)} ${val}`).join(', ')}</td><td class="r">${mf(x.train[v.metric])}</td><td class="r ${ud(x.train.totalReturn)}">${pct(x.train.totalReturn)}</td><td class="r ${ud(x.test[v.metric])}"><b>${mf(x.test[v.metric])}</b></td><td class="r ${ud(x.test.totalReturn)}">${pct(x.test.totalReturn)}</td><td class="r">${x.train.trades + x.test.trades}</td></tr>`).join('')}</tbody></table></div></section>${heat}</div>`;
    } catch (err) { onError(err, out); }
  };
}
function rMatrix(o) {
  o.innerHTML = `<section class="card"><div class="row between"><h2>Every strategy on every asset <span class="mute">default parameters, full history, total return</span></h2><button class="btn" id="mxRun" type="button">Run matrix</button></div><div id="mxOut"><p class="mute">Runs ${S.snap.strategies.length * S.snap.assets.length} backtests and colours each cell by return.</p></div></section>`;
  const run = async () => {
    const out = $('#mxOut'); out.innerHTML = '<div class="boot" style="min-height:200px"><div class="pulse-bar"></div></div>';
    try {
      const r = await S.api.compare({});
      const avgs = r.strategies.map((s, j) => avg(r.rows.map((row) => row.cells[j].totalReturn)));
      const bestJ = avgs.indexOf(Math.max(...avgs));
      out.innerHTML = `<div class="scroll"><table class="mat"><thead><tr><th>Asset</th>${r.strategies.map((s) => `<th>${esc(s.name)}</th>`).join('')}<th>Buy &amp; hold</th></tr></thead><tbody>${r.rows.map((row) => { const best = Math.max(...row.cells.map((c) => c.totalReturn)); return `<tr><td><b>${esc(row.s)}</b></td>${row.cells.map((c) => `<td style="background:${tileBg(c.totalReturn / 12)};${c.totalReturn === best ? 'outline:3px solid var(--acc);outline-offset:-3px' : ''}" title="Sharpe ${c.sharpe.toFixed(2)}, max DD ${pct(c.maxDD)}">${pct(c.totalReturn, 0)}</td>`).join('')}<td style="background:${tileBg(row.cells[0].bh / 12)}">${pct(row.cells[0].bh, 0)}</td></tr>`; }).join('')}</tbody></table></div>
      <h3 style="margin-top:20px">Average return by strategy</h3><div class="scores">${r.strategies.map((s, j) => { const mx = Math.max(...avgs.map(Math.abs)) || 1; return `<div class="score" style="grid-template-columns:220px minmax(0,1fr) 70px"><span>${esc(s.name)}${j === bestJ ? ' <span class="tag acc">best</span>' : ''}</span><div class="bar"><i style="width:${(Math.abs(avgs[j]) / mx) * 100}%;background:${avgs[j] >= 0 ? 'var(--up)' : 'var(--dn)'}"></i></div><b class="num ${ud(avgs[j])}">${pct(avgs[j], 0)}</b></div>`; }).join('')}</div><p class="mute" style="font-size:14px;margin-top:12px">Yellow outline marks the best strategy for each asset. Hover a cell for Sharpe and drawdown.</p>`;
    } catch (err) { onError(err, out); }
  };
  $('#mxRun').onclick = run; run();
}
function rMc(o) {
  const last = S.lastBt?.req;
  let st = stratBy(last?.strategy || F('mc', 'strategy', 'rsi_reversion'));
  o.innerHTML = `<section class="card" style="margin-bottom:16px"><form id="mcF" class="form"><label>Asset<select name="symbol" id="mc-symbol">${symOpts(last?.symbol || F('mc', 'symbol', 'NVDA'))}</select></label><label>Strategy<select name="strategy" id="mc-strategy">${stratOpts(st.id)}</select></label><label>Simulations<select name="runs" id="mc-runs">${[500, 1000, 2000].map((x) => `<option ${x === 1000 ? 'selected' : ''}>${x}</option>`).join('')}</select></label><label>Capital ($)<input type="number" id="mc-cap" name="capital" value="${last?.capital || 10000}"></label><button class="btn" type="submit">Run Monte Carlo</button></form><p class="mute" style="font-size:14px;margin:10px 0 0">Reshuffles the backtest's trades thousands of times to show the range of outcomes luck alone could produce${last ? ` — using your last backtest settings (${esc(last.symbol)})` : ''}.</p></section><div id="mcOut"></div>`;
  const form = $('#mcF'); form.oninput = () => remember('mc', form);
  form.onsubmit = async (e) => {
    e.preventDefault(); const v = formVals(form), out = $('#mcOut'); st = stratBy(v.strategy);
    const params = last && last.strategy === st.id ? last.params : Object.fromEntries(st.params.map((p) => [p.k, p.def]));
    out.innerHTML = '<div class="boot" style="min-height:200px"><div class="pulse-bar"></div></div>';
    try {
      const { mc, metrics } = await S.api.monteCarlo({ ...(last || {}), symbol: v.symbol, strategy: st.id, params, runs: +v.runs, capital: +v.capital, days: last?.days || 500 });
      if (!mc) { out.innerHTML = '<p class="mute">The strategy made no trades on this asset; nothing to simulate.</p>'; return; }
      const cap = mc.capital;
      out.innerHTML = `<h2>${(mc.probLoss * 100).toFixed(0)}% chance of ending below starting capital after ${metrics.trades} trades</h2><div class="mc-stats" style="margin-bottom:16px">${[['Worst 5%', mc.p5], ['25th percentile', mc.p25], ['Median', mc.p50], ['75th percentile', mc.p75], ['Best 5%', mc.p95]].map(([k, x]) => `<div class="kpi"><small>${k}</small><b class="${ud(x - cap)}" style="font-size:22px">${money(x)}</b><span class="sub mute">${pct(x / cap - 1, 0)}</span></div>`).join('')}<div class="kpi"><small>Median max drawdown</small><b class="dn" style="font-size:22px">${pct(mc.dd50, 0)}</b><span class="sub mute">worst 5%: ${pct(mc.dd5, 0)}</span></div></div>
        <div class="grid g2"><section class="card"><h2>40 simulated equity paths</h2><div class="chartbox md"><canvas id="mcP"></canvas></div></section><section class="card"><h2>Distribution of final equity</h2><div class="chartbox md"><canvas id="mcH"></canvas></div></section></div>`;
      const P = palette();
      track(new LineChart($('#mcP'))).set({ series: mc.paths.map((p, i) => ({ v: p, color: p.at(-1) >= cap ? P.up : P.dn, w: 1.2, alpha: 0.45, label: i === 0 ? 'Path' : '' })), fmt: money, top: 34 });
      track(new LineChart($('#mcH'))).set({ series: [{ v: mc.bins, bars: true, colorFn: (x, i, P) => (mc.lo + ((i + 0.5) / 30) * (mc.hi - mc.lo) >= cap ? P.up : P.dn), label: 'Runs' }], t: mc.bins.map((_, i) => mc.lo + ((i + 0.5) / 30) * (mc.hi - mc.lo)), tFmt: (x) => money(x), fmt: (x) => x.toFixed(0), min: 0, top: 34 });
    } catch (err) { onError(err, out); }
  };
  form.requestSubmit();
}
function rLib(o) {
  o.innerHTML = `<div class="opps">${S.snap.strategies.map((s, i) => `<article class="oc" style="animation-delay:${i * 50}ms"><header><div><b>${esc(s.name)}</b><span class="mute">${esc(s.family)}</span></div></header><p>${esc(s.desc)}</p><table><tbody>${s.params.map((p) => `<tr><td class="mute">${esc(p.label)}</td><td class="r">${p.def}</td><td class="r mute">${p.min}–${p.max}</td></tr>`).join('')}</tbody></table><div class="row"><a class="btn sm" href="#backtest" data-st="${s.id}">Backtest</a><a class="btn sm ghost" href="#bots" data-bot="${s.id}">Run as bot</a></div></article>`).join('')}</div>`;
  $$('[data-st]', o).forEach((a) => (a.onclick = () => { S.forms.bt = { ...(S.forms.bt || {}), strategy: a.dataset.st }; store.set('forms', S.forms); }));
  $$('[data-bot]', o).forEach((a) => (a.onclick = () => { S.forms.bot = { ...(S.forms.bot || {}), strategy: a.dataset.bot }; store.set('forms', S.forms); }));
}

// ---------- bots ----------
// "Code(Python)" in the bot form: templates, a code box where Tab indents, and a test on history.
function codeBox(form) {
  const ta = $('#bot-code'), msg = $('#codeMsg'), out = $('#codeOut'), btn = $('#codeTest');
  let escaped = false;
  ta.onkeydown = (e) => {
    if (e.key === 'Escape') { escaped = true; return; } // Esc then Tab leaves the box
    if (e.key !== 'Tab' || escaped || e.shiftKey) { escaped = false; return; }
    e.preventDefault(); const a = ta.selectionStart, b = ta.selectionEnd;
    ta.setRangeText('    ', a, b, 'end'); form.oninput();
  };
  $('#codeTpl').onchange = (e) => {
    const t = CODE_TEMPLATES[+e.target.value]; e.target.value = ''; if (!t) return;
    if (ta.value.trim() && !CODE_TEMPLATES.some((x) => x.code === ta.value) && !confirm('Replace your code with this template?')) return;
    ta.value = t.code; if (!$('#bot-name').value || /^Alpha bot$|copy$/.test($('#bot-name').value) || CODE_TEMPLATES.some((x) => codeName(x.code) === $('#bot-name').value)) $('#bot-name').value = codeName(t.code);
    form.oninput();
  };
  const off = S.api.mode !== 'server' ? 'Your code runs in a sandbox on the QuantDesk server. Start the server to test and run it.'
    : S.api.info?.userCode === false ? 'Custom code is not available on this server (Python missing or turned off).' : '';
  if (off) { msg.textContent = off; btn.disabled = true; }
  btn.onclick = async () => {
    if (!S.user) { msg.textContent = 'Sign in to test your code.'; return accountDialog(); }
    btn.disabled = true; msg.textContent = 'Running your code bar by bar…'; out.innerHTML = '';
    try { renderCodeTest(out, await S.api.testCode({ code: ta.value, symbol: $('#codeSym').value, riskPct: +$('#bot-risk').value })); msg.textContent = ''; }
    catch (err) { msg.textContent = ''; onError(err, out); }
    finally { btn.disabled = false; }
  };
}
function renderCodeTest(out, r) {
  const prints = r.prints?.length ? `<h3 style="margin:14px 0 6px">Printed</h3><pre class="code view">${esc(r.prints.slice(0, 60).join('\n'))}</pre>` : '';
  if (r.error) { out.innerHTML = `<div class="codeerr">${esc(r.error)}</div>${prints}`; return; }
  const m = r.metrics, beat = m.ret - m.buyHold;
  const M = [['Return', pct(m.ret), ud(m.ret)], ['Buy and hold', pct(m.buyHold), ud(m.buyHold)], ['Max drawdown', pct(-m.maxDD), 'dn'], ['Trades', m.trades], ['Win rate', (m.winRate * 100).toFixed(0) + '%'], ['Sharpe', m.sharpe.toFixed(2)]];
  out.innerHTML = `<h3 style="margin:14px 0 8px">${esc(r.symbol)}, last ${m.bars} bars: ${pct(m.ret)} vs buy and hold ${pct(m.buyHold)} <span class="${ud(beat)}">(${beat >= 0 ? 'beat' : 'lagged'} by ${pct(Math.abs(beat)).slice(1)})</span></h3>
    ${r.errors?.length ? `<div class="codeerr">${r.errors.map(esc).join('<br>')}</div>` : ''}
    <div class="metrics" style="margin-bottom:12px">${M.map(([k, val, c]) => `<div><small>${k}</small><b class="${c || ''}">${val}</b></div>`).join('')}</div>
    <div class="chartbox" style="height:160px"><canvas id="codeC"></canvas></div>
    ${r.trades.length ? `<div class="scroll" style="margin-top:12px"><table class="stack"><thead><tr><th>Entry date</th><th class="r">Entry</th><th>Exit date</th><th class="r">Exit</th><th class="r">Return</th><th class="r">P&amp;L</th><th>Exit reason</th></tr></thead><tbody>${r.trades.slice().reverse().slice(0, 30).map((t) => `<tr><td>${new Date(t.in).toLocaleDateString()}</td><td class="r">${fp(t.entry)}</td><td>${new Date(t.out).toLocaleDateString()}</td><td class="r">${fp(t.exit)}</td><td class="r ${ud(t.ret)}">${pct(t.ret)}</td><td class="r ${ud(t.pnl)}">${money(t.pnl)}</td><td>${esc(t.reason)}</td></tr>`).join('')}</tbody></table></div>` : `<p class="mute">No trades: your code never returned "buy"${r.decisions ? '' : ' (it returned None every time)'}.</p>`}${prints}`;
  const P = palette();
  track(new LineChart($('#codeC'))).set({ series: [{ v: r.curve.map((x) => x[1]), color: m.ret >= 0 ? P.up : P.dn, fill: true, label: 'Equity' }], t: r.curve.map((x) => x[0]), tFmt: (x) => new Date(x).toLocaleDateString(), fmt: money, fillBase: 10000 });
}
VIEWS.bots = async (el) => {
  let bk = null; if (S.api.mode === 'server' && S.user) { try { bk = await S.api.brokers(); } catch {} }
  const conns = bk?.connections || [], modeSel = F('bot', 'mode', 'demo');
  let st = stratBy(F('bot', 'strategy', 'multi_factor')), bots = [], sel = null;
  const chosen = F('bot', 'symbols', ['NVDA', 'BTC', 'ETH']);
  el.innerHTML = `<div class="head"><div><h1>Bots &amp; brokers</h1><p>Bots run on the server around the clock, evaluating their strategy on every update with ATR-based position sizing, trailing stops and take-profit targets. Run them on demo money or in your own broker account, and use the same signals from your own code with an API key.</p></div><button class="btn" type="button" id="toCode">&lt;/&gt; Paste your own code</button></div>
  ${S.api.mode === 'preview' ? '<div class="banner"><b>Preview mode</b> Bots run in this browser tab with demo money. Start the QuantDesk server for always-on bots, accounts and live broker trading.</div>' : !S.user ? '<div class="banner"><b>Sign in</b> to create and run your own bots. <button class="btn sm dark" type="button" id="bSign">Sign in</button></div>' : ''}
  <section class="card row between" style="margin-bottom:16px;gap:12px"><span><b>Trade in your own broker account</b><br><span class="mute" style="font-size:14px">${conns.length ? `${conns.length} broker account${conns.length > 1 ? 's' : ''} connected. Pick one as the bot's account below.` : 'Connect Alpaca, Tiger Brokers or Binance with your API key, then pick it as the bot\'s account.'}</span></span><button class="btn sm" type="button" id="toBrk">${conns.length ? 'Manage brokers' : 'Connect a broker'}</button></section>
  <section class="card" style="margin-bottom:16px" id="newBot"><h2>New bot</h2>
    <div class="srctabs" role="tablist" aria-label="What the bot trades on">${[['strategy', 'Strategy rules'], ['signals', 'Trading signals'], ['code', 'Code(Python)']].map(([v, t]) => `<button type="button" role="tab" data-tab="${v}">${v === 'code' ? '&lt;/&gt; ' : ''}${t}</button>`).join('')}</div>
    <form id="botF" class="form">
    <label>Name<input name="name" id="bot-name" value="${esc(F('bot', 'name', 'Alpha bot'))}" maxlength="40"></label>
    <label>Account<select name="mode" id="bot-mode"><option value="demo">Demo money (simulated)</option>${conns.map((c) => `<option value="${esc(c.id)}" ${modeSel === c.id ? 'selected' : ''}>${esc(c.label)} · ${esc(c.providerName)} ${c.real ? 'REAL MONEY' : esc(c.envLabel.toLowerCase())}</option>`).join('')}</select></label>
    <label>Trades<select name="source" id="bot-source"><option value="strategy">Strategy rules</option><option value="signals" ${F('bot', 'source', 'strategy') === 'signals' ? 'selected' : ''}>Trading signals</option><option value="code" ${F('bot', 'source', 'strategy') === 'code' ? 'selected' : ''}>Code(Python)</option></select></label>
    <label data-src="strategy">Strategy<select name="strategy" id="bot-strategy">${stratOpts(st.id)}</select></label>
    <span id="botP" data-src="strategy" style="display:contents">${paramInputs('bot', st)}</span>
    <label data-src="signals">Minimum confidence<select name="minConfidence" id="bot-minconf">${[50, 60, 65, 70, 75, 80].map((x) => `<option value="${x}" ${+F('bot', 'minConfidence', 65) === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
    <div data-src="signals" style="grid-column:1/-1"><span class="mute" style="font-size:14px">Signal triggers to follow (none ticked = all)</span><div class="chips">${(S.snap.triggers || []).map((t) => `<label><input type="checkbox" name="triggers" data-multi="1" value="${t.id}" ${F('bot', 'triggers', []).includes(t.id) ? 'checked' : ''}>${esc(t.name)}</label>`).join('')}</div></div>
    <div data-src="code" class="codebox" style="grid-column:1/-1">
      <div class="row between" style="gap:8px"><span class="mute" style="font-size:14px">Paste your Python. Define <code>decide(candles, position, info)</code> and return <code>"buy"</code>, <code>"sell"</code> or <code>None</code>.</span>
        <select id="codeTpl" aria-label="Start from a template"><option value="">Start from a template</option>${CODE_TEMPLATES.map((t, i) => `<option value="${i}">${esc(t.name)}</option>`).join('')}</select></div>
      <textarea name="code" id="bot-code" class="code" spellcheck="false" autocapitalize="off" autocomplete="off" rows="16" aria-label="Your Python code">${esc(F('bot', 'code', CODE_TEMPLATES[0].code))}</textarea>
      <div class="row" style="gap:8px;margin-top:8px"><select id="codeSym" aria-label="Symbol to test on">${S.snap.assets.map((m) => `<option value="${esc(m.s)}" ${m.s === chosen[0] ? 'selected' : ''}>${esc(m.s)}</option>`).join('')}</select><button class="btn sm" type="button" id="codeTest">Test on history</button><span class="mute" id="codeMsg" style="font-size:14px"></span></div>
      <details class="codehelp"><summary>What your code receives and can use</summary><pre>${esc(CODE_HELP)}</pre></details>
      <div id="codeOut"></div>
    </div>
    <label>Capital ($)<input type="number" name="capital" id="bot-capital" value="${F('bot', 'capital', 10000)}" min="100" step="100"></label>
    <label>Risk per trade (%)<input type="number" name="riskPct" id="bot-risk" value="${F('bot', 'riskPct', 1)}" min="0.1" max="5" step="0.1"></label>
    <label>Max positions<input type="number" name="maxPositions" id="bot-maxpos" value="${F('bot', 'maxPositions', 3)}" min="1" max="10"></label>
    <label data-src="strategy code">Stop (ATR)<input type="number" name="stopAtr" id="bot-stop" value="${F('bot', 'stopAtr', 2)}" min="0.5" max="10" step="0.5"></label>
    <label data-src="strategy code">Take profit (ATR)<input type="number" name="takeAtr" id="bot-take" value="${F('bot', 'takeAtr', 4)}" min="0.5" max="20" step="0.5"></label>
    <div style="grid-column:1/-1"><span class="mute" style="font-size:14px">Symbols</span><div class="chips">${S.snap.assets.map((m) => `<label><input type="checkbox" name="symbols" data-multi="1" value="${esc(m.s)}" ${chosen.includes(m.s) ? 'checked' : ''}>${esc(m.s)}</label>`).join('')}</div></div>
    <label class="chk" id="liveBox" style="grid-column:1/-1;display:none"><input type="checkbox" name="confirmLive" id="bot-confirm">I understand this bot will place real orders with my broker account.</label>
    <p class="mute" id="srcNote" style="grid-column:1/-1;margin:0;font-size:14px"></p>
    <button class="btn" type="submit">Create and start bot</button></form>
    <p class="mute" style="font-size:14px;margin:10px 0 0" id="acctNote"></p></section>
  <div class="bots" id="bl"></div><div id="bd" style="margin-top:16px"></div>
  <h2 id="brokers" style="margin:28px 0 12px">Brokers &amp; API</h2>
  <div class="grid g3" style="margin-bottom:16px">${[['1', 'Create an API key at your broker', 'Alpaca, Tiger Brokers or Binance. Give it trading permission only, never withdrawals. Start with a paper or testnet account.'], ['2', 'Add it below', 'QuantDesk tests the key with your broker, then stores it encrypted. It is never shown again.'], ['3', 'Pick it for a bot', 'In New bot above, choose the account. Each bot spends only its own capital and sells only what it bought.']].map(([n, h, t]) => `<section class="card"><span class="tag acc">Step ${n}</span><h3 style="margin:10px 0 6px">${h}</h3><p class="mute" style="font-size:14px;margin:0">${t}</p></section>`).join('')}</div>
  <section class="card" id="brk" style="margin-bottom:16px"></section>
  <section class="card" id="pyApi"></section>`;
  brokerCard($('#brk'), bk, () => route());
  pyCard($('#pyApi'));
  $('#toBrk').onclick = () => $('#brokers').scrollIntoView({ behavior: 'smooth' });
  const sb = $('#bSign'); if (sb) sb.onclick = () => accountDialog();
  const form = $('#botF');
  const srcVis = () => { const v = $('#bot-source').value; for (const t of $$('[data-tab]')) t.setAttribute('aria-selected', t.dataset.tab === v); for (const x of $$('[data-src]', form)) x.style.display = x.dataset.src.split(' ').includes(v) ? (x.id === 'botP' ? 'contents' : '') : 'none'; $('#srcNote').textContent = v === 'code' ? 'Your code runs in a sandbox on the server every few seconds for each ticked symbol. The bot sizes each buy by your risk per trade (or the size you return) and sells at the stop or target you return, or else at its ATR stop and take profit. Long only.' : v === 'signals' ? 'Buys new buy signals on the ticked symbols that meet the minimum confidence, using each signal\'s own stop and target. Sells when the stop or target is hit, the signal closes, or a qualifying sell signal fires. Long only.' : ''; };
  const acctVis = () => {
    const c = conns.find((x) => x.id === $('#bot-mode').value);
    $('#liveBox').style.display = c?.real ? 'flex' : 'none';
    $('#acctNote').textContent = !c ? 'Demo bots trade simulated money with the same logic as broker bots.' : `Orders go to your ${c.providerName} ${c.envLabel.toLowerCase()}. The bot spends at most its capital, each order is capped at $${c.maxOrderUsd.toLocaleString()}, and it only sells what it bought itself. ${c.providerName} trades ${c.assets.join(' and ')} here.`;
  };
  form.oninput = () => { remember('bot', form); srcVis(); acctVis(); };
  acctVis();
  $('#bot-strategy').onchange = (e) => { st = stratBy(e.target.value); $('#botP').innerHTML = paramInputs('bot', st); remember('bot', form); };
  srcVis();
  codeBox(form);
  const pick = (v) => { $('#bot-source').value = v; remember('bot', form); srcVis(); };
  for (const t of $$('[data-tab]')) t.onclick = () => pick(t.dataset.tab);
  $('#toCode').onclick = () => { pick('code'); $('#newBot').scrollIntoView({ behavior: 'smooth' }); setTimeout(() => $('#bot-code').focus({ preventScroll: true }), 400); };
  form.onsubmit = async (e) => {
    e.preventDefault(); remember('bot', form); const v = formVals(form);
    if (!v.symbols?.length) return toast('Pick at least one symbol');
    if (v.source !== 'code') delete v.code; else if (!v.code.trim()) return toast('Paste your Python code first');
    const acct = v.mode === 'demo' ? { mode: 'demo' } : { mode: 'live', connectionId: v.mode };
    try { const b = await S.api.createBot({ ...v, ...acct, minConfidence: +v.minConfidence, strategy: st.id, params: paramsOf(v, st), confirmLive: !!v.confirmLive }); toast(`${b.name} is running`); await load(); } catch (err) { onError(err); }
  };
  const charts = {};
  const card = (b, i) => `<article class="bc" data-id="${esc(b.id)}" style="animation-delay:${i * 50}ms"><div class="row between"><div><b style="font-size:18px">${esc(b.name)}</b><br><span class="mute" style="font-size:14px">${esc(b.strategyName)} · ${b.symbols.map(esc).join(', ')}</span></div><div style="text-align:right"><span class="tag ${b.cfg.real ? 'acc' : ''}" title="${b.mode === 'live' ? 'Trades in your broker account' : 'Simulated money'}">${b.mode === 'live' ? esc(b.cfg.brokerLabel || 'Broker') : 'Demo'}</span><br><span class="run ${b.status === 'running' ? 'on' : ''}"><i></i>${b.status === 'running' ? 'Running' : 'Stopped'}</span></div></div>
    <div class="row between"><span class="big" data-eq>${money(b.equity)}</span><span class="num ${ud(b.pnl)}" data-pnl>${money(b.pnl)} (${pct(b.pnlPct)})</span></div>
    <div class="chartbox" style="height:90px"><canvas data-c></canvas></div>
    <div class="row between mute" style="font-size:14px"><span data-pos>${b.positions.length} open · ${b.trades} closed · win ${(b.winRate * 100).toFixed(0)}%</span><span data-cash>cash ${money(b.cash)}</span></div>
    <div class="mute" style="font-size:13px;min-height:20px" data-log>${b.lastLog ? esc(hhmm(b.lastLog.t) + ' ' + b.lastLog.msg) : ''}</div>
    <div class="row"><button class="btn sm ${b.status === 'running' ? 'ghost' : ''}" type="button" data-act="${b.status === 'running' ? 'stop' : 'start'}">${b.status === 'running' ? 'Stop' : 'Start'}</button><button class="btn sm ghost" type="button" data-act="detail">Details</button><button class="btn sm danger" type="button" data-act="delete">Delete</button></div></article>`;
  const curve = (id, b) => { const c = $(`.bc[data-id="${CSS.escape(id)}"] canvas`); if (!c) return; const P = palette(); (charts[id] ||= track(new LineChart(c))).set({ series: [{ v: b.curve.map((x) => x.v), color: b.pnl >= 0 ? P.up : P.dn, fill: true, w: 1.6 }], right: 8, top: 4, fmt: () => '', fillBase: b.equity - b.pnl }); };
  const load = async () => {
    try { bots = await S.api.bots(); } catch (err) { bots = []; }
    for (const k in charts) { charts[k].destroy(); delete charts[k]; }
    $('#bl').innerHTML = bots.map(card).join('') || '<div class="locked">No bots yet. Create one above; it starts trading immediately.</div>';
    for (const b of bots) curve(b.id, b);
    if (sel) detail(sel);
  };
  const detail = async (id) => {
    sel = id; let d; try { d = await S.api.bot(id); } catch { sel = null; $('#bd').innerHTML = ''; return; }
    const P = palette();
    $('#bd').innerHTML = `<section class="card"><div class="row between"><h2>${esc(d.name)} <span class="mute">details</span></h2><button class="btn sm ghost" type="button" id="bdX">Close</button></div>
      <div class="chartbox md"><canvas id="bdC"></canvas></div>
      <div class="grid g2" style="margin-top:16px"><div><h3>Open positions</h3><div class="scroll"><table><thead><tr><th>Symbol</th><th class="r">Qty</th><th class="r">Avg</th><th class="r">Last</th><th class="r">P&amp;L</th><th class="r">Stop</th><th class="r">Target</th></tr></thead><tbody>${d.positions.map((p) => `<tr><td><b>${esc(p.s)}</b></td><td class="r">${+p.qty.toFixed(4)}</td><td class="r">${fp(p.avg)}</td><td class="r">${fp(p.price)}</td><td class="r ${ud(p.upl)}">${money(p.upl)}</td><td class="r">${fp(p.stop)}</td><td class="r">${fp(p.take)}</td></tr>`).join('') || '<tr><td colspan="7" class="mute">Flat</td></tr>'}</tbody></table></div>
      <h3 style="margin-top:16px">Closed trades</h3><div class="scroll"><table><thead><tr><th>Time</th><th>Symbol</th><th class="r">Entry</th><th class="r">Exit</th><th class="r">Return</th><th>Reason</th></tr></thead><tbody>${d.tradeList.slice(0, 30).map((t) => `<tr><td>${hhmm(t.t)}</td><td>${esc(t.s)}</td><td class="r">${fp(t.entry)}</td><td class="r">${fp(t.exit)}</td><td class="r ${ud(t.ret)}">${pct(t.ret)}</td><td>${esc(t.reason)}</td></tr>`).join('') || '<tr><td colspan="6" class="mute">None yet</td></tr>'}</tbody></table></div></div>

      <div><h3>Event log</h3><div class="act" style="max-height:520px">${d.log.map((e) => `<div><time>${hhmm(e.t)}</time><span class="${e.kind === 'error' ? 'dn' : e.kind === 'buy' ? 'up' : ''}">${esc(e.msg)}</span></div>`).join('')}</div></div></div>
      ${d.code ? `<div class="row between" style="margin-top:16px"><h3 style="margin:0">Code</h3><button class="btn sm ghost" type="button" id="bdCode">Copy to New bot</button></div><pre class="code view">${esc(d.code)}</pre>` : ''}</section>`;
    track(new LineChart($('#bdC'))).set({ series: [{ v: d.curve.map((x) => x.v), color: d.pnl >= 0 ? P.up : P.dn, fill: true, label: 'Equity' }], t: d.curve.map((x) => x.t), tFmt: hhmm, fmt: money, fillBase: d.equity - d.pnl });
    $('#bdX').onclick = () => { sel = null; $('#bd').innerHTML = ''; };
    const cp = $('#bdCode'); if (cp) cp.onclick = () => { $('#bot-source').value = 'code'; $('#bot-code').value = d.code; $('#bot-name').value = `${d.name} copy`.slice(0, 40); remember('bot', form); srcVis(); $('#botF').scrollIntoView({ behavior: 'smooth' }); };
  };
  $('#bl').onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return; const id = b.closest('.bc').dataset.id, act = b.dataset.act;
    try {
      if (act === 'detail') { await detail(id); $('#bd').scrollIntoView({ behavior: 'smooth' }); return; }
      if (act === 'delete') { if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Confirm delete'; return; } await S.api.deleteBot(id); if (sel === id) { sel = null; $('#bd').innerHTML = ''; } }
      else await S.api.botAction(id, act);
      await load();
    } catch (err) { onError(err); }
  };
  await load();
  S.hooks.bot = (b) => {
    const c = $(`.bc[data-id="${CSS.escape(b.id)}"]`); if (!c) return;
    c.querySelector('[data-eq]').textContent = money(b.equity);
    const p = c.querySelector('[data-pnl]'); p.textContent = `${money(b.pnl)} (${pct(b.pnlPct)})`; p.className = 'num ' + ud(b.pnl);
    c.querySelector('[data-pos]').textContent = `${b.positions.length} open · ${b.trades} closed · win ${(b.winRate * 100).toFixed(0)}%`;
    c.querySelector('[data-cash]').textContent = `cash ${money(b.cash)}`;
    if (b.lastLog) c.querySelector('[data-log]').textContent = hhmm(b.lastLog.t) + ' ' + b.lastLog.msg;
    curve(b.id, b);
  };
  let n = 0; S.hooks.tick = () => { if (sel && ++n % 6 === 0) detail(sel); };
};

// ---------- brokers & API (now part of Bots & brokers; old #connect links land on that section) ----------
VIEWS.connect = async (el) => { await VIEWS.bots(el); $('#brokers')?.scrollIntoView(); };

VIEWS.plans = async (el) => {
  const plans = await S.api.plans(), cur = S.user?.plan, preview = S.api.mode === 'preview', bill = S.user?.billing?.provider === 'stripe' ? S.user.billing : null;
  const live = bill && ['active', 'trialing', 'past_due'].includes(bill.status), date = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  const label = (p) => cur === p.id ? (live && bill.cancelAtPeriodEnd && p.price ? `Resume ${esc(p.name)}` : 'Your plan') : !p.price ? (live ? (bill.cancelAtPeriodEnd ? 'Starts when your plan ends' : 'Downgrade to Starter') : 'Start free') : live ? `Switch to ${esc(p.name)}` : `Choose ${esc(p.name)}`;
  const off = (p) => (cur === p.id && !(live && bill.cancelAtPeriodEnd && p.price)) || (!p.price && live && bill.cancelAtPeriodEnd);
  const status = !bill ? '' : bill.status === 'past_due' ? `<span class="dn"><b>Payment failed.</b> Update your card to keep ${esc(S.user.planName)}; Stripe will retry the charge.</span>`
    : !live ? 'Your subscription has ended.' : bill.cancelAtPeriodEnd ? `${esc(S.user.planName)} is cancelled and stays active until <b>${date(bill.periodEnd)}</b>, then you move to Starter.`
    : `${esc(S.user.planName)} renews on <b>${date(bill.periodEnd)}</b>.`;
  const feat = (f) => [[f.signalsRealtime ? 'Real-time trading signals and alerts' : 'Trading signals (15-minute delay)', true], [`${f.opportunities >= 99 ? 'All' : f.opportunities} daily opportunities`, true], ['Live dashboard, analysis and news', true], [`Backtests up to ${f.backtestDays} days`, true], ['Options analytics and strategy ideas', f.options], ['Strategy research centre', f.research], ['Your own Python bot code, sandboxed', !!f.customCode], [f.api ? 'Python API for signals' : 'Python API access', !!f.api], [`${f.demoBots} demo trading bot${f.demoBots > 1 ? 's' : ''}${f.signalsRealtime ? ', including signal bots' : ''}`, f.demoBots > 0], [f.brokers === 'live' ? `${f.liveBots} bots in your own broker account, real money or paper` : f.brokers ? `${f.liveBots} bots on a broker paper or testnet account` : 'Trading in your own broker account', !!f.brokers]];
  el.innerHTML = `<div class="head"><div><h1>Plans</h1><p>Subscriptions unlock deeper research and automation. Cancel any time.</p></div></div>
    ${preview ? '<div class="banner"><b>Preview mode</b> Every feature is unlocked in this browser preview. Choosing a plan here switches your preview account with no payment; real billing runs on the QuantDesk server through Stripe.</div>' : ''}
    ${bill ? `<section class="card row between" style="margin-bottom:16px;gap:12px" id="subBox"><span><b>Your subscription</b><br><span class="mute" style="font-size:15px">${status}</span></span><button class="btn sm ${bill.status === 'past_due' ? '' : 'ghost'}" type="button" id="manageBill">${bill.status === 'past_due' ? 'Update card' : 'Manage billing'}</button></section>` : ''}
    <div class="plans">${plans.map((p, i) => `<article class="pc ${i === 1 ? 'feat' : ''}"><div class="row between"><h2 style="margin:0">${esc(p.name)}</h2>${cur === p.id ? '<span class="tag acc">Current plan</span>' : i === 1 ? '<span class="tag acc">Most popular</span>' : ''}</div><div><span class="price">$${p.price}</span><span class="mute"> / month</span></div><p class="mute">${esc(p.blurb)}</p><ul>${feat(p.features).map(([t, ok]) => `<li class="${ok ? '' : 'x'}">${esc(t)}</li>`).join('')}</ul><button class="btn ${i === 1 ? '' : 'ghost'}" type="button" data-plan="${p.id}" ${off(p) ? 'disabled' : ''}>${label(p)}</button></article>`).join('')}</div>
    <section class="card" style="margin-top:16px"><h2>What runs automatically</h2><div class="grid g4">${[['Market feed', 'Prices stream every 1.5 seconds and the dashboard updates live.'], ['Scoring and signals', 'Every asset is re-scored every few updates, and new trading signals fire the moment they are confirmed.'], ['Opportunity scan', 'A full scan runs at each session open and on a daily schedule.'], ['Bots', 'Running bots evaluate signals, size positions and manage stops continuously.']].map(([h, t]) => `<div><h3>${h}</h3><p class="mute" style="font-size:15px">${t}</p></div>`).join('')}</div></section>`;
  $$('[data-plan]', el).forEach((b) => (b.onclick = async () => {
    if (!S.user) return accountDialog();
    const p = plans.find((x) => x.id === b.dataset.plan);
    if (live && !p.price && !confirm(`Cancel ${S.user.planName}? You keep it until ${date(bill.periodEnd)}, then move to Starter. You will not be charged again.`)) return;
    if (live && p.price && cur !== p.id && !confirm(`Switch to ${p.name} ($${p.price}/month)? ${p.price > (plans.find((x) => x.id === cur)?.price || 0) ? 'The difference for the rest of this period is charged now.' : 'The unused part of this period is credited to your next invoice.'}`)) return;
    b.disabled = true;
    try {
      const r = await S.api.subscribe(p.id);
      if (r.checkoutUrl || r.portalUrl) { location.href = r.checkoutUrl || r.portalUrl; return; }
      S.user = r.user; renderAccount();
      toast(r.demo ? `${S.user.planName} activated (demo billing)` : r.changed === 'cancel' ? `Cancelled. ${S.user.planName} stays active until ${date(S.user.billing.periodEnd)}.` : r.changed === 'resume' ? `${S.user.planName} will keep renewing.` : `You are now on ${S.user.planName}.`);
      route();
    } catch (e) { b.disabled = false; onError(e); }
  }));
  const mb = $('#manageBill', el);
  if (mb) mb.onclick = async () => { mb.disabled = true; try { location.href = (await S.api.billingPortal()).url; } catch (e) { mb.disabled = false; onError(e); } };
};

// keep form state across live reloads of the page
window.claude?.hot?.snapshot?.(() => ({ forms: S.forms }));
const start = (d) => { if (d?.forms) S.forms = { ...S.forms, ...d.forms }; boot().catch((e) => { $('#view').innerHTML = `<p class="dn">Failed to start: ${esc(e.message)}</p>`; console.error(e); }); };
window.claude?.hot?.ready ? window.claude.hot.ready(start) : start(window.claude?.hot?.data ?? {});
