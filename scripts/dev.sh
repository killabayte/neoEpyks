#!/bin/sh
# Runs LiveKit and neod on this computer and prints invitations on demand.
set -eu
cd "$(dirname "$0")/.."

for port in 7880 8080; do
  status=0
  curl -s -o /dev/null --max-time 2 http://127.0.0.1:$port || status=$?
  if [ $status != 7 ]; then # 7: nobody there
    echo "Something on this computer already uses port $port." >&2
    exit 1
  fi
done

export LIVEKIT_API_KEY=dev
LIVEKIT_API_SECRET=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
export LIVEKIT_API_SECRET

# On some errors LiveKit writes down connection descriptions, so it is silent.
LIVEKIT_KEYS="$LIVEKIT_API_KEY: $LIVEKIT_API_SECRET" .bin/livekit-server --config dev/livekit.yaml >/dev/null 2>&1 &
livekit=$!
.bin/neod serve &
neod=$!
trap 'kill $livekit $neod 2>/dev/null' EXIT
trap 'exit 0' INT TERM

until curl -fs -o /dev/null --max-time 2 http://127.0.0.1:7880 && curl -fs -o /dev/null --max-time 2 http://127.0.0.1:8080; do
  kill -0 $livekit 2>/dev/null || { echo "LiveKit did not start." >&2; exit 1; }
  kill -0 $neod 2>/dev/null || exit 1
  sleep 0.2
done
echo
echo "A trial on this computer only, without HTTPS."
echo "The people who joined before are at http://localhost:8080. Use headphones."
echo
echo "Press Enter for a new invitation, Ctrl+C to stop. Open each one in its own browser or browser profile."
while read -r _; do .bin/neod invite; done
