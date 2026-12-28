# neoEpyks

An open-source family messenger in the spirit of the old Skype, on your own server: messages, calls and screen sharing for a small circle of people, with no phone number and no vendor account.

**Status: [MVP](docs/MVP.md) in progress.** On one computer people can join, write to each other, talk and share a screen. You can now install the same messenger on a server. We still have to try a call between two different networks ([issue 2](https://github.com/killabayte/neoEpyks/issues/2)) and make calls work on networks that block the usual media ports ([issue 3](https://github.com/killabayte/neoEpyks/issues/3)). It is not ready for everyday family use yet.

> This pilot encrypts traffic in transit but does not use end-to-end encryption, so the server operator can read your messages, hear your calls and see shared screens.

## Try it on your computer

You need Go 1.27 and Node.js 24 (`nvm install` reads the version from `.nvmrc`). Tested on macOS.

```sh
make dev
```

The first run builds the web client, `neod` and a pinned [LiveKit](https://github.com/livekit/livekit) server into this folder. Then press Enter twice for two invitations and open each one in its own browser or browser profile. Everybody enters a name, chooses the other person in the contacts and writes or calls. Use headphones, or the two pages will hear each other.

Everything listens on this computer only. The local trial has no HTTPS. The pages, the messages and the call signalling travel unencrypted inside your computer. The sound and the shared screen are encrypted. The [server installation](#put-it-on-a-server) uses HTTPS.

## Put it on a server

Start with a fresh Ubuntu 24.04 LTS server with a public IPv4 address and 2 GB of memory. The server builds the messenger itself.

Choose a name, for example `call.example.org`. Give it a DNS A record pointing to the server's public address. Leave the DNS proxy off and do not add an AAAA record unless IPv6 works on the server.

In the provider's firewall, allow SSH from your address and these ports from the internet:

| Ports | For |
| --- | --- |
| TCP 80 and 443 | The website and its certificate |
| UDP 7882 and TCP 7881 | Sound and screen sharing |

Leave outgoing connections open. Wait until the name points to the server. Sign in over SSH as root and run:

```sh
apt update
apt install -y git openssl nano docker.io docker-buildx docker-compose-v2
git clone https://github.com/killabayte/neoEpyks.git
cd neoEpyks
umask 077
cp .env.example .env
openssl rand -hex 32
nano .env
```

Fill in the name, the public address and the secret printed by `openssl`. Save with Ctrl+O, Enter and Ctrl+X. Keep `.env` private.

```sh
docker compose up -d --build
docker compose ps
```

All three services should be running. Caddy gets and renews the certificate. Open `https://call.example.org` with your own name in place of the example. Wait for the page to open without a certificate warning before inviting anybody.

```sh
docker compose exec neod /neod invite
```

Open the link yourself. Run the command again and send the second link privately to the other person. Keep both pages open and call.

While the server is running, put `docker compose exec neod /neod` in place of `neod` in the commands below.

### Back up

From `/root/neoEpyks`, run:

```sh
install -d -m 700 -o 65532 -g 65532 /root/backups
docker compose run --rm --no-deps -v /root/backups:/backup \
  neod backup "/backup/family-$(date -u +%Y%m%d-%H%M%S).db"
```

Copy the new file from `/root/backups` to your own computer over SSH. Keep it private. Anybody with the file can read the messages. See [Back up and move a household](#back-up-and-move-a-household).

To restore it on a new server, copy the file there as `/root/family.db` and run this before the first `docker compose up`:

```sh
install -d -m 700 -o 65532 -g 65532 /root/backups
install -m 600 -o 65532 -g 65532 /root/family.db /root/backups/family.db
docker compose run --rm --no-deps -v /root/backups:/backup neod restore /backup/family.db
```

Compare the numbers of people and messages with those printed by the backup. If the restore fails, do not start the server.

A browser signed out after the backup may be signed in again. Before starting the server, list the browsers and revoke any that should no longer have access:

```sh
docker compose run --rm --no-deps neod revoke
docker compose run --rm --no-deps neod revoke DEVICE
```

### Update

Make a backup first. An update ends any calls in progress.

```sh
cd /root/neoEpyks
git pull --ff-only
docker compose up -d --build --force-recreate
docker compose ps
```

Docker keeps the household and the certificates in separate volumes. Never run `docker compose down -v`. It deletes both.

## Invite people

An invitation is a link that lets one browser in, once, within seven days. The person enters a name and is in. That browser stays signed in after a reload and after a restart of the server, and the same link goes on opening it. In a browser where nobody is signed in, a used link is refused when somebody tries to accept it.

While `make dev` runs, these commands work in a second terminal in this folder, as `.bin/neod`:

| Command | What it does |
| --- | --- |
| `neod invite` | Invites somebody new. `-language en` or `-language ru` chooses the first language of the pages, the person can change it. `-url` is the address of the server |
| `neod invite -account ID` | Adds one more browser to somebody who is already in, or brings them back after they lost theirs |
| `neod revoke` | Lists everybody with the IDs of their accounts and browsers |
| `neod revoke DEVICE` | Signs that browser out |

The people and their messages are kept in `neoepyks.db`, which `make dev` creates in this folder. The local trial is tested in Chrome. Without HTTPS some browsers, for example Safari, do not keep the session.

## Leave a message

Choose somebody in the contacts and write. They need not be there: the message waits on the server, and the contacts show how many are unread. Without a connection it waits in your browser and is sent later, once, also after a reload.

New messages appear by themselves, and the title of the tab counts them. They make no sound.

## Call somebody

The green button in a conversation calls. It rings for 30 seconds on every page that the other person has open, and the first one that answers has the call. A call ends for both when one hangs up, and what became of it stands in the conversation: how long it was, declined, busy or missed.

A short loss of the connection heals by itself, and the page says that it reconnects. If a call breaks for good, the page says so and offers to call again with one press.

Calls ring only while the page is open, and a browser may keep a page silent until somebody has clicked in it once. A restart of the server ends all calls, without a line about them.

**Show my screen** opens the browser's own picker: choose the window with the document. One screen is shown at a time. If the other person is showing theirs, yours takes its place, and they can take over again in the same way. If the page of the person who shows is loaded again or loses its connection, their screen is not shown any more until they press the button again. On macOS the system may first ask you to allow the browser to record the screen. A browser without screen capture, today for example Chrome on Android, can only watch ([browser support](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia#browser_compatibility)).

The reader can enlarge the document with the buttons, with two fingers or with Ctrl and the wheel, move it with a finger, the mouse or the scroll bars, and fill the whole screen where the browser supports it.

## Back up and move a household

`neod backup ~/family.db` saves the household in one new file, even while the server is running. Keep it private. Anybody with the file can read the messages. Never copy the running database by hand.

To move, stop the old server before the final backup and leave it stopped. Take the backup to the new host. Before starting the new server, run `neod restore ~/family.db` in a folder without a database. Compare the numbers of people and messages with those printed by `backup`. If the restore fails, do not start the server yet: without a database it begins an empty household.

Both commands use `neoepyks.db` by default. Put `-db FILE` before the name of the backup to choose another database.

A restore brings back the household as it was at the time of the backup. Later messages are lost. Browsers signed out since then may be signed in again. Before starting the server, check `neod revoke` and sign them out again with `neod revoke DEVICE`. Unused invitations are cancelled.

At the same address, browsers that still have a valid session stay signed in. If the hostname changes, give each browser a new link with `neod invite -url https://NEW-HOST -account ID`. Messages still waiting in a browser stay at the old address.

## Development

| Command | What it does |
| --- | --- |
| `make test` | Type-checks and builds the client, then vets and tests the server |
| `make test-deploy` | Starts the installation for a server on this computer, with volumes of its own, and checks it from outside. Needs Docker |
| `make e2e` | Real Chrome profiles accept invitations, leave messages, call each other and read a shared document through a real server and LiveKit |

- [docs/MVP.md](docs/MVP.md): what the MVP is and what it leaves out
- [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md): the long-term design
- [docs/research](docs/research): the research behind it
- [web/mock](web/mock): a drawing of the main window that is being built, open the pages in a browser

[MIT](LICENSE)
