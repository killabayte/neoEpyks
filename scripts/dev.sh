#!/bin/sh
# Runs LiveKit and neod on this computer and prints invitations on demand.
set -eu
cd "$(dirname "$0")/.."

export LIVEKIT_API_KEY=dev
LIVEKIT_API_SECRET=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
export LIVEKIT_API_SECRET

LIVEKIT_KEYS="$LIVEKIT_API_KEY: $LIVEKIT_API_SECRET" .bin/livekit-server --config dev/livekit.yaml &
livekit=$!
.bin/neod serve &
neod=$!
trap 'kill $livekit $neod 2>/dev/null' EXIT
trap 'exit 0' INT TERM

until curl -fs -o /dev/null http://127.0.0.1:7880 && curl -fs -o /dev/null http://127.0.0.1:8080; do
  kill -0 $livekit && kill -0 $neod || exit 1
  sleep 0.2
done
echo
echo "A trial on this computer only, without HTTPS."
echo "The people who joined before are at http://localhost:8080. Use headphones."
echo
echo "Press Enter for a new invitation, Ctrl+C to stop. Open each one in its own browser or browser profile."
while read -r _; do .bin/neod invite; done
