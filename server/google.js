// "Sign in with Google": OAuth 2.0 authorization code flow with PKCE, a state value tied to the browser by a
// short-lived cookie (stops login CSRF) and a nonce checked inside the ID token. No dependencies.
// The ID token comes straight from Google's token endpoint over TLS, so its claims can be trusted without a
// separate signature check (OpenID Connect Core 3.1.3.7); iss, aud, exp, nonce and email_verified are still checked.
import crypto from 'node:crypto';

const AUTH_URL = () => process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = () => process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const COOKIE = 'qd_oauth', TTL = 10 * 60e3;
const b64u = (b) => Buffer.from(b).toString('base64url');

export const googleConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

export class GoogleAuth {
  constructor(publicUrl) { this.redirect = `${publicUrl.replace(/\/$/, '')}/api/auth/google/callback`; this.pending = new Map(); this.secure = publicUrl.startsWith('https:'); }
  // Step 1: send the browser to Google.
  start() {
    for (const [k, v] of this.pending) if (Date.now() - v.t > TTL) this.pending.delete(k);
    if (this.pending.size > 5000) throw new Error('Too many sign-ins in progress. Try again in a minute.');
    const state = b64u(crypto.randomBytes(24)), verifier = b64u(crypto.randomBytes(48)), nonce = b64u(crypto.randomBytes(16));
    this.pending.set(state, { verifier, nonce, t: Date.now() });
    const q = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: this.redirect, response_type: 'code', scope: 'openid email profile',
      state, nonce, code_challenge: b64u(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', prompt: 'select_account',
    });
    return { url: `${AUTH_URL()}?${q}`, cookie: `${COOKIE}=${state}; Path=/api/auth/google; Max-Age=${TTL / 1000}; HttpOnly; SameSite=Lax${this.secure ? '; Secure' : ''}` };
  }
  clearCookie() { return `${COOKIE}=; Path=/api/auth/google; Max-Age=0; HttpOnly; SameSite=Lax${this.secure ? '; Secure' : ''}`; }
  // Step 2: Google sends the browser back with a code; exchange it and return the verified identity.
  async finish(url, cookieHeader) {
    const err = url.searchParams.get('error'); if (err) throw new Error(err === 'access_denied' ? 'Google sign-in was cancelled' : `Google sign-in failed: ${err}`);
    const state = url.searchParams.get('state') || '', code = url.searchParams.get('code') || '';
    const cookie = (cookieHeader || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1) || '';
    const p = this.pending.get(state);
    if (!state || !p || cookie.length !== state.length || !crypto.timingSafeEqual(Buffer.from(cookie), Buffer.from(state))) throw new Error('This sign-in link has expired or was opened in another browser. Please try again.');
    this.pending.delete(state);
    if (Date.now() - p.t > TTL) throw new Error('Sign-in took too long. Please try again.');
    if (!code) throw new Error('Google did not return a sign-in code');
    let r;
    try {
      r = await fetch(TOKEN_URL(), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({ code, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: this.redirect, grant_type: 'authorization_code', code_verifier: p.verifier }) });
    } catch (e) { throw new Error(`Could not reach Google: ${e.cause?.code || e.message}`); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.id_token) throw new Error(`Google sign-in failed: ${j.error_description || j.error || r.status}`);
    let c; try { c = JSON.parse(Buffer.from(j.id_token.split('.')[1], 'base64url').toString('utf8')); } catch { throw new Error('Google returned an unreadable ID token'); }
    if (!ISSUERS.includes(c.iss)) throw new Error('ID token is not from Google');
    if (c.aud !== process.env.GOOGLE_CLIENT_ID) throw new Error('ID token was issued for a different app');
    if (!(c.exp * 1000 > Date.now() - 60e3)) throw new Error('ID token has expired');
    if (c.nonce !== p.nonce) throw new Error('ID token does not match this sign-in');
    if (!c.sub || !c.email) throw new Error('Google did not share an email address');
    if (c.email_verified !== true && c.email_verified !== 'true') throw new Error('Your Google email address is not verified');
    return { sub: String(c.sub), email: String(c.email).toLowerCase(), name: c.name || '' };
  }
}
