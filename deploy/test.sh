#!/bin/sh
# Starts compose.yaml on this computer with a name, a secret and volumes of its own, and looks at it from outside.
# Needs Docker and the free ports 80, 443, 7881 and 7882.
set -eu
cd "$(dirname "$0")/.."
unset DOMAIN PUBLIC_IP LIVEKIT_API_SECRET

folder=$(mktemp -d)
printf 'DOMAIN=localhost\nPUBLIC_IP=127.0.0.1\nLIVEKIT_API_SECRET=%s\n' "$(openssl rand -hex 32)" >"$folder/env"
# Never the name of a real household: at the end the volumes are deleted.
project=neoepyks-test-$(openssl rand -hex 8)
compose() { docker compose --project-name "$project" --env-file "$folder/env" "$@"; }
trap '{ compose down --volumes; docker image rm "$project-neod"; } >/dev/null 2>&1; rm -r "$folder"' EXIT
trap 'exit 1' INT TERM

expect() { # WHAT WANTED FOUND
  [ "$2" = "$3" ] || { echo "$1: found '$3', want '$2'" >&2; exit 1; }
  echo "ok: $1"
}
status() { curl --silent --output /dev/null --write-out '%{http_code}' --cacert "$folder/root.crt" "$@"; }
open() { docker inspect --format '{{range $port, $to := .NetworkSettings.Ports}}{{if $to}}{{$port}} {{end}}{{end}}' "$(compose ps --quiet "$1")"; }

compose up --detach --build --quiet-pull
for _ in $(seq 60); do
  compose cp caddy:/data/caddy/pki/authorities/local/root.crt "$folder/root.crt" >/dev/null 2>&1 &&
    [ "$(status https://localhost/)" = 200 ] && break
  sleep 0.5
done

expect "the website over HTTPS" 200 "$(status https://localhost/)"
expect "HTTP leads to HTTPS" 308 "$(status http://localhost/)"
# On lines of their own, so that a failure of Docker ends the test instead of looking like an empty answer.
ports=$(open caddy)
expect "ports of caddy" "443/tcp 80/tcp " "$ports"
ports=$(open neod)
expect "ports of neod" "" "$ports"
ports=$(open livekit)
expect "ports of livekit" "7881/tcp 7882/udp " "$ports"
expect "an invitation leads to the server" "https://localhost/#invite" "$(compose exec -T neod /neod invite | cut -d= -f1)"

expect "a stranger sees nobody" 401 "$(status https://localhost/api/home)"
expect "a stranger cannot call" 401 "$(status --data '{}' https://localhost/api/calls)"
expect "a stranger gets no grant" 401 "$(status --data '{}' https://localhost/api/calls/some/join)"
expect "a stranger cannot reach LiveKit" 401 "$(status https://localhost/rtc/validate)"
# neod answers this one itself. LiveKit would say 401.
expect "nobody can administer LiveKit" 405 "$(status --data '{}' https://localhost/twirp/livekit.RoomService/ListRooms)"

secret=only-for-this-test-$$
compose stop neod >/dev/null 2>&1
expect "without neod" 502 "$(status --cookie "__Host-session=$secret" "https://localhost/rtc/v1?access_token=$secret")"
logs=$(compose logs caddy neod 2>&1)
expect "secrets in the logs" 0 "$(printf '%s\n' "$logs" | grep -Fc "$secret" || true)"
