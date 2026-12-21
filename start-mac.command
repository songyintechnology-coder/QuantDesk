#!/bin/bash
# Double-click to start QuantDesk on a Mac. Keep the window open while you use it; close it to stop.
cd "$(dirname "$0")"
pause() { echo; read -n 1 -s -r -p "Press any key to close this window."; echo; }
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install the LTS version from https://nodejs.org, then double-click this file again."
  open "https://nodejs.org/en/download" 2>/dev/null; pause; exit 1
fi
if ! node -e "process.exit(+process.versions.node.split('.')[0] >= 20 ? 0 : 1)"; then
  echo "QuantDesk needs Node.js 20 or newer (you have $(node -v)). Install the LTS version from https://nodejs.org."
  pause; exit 1
fi
PORT=$(grep -E '^PORT=' .env 2>/dev/null | head -1 | cut -d= -f2 | tr -dc '0-9'); PORT=${PORT:-3000}
echo "Starting QuantDesk at http://localhost:$PORT"
echo "Keep this window open while you use it. Close it to stop QuantDesk (bots stop too)."
(sleep 2; open "http://localhost:$PORT") &
node server/index.js
pause
