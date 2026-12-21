"""Example: 20-day breakout confirmed by volume, using the optional ``info`` argument."""
from _ta import highest, lowest, sma

NAME = "Volume breakout (Python)"
DESCRIPTION = "Close beyond the prior 20-day high or low on at least 1.5x average volume (1.3x for crypto)."


def signal(candles, info):
    c = [b["c"] for b in candles]
    hi, lo = highest([b["h"] for b in candles], 20), lowest([b["l"] for b in candles], 20)
    vol = [b["v"] for b in candles]
    avg = sma(vol, 20)
    if avg[-2] is None:
        return None
    need = 1.3 if info["type"] == "crypto" else 1.5
    # today's bar is still forming, so compare yesterday's full bar to the range before it
    loud = vol[-2] >= need * avg[-3]
    if c[-2] > hi[-3] and loud:
        return "buy"
    if c[-2] < lo[-3] and loud:
        return "sell"
    return 0
