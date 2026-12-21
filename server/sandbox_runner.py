"""Runs a user's pasted trading-bot code in a locked-down Python process.

Started by server/sandbox.js as `python3 -I -S -B sandbox_runner.py`, a fresh process for every run,
with an empty environment, a throwaway working directory and (on Linux, when available) no network.
Reads one JSON request on stdin and writes one JSON line on stdout.

Inside the process, once setup is done:
  * an audit hook (which cannot be removed) refuses every event outside a short allowlist, so files,
    sockets, subprocesses, new imports, frame inspection and code-object tricks all fail;
  * resource limits cap CPU time and memory and forbid writing files or starting processes;
  * the user code sees a small set of modules and builtins without open() or input().

User contract (see README "Your own bot code"):
    def decide(candles, position, info):   # return "buy", "sell", None, or a dict
        ...
    or
    def signal(candles):                   # return a number: > 0 buy, < 0 sell
        ...
"""
import sys

_out = sys.stdout
_read = sys.stdin.read

import ast, bisect, cmath, collections, datetime, decimal, fractions, functools, heapq, io, itertools
import json, math, operator, random, re, statistics, string, time, types
import _strptime  # datetime.strptime imports this lazily; load it before imports are locked
try:
    import resource
except ImportError:  # Windows
    resource = None

LINE_BASE = 1_000_000  # user code is compiled with this line offset to find its lines in tracebacks
MODULES = ('math', 'statistics', 'random', 'datetime', 'collections', 'itertools', 'functools', 'json', 're',
           'heapq', 'bisect', 'decimal', 'fractions', 'operator', 'string', 'cmath', 'time')


# ---------- helpers given to user code ----------
class Bar(tuple):
    __slots__ = ()
    t = property(lambda s: s[0]); o = property(lambda s: s[1]); h = property(lambda s: s[2])
    l = property(lambda s: s[3]); c = property(lambda s: s[4]); v = property(lambda s: s[5])
    open = o; high = h; low = l; close = c; volume = v; time = t

    def __repr__(self):
        return 'Bar(t=%s, o=%s, h=%s, l=%s, c=%s, v=%s)' % tuple(self)


class Candles(list):
    """List of Bar (oldest first) with column shortcuts: candles.close, .open, .high, .low, .volume, .time."""
    __slots__ = ()
    close = property(lambda s: [b[4] for b in s]); open = property(lambda s: [b[1] for b in s])
    high = property(lambda s: [b[2] for b in s]); low = property(lambda s: [b[3] for b in s])
    volume = property(lambda s: [b[5] for b in s]); time = property(lambda s: [b[0] for b in s])
    c = close; o = open; h = high; l = low; v = volume; t = time


def _sma(xs, n):
    out, s = [None] * len(xs), 0.0
    for i, x in enumerate(xs):
        s += x
        if i >= n: s -= xs[i - n]
        if i >= n - 1: out[i] = s / n
    return out


def _ema(xs, n):
    out, k, e = [None] * len(xs), 2 / (n + 1), None
    for i, x in enumerate(xs):
        if i < n - 1: continue
        e = sum(xs[i - n + 1:i + 1]) / n if e is None else x * k + e * (1 - k)
        out[i] = e
    return out


def _rsi(xs, n=14):
    out, g, l = [None] * len(xs), 0.0, 0.0
    for i in range(1, len(xs)):
        d = xs[i] - xs[i - 1]
        up, dn = max(d, 0), max(-d, 0)
        if i <= n:
            g += up / n; l += dn / n
            if i < n: continue
        else:
            g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n
        out[i] = 100.0 if l == 0 else 100 - 100 / (1 + g / l)
    return out


def _atr(candles, n=14):
    tr = [b[2] - b[3] if i == 0 else max(b[2] - b[3], abs(b[2] - candles[i - 1][4]), abs(b[3] - candles[i - 1][4]))
          for i, b in enumerate(candles)]
    out, a = [None] * len(tr), None
    for i, x in enumerate(tr):
        if i < n - 1: continue
        a = sum(tr[:n]) / n if a is None else (a * (n - 1) + x) / n
        out[i] = a
    return out


def _stdev(xs, n):
    out = [None] * len(xs)
    for i in range(n - 1, len(xs)):
        w = xs[i - n + 1:i + 1]; m = sum(w) / n
        out[i] = (sum((x - m) ** 2 for x in w) / n) ** 0.5
    return out


def _roll(xs, n, f):
    return [None if i < n - 1 else f(xs[i - n + 1:i + 1]) for i in range(len(xs))]


