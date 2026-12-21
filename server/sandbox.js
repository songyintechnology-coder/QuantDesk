// Runs users' pasted bot code (Python) in server/sandbox_runner.py: a fresh, locked-down process per run.
// Layers, strongest first, each used when this machine supports it:
//   no network (Linux `unshare -rn`), the unprivileged "nobody" user when the server runs as root,
//   an empty environment and a throwaway working directory, CPU/memory/file/process limits,
//   and inside Python an audit hook that refuses files, sockets, subprocesses and new imports.
// For a public multi-user server, also run QuantDesk itself in a container (see README).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sandbox_runner.py');
export const MAX_CODE = 50_000;

export class Sandbox {
  constructor({ bin = 'python3', log = console, maxConcurrent = 4 } = {}) {
    Object.assign(this, { bin, log, maxConcurrent, active: 0, queue: [], mode: null, ready: null, problem: null });
  }

  // Try the strongest isolation first and keep the first one that works here.
  init() {
    if (this.ready) return this.ready;
    const root = process.getuid?.() === 0, linux = process.platform === 'linux';
    const options = [
      linux && root && { unshare: true, nobody: true, name: 'no network, nobody user' },
      linux && { unshare: true, nobody: false, name: 'no network' },
      root && { unshare: false, nobody: true, name: 'nobody user' },
      { unshare: false, nobody: false, name: 'basic' },
    ].filter(Boolean);
    return (this.ready = (async () => {
      let last = '';
      for (const o of options) {
        try {
          const r = await this.exec({ mode: 'live', code: 'def decide(c, p, i):\n    return None', symbols: {} }, 8000, o);
          if (r.decisions) { this.mode = o; this.log.log?.(`[sandbox] bot code sandbox ready (${o.name})`); return true; }
          last = r.error || 'no result';
        } catch (e) { last = e.message; if (e.code === 'ENOENT' && !o.unshare) break; }
      }
      this.problem = /ENOENT|not found/.test(last) ? `Python 3 was not found ("${this.bin}"). Install it or set PYTHON_BIN.` : `The code sandbox could not start: ${last}`;
      this.log.error?.(`[sandbox] ${this.problem}`);
      return false;
    })());
  }

  async run(req, timeoutMs) {
    if (!(await this.init())) throw new Error(this.problem);
    if (this.active >= this.maxConcurrent) await new Promise((r) => this.queue.push(r));
    this.active++;
    try { return await this.exec(req, timeoutMs, this.mode); }
    finally { this.active--; this.queue.shift()?.(); }
  }

  exec(req, timeoutMs, mode) {
    return new Promise((resolve, reject) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-code-'));
      const args = ['-I', '-S', '-B', RUNNER], opts = { cwd: dir, env: { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'C.UTF-8' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true };
      if (mode.nobody) { fs.chmodSync(dir, 0o777); opts.uid = 65534; opts.gid = 65534; }
      const p = mode.unshare ? spawn('unshare', ['-rn', this.bin, ...args], opts) : spawn(this.bin, args, opts);
      let out = '', err = '', done = false, killed = false;
      const finish = (fn) => { if (done) return; done = true; clearTimeout(timer); fs.rm(dir, { recursive: true, force: true }, () => {}); fn(); };
      const timer = setTimeout(() => { killed = true; p.kill('SIGKILL'); }, timeoutMs);
      p.stdout.on('data', (d) => { out += d; if (out.length > 4e6) { killed = true; p.kill('SIGKILL'); } });
      p.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
      p.on('error', (e) => finish(() => reject(e)));
      p.on('close', (code, signal) => finish(() => {
        const line = out.trim().split('\n').at(-1);
        try { const r = JSON.parse(line); if (r && typeof r === 'object') return resolve(r); } catch {}
        if (killed || signal === 'SIGKILL' || signal === 'SIGXCPU') return resolve({ error: 'Your code took too long (time limit reached). Check for endless loops.', prints: [] });
        if (/MemoryError/.test(err)) return resolve({ error: 'MemoryError: the code used too much memory', prints: [] });
        reject(new Error((err.trim().split('\n').at(-1) || `exited with ${signal || code}`).slice(0, 300)));
      }));
      p.stdin.on('error', () => {});
      p.stdin.end(JSON.stringify(req));
    });
  }

  // One evaluation for a running bot: decisions for each of its symbols.
  live(code, symbols) { return this.run({ mode: 'live', code, symbols, cpu: 4, mem: 512 }, 10_000); }
  // A bar-by-bar test of the code on one symbol's history.
  test(code, { bars, info, type, cash = 10000, riskPct = 1 }) { return this.run({ mode: 'test', code, bars, info, type, cash, riskPct, cpu: 12, mem: 768 }, 20_000); }
}

// NAME = "My bot" at the top of the code labels the bot.
export const codeName = (code) => (/^\s*NAME\s*=\s*(['"])(.{1,40}?)\1/m.exec(code)?.[2] || '').trim();
export const barsOf = (m, n = 260) => m.candles.slice(-n).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]);
