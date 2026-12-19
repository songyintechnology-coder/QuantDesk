"""Python client for the QuantDesk API.

    from quantdesk import Client
    qd = Client(api_key="qd_...", base_url="https://your-quantdesk-server")
    for s in qd.signals(active=True, min_confidence=70):
        print(s.symbol, s.side, s.entry, s.stop, s.target)
    for s in qd.stream_signals(min_confidence=70):   # blocks, yields new signals as they fire
        print("NEW", s)

Standard library only.
"""
import json
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Iterator, List, Optional

__all__ = ["Client", "Signal", "QuantDeskError"]
__version__ = "1.0.0"


class QuantDeskError(Exception):
    def __init__(self, message: str, status: int = 0):
        super().__init__(message)
        self.status = status


@dataclass
class Signal:
    id: str
    symbol: str
    name: str
    side: str
    entry: float
    stop: float
    target: float
    confidence: int
    trigger: str
    status: str
    time: float
    ret: float = 0.0
    reasons: List[str] = field(default_factory=list)
    raw: dict = field(default_factory=dict, repr=False)

    @classmethod
    def from_api(cls, d: dict) -> "Signal":
        return cls(id=d["id"], symbol=d["s"], name=d.get("n", ""), side=d["side"], entry=d["entry"], stop=d["stop"],
                   target=d["target"], confidence=d["confidence"], trigger=d.get("triggerName", d.get("trigger", "")),
                   status=d.get("status", ""), time=d.get("t", 0) / 1000, ret=d.get("ret") or 0.0,
                   reasons=list(d.get("reasons") or []), raw=d)


class Client:
    def __init__(self, api_key: str, base_url: str = "http://localhost:8080", timeout: float = 20):
        self.api_key = api_key
        self.base = base_url.rstrip("/") + "/api/"
        self.timeout = timeout

    def _req(self, method: str, path: str, body: Optional[dict] = None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method, headers={
            "authorization": "Bearer " + self.api_key, "content-type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read()).get("error", e.reason)
            except Exception:
                msg = e.reason
            raise QuantDeskError(msg, e.code) from None

    def health(self) -> dict:
        return self._req("GET", "health")

    def me(self) -> dict:
        return self._req("GET", "me")["user"]

    def signals(self, active: Optional[bool] = None, min_confidence: int = 0, symbol: Optional[str] = None) -> List[Signal]:
        out = [Signal.from_api(d) for d in self._req("GET", "signals")["items"]]
        return [s for s in out if s.confidence >= min_confidence
                and (active is None or (s.status == "active") == active)
                and (symbol is None or s.symbol == symbol.upper())]

    def asset(self, symbol: str, bars: int = 260) -> dict:
        return self._req("GET", f"asset/{urllib.parse.quote(symbol.upper())}?bars={bars}")

    def opportunities(self) -> dict:
        return self._req("GET", "snapshot")["opps"]

    def backtest(self, symbol: str, strategy: str, **kw) -> dict:
        return self._req("POST", "backtest", {"symbol": symbol.upper(), "strategy": strategy, **kw})

    def stream_signals(self, min_confidence: int = 0, reconnect: bool = True) -> Iterator[Signal]:
        """Yield each new signal as the server fires it. Reconnects if the connection drops."""
        url = self.base + "stream?token=" + urllib.parse.quote(self.api_key)
        while True:
            try:
                with urllib.request.urlopen(urllib.request.Request(url, headers={"accept": "text/event-stream"}), timeout=60) as r:
                    event = None
                    for line in r:
                        line = line.decode("utf-8").rstrip("\n")
                        if line.startswith("event: "):
                            event = line[7:]
                        elif line.startswith("data: ") and event == "signal":
                            s = Signal.from_api(json.loads(line[6:]))
                            if s.confidence >= min_confidence:
                                yield s
                        elif not line:
                            event = None
            except (OSError, urllib.error.URLError):
                if not reconnect:
                    raise
                time.sleep(3)