def _cross(a, b, up):
    def val(x, i): return x[i] if isinstance(x, (list, tuple)) else x
    if len(a if isinstance(a, (list, tuple)) else b) < 2: return False
    a0, a1, b0, b1 = val(a, -2), val(a, -1), val(b, -2), val(b, -1)
    if None in (a0, a1, b0, b1): return False
    return (a0 <= b0 and a1 > b1) if up else (a0 >= b0 and a1 < b1)


def _macd(xs, fast=12, slow=26, sig=9):
    f, s = _ema(xs, fast), _ema(xs, slow)
    line = [None if a is None or b is None else a - b for a, b in zip(f, s)]
    start = next((i for i, x in enumerate(line) if x is not None), len(line))
    tail = _ema(line[start:], sig) if len(line) - start >= sig else [None] * (len(line) - start)
    signal = [None] * start + tail
    hist = [None if a is None or b is None else a - b for a, b in zip(line, signal)]
    return line, signal, hist


def _bollinger(xs, n=20, k=2.0):
    m, sd = _sma(xs, n), _stdev(xs, n)
    up = [None if a is None else a + k * b for a, b in zip(m, sd)]
    lo = [None if a is None else a - k * b for a, b in zip(m, sd)]
    return up, m, lo


def _roc(xs, n=10):
    return [None if i < n or not xs[i - n] else xs[i] / xs[i - n] - 1 for i in range(len(xs))]


ta = types.ModuleType('ta', 'Indicator helpers. Each takes a list (or candles) and returns a list aligned to it, None during warm-up.')
for _k, _f in dict(sma=_sma, ema=_ema, rsi=_rsi, atr=_atr, stdev=_stdev, macd=_macd, bollinger=_bollinger, roc=_roc,
                   highest=lambda xs, n: _roll(xs, n, max), lowest=lambda xs, n: _roll(xs, n, min),
                   crossover=lambda a, b: _cross(a, b, True), crossunder=lambda a, b: _cross(a, b, False)).items():
    setattr(ta, _k, _f)

_mods = {name: sys.modules[name] for name in MODULES}
_mods['ta'] = ta


def _import(name, globals=None, locals=None, fromlist=(), level=0):
    root = name.partition('.')[0]
    if level or root not in _mods:
        raise ImportError("module '%s' is not available here. You can import: %s" % (name, ', '.join(sorted(_mods))))
    if '.' in name:
        raise ImportError("import '%s' directly" % root)
    return _mods[root]


def _builtins(printer):
    import builtins
    b = {k: v for k, v in vars(builtins).items() if k not in (
        'open', 'input', 'breakpoint', 'help', 'exit', 'quit', 'copyright', 'credits', 'license', '__loader__', '__spec__')}
    b['__import__'] = _import
    b['print'] = printer
    return b


# ---------- running the user's functions ----------
class UserError(Exception):
    pass


def _where(tb):
    line = None
    while tb is not None:  # deepest traceback entry that is in the user's code
        if tb.tb_lineno > LINE_BASE: line = tb.tb_lineno - LINE_BASE
        tb = tb.tb_next
    return line


def _describe(e):
    if isinstance(e, SyntaxError):
        ln = e.lineno or 0
        ln = ln - LINE_BASE if ln > LINE_BASE else ln
        return 'SyntaxError on line %d: %s' % (ln, e.msg) if ln > 0 else 'SyntaxError: %s' % e.msg
    if isinstance(e, MemoryError):
        return 'MemoryError: the code used too much memory'
    if isinstance(e, RecursionError):
        return 'RecursionError: too many nested calls'
    ln = _where(e.__traceback__)
    msg = '%s: %s' % (type(e).__name__, e) if str(e) else type(e).__name__
    return ('Line %d: %s' % (ln, msg)) if ln else msg


def _num(x, lo=0.0, hi=1e15):
    try:
        x = float(x)
    except (TypeError, ValueError, OverflowError):
        return None
    return x if lo < x < hi and x == x else None


