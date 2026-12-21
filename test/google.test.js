import test from 'node:test';
import assert from 'node:assert/strict';
import { startMockGoogle } from './mock-google.js';
import { GoogleAuth } from '../server/google.js';

const ID = 'test-client.apps.googleusercontent.com', SECRET = 'test-secret';
process.env.GOOGLE_CLIENT_ID = ID; process.env.GOOGLE_CLIENT_SECRET = SECRET;

// Runs the browser's part: follow Google's redirect back to our callback URL.
async function signIn(g, m, { cookie } = {}) {
  const { url, cookie: set } = g.start();
  const r = await fetch(url, { redirect: 'manual' });
  const back = new URL(r.headers.get('location'));
  const sent = cookie ?? set.split(';')[0];
  return g.finish(back, sent);
}

test('Google sign-in: PKCE, state cookie and ID token checks', async () => {
  const m = await startMockGoogle({ clientId: ID, clientSecret: SECRET });
  process.env.GOOGLE_AUTH_URL = m.url + '/auth'; process.env.GOOGLE_TOKEN_URL = m.url + '/token';
  try {
    const g = new GoogleAuth('http://localhost:3000');
    const { url, cookie } = g.start(), q = new URL(url).searchParams;
    assert.equal(q.get('redirect_uri'), 'http://localhost:3000/api/auth/google/callback');
    assert.equal(q.get('code_challenge_method'), 'S256'); assert.ok(q.get('nonce') && q.get('state'));
    assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Lax/); assert.doesNotMatch(cookie, /Secure/);
    assert.match(new GoogleAuth('https://quant.example').start().cookie, /Secure/);

    assert.deepEqual(await signIn(g, m), { sub: '1098765', email: 'trader@gmail.com', name: 'Test Trader' });
    // login CSRF: a callback opened in a browser that did not start the sign-in has no matching cookie
    await assert.rejects(signIn(g, m, { cookie: 'qd_oauth=someone-elses-state' }), /expired or was opened in another browser/);
    await assert.rejects(signIn(g, m, { cookie: '' }), /another browser/);
    // a state can only be used once
    const s = g.start(), r = await fetch(s.url, { redirect: 'manual' }), back = new URL(r.headers.get('location'));
    await g.finish(back, s.cookie.split(';')[0]);
    await assert.rejects(g.finish(back, s.cookie.split(';')[0]), /expired/);
    for (const [t, msg] of [['aud', /different app/], ['nonce', /does not match/], ['unverified', /not verified/], ['deny', /cancelled/]]) {
      m.st.tamper = t; await assert.rejects(signIn(g, m), msg, t);
    }
    m.st.tamper = null;
    process.env.GOOGLE_CLIENT_SECRET = 'wrong'; await assert.rejects(signIn(g, m), /invalid_client/); process.env.GOOGLE_CLIENT_SECRET = SECRET;
  } finally { m.close(); }
});
