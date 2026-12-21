// Bridge to the Python signal runner: one long-lived python3 process, JSON lines over stdin/stdout.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'py_runner.py');

export class PythonSignals {
  constructor(dir, { bin = 'python3', log = console } = {}) { this.dir = dir; this.bin = bin; this.log = log; this.seq = 0; this.wait = new Map(); this.proc = null; this.restarts = 0; }
  available() { try { return fs.readdirSync(this.dir).some((f) => f.endsWith('.py') && !f.startsWith('_')); } catch { return false; } }
  start() {
    if (this.proc) return;
    const p = (this.proc = spawn(this.bin, ['-u', RUNNER, this.dir], { stdio: ['pipe', 'pipe', 'pipe'] }));
    readline.createInterface({ input: p.stdout }).on('line', (line) => {
      let msg; try { msg = JSON.parse(line); } catch { return; }
      const w = this.wait.get(msg.id); if (!w) return; this.wait.delete(msg.id); clearTimeout(w.timer);
      msg.error ? w.reject(new Error(msg.error)) : w.resolve(msg);
    });
    p.stderr.on('data', (d) => this.log.error('[python]', String(d).trim()));
    p.on('error', (e) => { if (e.code === 'ENOENT') { this.restarts = 99; this.log.error(`[python] "${this.bin}" not found: Python signals are off. Install Python 3 or set PYTHON_BIN.`); } else this.log.error('[python] could not start:', e.message); });
    p.on('exit', (code) => {
      this.proc = null; for (const w of this.wait.values()) w.reject(new Error('python runner exited')); this.wait.clear();
      if (this.restarts++ < 20) setTimeout(() => this.start(), 3000); else this.log.error('[python] runner keeps exiting; giving up');
      if (code) this.log.error(`[python] runner exited with code ${code}`);
    });
  }
  eval(market, timeoutMs = 15000) {
    if (!this.proc) return Promise.reject(new Error('python runner not running'));
    const assets = {};
    for (const m of market.list()) assets[m.s] = { info: { name: m.n, type: m.type, sector: m.sector }, bars: m.candles.slice(-260).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]) };
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.wait.delete(id); reject(new Error(`python signals timed out after ${timeoutMs}ms`)); }, timeoutMs);
      this.wait.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ id, op: 'eval', assets }) + '\n');
    });
  }
  stop() { this.restarts = 99; this.proc?.kill(); }
}
