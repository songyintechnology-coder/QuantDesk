// Account rules through the real server: Google sign-in takes over a password account registered with the same
// (unverified) email, and owner accounts (OWNER_EMAILS) get every feature only when Google verified the address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockGoogle } from './mock-google.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function start(extraEnv) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-acct-')), port = +extraEnv.PORT || 5000 + Math.floor(Math.random() * 800);
  const p = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, stdio: 'ignore', env: { PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, USER_CODE: 'off', PYTHON_SIGNALS: 'off', ...extraEnv } });
  const base = `http://127.0.0.1:${port}/api/`;
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + 'health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const call = async (method, p2, body, token) => {
    const r = await fetch(base + p2, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const done = new Promise((r) => p.on('exit', r));
  return { base, port, call, stop: async () => { p.kill(); await done; fs.rmSync(dir, { recursive: true, force: true }); } };
}

// The browser's part of "Continue with Google": our server -> Google consent -> our callback -> token in the URL fragment.
async function googleSignIn(srv) {
  const a = await fetch(srv.base + 'auth/google', { redirect: 'manual' });
  const cookie = a.headers.get('set-cookie').split(';')[0];
  const consent = await fetch(a.headers.get('location'), { redirect: 'manual' });
  const cb = await fetch(consent.headers.get('location'), { redirect: 'manual', headers: { cookie } });
  const m = cb.headers.get('location').match(/#auth=(.+)$/);
  assert.ok(m, 'signed in: ' + cb.headers.get('location'));
  return decodeURIComponent(m[1]);
}

test('Google sign-in takes over a same-email password account; owners need a Google-verified email', async () => {
  const g = await startMockGoogle({ clientId: 'cid', clientSecret: 'csecret' });
  const port = 5900 + Math.floor(Math.random() * 90);
  const srv = await start({ PORT: String(port), PUBLIC_URL: `http://127.0.0.1:${port}`, GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', GOOGLE_AUTH_URL: g.url + '/auth', GOOGLE_TOKEN_URL: g.url + '/token', OWNER_EMAILS: 'Trader@gmail.com, other@example.test' });
  try {
    // Someone registers a password account with the owner's address before the owner ever visits.
    const squat = await srv.call('POST', 'auth/register', { email: 'trader@gmail.com', password: 'squatter-pass' });
    const st = squat.body.token;
    let me = (await srv.call('GET', 'me', null, st)).body.user;
    assert.equal(me.owner, false); assert.equal(me.plan, 'free'); // an unverified email earns nothing
    await srv.call('POST', 'subscribe', { plan: 'pro' }, st); // demo billing: squatter makes it Pro and adds an API key
    const key = (await srv.call('POST', 'keys', { name: 'x' }, st)).body.key;
    assert.ok(key.startsWith('qd_'));

    // The real owner signs in with Google: same account, now theirs alone.
    const owner = await googleSignIn(srv);
    me = (await srv.call('GET', 'me', null, owner)).body.user;
    assert.equal(me.email, 'trader@gmail.com'); assert.equal(me.owner, true); assert.equal(me.plan, 'elite'); assert.equal(me.planName, 'Elite');
    assert.equal((await srv.call('GET', 'me', null, st)).body.user, null, 'old session signed out');
    const kr = await srv.call('GET', 'me', null, key); assert.equal(kr.body.user ?? null, null, 'old API key revoked: ' + JSON.stringify(kr));
    assert.equal((await srv.call('POST', 'auth/login', { email: 'trader@gmail.com', password: 'squatter-pass' })).status, 401);
    // Owner features work without a subscription (Elite features).
    assert.equal((await srv.call('GET', 'options/NVDA', null, owner)).status, 200);
    // Signing in with Google again keeps working.
    const again = await googleSignIn(srv);
    assert.equal((await srv.call('GET', 'me', null, again)).body.user.owner, true);
  } finally { await srv.stop(); g.close?.(); }
});

test('On Render the public address comes from RENDER_EXTERNAL_URL', async () => {
  const srv = await start({ RENDER_EXTERNAL_URL: 'https://quantdesk.onrender.com', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'cs' });
  try {
    const a = await fetch(srv.base + 'auth/google', { redirect: 'manual' });
    assert.equal(new URL(a.headers.get('location')).searchParams.get('redirect_uri'), 'https://quantdesk.onrender.com/api/auth/google/callback');
    assert.match(a.headers.get('set-cookie'), /Secure/);
    const h = await fetch(srv.base + 'health');
    assert.match(h.headers.get('strict-transport-security') || '', /max-age/);
  } finally { await srv.stop(); }
});
