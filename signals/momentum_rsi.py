"""Example QuantDesk signal written in Python.

A signal file needs one function, ``signal(candles)`` or ``signal(candles, info)``:
  candles  list of daily bars, oldest first: {"t": ms, "o", "h", "l", "c", "v"} (last ~260 days;
           the last bar is today's and still forming)
  info     {"symbol": "NVDA", "type": "stock" | "crypto", "name": "Nvidia", "sector": ...}
Return 1 (bullish), -1 (bearish) or 0 (no view) for the latest bar. "buy"/"sell" strings,
a list (last value is used) or None (skip this asset) also work.

QuantDesk turns a change in your output into a signal once it has held for 3 checks, then adds
entry, ATR stop/target and confidence, tracks the outcome, sends alerts and lets bots trade it.
Optional: NAME, DESCRIPTION, and SYMBOLS = ["AAPL", ...] to limit which assets it runs on.
"""
from _ta import closes, ema, rsi

NAME = "Momentum + RSI (Python)"
DESCRIPTION = "Bullish when price is above its 50-day EMA, the EMA is rising and RSI(14) is between 50 and 70; bearish in the mirror case."


def signal(candles):
    c = closes(candles)
    e, r = ema(c, 50), rsi(c, 14)
    if e[-1] is None or e[-6] is None or r[-1] is None:
        return None
    rising = e[-1] > e[-6]
    if c[-1] > e[-1] and rising and 50 < r[-1] < 70:
        return 1
    if c[-1] < e[-1] and not rising and 30 < r[-1] < 50:
        return -1
    return 0
