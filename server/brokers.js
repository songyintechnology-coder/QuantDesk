// Broker connections: providers, credential checks against the broker's own API, and encrypted storage of keys.
import crypto from 'node:crypto';

export const PROVIDERS = [
  {
    id: 'alpaca', name: 'Alpaca', assets: ['US stocks', 'crypto'],
    blurb: 'Commission-free US broker with a free paper-trading account.',
    envs: [
      { id: 'paper', label: 'Paper', real: false, base: 'https://paper-api.alpaca.markets' },
      { id: 'live', label: 'Live', real: true, base: 'https://api.alpaca.markets' },
    ],
    fields: [
      { id: 'key', label: 'API key ID', min: 8, max: 64 },
      { id: 'secret', label: 'Secret key', secret: true, min: 16, max: 128 },
    ],
  },
  {
    id: 'binance', name: 'Binance', assets: ['crypto'],
    blurb: 'Crypto exchange; the spot testnet trades with free test funds.',
    envs: [
      { id: 'testnet', label: 'Spot testnet', real: false, base: 'https://testnet.binance.vision' },
      { id: 'live', label: 'Live spot', real: true, base: 'https://api.binance.com' },
    ],
    fields: [
      { id: 'key', label: 'API key', min: 16, max: 128 },
      { id: 'secret', label: 'Secret key', secret: true, min: 16, max: 128 },
    ],
  },
];
export const providerById = (id) => PROVIDERS.find((p) => p.id === id);
export const publicProviders = () => PROVIDERS.map(({ envs, ...p }) => ({ ...p, envs: envs.map(({ base, ...e }) => e) }));

// AES-256-GCM with a key derived from the server secret. Keys are never sent back to the browser.
const keyOf = (secret) => crypto.createHash('sha256').update('qd-broker:' + secret).digest();
export function seal(obj, secret) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}
export function open(box, secret) {
  const [iv, tag, data] = box.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', keyOf(secret), iv); d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString('utf8'));
}

async function getJson(url, headers, timeoutMs = 10000) {
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers, signal: ctl.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || j.msg || `Broker answered ${r.status}`);
    return j;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Broker did not answer in time');
    if (e.cause?.code) throw new Error(`Could not reach the broker (${e.cause.code})`);
    throw e;
  } finally { clearTimeout(tm); }
}

// Reads the account with the given keys. Returns { ok, cash, currency, account } or { ok: false, error }.
export async function checkAccount(providerId, envId, creds) {
  const p = providerById(providerId), env = p?.envs.find((e) => e.id === envId);
  if (!env) return { ok: false, error: 'Unknown broker account type', t: Date.now() };
  try {
    if (p.id === 'alpaca') {
      const a = await getJson(`${env.base}/v2/account`, { 'APCA-API-KEY-ID': creds.key, 'APCA-API-SECRET-KEY': creds.secret });
      if (a.trading_blocked || a.account_blocked) throw new Error('This Alpaca account is blocked from trading');
      return { ok: true, cash: +a.cash, currency: a.currency || 'USD', account: String(a.account_number || '').slice(-4), t: Date.now() };
    }
    if (p.id === 'binance') {
      const q = `timestamp=${Date.now()}&recvWindow=10000`;
      const sig = crypto.createHmac('sha256', creds.secret).update(q).digest('hex');
      const a = await getJson(`${env.base}/api/v3/account?${q}&signature=${sig}`, { 'X-MBX-APIKEY': creds.key });
      if (a.canTrade === false) throw new Error('This key cannot trade; enable spot trading for it');
      const usdt = (a.balances || []).find((b) => b.asset === 'USDT');
      return { ok: true, cash: usdt ? +usdt.free : 0, currency: 'USDT', account: '', t: Date.now() };
    }
    return { ok: false, error: 'Unsupported broker', t: Date.now() };
  } catch (e) {
    return { ok: false, error: e.message, t: Date.now() };
  }
}
