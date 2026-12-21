import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Platform } from '../public/js/engine/platform.js';

test('"Run now" idea bot buys at once, sells at the stop or target, then stops', async () => {
  const p = new Platform({ ticksPerDay: 50 });
  const m = p.market.list().find((x) => x.type === 'stock'), sym = m.s, price = m.candles.at(-1).c;
  const b = p.createBot({ name: 'idea', source: 'idea', idea: { s: sym, stop: price * 0.95, target: price * 1.1 }, symbols: [sym], capital: 10000, maxPositions: 1, strategy: 'multi_factor' });
  b.start();
  await b.step(p.market, p.signals);
  const pos = b.broker.positions[sym];
  assert.ok(pos?.qty >= 1, 'bought on the first step');
  assert.ok(pos.qty * price <= 10000, 'within its capital');
  assert.match(b.label, /Trade idea/);
  // price falls through the stop: the bot sells and stops itself
  const last = m.candles.at(-1); last.c = price * 0.9; last.l = Math.min(last.l, last.c);
  await b.step(p.market, p.signals); await b.step(p.market, p.signals);
  assert.equal(b.broker.positions[sym], undefined, 'sold');
  assert.equal(b.trades[0].reason, 'stop loss');
  assert.equal(b.status, 'stopped');
});

test('"Run now" refuses to buy when the price is already past the stop or target', async () => {
  const p = new Platform({ ticksPerDay: 50 });
  const m = p.market.list().find((x) => x.type === 'stock'), price = m.candles.at(-1).c;
  const b = p.createBot({ name: 'late', source: 'idea', idea: { s: m.s, stop: price * 1.01, target: price * 1.2 }, symbols: [m.s], capital: 10000, strategy: 'multi_factor' });
  b.start(); await b.step(p.market, p.signals);
  assert.equal(b.broker.positions[m.s], undefined);
  assert.equal(b.status, 'stopped');
  assert.match(b.log[0].msg, /Not bought/);
});
