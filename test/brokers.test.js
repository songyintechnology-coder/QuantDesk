import test from 'node:test';
import assert from 'node:assert/strict';
import { startMockBrokers } from './mock-brokers.js';
import crypto from 'node:crypto';
import { Vault, makeApi, ConnectedBroker, validateNew } from '../server/brokers.js';

const types = { AAPL: 'stock', NVDA: 'stock', BTC: 'crypto', ETH: 'crypto' };
const typeOf = (s) => types[s];

test('vault encrypts and detects tampering or a wrong key', () => {
  const v = new Vault('k1'), box = v.seal({ secret: 'abc12345' });
  assert.deepEqual(v.open(box), { secret: 'abc12345' });
  assert.ok(!JSON.stringify(box).includes('abc12345'));
  assert.throws(() => new Vault('k2').open(box));
  assert.throws(() => v.open({ ...box, data: Buffer.from('xx').toString('base64') }));
});

test('validateNew enforces plan, server switch and key format', () => {
  const ok = { provider: 'alpaca', env: 'paper', creds: { keyId: 'PKTEST1234ABCD', secret: 'alpaca-secret-123' } };
  assert.equal(validateNew(ok, { realAllowed: false, planAllowsReal: false, serverMax: 5000 }).keyHint, 'PKTE…ABCD');
  assert.throws(() => validateNew({ ...ok, env: 'live' }, { realAllowed: true, planAllowsReal: false, serverMax: 5000 }), /Elite/);
  assert.throws(() => validateNew({ ...ok, env: 'live' }, { realAllowed: false, planAllowsReal: true, serverMax: 5000 }), /turned off/);
  assert.throws(() => validateNew({ ...ok, creds: { keyId: 'short', secret: 'x' } }, { realAllowed: true, planAllowsReal: true, serverMax: 5000 }), /valid/);
  assert.throws(() => validateNew({ ...ok, provider: 'evil' }, { realAllowed: true, planAllowsReal: true, serverMax: 5000 }), /Unknown broker/);
  assert.throws(() => validateNew({ ...ok, provider: '__proto__' }, { realAllowed: true, planAllowsReal: true, serverMax: 5000 }), /Unknown broker/);
  assert.throws(() => validateNew({ ...ok, env: 'toString' }, { realAllowed: true, planAllowsReal: true, serverMax: 5000 }), /Unknown account type/);
  assert.equal(validateNew({ ...ok, maxOrderUsd: 1e9 }, { realAllowed: true, planAllowsReal: true, serverMax: 5000 }).maxOrderUsd, 5000);
});

test('Alpaca: bot trades its own sub-account and never touches the user\'s holdings', async () => {
  const m = await startMockBrokers({ prices: { AAPL: 200, BTC: 60000 } });
  process.env.ALPACA_PAPER_URL = m.url;
  try {
    m.alp.pos.AAPL = 50; // the user already owns 50 AAPL
    await assert.rejects(makeApi('alpaca', 'paper', { keyId: 'WRONGKEY123', secret: 'nope-nope-nope' }).account(), /Alpaca 401/);
    const b = new ConnectedBroker(makeApi('alpaca', 'paper', { keyId: m.alp.key, secret: m.alp.secret }), { provider: 'alpaca', env: 'paper', capital: 3000, maxOrderUsd: 2500, typeOf });
    await b.sync();
    assert.equal(b.acct.cash, 50000); assert.equal(b.acct.positions.AAPL.qty, 50);
    assert.deepEqual(b.positions, {}); // the bot does not adopt existing holdings
    const o = await b.submit({ symbol: 'AAPL', side: 'buy', qty: 20, price: 200 }); // 4000 > maxOrder 2500 → 12 shares
    assert.equal(o.qty, 12); assert.equal(o.price, 200); assert.equal(o.status, 'filled');
    assert.equal(b.cash, 3000 - 2400); assert.equal(m.alp.pos.AAPL, 62);
    const c = await b.submit({ symbol: 'BTC', side: 'buy', qty: 1, price: 60000 }); // capped by bot cash 600
    assert.ok(c.qty > 0 && c.qty * 60000 <= 600); assert.ok(m.alp.calls.includes('POST /v2/orders'));
    await b.sync(); assert.ok(Math.abs(b.acct.positions.BTC.qty - c.qty) < 1e-9, 'crypto position maps BTCUSD → BTC');
    const s = await b.submit({ symbol: 'AAPL', side: 'sell', qty: 999, price: 200 }); // only its own 12
    assert.equal(s.qty, 12); assert.equal(m.alp.pos.AAPL, 50);
    await assert.rejects(b.submit({ symbol: 'NVDA', side: 'sell', qty: 1, price: 100 }), /No position held by this bot/);
    m.alp.pos['BTC/USD'] = 0; await b.sync(); // user sold the BTC outside the bot
    assert.equal(b.positions.BTC, undefined); assert.match(b.notes.join(), /sold outside the bot/);
  } finally { m.close(); }
});

