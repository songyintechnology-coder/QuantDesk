// Per-user broker connections: subscribers add their own broker API keys and their bots trade in their own account.
// Keys are encrypted at rest (AES-256-GCM) and never sent back to the browser. Broker hosts are fixed per provider,
// so a user can never make the server call an arbitrary URL.
import crypto from 'node:crypto';

const env = (k, d) => process.env[k] || d;
export const PROVIDERS = {
  alpaca: {
    id: 'alpaca', name: 'Alpaca', assets: ['stock', 'crypto'],
    blurb: 'US stocks and crypto. Create keys in the Alpaca dashboard under API Keys; paper and live accounts have separate keys.',
    fields: [{ id: 'keyId', label: 'API key ID' }, { id: 'secret', label: 'Secret key', secret: true }],
    envs: { paper: { label: 'Paper account', real: false, url: () => env('ALPACA_PAPER_URL', 'https://paper-api.alpaca.markets') }, live: { label: 'Live account (real money)', real: true, url: () => env('ALPACA_LIVE_URL', 'https://api.alpaca.markets') } },
  },
  tiger: {
    id: 'tiger', name: 'Tiger Brokers', assets: ['stock'], hint: 'account',
    blurb: 'US stocks through Tiger Open API. In Tiger\'s developer portal, get your Tiger ID and RSA private key, and use your paper or live account number. QuantDesk checks the account type with Tiger before saving.',
    fields: [{ id: 'tigerId', label: 'Tiger ID', min: 4, max: 32 }, { id: 'account', label: 'Account number', min: 4, max: 40 }, { id: 'privateKey', label: 'RSA private key', secret: true, multiline: true, min: 200, max: 5000 }],
    envs: { paper: { label: 'Paper account', real: false, url: () => env('TIGER_URL', 'https://openapi.tigerfintech.com/gateway') }, live: { label: 'Live account (real money)', real: true, url: () => env('TIGER_URL', 'https://openapi.tigerfintech.com/gateway') } },
  },
  binance: {
    id: 'binance', name: 'Binance', assets: ['crypto'],
    blurb: 'Spot crypto against USDT. Enable "Spot & Margin Trading" on the key, never withdrawals, and restrict it to this server\'s IP address.',
    fields: [{ id: 'apiKey', label: 'API key' }, { id: 'secret', label: 'Secret key', secret: true }],
    envs: { testnet: { label: 'Spot testnet', real: false, url: () => env('BINANCE_TESTNET_URL', 'https://testnet.binance.vision') }, live: { label: 'Binance.com (real money)', real: true, url: () => env('BINANCE_URL', 'https://api.binance.com') }, us: { label: 'Binance.US (real money)', real: true, url: () => env('BINANCE_US_URL', 'https://api.binance.us') } },
  },
};
export const providerList = () => Object.values(PROVIDERS).map(({ id, name, assets, blurb, fields, envs }) => ({ id, name, assets, blurb, fields, envs: Object.entries(envs).map(([k, v]) => ({ id: k, label: v.label, real: v.real })) }));

