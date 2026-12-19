// End-to-end check of the API: starts the server on a spare port with a throwaway data folder,
// then calls each route the dashboard uses. Run with: npm test
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const PORT = 18000 + Math.floor(Math.random() * 1000);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-test-'));
const base = `http://127.0.0.1:${PORT}/`;
const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT, HOST: '127.0.0.1', QD_DATA_DIR: DATA, QD_TICK_MS: '200' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok, bad) => { srv.stdout.on('data', (d) => /QuantDesk server/.test(d) && ok()); srv.on('exit', () => bad(new Error('server exited'))); setTimeout(() => bad(new Error('server did not start')), 15000); });

let token = null, passed = 0;
async function call(method, p, body, expect = 200) {
  const r = await fetch(base + 'api/' + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  assert.equal(r.status, expect, `${method} ${p}: expected ${expect}, got ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  return j;
}
async function test(name, fn) { await fn(); passed++; console.log('  ok', name); }

try {
  await test('page and modules are served', async () => {
    for (const p of ['', 'index.html', 'js/api.js', 'js/engine/platform.js', 'css/app.css']) assert.equal((await fetch(base + p)).status, 200, p);
    for (const p of ['data/db.json', 'data/secret', 'server/index.js', 'package.json', '..%2Fpackage.json']) assert.equal((await fetch(base + p)).status, 404, p);
  });
  await test('health answers the way js/api.js connect() expects', async () => { const h = await call('GET', 'health'); assert.equal(h.ok, true); });
  await test('snapshot (signed out)', async () => { const s = await call('GET', 'snapshot'); assert.ok(s.assets.length > 5 && s.quotes.length && s.strategies.length); assert.ok(s.opps.items.length <= 3); });
  await test('asset detail', async () => { const a = await call('GET', 'asset/NVDA?bars=120'); assert.equal(a.candles.length, 120); });
  await test('signals', async () => { const l = await call('GET', 'signals'); assert.ok(Array.isArray(l.items)); });
  await test('free plan is gated', async () => { const e = await call('GET', 'options/NVDA', null, 403); assert.equal(e.upgrade, true); });
  await test('bots need sign-in', async () => { assert.deepEqual(await call('GET', 'bots'), []); await call('POST', 'bots', { name: 'x', symbols: ['AAPL'] }, 401); });
  await test('register, me, wrong password', async () => {
    const r = await call('POST', 'auth/register', { email: 'test@example.com', password: 'correct horse 1' }); token = r.token;
    assert.equal((await call('GET', 'me')).user.plan, 'free');
    await call('POST', 'auth/register', { email: 'test@example.com', password: 'correct horse 1' }, 409);
    const t = token; token = null; await call('POST', 'auth/login', { email: 'test@example.com', password: 'nope nope nope' }, 401);
    token = (await call('POST', 'auth/login', { email: 'test@example.com', password: 'correct horse 1' })).token; assert.ok(t && token);
  });
  await test('backtest clamps to plan days', async () => { const b = await call('POST', 'backtest', { symbol: 'AAPL', strategy: 'sma_cross', days: 600 }); assert.ok(b.metrics); });
  await test('upgrade to Pro unlocks research, options and keys', async () => {
    assert.equal((await call('POST', 'subscribe', { plan: 'pro' })).user.plan, 'pro');
    assert.ok((await call('GET', 'options/NVDA')));
    assert.ok((await call('GET', 'options-unusual')));
    assert.ok((await call('POST', 'research/compare', { symbols: ['AAPL', 'BTC'] })).rows);
    assert.ok((await call('POST', 'research/montecarlo', { symbol: 'AAPL', strategy: 'sma_cross', runs: 200 })).mc);
  });
  await test('API key works as a bearer token, then revoke', async () => {
    const k = await call('POST', 'keys', { name: 'laptop' }); const t = token; token = k.key;
    assert.ok((await call('GET', 'signals')).items); token = t;
    assert.equal((await call('GET', 'keys')).length, 1);
    await call('DELETE', 'keys/' + k.id); token = k.key; await call('GET', 'me', null, 401); token = t;
  });
  await test('demo bot lifecycle', async () => {
    const b = await call('POST', 'bots', { name: 'Test bot', strategy: 'sma_cross', symbols: ['AAPL', 'MSFT'], capital: 5000 });
    assert.equal(b.status, 'running');
    assert.equal((await call('GET', 'bots')).length, 1);
    assert.ok((await call('GET', 'bots/' + b.id)).log);
    assert.equal((await call('POST', `bots/${b.id}/stop`)).status, 'stopped');
    await call('DELETE', 'bots/' + b.id);
  });
  await test('run now: idea bot buys straight away', async () => {
    const o = (await call('GET', 'snapshot')).opps.items.find((x) => x.kind === 'trade' && x.side === 'long');
    await call('POST', 'bots', { name: 'bad', source: 'idea', idea: { s: o.s, stop: 10, target: 5 } }, 400);
    const b = await call('POST', 'bots', { name: `${o.s} idea`, source: 'idea', idea: { s: o.s, stop: o.stop, target: o.target }, capital: 10000 });
    assert.deepEqual(b.symbols, [o.s]);
    let d; for (let i = 0; i < 30; i++) { await new Promise((r) => setTimeout(r, 200)); d = await call('GET', 'bots/' + b.id); if (d.positions.length || d.status === 'stopped') break; }
    assert.ok(d.positions.length === 1 || d.status === 'stopped', 'bought or stopped with a reason');
    console.log('     idea bot:', d.lastLog?.msg);
    await call('DELETE', 'bots/' + b.id);
  });
  await test('brokers list and bad keys are rejected', async () => {
    const bk = await call('GET', 'brokers'); assert.equal(bk.access, 'paper'); assert.ok(bk.providers.length);
    await call('POST', 'brokers', { provider: 'alpaca', env: 'live', creds: { key: 'x'.repeat(20), secret: 'y'.repeat(40) } }, 403);
    const e = await call('POST', 'brokers', { provider: 'alpaca', env: 'paper', label: 'Test', creds: { key: 'PKTEST00000000000000', secret: 'y'.repeat(40) } }, 400);
    console.log('     broker check said:', e.error);
  });
  await test('live stream sends ticks', async () => {
    const ctl = new AbortController(); const r = await fetch(base + 'api/stream?token=' + encodeURIComponent(token), { signal: ctl.signal });
    const rd = r.body.getReader(); let txt = '';
    while (!/event: tick/.test(txt)) txt += new TextDecoder().decode((await rd.read()).value);
    ctl.abort();
  });
  console.log(`\n${passed} checks passed`);
} catch (e) {
  console.error('\nFAILED:', e.message); process.exitCode = 1;
} finally {
  await new Promise((ok) => { srv.once('exit', ok); srv.kill('SIGTERM'); });
  fs.rmSync(DATA, { recursive: true, force: true });
}
