"""Save the signal history and the per-trigger track record to CSV files."""
import csv

from quantdesk import Client

qd = Client()
rows = qd.signals(limit=300)
with open("signals.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["time", "symbol", "side", "trigger", "confidence", "entry", "stop", "target", "status", "return"])
    for s in rows:
        w.writerow([s.time.isoformat(), s.symbol, s.side, s.trigger_name, s.confidence, s.entry, s.stop, s.target, s.status, round(s.ret, 5)])
stats = qd.signal_stats()
print(f"{len(rows)} signals saved to signals.csv; win rate {stats['winRate']:.0%} over {stats['closed']} closed")
for t in sorted(stats["byTrigger"], key=lambda t: -t["winRate"]):
    print(f"  {t['name']:<32} {t['n']:>3} closed  win {t['winRate']:.0%}  avg {t['avgRet']:+.2%}")
