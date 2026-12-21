"""QuantDesk Python signal runner.

Long-lived worker started by the Node server. It loads every *.py file in the signals
folder that defines a ``signal`` function, and answers JSON-line requests on stdin:

  {"id": 1, "op": "eval", "assets": {"AAPL": {"info": {...}, "bars": [[t,o,h,l,c,v], ...]}}}

with {"id": 1, "plugins": [...], "values": {"py:<name>": {"AAPL": 1}}}.
Files are reloaded automatically when they change. Files starting with "_" are helpers.
"""
import importlib.util
import inspect
import json
import os
import signal as _os_signal
import sys
import traceback

DIR = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "signals")
BUDGET_S = float(os.environ.get("PY_SIGNAL_BUDGET_S", "2"))  # max seconds per plugin per evaluation
sys.path.insert(0, DIR)
plugins = {}  # stem -> dict(mtime, module, error)


class Budget(Exception):
    pass


HAS_ALARM = hasattr(_os_signal, "SIGALRM") and hasattr(_os_signal, "setitimer")


def _alarm(*_):
    raise Budget(f"took longer than {BUDGET_S}s")


def load():
    seen = set()
    for fn in sorted(os.listdir(DIR)):
        if not fn.endswith(".py") or fn.startswith("_"):
            continue
        stem, path = fn[:-3], os.path.join(DIR, fn)
        seen.add(stem)
        mtime = os.path.getmtime(path)
        if stem in plugins and plugins[stem]["mtime"] == mtime:
            continue
        entry = {"mtime": mtime, "module": None, "error": None, "nargs": 1}
        try:
            spec = importlib.util.spec_from_file_location(f"qd_signal_{stem}", path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            fn_ = getattr(mod, "signal", None)
            if not callable(fn_):
                raise TypeError("defines no signal(candles) function")
            entry["module"] = mod
            entry["nargs"] = len(inspect.signature(fn_).parameters)
        except Exception as e:  # report and keep going
            entry["error"] = f"load failed: {type(e).__name__}: {e}"
        plugins[stem] = entry
    for stem in list(plugins):
        if stem not in seen:
            del plugins[stem]


def norm(v):
    if isinstance(v, (list, tuple)):
        v = v[-1] if v else None
    if v is None:
        return None
    if isinstance(v, str):
        v = {"buy": 1, "long": 1, "sell": -1, "short": -1}.get(v.lower(), 0)
    v = float(v)
    return 1 if v > 0 else -1 if v < 0 else 0


def evaluate(assets):
    load()
    meta, values = [], {}
    for stem, p in plugins.items():
        mod = p["module"]
        pid = "py:" + stem
        info = {"id": pid, "name": getattr(mod, "NAME", stem.replace("_", " ").capitalize()) if mod else stem,
                "desc": getattr(mod, "DESCRIPTION", "") if mod else "", "lang": "python", "error": p["error"]}
        meta.append(info)
        if not mod:
            continue
        only = set(getattr(mod, "SYMBOLS", []) or [])
        out = {}
        if HAS_ALARM:  # per-plugin time budget (not available on Windows; QuantDesk's overall timeout still applies)
            _os_signal.signal(_os_signal.SIGALRM, _alarm)
            _os_signal.setitimer(_os_signal.ITIMER_REAL, BUDGET_S)
        try:
            for sym, a in assets.items():
                if only and sym not in only:
                    continue
                candles = [dict(t=b[0], o=b[1], h=b[2], l=b[3], c=b[4], v=b[5]) for b in a["bars"]]
                try:
                    res = mod.signal(candles, {**a["info"], "symbol": sym}) if p["nargs"] >= 2 else mod.signal(candles)
                    n = norm(res)
                    if n is not None:
                        out[sym] = n
                except Budget:
                    raise
                except Exception as e:
                    info["error"] = f"{sym}: {type(e).__name__}: {e}"
        except Budget as e:
            info["error"] = str(e)
        finally:
            if HAS_ALARM:
                _os_signal.setitimer(_os_signal.ITIMER_REAL, 0)
        values[pid] = out
    return meta, values


def main():
    for line in sys.stdin:
        if not line.strip():
            continue
        req = json.loads(line)
        try:
            if req.get("op") == "eval":
                meta, values = evaluate(req.get("assets", {}))
                resp = {"id": req["id"], "plugins": meta, "values": values}
            else:
                resp = {"id": req.get("id"), "error": "unknown op"}
        except Exception:
            resp = {"id": req.get("id"), "error": traceback.format_exc(limit=3)}
        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
