"""Print new QuantDesk signals as they fire.

    export QUANTDESK_URL=http://localhost:3000
    export QUANTDESK_API_KEY=qd_...
    python examples/watch_signals.py --min 70
"""
import argparse

from quantdesk import Client

ap = argparse.ArgumentParser()
ap.add_argument("--min", type=int, default=60, help="minimum confidence")
ap.add_argument("--symbols", nargs="*", help="only these symbols")
args = ap.parse_args()

qd = Client()
print("Open signals now:")
for s in qd.signals(active=True, min_confidence=args.min, symbols=args.symbols):
    print("  ", s)
print("Waiting for new signals (Ctrl+C to stop)...")
for s in qd.stream_signals(min_confidence=args.min, symbols=args.symbols, include_updates=True):
    print(s.time.strftime("%H:%M:%S") if s.status == "active" else "closed  ", s)
