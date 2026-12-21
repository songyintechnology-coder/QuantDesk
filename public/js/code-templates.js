// Starting points for "Code(Python)" bots. Users paste or edit these in the bot form.
export const CODE_HELP = String.raw`decide(candles, position, info) runs for each symbol every few seconds.

candles   bars, oldest first. candles[-1].close is the latest price.
          Columns: candles.close, .open, .high, .low, .volume, .time (lists)
          One bar: bar.o .h .l .c .v .t (or .open .high .low .close .volume .time)
position  None when the bot holds none, else {"qty", "avg", "stop", "target"}
info      {"symbol", "name", "type", "cash", "equity", "state"}
          info["state"] is your own dict, kept between runs (numbers, text, lists, dicts)

Return    "buy", "sell", None (do nothing), or a dict:
          {"action": "buy", "stop": 95.0, "target": 120.0, "size": 0.25}
          stop/target: prices the bot sells at (otherwise its ATR stop and take profit)
          size: fraction of the bot's equity (otherwise sized by risk per trade)
          While holding, {"action": "hold", "stop": ...} moves the stop or target.
          Or define signal(candles) returning a number: above 0 buys, below 0 sells.

ta        sma(xs, n)  ema(xs, n)  rsi(xs, n=14)  atr(candles, n=14)  stdev(xs, n)
          highest(xs, n)  lowest(xs, n)  roc(xs, n)  macd(xs) -> (line, signal, hist)
          bollinger(xs, n=20, k=2) -> (upper, middle, lower)
          crossover(a, b)  crossunder(a, b)   (lists or a number)
          Each returns a list aligned to the input, None while warming up.
import    math statistics random datetime collections itertools functools json re
          heapq bisect decimal fractions operator string cmath time
print()   shows up in the test results and the bot's event log.

The code runs in a sandbox: no files, network, other modules or programs,
with time and memory limits. Long only.`;

export const CODE_TEMPLATES = [
  { name: 'Moving average crossover', code: String.raw`NAME = "SMA crossover"

def decide(candles, position, info):
    close = candles.close
    fast = ta.sma(close, 10)
    slow = ta.sma(close, 30)
    if position is None and ta.crossover(fast, slow):
        return "buy"
    if position and ta.crossunder(fast, slow):
        return "sell"
    return None
` },
  { name: 'RSI dip buyer with stop and target', code: String.raw`NAME = "RSI dip buyer"

def decide(candles, position, info):
    rsi = ta.rsi(candles.close, 14)[-1]
    trend = ta.sma(candles.close, 100)[-1]
    price = candles[-1].close
    if rsi is None or trend is None:
        return None  # not enough history yet
    if position is None and price > trend and rsi < 35:
        return {"action": "buy", "stop": price * 0.94, "target": price * 1.08}
    if position and rsi > 65:
        return "sell"
    return None
` },
  { name: 'Breakout with trailing stop', code: String.raw`NAME = "Breakout"

def decide(candles, position, info):
    high20 = ta.highest(candles.high, 20)
    atr = ta.atr(candles, 14)[-1]
    price = candles[-1].close
    if atr is None or high20[-2] is None:
        return None
    if position is None and price > high20[-2]:
        return {"action": "buy", "stop": price - 2 * atr, "target": price + 5 * atr}
    if position:
        new_stop = price - 2 * atr  # trail the stop up, never down
        if new_stop > (position["stop"] or 0):
            return {"action": "hold", "stop": new_stop}
    return None
` },
  { name: 'Blank', code: String.raw`NAME = "My bot"

def decide(candles, position, info):
    price = candles[-1].close
    # your rules here
    return None
` },
];

// NAME = "..." at the top labels the bot (same rule as the server).
export const codeName = (code) => (/^\s*NAME\s*=\s*(['"])(.{1,40}?)\1/m.exec(code || '')?.[2] || '').trim();
