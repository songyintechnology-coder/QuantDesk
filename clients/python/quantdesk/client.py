"""QuantDesk API client (standard library only).

    from quantdesk import Client
    qd = Client(api_key="qd_...", base_url="https://your-quantdesk.example")
    for s in qd.signals(active=True, min_confidence=70):
        print(s)
    for s in qd.stream_signals(min_confidence=70):   # blocks, yields new signals live
        print("NEW", s)
"""
from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable, Dict, Iterable, Iterator, List, Optional, Tuple


class QuantDeskError(Exception):
    """Raised when the API returns an error. ``status`` is the HTTP status (402 = plan upgrade needed)."""

    def __init__(self, message: str, status: int = 0):
        super().__init__(message)
        self.status = status


def _ts(ms: Optional[float]) -> Optional[datetime]:
    return None if ms is None else datetime.fromtimestamp(ms / 1000, tz=timezone.utc)


@dataclass
class Signal:
    id: str
    symbol: str
    name: str
    asset_type: str
    side: str  # "long" (buy) or "short" (sell)
    trigger: str  # e.g. "sma_cross" or "py:momentum_rsi"
    trigger_name: str
    entry: float
    stop: float
    target: float
    confidence: int  # 0-100
    status: str  # active | target | stopped | expired | exited
    ret: float  # return so far (active) or final return (closed), e.g. 0.034 = +3.4%
    reasons: List[str] = field(default_factory=list)
    time: Optional[datetime] = None
    closed_at: Optional[datetime] = None
    exit: Optional[float] = None
    raw: dict = field(default_factory=dict, repr=False)

    @property
    def is_buy(self) -> bool:
        return self.side == "long"

    @property
    def is_active(self) -> bool:
        return self.status == "active"

    @property
    def risk_reward(self) -> float:
        risk = abs(self.entry - self.stop)
        return abs(self.target - self.entry) / risk if risk else 0.0

    @classmethod
    def from_api(cls, d: dict) -> "Signal":
        return cls(id=d["id"], symbol=d["s"], name=d.get("n", d["s"]), asset_type=d.get("type", ""), side=d["side"],
                   trigger=d["trigger"], trigger_name=d.get("triggerName", d["trigger"]), entry=d["entry"], stop=d["stop"],
                   target=d["target"], confidence=d["confidence"], status=d["status"], ret=d.get("ret", 0.0),
                   reasons=d.get("reasons", []), time=_ts(d.get("t")), closed_at=_ts(d.get("closedAt")), exit=d.get("exit"), raw=d)

    def __str__(self) -> str:
        return (f"{'BUY ' if self.is_buy else 'SELL'} {self.symbol:<5} @ {self.entry:,.4g}  stop {self.stop:,.4g}  "
                f"target {self.target:,.4g}  conf {self.confidence:>2}  [{self.trigger_name}]  {self.status} {self.ret:+.2%}")


