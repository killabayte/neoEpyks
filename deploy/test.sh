#!/bin/sh
# Starts compose.yaml on this computer with a name, a secret and volumes of its own, and looks at it from outside.
# Needs Docker, Python 3 and the free ports 80, 443 (TCP and UDP), 7881 and 7882.
set -eu
cd "$(dirname "$0")/.."
unset DOMAIN PUBLIC_IP LIVEKIT_API_SECRET

folder=$(mktemp -d)
printf 'DOMAIN=localhost\nPUBLIC_IP=127.0.0.1\nLIVEKIT_API_SECRET=%s\n' "$(openssl rand -hex 32)" >"$folder/env"
# Never the name of a real household: at the end the volumes are deleted.
project=neoepyks-test-$(openssl rand -hex 8)
compose() { docker compose --project-name "$project" --env-file "$folder/env" "$@"; }
cleanup() {
  result=$?
  trap - EXIT
  # Every step is tried, whatever happens to the others.
  compose down --volumes >"$folder/cleanup" 2>&1 || { cat "$folder/cleanup"; echo "$project was not removed"; result=1; } >&2
  # With --force an image that was never built is no failure.
  docker image rm --force "$project-neod" "$project-caddy" >"$folder/cleanup" 2>&1 ||
    { cat "$folder/cleanup"; echo "The images of $project were not removed"; result=1; } >&2
  rm -r "$folder" || result=1
  exit $result
}
trap cleanup EXIT
trap 'exit 1' INT TERM

expect() { # WHAT WANTED FOUND
  [ "$2" = "$3" ] || { echo "$1: found '$3', want '$2'" >&2; exit 1; }
  echo "ok: $1"
}
status() { curl --max-time 5 --silent --output /dev/null --write-out '%{http_code}' --cacert "$folder/root.crt" "$@"; }
open() { docker inspect --format '{{range $port, $to := .NetworkSettings.Ports}}{{if $to}}{{$port}} {{end}}{{end}}' "$(compose ps --quiet "$1")"; }

relay() { python3 deploy/check-turn.py localhost --address 127.0.0.1 --authority "$folder/root.crt"; }

compose up --detach --build --quiet-pull
end=$(($(date +%s) + 60))
while [ "$(date +%s)" -lt $end ]; do
  compose cp caddy:/data/caddy/pki/authorities/local/root.crt "$folder/root.crt" >/dev/null 2>&1 &&
    [ "$(status https://localhost/)" = 200 ] && relay >/dev/null 2>&1 && break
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
expect "ports of livekit" "443/udp 7881/tcp 7882/udp " "$ports"
relay
logging=$(docker inspect --format '{{.HostConfig.LogConfig.Type}}' "$(compose ps --quiet livekit)")
expect "what LiveKit writes down" none "$logging"
compose cp neod:/etc/ssl/certs/ca-certificates.crt "$folder/authorities" >/dev/null 2>&1 || : >"$folder/authorities"
expect "neod recognises the push services of the browsers" yes "$([ "$(grep -c BEGIN "$folder/authorities")" -gt 50 ] && echo yes)"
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