test('Binance: signed requests, lot size rounding and base-asset fees', async () => {
  const m = await startMockBrokers({ prices: { ETH: 3000 } });
  process.env.BINANCE_TESTNET_URL = m.url;
  try {
    await assert.rejects(makeApi('binance', 'testnet', { apiKey: m.bin.key, secret: 'wrong-secret-123' }).account(), /Signature/);
    const b = new ConnectedBroker(makeApi('binance', 'testnet', { apiKey: m.bin.key, secret: m.bin.secret }), { provider: 'binance', env: 'testnet', capital: 1000, maxOrderUsd: 5000, typeOf });
    await b.sync(); assert.equal(b.acct.cash, 20000); assert.equal(b.acct.positions.BNB.qty, 1);
    const o = await b.submit({ symbol: 'ETH', side: 'buy', qty: 0.123456, price: 3000 }); // 370 USDT, rounds to 0.1234
    assert.ok(Math.abs(o.qty - 0.1234 * 0.999) < 1e-9, 'fee paid in ETH reduces the quantity received');
    assert.ok(o.fee > 0);
    const s = await b.submit({ symbol: 'ETH', side: 'sell', qty: 1, price: 3000 });
    assert.ok(s.qty <= 0.1234 * 0.999 + 1e-9 && s.qty > 0.12);
    await assert.rejects(b.submit({ symbol: 'ETH', side: 'buy', qty: 0.001, price: 3000 }), /minimum|too small/);
    assert.deepEqual(b.positions, {}, 'rounding dust left after the sell is not tracked as a position');
  } finally { m.close(); }
});

test('Tiger: RSA-signed gateway calls, account type check, stock orders', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pkcs1 = privateKey.export({ type: 'pkcs1', format: 'der' }).toString('base64'); // how Tiger's portal shows it: bare base64
  const pem8 = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const m = await startMockBrokers({ prices: { AAPL: 200 }, tigerPublicKey: publicKey });
  process.env.TIGER_URL = m.url + '/gateway';
  const lim = { realAllowed: true, planAllowsReal: true, serverMax: 5000 };
  try {
    const v = validateNew({ provider: 'tiger', env: 'paper', creds: { tigerId: '20150001', account: '21900000000000001', privateKey: pkcs1.replace(/(.{64})/g, '$1\n') } }, lim);
    assert.equal(v.keyHint, '2190…0001');
    assert.throws(() => validateNew({ provider: 'tiger', env: 'paper', creds: { tigerId: '20150001', account: '21900000000000001', privateKey: 'x'.repeat(300) } }, lim), /valid RSA key|valid/);
    // a "paper" connection that is really a live account is refused, and vice versa
    await assert.rejects(makeApi('tiger', 'paper', { tigerId: '20150001', account: '50000001', privateKey: pem8 }).account(), /not a Tiger paper account/);
    await assert.rejects(makeApi('tiger', 'live', { tigerId: '20150001', account: '21900000000000001', privateKey: pkcs1 }).account(), /is a Tiger paper account/);
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    await assert.rejects(makeApi('tiger', 'paper', { tigerId: '20150001', account: '21900000000000001', privateKey: other }).account(), /sign check failed/);
    m.tig.pos.AAPL = 30; // the user's own shares
    const b = new ConnectedBroker(makeApi('tiger', 'paper', v.creds), { provider: 'tiger', env: 'paper', capital: 5000, maxOrderUsd: 3000, typeOf });
    await b.sync(); assert.equal(b.acct.cash, 100000); assert.equal(b.acct.positions.AAPL.qty, 30);
    const o = await b.submit({ symbol: 'AAPL', side: 'buy', qty: 25, price: 200 }); // capped at $3000 → 14 shares
    assert.equal(o.qty, 14); assert.equal(o.price, 200); assert.equal(o.fee, 1); assert.equal(m.tig.pos.AAPL, 44);
    const s = await b.submit({ symbol: 'AAPL', side: 'sell', qty: 100, price: 200 });
    assert.equal(s.qty, 14); assert.equal(m.tig.pos.AAPL, 30);
    assert.ok(m.tig.calls.includes('cancel_order') === false);
  } finally { m.close(); }
});