def _normalize(r, holding):
    """User return value -> {'action': 'buy'|'sell'|None, 'stop', 'target', 'size'}."""
    stop = target = size = None
    if isinstance(r, dict):
        stop, target, size = _num(r.get('stop')), _num(r.get('target')), _num(r.get('size'), 0.0, 1.0000001)
        r = r.get('action')
    if r is None or r is False:
        action = None
    elif isinstance(r, str):
        a = r.strip().lower()
        if a in ('buy', 'long', 'enter'): action = 'buy'
        elif a in ('sell', 'exit', 'close', 'flat'): action = 'sell'
        elif a in ('', 'hold', 'none', 'wait'): action = None
        else: raise UserError('decide() returned %r: use "buy", "sell" or None' % r[:30])
    elif isinstance(r, (int, float)) and not isinstance(r, bool):
        action = 'buy' if r > 0 else 'sell' if r < 0 else None
    else:
        raise UserError('decide() returned %s: use "buy", "sell", None or a dict like {"action": "buy", "stop": 95}' % type(r).__name__)
    if action == 'buy' and holding: action = None
    if action == 'sell' and not holding: action = None
    return {'action': action, 'stop': stop, 'target': target, 'size': size}


def _load(code, printer):
    tree = ast.parse(code, '<your code>')
    ast.increment_lineno(tree, LINE_BASE)
    compiled = compile(tree, '<your code>', 'exec')
    g = {'__builtins__': _builtins(printer), '__name__': 'strategy', 'ta': ta}
    return compiled, g


def _entry(g):
    d, s = g.get('decide'), g.get('signal')
    if callable(d): return lambda c, p, i: d(c, p, i)
    if callable(s): return lambda c, p, i: s(c)
    raise UserError('Define decide(candles, position, info) or signal(candles)')


def _candles(rows):
    return Candles(Bar((float(r[0]), float(r[1]), float(r[2]), float(r[3]), float(r[4]), float(r[5]))) for r in rows)


def _state(x):
    try:
        s = json.dumps(x)
    except (TypeError, ValueError):
        raise UserError('info["state"] must hold only numbers, text, lists and dicts')
    if len(s) > 20000: raise UserError('info["state"] is larger than 20 KB')
    return json.loads(s)


def run_live(req, entry, prints):
    out = {}
    for sym, a in req['symbols'].items():
        info = dict(a.get('info') or {}); info['symbol'] = sym; info['state'] = a.get('state') or {}
        pos = a.get('position')
        try:
            d = _normalize(entry(_candles(a['bars']), pos, info), bool(pos))
            d['state'] = _state(info.get('state'))
            out[sym] = d
        except Exception as e:
            out[sym] = {'error': _describe(e)}
    return {'decisions': out}


