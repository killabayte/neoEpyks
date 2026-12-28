LIVEKIT := v1.14.1

.PHONY: dev build test e2e test-deploy

## dev: run everything on this computer and print invitations
dev: build .bin/livekit-server
	@scripts/dev.sh

## build: compile the web client and put it into .bin/neod
build: web/node_modules
	cd web && npm run -s check && npm run -s build
	go build -o .bin/neod ./cmd/neod

test: build
	go vet ./...
	go test ./...

## e2e: two real browsers hold a call through a real LiveKit server (needs Google Chrome)
e2e: build .bin/livekit-server
	cd web && npm run -s e2e

## test-deploy: start the installation for a server on this computer and look at it from outside (needs Docker)
test-deploy:
	@deploy/test.sh

web/node_modules: web/package-lock.json
	cd web && npm ci && touch node_modules

# Go checks the module against its public checksum database.
.bin/livekit-server: Makefile
	dir=$$(go mod download -json github.com/livekit/livekit-server@$(LIVEKIT) | sed -n 's/.*"Dir": "\(.*\)".*/\1/p') && \
	cd "$$dir" && go build -o "$(CURDIR)/.bin/livekit-server" ./cmd/server