// ---------- encryption at rest ----------
export class Vault {
  constructor(secret) { this.key = crypto.createHash('sha256').update('quantdesk-broker-v1:' + secret).digest(); }
  seal(obj) {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
  }
  open(box) {
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(box.iv, 'base64')); d.setAuthTag(Buffer.from(box.tag, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8'));
  }
}

const DUST = 2; // a leftover worth less than this (USD) is not worth a sell order and is no longer tracked
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(url, opts, who) {
  let r;
  try { r = await fetch(url, { ...opts, signal: AbortSignal.timeout(10000) }); } catch (e) { throw new Error(`${who} unreachable: ${e.cause?.code || e.message}`); }
  const text = await r.text(); let j; try { j = text ? JSON.parse(text) : {}; } catch { j = { message: text.slice(0, 160) }; }
  const hint = j.code === -1022 ? ' Check the secret key.' : j.code === -2015 || r.status === 401 || r.status === 403 ? ' Check the key, its trading permission and any IP restriction.' : '';
  if (!r.ok) throw Object.assign(new Error(`${who} ${r.status}: ${j.message || j.msg || 'request failed'}${hint}`), { status: r.status });
  return j;
}

// ---------- provider APIs: account() and order() in a common shape ----------
class AlpacaApi {
  constructor(creds, envId) { this.base = PROVIDERS.alpaca.envs[envId].url(); this.h = { 'APCA-API-KEY-ID': creds.keyId, 'APCA-API-SECRET-KEY': creds.secret, 'content-type': 'application/json' }; }
  req(method, p, body) { return call(this.base + p, { method, headers: this.h, body: body ? JSON.stringify(body) : undefined }, 'Alpaca'); }
  async account() {
    const [a, pos] = await Promise.all([this.req('GET', '/v2/account'), this.req('GET', '/v2/positions')]);
    if (a.trading_blocked || a.account_blocked) throw new Error('Alpaca account is blocked from trading');
    return { id: String(a.account_number || a.id || ''), currency: a.currency || 'USD', cash: +a.cash, buyingPower: +(a.non_marginable_buying_power || a.cash), equity: +a.equity, positions: Object.fromEntries(pos.map((p) => [p.asset_class === 'crypto' ? p.symbol.replace(/\/?USD$/, '') : p.symbol, { qty: +p.qty }])) };
  }
  async order({ symbol, type, side, qty }) {
    const sym = type === 'crypto' ? `${symbol}/USD` : symbol;
    const o = await this.req('POST', '/v2/orders', { symbol: sym, qty: String(qty), side, type: 'market', time_in_force: type === 'crypto' ? 'gtc' : 'day' });
    let cur = o;
    for (let i = 0; i < 10 && cur.status !== 'filled'; i++) { await sleep(600); cur = await this.req('GET', `/v2/orders/${o.id}`); if (['canceled', 'expired', 'rejected'].includes(cur.status)) break; }
    const filled = +cur.filled_qty || 0;
    if (cur.status !== 'filled') {
      await this.req('DELETE', `/v2/orders/${o.id}`).catch(() => {});
      if (!filled) throw new Error(`Alpaca order ${cur.status === 'rejected' ? 'rejected' : 'not filled (market may be closed), cancelled'}`);
    }
    return { id: o.id, qty: filled, price: +cur.filled_avg_price, fee: 0, status: cur.status };
  }
}

class BinanceApi {
  constructor(creds, envId) { this.base = PROVIDERS.binance.envs[envId].url(); this.key = creds.apiKey; this.secret = creds.secret; this.quote = 'USDT'; this.info = {}; }
  async req(method, p, params = {}, signed = true) {
    const q = new URLSearchParams(params);
    if (signed) { q.set('recvWindow', '5000'); q.set('timestamp', String(Date.now())); q.set('signature', crypto.createHmac('sha256', this.secret).update(q.toString()).digest('hex')); }
    return call(`${this.base}${p}?${q}`, { method, headers: { 'X-MBX-APIKEY': this.key } }, 'Binance');
  }
  async account() {
    const a = await this.req('GET', '/api/v3/account');
    if (a.canTrade === false) throw new Error('This Binance key cannot trade: enable spot trading on it');
    const bal = Object.fromEntries((a.balances || []).map((b) => [b.asset, +b.free + +b.locked]));
    const free = +(a.balances || []).find((b) => b.asset === this.quote)?.free || 0;
    return { id: String(a.uid || ''), currency: this.quote, cash: free, buyingPower: free, equity: null, positions: Object.fromEntries(Object.entries(bal).filter(([k, v]) => k !== this.quote && v > 0).map(([k, v]) => [k, { qty: v }])) };
  }
  async rules(pair) {
    if (this.info[pair]) return this.info[pair];
    const j = await this.req('GET', '/api/v3/exchangeInfo', { symbol: pair }, false), f = Object.fromEntries((j.symbols?.[0]?.filters || []).map((x) => [x.filterType, x]));
    if (!j.symbols?.length) throw new Error(`Binance does not list ${pair}`);
    return (this.info[pair] = { step: +(f.LOT_SIZE?.stepSize || 1e-8), minQty: +(f.LOT_SIZE?.minQty || 0), minNotional: +(f.NOTIONAL?.minNotional || f.MIN_NOTIONAL?.minNotional || 0) });
  }
  async order({ symbol, side, qty, price }) {
    const pair = symbol + this.quote, r = await this.rules(pair);
    const dec = Math.max(0, Math.round(-Math.log10(r.step))), q = Math.floor(qty / r.step + 1e-9) * r.step;
    if (q < r.minQty || q * price < r.minNotional) throw Object.assign(new Error(`Order below Binance minimum for ${pair}`), { dust: side === 'sell' });
    const o = await this.req('POST', '/api/v3/order', { symbol: pair, side: side.toUpperCase(), type: 'MARKET', quantity: q.toFixed(dec), newOrderRespType: 'FULL' });
    const exec = +o.executedQty || 0; if (!exec) throw new Error(`Binance order ${o.status || 'not filled'}`);
    const px = +o.cummulativeQuoteQty / exec; let fee = 0, inBase = 0;
    for (const f of o.fills || []) { if (f.commissionAsset === this.quote) fee += +f.commission; else if (f.commissionAsset === symbol) { inBase += +f.commission; fee += +f.commission * px; } }
    return { id: String(o.orderId), qty: side === 'buy' ? exec - inBase : exec, price: px, fee, status: o.status?.toLowerCase() };
  }
}
// Tiger Open API: one gateway URL; every request is signed with the user's RSA private key (SHA1withRSA over the
// sorted parameters), as in Tiger's official SDKs. Paper and live accounts share the gateway, so the account type is
// checked with Tiger: a "paper" connection must really be a paper account.
export function tigerKey(text) {
  const b64 = String(text).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Buffer.from(b64, 'base64');
  for (const type of ['pkcs1', 'pkcs8']) { try { return crypto.createPrivateKey({ key: der, format: 'der', type }); } catch {} }
  throw new Error('The private key is not a valid RSA key (paste the key from the Tiger developer portal)');
}
const two = (n) => String(n).padStart(2, '0');
const tigerTime = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
export const tigerSignContent = (params) => Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
const pick = (o, ...ks) => { for (const k of ks) if (o?.[k] != null && o[k] !== '') return +o[k]; return NaN; };
class TigerApi {
  constructor(creds, envId) { this.base = PROVIDERS.tiger.envs[envId].url(); this.env = envId; this.id = creds.tigerId; this.acct = creds.account; this.key = tigerKey(creds.privateKey); }
  async req(method, biz = {}) {
    const params = { tiger_id: this.id, method, charset: 'UTF-8', sign_type: 'RSA', timestamp: tigerTime(), version: '2.0', biz_content: JSON.stringify({ account: this.acct, ...biz }) };
    params.sign = crypto.createSign('RSA-SHA1').update(tigerSignContent(params), 'utf8').sign(this.key, 'base64');
    const j = await call(this.base, { method: 'POST', headers: { 'content-type': 'application/json;charset=UTF-8' }, body: JSON.stringify(params) }, 'Tiger');
    if (j.code !== 0 && j.code !== '0') throw new Error(`Tiger ${j.code}: ${j.message || 'request failed'}`);
    let d = j.data; if (typeof d === 'string') { try { d = JSON.parse(d); } catch {} }
    return d ?? {};
  }
  items(d) { return Array.isArray(d) ? d : d.items || []; }
  async checkType() {
    if (this.typeOk) return;
    const list = this.items(await this.req('accounts')), a = list.find((x) => String(x.account) === this.acct);
    if (!a) throw new Error(`Account ${this.acct} is not linked to this Tiger ID`);
    const paper = String(a.accountType || a.account_type || '').toUpperCase() === 'PAPER';
    if (this.env === 'paper' && !paper) throw new Error('This is not a Tiger paper account. Choose "Live account" (Elite plan) or use your paper account number.');
    if (this.env === 'live' && paper) throw new Error('This is a Tiger paper account. Choose "Paper account".');
    this.typeOk = true;
  }
  async account() {
    await this.checkType();
    let a = this.items(await this.req('assets', { segment: true, market_value: true }))[0], seg = null;
    if (!a) { const pr = await this.req('prime_assets', { base_currency: 'USD' }); a = pr; seg = (pr.segments || []).find((x) => x.category === 'S') || pr.segments?.[0]; }
    const src = seg || a || {};
    const cash = pick(src, 'cashAvailableForTrade', 'cashBalance', 'cash', 'availableFunds'), bp = pick(src, 'buyingPower', 'availableFunds', 'cashAvailableForTrade');
    if (Number.isNaN(cash)) throw new Error('Tiger returned no cash balance for this account');
    const pos = this.items(await this.req('positions', { sec_type: 'STK', market: 'US' }));
    return { id: this.acct, currency: src.currency || 'USD', cash, buyingPower: Number.isNaN(bp) ? cash : bp, equity: pick(src, 'netLiquidation') || null, positions: Object.fromEntries(pos.map((p) => [p.symbol, { qty: pick(p, 'position', 'quantity', 'positionQty') || 0 }])) };
  }
  async order({ symbol, side, qty }) {
    const o = await this.req('place_order', { order_type: 'MKT', action: side.toUpperCase(), total_quantity: Math.floor(qty), symbol, sec_type: 'STK', market: 'US', currency: 'USD', time_in_force: 'DAY' });
    const id = o.id ?? o.order_id ?? o.orderId; if (id == null) throw new Error('Tiger did not return an order id');
    let cur = {};
    for (let i = 0; i < 10; i++) {
      await sleep(600); const r = await this.req('orders', { id }); cur = this.items(r)[0] || r;
      const st = String(cur.status || '').toUpperCase();
      if (st === 'FILLED' || ['CANCELLED', 'CANCELED', 'REJECTED', 'EXPIRED', 'INACTIVE'].includes(st)) break;
    }
    const st = String(cur.status || '').toUpperCase(), filled = pick(cur, 'filledQuantity', 'filled_quantity', 'filled') || 0;
    if (st !== 'FILLED') {
      await this.req('cancel_order', { id }).catch(() => {});
      if (!filled) throw new Error(`Tiger order ${st === 'REJECTED' ? 'rejected' + (cur.reason ? ': ' + cur.reason : '') : 'not filled (market may be closed), cancelled'}`);
    }
    return { id: String(id), qty: filled, price: pick(cur, 'avgFillPrice', 'avg_fill_price', 'avgPrice'), fee: pick(cur, 'commission') || 0, status: st.toLowerCase() };
  }
}
const API = { alpaca: AlpacaApi, binance: BinanceApi, tiger: TigerApi };
export const makeApi = (provider, envId, creds) => new API[provider](creds, envId);

// ---------- broker adapter used by bots ----------
// Each bot trades a sub-account inside the user's broker account: it can spend at most its capital, and it only ever
// sells what it bought itself, so holdings the user already owns are never touched.
export class ConnectedBroker {
  constructor(api, { provider, env: envId, capital, maxOrderUsd, typeOf, state }) {
    this.api = api; this.kind = provider; this.env = envId; this.maxOrderUsd = maxOrderUsd; this.typeOf = typeOf;
    Object.assign(this, { cash: capital, start: capital, positions: {} }, state || {});
    this.acct = null; this.notes = [];
  }
  async sync() {
    this.acct = await this.api.account();
    for (const [s, p] of Object.entries(this.positions)) {
      const have = this.acct.positions[s]?.qty || 0;
      if (have + 1e-9 < p.qty) { this.notes.push(`${s}: account holds ${+have.toFixed(6)}, less than the bot's ${+p.qty.toFixed(6)} (sold outside the bot?); adjusted`); if (have <= 1e-9) delete this.positions[s]; else p.qty = have; }
    }
  }
  async submit({ symbol, side, qty, price }) {
    if (!this.acct) await this.sync();
    if (side === 'buy') {
      const room = Math.min(this.maxOrderUsd, this.cash, this.acct.buyingPower) * 0.995;
      if (qty * price > room) qty = this.typeOf(symbol) === 'stock' ? Math.floor(room / price) : Math.floor((room / price) * 1e6) / 1e6;
      if (!(qty > 0) || qty * price < 1) throw new Error(`Order too small after limits (max per order ${this.maxOrderUsd}, bot cash ${this.cash.toFixed(2)}, account buying power ${this.acct.buyingPower.toFixed(2)})`);
    } else {
      qty = Math.min(qty, this.positions[symbol]?.qty || 0);
      if (!(qty > 0)) throw new Error('No position held by this bot');
      if (qty * price < DUST) { delete this.positions[symbol]; this.notes.push(`${symbol}: ${+qty.toFixed(8)} left over is too small to sell; the bot no longer tracks it`); throw new Error(`${symbol} remainder too small to sell`); }
    }
    let f;
    try { f = await this.api.order({ symbol, type: this.typeOf(symbol), side, qty, price }); }
    catch (e) { if (e.dust) { delete this.positions[symbol]; this.notes.push(`${symbol}: ${+qty.toFixed(8)} left is below the broker's minimum order; the bot no longer tracks it`); } throw e; }
    if (side === 'buy') {
      const p = this.positions[symbol] || { qty: 0, avg: 0 };
      p.avg = (p.avg * p.qty + f.price * f.qty) / (p.qty + f.qty); p.qty += f.qty; this.positions[symbol] = p;
      this.cash -= f.price * f.qty + f.fee; this.acct.buyingPower -= f.price * f.qty + f.fee;
    } else {
      const p = this.positions[symbol]; p.qty -= f.qty;
      if (p.qty * f.price < DUST) { if (p.qty > 1e-9) this.notes.push(`${symbol}: ${+p.qty.toFixed(8)} left in the account after rounding to the broker's lot size`); delete this.positions[symbol]; }
      this.cash += f.price * f.qty - f.fee;
    }
    return { id: f.id, symbol, side, qty: f.qty, price: f.price, fee: f.fee, status: f.status, t: Date.now() };
  }
  equity(prices) { return this.cash + Object.entries(this.positions).reduce((s, [k, p]) => s + p.qty * (prices[k] ?? p.avg), 0); }
  state() { return { cash: this.cash, start: this.start, positions: this.positions }; }
}

// ---------- connection records ----------
const mask = (v) => (v.length > 8 ? `${v.slice(0, 4)}…${v.slice(-4)}` : '••••');
export function publicConnection(c) {
  const p = PROVIDERS[c.provider], e = p?.envs[c.env];
  return { id: c.id, provider: c.provider, providerName: p?.name || c.provider, env: c.env, envLabel: e?.label || c.env, real: !!e?.real, label: c.label, keyHint: c.keyHint, maxOrderUsd: c.maxOrderUsd, createdAt: c.createdAt, lastCheck: c.lastCheck || null, assets: p?.assets || [] };
}
export function validateNew(body, { realAllowed, planAllowsReal, serverMax }) {
  const p = Object.hasOwn(PROVIDERS, body.provider) && PROVIDERS[body.provider]; if (!p) throw new Error('Unknown broker');
  const e = Object.hasOwn(p.envs, body.env) && p.envs[body.env]; if (!e) throw new Error('Unknown account type');
  if (e.real && !planAllowsReal) throw Object.assign(new Error('Real-money broker accounts need the Elite plan'), { status: 402, upgrade: true });
  if (e.real && !realAllowed) throw Object.assign(new Error('Real-money trading is turned off on this server (LIVE_TRADING). Connect a paper or testnet account.'), { status: 403 });
  const creds = {};
  for (const f of p.fields) {
    const v = String(body.creds?.[f.id] || '').trim();
    if (v.length < (f.min ?? 8) || v.length > (f.max ?? 256) || (!f.multiline && /\s/.test(v))) throw new Error(`Enter a valid ${f.label}`);
    creds[f.id] = v;
  }
  if (p.id === 'tiger') tigerKey(creds.privateKey); // fail early on a bad key
  const maxOrderUsd = Math.max(10, Math.min(serverMax, +body.maxOrderUsd || Math.min(1000, serverMax)));
  return { provider: p.id, env: body.env, creds, label: String(body.label || `${p.name} ${e.real ? 'live' : 'paper'}`).trim().slice(0, 40), keyHint: mask(creds[p.hint || p.fields[0].id]), maxOrderUsd };
}

// Stand-in for a bot whose broker connection is gone or unreadable: it keeps the bot's history but cannot trade.
export class DetachedBroker {
  constructor(state, why) { this.kind = 'detached'; this.why = why; Object.assign(this, { cash: 0, start: 0, positions: {} }, state || {}); }
  async sync() { throw new Error(this.why); }
  async submit() { throw new Error(this.why); }
  equity(prices) { return this.cash + Object.entries(this.positions).reduce((s, [k, p]) => s + p.qty * (prices[k] ?? p.avg), 0); }
  state() { return { cash: this.cash, start: this.start, positions: this.positions }; }
}
