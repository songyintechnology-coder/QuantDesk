import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sma, ema, rsi } from '../public/js/engine/indicators.js';
import { backtest } from '../public/js/engine/backtest.js';
import { strategyById } from '../public/js/engine/strategies.js';
import { blackScholes } from '../public/js/engine/options.js';
import { Platform } from '../public/js/engine/platform.js';
import { PaperBroker } from '../public/js/engine/bot.js';

test('indicators', () => {
  assert.deepEqual(sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
  assert.equal(ema([1, 1, 1, 1], 2).at(-1), 1);
  assert.equal(rsi([1, 2, 3, 4, 5, 6], 3).at(-1), 100);
});
test('put-call parity', () => {
  const S = 100, K = 105, T = 0.5, r = 0.04, c = blackScholes('call', S, K, T, 0.3).price, p = blackScholes('put', S, K, T, 0.3).price;
  assert.ok(Math.abs(c - p - (S - K * Math.exp(-r * T))) < 0.02);
});
test('backtest trades next bar, no look-ahead', () => {
  const cs = Array.from({ length: 120 }, (_, i) => { const c = 100 + i; return { t: i, o: c, h: c + 1, l: c - 1, c, v: 1 }; });
  const r = backtest(cs, strategyById('sma_cross'), { fast: 5, slow: 20 }, { fee: 0, slippage: 0 });
  assert.equal(r.trades[0].entryI, 20); // signal on bar 19 close -> filled at bar 20 open
  assert.ok(r.metrics.totalReturn > 0);
});
test('paper broker accounting', async () => {
  const b = new PaperBroker(1000); b.fee = 0; b.slip = 0;
  await b.submit({ symbol: 'X', side: 'buy', qty: 5, price: 100 });
  assert.equal(b.equity({ X: 110 }), 1050);
  await b.submit({ symbol: 'X', side: 'sell', qty: 5, price: 110 });
  assert.equal(b.cash, 1050);
  await assert.rejects(b.submit({ symbol: 'X', side: 'buy', qty: 100, price: 100 }));
});
test('platform runs end to end', async () => {
  const p = new Platform({ ticksPerDay: 10 });
  const bot = p.createBot({ name: 't', strategy: 'sma_cross', params: { fast: 3, slow: 8 }, symbols: ['BTC', 'NVDA'], evalEvery: 1, cooldown: 1 });
  bot.start();
  for (let i = 0; i < 60; i++) await p.tick();
  assert.ok(p.opps.items.length > 0);
  assert.ok(bot.log.length > 1);
  assert.ok(p.optimize({ symbol: 'ETH', strategy: 'sma_cross', ranges: { fast: { from: 5, to: 20, step: 5 }, slow: { from: 30, to: 60, step: 10 } } }).rows.length > 0);
});

test('signals: seeded, confirmed live, tracked to outcome', async () => {
  const p = new Platform({ ticksPerDay: 20 });
  const seeded = p.signals.stats();
  assert.ok(seeded.total > 0 && seeded.closed > 0);
  for (const s of p.signals.recent()) {
    const dir = s.side === 'long' ? 1 : -1;
    assert.ok(dir * (s.target - s.entry) > 0 && dir * (s.entry - s.stop) > 0, 'stop/target on correct sides');
  }
  let fired = 0; p.on('signal', () => fired++);
  for (let i = 0; i < 300; i++) await p.tick();
  assert.ok(fired > 0, 'live signals fire');
  for (const s of p.signals.recent().filter((x) => x.status === 'target')) assert.ok(s.ret > 0);
});

test('signal bot trades only qualifying signals with their stop and target', async () => {
  const p = new Platform({ ticksPerDay: 40 });
  const b = p.createBot({ name: 'sf', source: 'signals', minConfidence: 60, symbols: p.market.list().map((m) => m.s), maxPositions: 4 });
  b.start();
  for (let i = 0; i < 800; i++) await p.tick();
  const sigs = p.signals.recent(300);
  const buys = b.log.filter((e) => e.kind === 'buy');
  assert.ok(buys.length > 0, 'bot bought on signals');
  for (const [s, m] of Object.entries(b.meta)) {
    if (!m.sigId) continue;
    const sig = sigs.find((x) => x.id === m.sigId);
    if (sig) { assert.ok(sig.confidence >= 60 && sig.side === 'long'); assert.equal(m.stop, sig.stop); assert.equal(m.take, sig.target); }
  }
  assert.ok(Object.keys(b.broker.positions).length <= 4);
});
