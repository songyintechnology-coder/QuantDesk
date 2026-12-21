// Password hashing (scrypt) and signed session tokens (HMAC-SHA256). No external deps.
import crypto from 'node:crypto';

export const PLANS = {
  free: { id: 'free', name: 'Starter', price: 0, blurb: 'Live dashboard and analysis to get started', features: { signalsRealtime: false, api: false, opportunities: 3, options: false, research: false, customCode: false, demoBots: 1, brokers: null, liveBots: 0, backtestDays: 250 } },
  pro: { id: 'pro', name: 'Pro', price: 49, blurb: 'Real-time signals, research toolkit, demo bots and broker paper trading', features: { signalsRealtime: true, api: true, opportunities: 99, options: true, research: true, customCode: true, demoBots: 5, brokers: 'paper', liveBots: 2, backtestDays: 600 } },
  elite: { id: 'elite', name: 'Elite', price: 149, blurb: 'Everything in Pro plus real-money trading in your own broker account', features: { signalsRealtime: true, api: true, opportunities: 99, options: true, research: true, customCode: true, demoBots: 20, brokers: 'live', liveBots: 5, backtestDays: 600 } },
};
if (process.env.OPEN_ACCESS === '1') PLANS.free.features = { ...PLANS.elite.features };

export function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(pw, salt, 64).toString('hex') };
}
export function verifyPassword(pw, salt, hash) {
  const h = crypto.scryptSync(pw, salt, 64); const b = Buffer.from(hash, 'hex');
  return b.length === h.length && crypto.timingSafeEqual(h, b);
}
const b64 = (s) => Buffer.from(s).toString('base64url');
export function signToken(payload, secret, ttlDays = 30) {
  const body = b64(JSON.stringify({ ...payload, exp: Date.now() + ttlDays * 864e5 }));
  return body + '.' + crypto.createHmac('sha256', secret).update(body).digest('base64url');
}
export function readToken(tok, secret) {
  if (!tok || !tok.includes('.')) return null;
  const [body, sig] = tok.split('.');
  const exp = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  if (sig.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString()); return p.exp > Date.now() ? p : null; } catch { return null; }
}
