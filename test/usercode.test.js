// Users' pasted Python bot code: the sandbox refuses dangerous operations, the contract works,
// and a code bot trades on the code's decisions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sandbox, codeName, barsOf } from '../server/sandbox.js';
import { Platform } from '../public/js/engine/platform.js';

const sb = new Sandbox({ log: { log() {}, error() {} } });
const p = new Platform({ ticksPerDay: 50 });
const stock = p.market.list().find((x) => x.type === 'stock');
const sym = { [stock.s]: { info: { type: 'stock' }, bars: barsOf(stock), position: null, state: {} } };
const live = (body) => sb.live(`${body}\ndef decide(c, p, i):\n    return None`, sym);

test('sandbox starts', async () => { assert.equal(await sb.init(), true, sb.problem); });

const blocked = {
  'open a file': 'open("/etc/passwd").read()',
  'import os': 'import os',
  'import socket': 'import socket',
  'real __import__ via a module': 'import json\njson.__builtins__["__import__"]("posix").system("id")',
  'list files': 'import json\nsys = json.__builtins__["__import__"]("sys")\nsys.modules["posix"].listdir("/")',
  'fork': 'import json\nsys = json.__builtins__["__import__"]("sys")\nsys.modules["posix"].fork()',
  'new import through the real importer': 'import json\njson.__builtins__["__import__"]("subprocess")',
  'frame inspection': 'try:\n    1/0\nexcept Exception as e:\n    e.__traceback__.tb_frame',
  'sys._getframe': 'import json\njson.__builtins__["__import__"]("sys")._getframe()',
  'code object swap': 'def f(): pass\nf.__code__ = (lambda: 1).__code__',
  'file object from subclasses': 'import json\nio = json.__builtins__["__import__"]("io")\nio.FileIO("/etc/hostname")',
};
for (const [name, body] of Object.entries(blocked)) {
  test(`sandbox blocks: ${name}`, async () => {
    const r = await live(body);
    assert.ok(r.error, `expected an error, got ${JSON.stringify(r).slice(0, 200)}`);
    assert.match(r.error, /not allowed|not available|not defined/);
  });
}

test('sandbox environment is empty and limits stop runaway code', async () => {
  const env = await live('import json\nprint(sorted(k for k in json.__builtins__["__import__"]("sys").modules["posix"].environ if k not in (b"LC_CTYPE",)))');
  assert.deepEqual(env.prints, ["[b'LANG', b'PATH']"]);
  const loop = await live('while True:\n    pass');
  assert.match(loop.error, /too long/);
  const mem = await live('x = "a" * (10 ** 10)');
  assert.match(mem.error, /memory/i);
});

test('contract: decide() results, line numbers, state and prints', async () => {
  const code = `NAME = "Dip buyer"
def decide(candles, position, info):
    info["state"]["runs"] = info["state"].get("runs", 0) + 1
    print("rsi", round(ta.rsi(candles.close)[-1], 1))
    return {"action": "buy", "stop": candles[-1].c * 0.9, "size": 0.5}`;
  assert.equal(codeName(code), 'Dip buyer');
  const r = await sb.live(code, sym);
  const d = r.decisions[stock.s];
  assert.equal(d.action, 'buy'); assert.ok(d.stop > 0); assert.equal(d.size, 0.5); assert.deepEqual(d.state, { runs: 1 });
  assert.match(r.prints[0], /^rsi \d/);
  const bad = await sb.live('def decide(c, p, i):\n    x = 1\n    return c[9999]', sym);
  assert.match(bad.decisions[stock.s].error, /^Line 3: IndexError/);
  const syn = await sb.live('def decide(c, p, i)\n    return 1', sym);
  assert.match(syn.error, /SyntaxError on line 1/);
  const sig = await sb.live('def signal(c):\n    return -1', { ...sym, [stock.s]: { ...sym[stock.s], position: { qty: 1, avg: 1 } } });
  assert.equal(sig.decisions[stock.s].action, 'sell');
  const none = await sb.live('x = 1', sym);
  assert.match(none.error, /Define decide/);
});

test('test mode simulates trades bar by bar', async () => {
  const code = `def decide(c, position, info):
    f, s = ta.sma(c.close, 5), ta.sma(c.close, 20)
    if ta.crossover(f, s): return "buy"
    if ta.crossunder(f, s): return "sell"`;
  const r = await sb.test(code, { bars: barsOf(stock, 300), type: 'stock' });
  assert.deepEqual(r.errors, []);
  assert.ok(r.metrics.trades > 0, 'made trades');
  assert.ok(r.curve.length > 50);
  assert.equal(typeof r.metrics.ret, 'number');
});

test('code bot buys on the code\'s decision and sells at its stop', async () => {
  const pl = new Platform({ ticksPerDay: 50 });
  pl.codeRunner = (code, symbols) => sb.live(code, symbols);
  const m = pl.market.list().find((x) => x.type === 'stock'), price = m.candles.at(-1).c;
  const b = pl.createBot({ name: 'mine', source: 'code', code: `def decide(c, p, i):\n    if p or i["state"].get("done"): return None\n    i["state"]["done"] = True\n    return {"action": "buy", "stop": c[-1].c * 0.97}`, codeName: 'x', symbols: [m.s], capital: 10000, evalEvery: 1 });
  b.start();
  b.step(pl.market, pl.signals); await b.lastRun;
  const pos = b.broker.positions[m.s];
  assert.ok(pos?.qty >= 1, `bought: ${JSON.stringify(b.log.slice(0, 3))}`);
  assert.ok(Math.abs(b.meta[m.s].stop - price * 0.97) < price * 0.01);
  assert.equal(b.summary(pl.market).cfg.code, undefined, 'summaries leave the code out');
  const last = m.candles.at(-1); last.c = price * 0.9; last.l = Math.min(last.l, last.c);
  b.step(pl.market, pl.signals); await b.lastRun;
  assert.equal(b.broker.positions[m.s], undefined);
  assert.equal(b.trades[0].reason, 'stop loss');
});

test('code errors are logged once and stop the bot after 20 in a row', async () => {
  const pl = new Platform({ ticksPerDay: 50 });
  let calls = 0; pl.codeRunner = async () => { calls++; return { error: 'Line 2: NameError: x', prints: [] }; };
  const m = pl.market.list()[0];
  const b = pl.createBot({ name: 'broken', source: 'code', code: 'x', symbols: [m.s], evalEvery: 1 });
  b.start();
  for (let i = 0; i < 20; i++) { b.step(pl.market, pl.signals); await b.lastRun; }
  assert.equal(calls, 20);
  assert.equal(b.log.filter((e) => /Code error/.test(e.msg)).length, 1);
  assert.equal(b.status, 'stopped');
});
