#!/bin/bash
# Start CueControl on Linux or from a terminal: ./start.sh
cd "$(dirname "$0")" || exit 1
echo "=============================================="
echo "  CUECONTROL  |  UPSTAGE SYSTEMS"
echo "=============================================="
if [ ! -f package.json ] || [ ! -f src/server.js ]; then
  echo "This file is not inside the full CueControl folder. Unzip the whole package and run it from inside that folder."
  read -r -p "Press Return to close." _; exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "CueControl needs Node.js 22 or newer, and it is not installed on this computer."
  echo "Install the LTS version from https://nodejs.org, then double-click this file again."
  read -r -p "Press Return to close." _; exit 1
fi
MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$MAJOR" -lt 22 ]; then
  echo "CueControl needs Node.js 22 or newer. This computer has Node.js $MAJOR."
  echo "Install the current LTS version from https://nodejs.org, then double-click this file again."
  read -r -p "Press Return to close." _; exit 1
fi
if [ ! -d node_modules ]; then
  echo "First start: installing the parts CueControl needs. This needs internet once."
  npm install --omit=dev --prefix "$PWD" || { echo "Install failed. Check the internet connection and try again."; read -r -p "Press Return to close." _; exit 1; }
fi
PORT="${PORT:-3000}"; export PORT
echo "Starting CueControl. Close this window to stop it."
( sleep 3; (xdg-open "http://localhost:$PORT" || open "http://localhost:$PORT") >/dev/null 2>&1 ) &
exec node src/server.js