class Client:
    """Talks to a QuantDesk server. Create an API key under Trading signals > Python API in the app.

    ``api_key`` and ``base_url`` default to the QUANTDESK_API_KEY and QUANTDESK_URL environment variables.
    """

    def __init__(self, api_key: Optional[str] = None, base_url: Optional[str] = None, timeout: float = 30):
        self.api_key = api_key or os.environ.get("QUANTDESK_API_KEY")
        self.base_url = (base_url or os.environ.get("QUANTDESK_URL") or "http://localhost:3000").rstrip("/")
        self.timeout = timeout
        if not self.api_key:
            raise QuantDeskError("No API key: pass api_key= or set QUANTDESK_API_KEY")

    # ---------- low level ----------
    def _request(self, method: str, path: str, params: Optional[dict] = None, body: Optional[dict] = None):
        url = f"{self.base_url}/api/{path}"
        if params:
            q = {k: v for k, v in params.items() if v is not None}
            if q:
                url += "?" + urllib.parse.urlencode(q)
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers={
            "x-api-key": self.api_key, "content-type": "application/json", "user-agent": "quantdesk-python/0.1"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                return json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read().decode()).get("error", e.reason)
            except Exception:
                msg = e.reason
            raise QuantDeskError(f"{e.code}: {msg}", e.code) from None
        except urllib.error.URLError as e:
            raise QuantDeskError(f"Cannot reach {self.base_url}: {e.reason}") from None

    # ---------- signals ----------
    def signals(self, active: Optional[bool] = None, min_confidence: int = 0, symbols: Optional[Iterable[str]] = None,
                since: Optional[datetime] = None, limit: int = 150) -> List[Signal]:
        """Recent signals, newest first. ``active=True`` returns only open signals."""
        r = self._request("GET", "signals", {
            "active": "1" if active else None, "min": min_confidence or None, "limit": limit,
            "symbol": ",".join(s.upper() for s in symbols) if symbols else None,
            "since": int(since.timestamp() * 1000) if since else None})
        out = [Signal.from_api(d) for d in r["items"]]
        return [s for s in out if s.status != "active"] if active is False else out

    def signal_stats(self) -> dict:
        """Track record: overall win rate and average return, plus a row per trigger."""
        return self._request("GET", "signals")["stats"]

    def triggers(self) -> List[dict]:
        """Every signal source, including Python ones (``lang == "python"``)."""
        return self._request("GET", "signals")["triggers"]

    def stream(self, events: Tuple[str, ...] = ("signal", "signalUpdate"), reconnect: bool = True) -> Iterator[Tuple[str, dict]]:
        """Yield ``(event, data)`` from the live event stream. Events include signal, signalUpdate, tick, news,
        opportunities and activity. Reconnects automatically unless ``reconnect=False``."""
        url = f"{self.base_url}/api/stream?" + urllib.parse.urlencode({"token": self.api_key})
        delay = 1.0
        while True:
            try:
                req = urllib.request.Request(url, headers={"accept": "text/event-stream", "user-agent": "quantdesk-python/0.1"})
                with urllib.request.urlopen(req, timeout=90) as r:
                    delay, ev, data = 1.0, None, []
                    for raw in r:
                        line = raw.decode("utf-8").rstrip("\r\n")
                        if not line:
                            if ev and data and (not events or ev in events):
                                yield ev, json.loads("\n".join(data))
                            ev, data = None, []
                        elif line.startswith("event:"):
                            ev = line[6:].strip()
                        elif line.startswith("data:"):
                            data.append(line[5:].lstrip())
            except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as e:
                if not reconnect:
                    raise QuantDeskError(f"Stream disconnected: {e}") from None
            if not reconnect:
                return
            time.sleep(delay)
            delay = min(delay * 2, 30)

    def stream_signals(self, min_confidence: int = 0, symbols: Optional[Iterable[str]] = None, sides: Iterable[str] = ("long", "short"),
                       include_updates: bool = False) -> Iterator[Signal]:
        """Yield new signals as they fire (and status changes if ``include_updates``). Needs a plan with real-time signals."""
        want = {s.upper() for s in symbols} if symbols else None
        for ev, d in self.stream(("signal", "signalUpdate") if include_updates else ("signal",)):
            s = Signal.from_api(d)
            if s.confidence >= min_confidence and s.side in sides and (want is None or s.symbol in want):
                yield s

    def on_signal(self, callback: Callable[[Signal], None], **filters) -> None:
        """Call ``callback(signal)`` for every new signal that passes ``filters`` (see stream_signals). Blocks forever."""
        for s in self.stream_signals(**filters):
            callback(s)

    # ---------- other data ----------
    def me(self) -> dict:
        return self._request("GET", "me")["user"]

    def asset(self, symbol: str, bars: int = 260) -> dict:
        """Candles, indicators, the 0-100 factor scores and news for one symbol."""
        return self._request("GET", f"asset/{symbol.upper()}", {"bars": bars})

    def opportunities(self) -> List[dict]:
        return self._request("GET", "snapshot")["opps"]["items"]

    def backtest(self, symbol: str, strategy: str = "sma_cross", params: Optional[Dict[str, float]] = None, **options) -> dict:
        """Run a backtest on the server. ``options``: days, capital, fee (%), stopAtr, takeAtr, allowShort."""
        return self._request("POST", "backtest", body={"symbol": symbol.upper(), "strategy": strategy, "params": params or {}, **options})
