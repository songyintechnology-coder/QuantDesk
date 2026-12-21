// Fake Google OAuth endpoints for tests: the consent step redirects straight back; the token endpoint checks the
// client secret, redirect URI and PKCE verifier like Google does, then returns an ID token.
import http from 'node:http';
import crypto from 'node:crypto';

export function startMockGoogle({ clientId, clientSecret, port = 0 } = {}) {
  const st = { codes: new Map(), user: { sub: '1098765', email: 'trader@gmail.com', email_verified: true, name: 'Test Trader' }, tamper: null, calls: [] };
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'); let body = ''; for await (const c of req) body += c;
    st.calls.push(`${req.method} ${u.pathname}`);
    if (u.pathname === '/auth') {
      const q = u.searchParams, back = new URL(q.get('redirect_uri'));
      if (q.get('client_id') !== clientId) { res.writeHead(400); return res.end('invalid_client'); }
      if (st.tamper === 'deny') { back.searchParams.set('error', 'access_denied'); back.searchParams.set('state', q.get('state')); }
      else {
        const code = crypto.randomBytes(12).toString('hex');
        st.codes.set(code, { nonce: q.get('nonce'), challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
        back.searchParams.set('code', code); back.searchParams.set('state', q.get('state'));
      }
      res.writeHead(302, { location: back.toString() }); return res.end();
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      const f = new URLSearchParams(body), c = st.codes.get(f.get('code')); st.codes.delete(f.get('code'));
      const bad = (e) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: e })); };
      if (f.get('client_id') !== clientId || f.get('client_secret') !== clientSecret) return bad('invalid_client');
      if (!c || f.get('redirect_uri') !== c.redirect) return bad('invalid_grant');
      if (crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url') !== c.challenge) return bad('invalid_grant');
      const claims = { iss: 'https://accounts.google.com', aud: clientId, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000), nonce: c.nonce, ...st.user };
      if (st.tamper === 'aud') claims.aud = 'someone-else.apps.googleusercontent.com';
      if (st.tamper === 'nonce') claims.nonce = 'x';
      if (st.tamper === 'unverified') claims.email_verified = false;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ access_token: 'at', id_token: `${b64u({ alg: 'RS256' })}.${b64u(claims)}.sig`, token_type: 'Bearer' }));
    }
    res.writeHead(404); res.end();
  });
  return new Promise((ok) => srv.listen(port, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${srv.address().port}`, st, close: () => srv.close() })));
}
