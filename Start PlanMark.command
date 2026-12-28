#!/bin/bash
# Double-click to run PlanMark locally. Close this window to stop it.
cd "$(dirname "$0")"
PORT=8765
URL="http://localhost:$PORT/"
if [ -d "/Applications/Microsoft Edge.app" ]; then
  (sleep 1; open -a "Microsoft Edge" "$URL") &
else
  (sleep 1; open "$URL") &
fi
echo "PlanMark is running at $URL  (close this window to stop)"
exec python3 serve.py "$PORT"
