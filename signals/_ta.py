"""Small indicator helpers for QuantDesk Python signals (pure Python, no dependencies).
Import them in a signal file with:  from _ta import closes, sma, ema, rsi, highest, lowest
Every function returns a list aligned with its input, with None during warm-up."""


def closes(candles):
    return [c["c"] for c in candles]


def sma(values, n):
    out, s = [None] * len(values), 0.0
    for i, x in enumerate(values):
        s += x
        if i >= n:
            s -= values[i - n]
        if i >= n - 1:
            out[i] = s / n
    return out


def ema(values, n):
    out, k, e = [None] * len(values), 2 / (n + 1), None
    for i, x in enumerate(values):
        if i < n - 1:
            continue
        e = sum(values[:n]) / n if e is None else x * k + e * (1 - k)
        out[i] = e
    return out


def rsi(values, n=14):
    out, g, l = [None] * len(values), 0.0, 0.0
    for i in range(1, len(values)):
        d = values[i] - values[i - 1]
        up, dn = max(d, 0.0), max(-d, 0.0)
        if i <= n:
            g += up
            l += dn
            if i < n:
                continue
            g, l = g / n, l / n
        else:
            g, l = (g * (n - 1) + up) / n, (l * (n - 1) + dn) / n
        out[i] = 100.0 if l == 0 else 100 - 100 / (1 + g / l)
    return out


def highest(values, n):
    return [None if i < n - 1 else max(values[i - n + 1:i + 1]) for i in range(len(values))]


def lowest(values, n):
    return [None if i < n - 1 else min(values[i - n + 1:i + 1]) for i in range(len(values))]
