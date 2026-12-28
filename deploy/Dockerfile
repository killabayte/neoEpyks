# Caddy with the extension that lets the website and the relay for calls share TCP port 443.
FROM caddy:2.11.9-builder@sha256:409a9e515de42fb07fda78ac23b0c37f75d6a039858c399cad3de5c1c97eeeeb AS build
RUN CGO_ENABLED=0 xcaddy build v2.11.9 --with github.com/mholt/caddy-l4@v0.1.3

FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
COPY --from=build /usr/bin/caddy /usr/bin/caddy
