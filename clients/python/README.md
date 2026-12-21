# quantdesk (Python client)

Fetch QuantDesk trading signals, stream them live and act on them in your own Python code.
Standard library only; Python 3.8+.

```bash
pip install ./clients/python          # from the QuantDesk repository
export QUANTDESK_URL=https://your-quantdesk.example
export QUANTDESK_API_KEY=qd_...       # create one in the app: Trading signals > Python API
```

```python
from quantdesk import Client

qd = Client()                                         # or Client(api_key=..., base_url=...)

for s in qd.signals(active=True, min_confidence=70):  # open signals, newest first
    print(s.symbol, s.side, s.entry, s.stop, s.target, s.confidence, f"{s.ret:+.2%}")

for s in qd.stream_signals(min_confidence=70, symbols=["NVDA", "BTC"]):   # live, blocks
    if s.is_buy:
        print("buy", s.symbol, "risk/reward", round(s.risk_reward, 2))
```

| Method | Returns |
|---|---|
| `signals(active=None, min_confidence=0, symbols=None, since=None, limit=150)` | `list[Signal]` |
| `stream_signals(min_confidence=0, symbols=None, sides=("long","short"), include_updates=False)` | live `Signal` iterator |
| `on_signal(callback, **filters)` | calls `callback(signal)` for each new signal |
| `stream(events=(...))` | raw `(event, data)` iterator: `signal`, `signalUpdate`, `tick`, `news`, `opportunities`, `activity` |
| `signal_stats()`, `triggers()` | track record; signal sources (Python ones have `lang == "python"`) |
| `asset(symbol)`, `opportunities()`, `backtest(symbol, strategy, params, **options)`, `me()` | other data |

`Signal` fields: `id, symbol, name, asset_type, side ("long"/"short"), trigger, trigger_name, entry, stop, target,
confidence (0-100), status (active/target/stopped/expired/exited), ret, reasons, time, closed_at, exit`, plus
`is_buy`, `is_active`, `risk_reward`.

API keys need the Pro plan or higher. Errors raise `QuantDeskError` (`.status == 402` means the plan needs upgrading).
See `examples/` for a live watcher and a CSV export.