def run_test(req, entry, prints):
    bars = _candles(req['bars'])
    n, warm = len(bars), max(30, min(int(req.get('warmup', 60)), len(bars) // 3))
    cash0 = cash = float(req.get('cash', 10000)); fee = 0.001
    risk, crypto = float(req.get('riskPct', 1)) / 100, req.get('type') == 'crypto'
    atr = _atr(bars, 14)
    info = dict(req.get('info') or {}); info['state'] = {}
    pos, pending, trades, curve, errors, decisions = None, None, [], [], [], 0
    peak, maxdd = cash0, 0.0

    def close(price, reason, i):
        nonlocal cash, pos
        cash += pos['qty'] * price * (1 - fee)
        pnl = (price * (1 - fee) - pos['avg'] * (1 + fee)) * pos['qty']
        trades.append({'entry': pos['avg'], 'exit': price, 'qty': pos['qty'], 'pnl': pnl, 'ret': price / pos['avg'] - 1,
                       'in': bars[pos['i']][0], 'out': bars[i][0], 'bars': i - pos['i'], 'reason': reason})
        pos = None

    for i in range(warm, n):
        b = bars[i]
        if pending is not None:  # act on yesterday's decision at today's open
            d, pending = pending, None
            if d['action'] == 'sell' and pos:
                close(b[1], 'your code: sell', i)
            elif d['action'] == 'buy' and not pos:
                px = b[1]; a = atr[i - 1] or px * 0.02
                stop = d['stop'] if d['stop'] and d['stop'] < px else None
                target = d['target'] if d['target'] and d['target'] > px else None
                if d['size']:
                    qty = cash * d['size'] / px
                else:
                    qty = min(cash * risk / max(px - (stop or px - 2 * a), px * 0.001), cash / px)
                qty = min(qty, cash * 0.98 / px)
                qty = math.floor(qty * 1e4) / 1e4 if crypto else math.floor(qty)
                if qty * px >= 10:
                    cash -= qty * px * (1 + fee)
                    pos = {'qty': qty, 'avg': px, 'stop': stop, 'target': target, 'i': i}
        if pos:  # stop and target are checked within each bar (stop first if both are touched)
            if pos['stop'] and b[3] <= pos['stop']: close(min(b[1], pos['stop']), 'stop loss', i)
            elif pos['target'] and b[2] >= pos['target']: close(max(b[1], pos['target']), 'take profit', i)
        eq = cash + (pos['qty'] * b[4] if pos else 0)
        peak = max(peak, eq); maxdd = max(maxdd, 1 - eq / peak)
        curve.append([b[0], round(eq, 2)])
        if i == n - 1: break
        p = None if not pos else {'qty': pos['qty'], 'avg': pos['avg'], 'stop': pos['stop'], 'target': pos['target'], 'bars_held': i - pos['i']}
        try:
            info['cash'], info['equity'] = cash, eq
            d = _normalize(entry(Candles(bars[:i + 1]), p, info), bool(pos))
            if d['action']: decisions += 1
            pending = d
            if pos and d['action'] is None:  # a dict with a new stop/target while holding moves them
                if d['stop'] and d['stop'] < b[4]: pos['stop'] = d['stop']
                if d['target'] and d['target'] > b[4]: pos['target'] = d['target']
        except Exception as e:
            msg = _describe(e)
            if msg not in errors: errors.append(msg)
            if len(errors) >= 5 or isinstance(e, (SyntaxError, MemoryError, RecursionError)): break
    if pos: close(bars[-1][4], 'end of test', n - 1)
    eq = cash
    rets = [curve[k][1] / curve[k - 1][1] - 1 for k in range(1, len(curve)) if curve[k - 1][1]]
    sd = statistics.pstdev(rets) if len(rets) > 1 else 0
    per_year = 365 if crypto else 252
    step = max(1, len(curve) // 200)
    return {
        'trades': trades[-200:], 'curve': curve[::step] + ([curve[-1]] if curve and (len(curve) - 1) % step else []),
        'errors': errors, 'decisions': decisions,
        'metrics': {'ret': eq / cash0 - 1, 'buyHold': bars[-1][4] / bars[warm][4] - 1, 'maxDD': maxdd, 'trades': len(trades),
                    'winRate': (sum(1 for t in trades if t['pnl'] > 0) / len(trades)) if trades else 0,
                    'sharpe': (statistics.fmean(rets) / sd * per_year ** 0.5) if sd else 0, 'bars': n - warm},
    }


def _limits(cpu, mem):
    if resource is None: return
    def cap(kind, v):
        try:
            soft, hard = resource.getrlimit(kind)
            v = v if hard == resource.RLIM_INFINITY else min(v, hard)
            resource.setrlimit(kind, (v, v))
        except (ValueError, OSError):
            pass
    cap(resource.RLIMIT_CPU, cpu)
    cap(resource.RLIMIT_AS, mem)
    cap(resource.RLIMIT_FSIZE, 0)
    cap(resource.RLIMIT_NOFILE, 8)
    if hasattr(resource, 'RLIMIT_NPROC'): cap(resource.RLIMIT_NPROC, 0)
    if hasattr(resource, 'RLIMIT_CORE'): cap(resource.RLIMIT_CORE, 0)


def _lock():
    # Everything the sandbox relies on lives in this hook's defaults; the hook is referenced only by the
    # interpreter, and frames are unreachable from user code, so it cannot be changed or removed.
    allowed = frozenset(('exec', 'compile', 'builtins.id', 'time.sleep', 'random.seed', 'array.__new__',
                         'sys._getframemodulename', 'sys.excepthook', 'sys.unraisablehook',
                         'cpython._PySys_ClearAuditHooks', 'cpython.PyInterpreterState_Clear'))

    def hook(event, args, allowed=allowed, err=PermissionError):
        if event not in allowed:
            raise err('not allowed in bot code (' + event + ')')
    sys.addaudithook(hook)


def main():
    req = json.loads(_read())
    prints = []

    def printer(*a, sep=' ', end='\n', **_):
        if len(prints) < 200:
            prints.append(sep.join(str(x) for x in a)[:500])

    code = req.get('code', '')
    _limits(int(req.get('cpu', 5)), int(req.get('mem', 512)) * 1024 * 1024)
    _lock()
    res = {}
    try:
        compiled, g = _load(code, printer)
        exec(compiled, g)
        entry = _entry(g)
        res = run_test(req, entry, prints) if req.get('mode') == 'test' else run_live(req, entry, prints)
    except Exception as e:
        res = {'error': _describe(e)}
    res['prints'] = prints
    try:
        line = json.dumps(res, default=str)
    except Exception as e:
        line = json.dumps({'error': 'could not send results: %s' % e, 'prints': prints[:20]})
    _out.write('\n' + line + '\n')
    _out.flush()


main()
