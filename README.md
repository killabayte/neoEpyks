# neoEpyks

An open-source family messenger in the spirit of the old Skype, on your own server: messages, calls and screen sharing for a small circle of people, with no phone number and no vendor account.

**Status: [MVP](docs/MVP.md) in progress.** On one computer people can join, write to each other, talk and share a screen. You can also install the messenger on a server. In a local network test, calls carried sound in both directions even when only TCP port 443 was open. We still have to try a call between two different networks ([issue 2](https://github.com/killabayte/neoEpyks/issues/2)) and check that people can understand each other through the relay ([issue 3](https://github.com/killabayte/neoEpyks/issues/3)). It is not ready for everyday family use yet.

> This pilot encrypts traffic in transit but does not use end-to-end encryption, so the server operator can read your messages, hear your calls and see your camera and shared screens.

## Try it on your computer

You need Go 1.27 and Node.js 24 (`nvm install` reads the version from `.nvmrc`). Tested on macOS.

```sh
make dev
```

The first run builds the web client, `neod` and a pinned [LiveKit](https://github.com/livekit/livekit) server into this folder. Then press Enter twice for two invitations and open each one in its own browser or browser profile. Everybody enters a name, chooses the other person in the contacts and writes or calls. Use headphones, or the two pages will hear each other.

Everything listens on this computer only. The local trial has no HTTPS. The pages, the messages and the call signalling travel unencrypted inside your computer. The sound and the shared screen are encrypted. The [server installation](#put-it-on-a-server) uses HTTPS. The local trial has no call relay. Both people use the same computer.

## Put it on a server

Start with a fresh Ubuntu 24.04 LTS server with a public IPv4 address and 2 GB of memory. The server builds the messenger and Caddy itself. The first build can take several minutes.

Choose a name for the messenger, for example `call.example.org`. The call relay needs a second name, `turn.call.example.org`. Give **both names** a DNS A record pointing to the same public IPv4 address. Leave the DNS proxy off. Use IPv4 only for this installation.

In the provider's firewall, allow SSH from your address and the following ports from the internet.

| Ports | For |
| --- | --- |
| TCP 80 | Certificates and the redirect to HTTPS |
| TCP 443 | The website, call signalling and the call relay over TLS |
| UDP 443 | The call relay over UDP and address discovery |
| UDP 7882 and TCP 7881 | Sound and screen sharing without the relay |

Leave outgoing connections open. Wait until both names point to the server. Sign in over SSH as root and run the following commands.

```sh
apt update
apt install -y git openssl nano python3 docker.io docker-buildx docker-compose-v2
git clone https://github.com/killabayte/neoEpyks.git
cd neoEpyks
umask 077
cp .env.example .env
openssl rand -hex 32
nano .env
```

Put the name people will open in their browser in `DOMAIN`, for example `call.example.org`. The installation adds `turn.` to that name for the relay. Fill in the public IPv4 address and the secret printed by `openssl`. Save with Ctrl+O, Enter and Ctrl+X. Keep `.env` private.

```sh
docker compose up -d --build
docker compose ps
```

All three services should be running. Caddy gets and renews the certificates for both names. Open `https://call.example.org` with your own name in place of the example. Wait for the page to open without a certificate warning.

Check the relay as well. Use the same name as in `DOMAIN`.

```sh
python3 deploy/check-turn.py call.example.org
```

Wait for all three checks to say `OK` before inviting anybody. The first one shows the address of your names. It must be the same as `PUBLIC_IP` in `.env`. If the second name is missing, the website and calls on many networks can still work. People on more restrictive networks may be unable to call. On the server itself the check cannot see the provider's firewall. Run it once more on another computer with Python 3, if you have one.

Invite yourself first.

```sh
docker compose exec neod /neod invite
```

Open the link. Run the command again and send the second link privately to the other person. Keep both pages open and call. Then try [a call to a closed page](#calls-while-the-page-is-closed).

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

If you installed an earlier version without the relay, add the second DNS record and open UDP port 443 before updating. See [Put it on a server](#put-it-on-a-server).

```sh
cd /root/neoEpyks
git pull --ff-only
docker compose up -d --build --force-recreate
docker compose ps
```

Open the website and run the relay check again. Then reload every page that was open before the update, also those of your relatives: an old page may not ring any more.

Docker keeps the household and the certificates in separate volumes. Never run `docker compose down -v`. It deletes both.

### Who can use the relay

LiveKit gives people temporary relay credentials when they join an answered call. Someone with these credentials can also send UDP traffic through your server to other public addresses. An existing relay connection can outlast the call. Invite only people you trust.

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

The plus beside the contacts begins a group of 3 to 15 people. Everybody in it reads the same conversation. Who belongs to a group is decided when it is made and cannot be changed yet.

## Call somebody

The green button in a conversation calls. It rings for 30 seconds on every page that the other person has open, and the first one that answers has the call. A call ends for both when one hangs up, and what became of it stands in the conversation: how long it was, declined, busy or missed.

In a group the button rings for everybody who is not in another call. The first answer begins the talk, and the others can still answer while it rings. Whoever declined, was busy or hung up sees in the conversation who is talking and can join. It does not matter who began the call. It goes on until only one person is left and it rings for nobody any more.

The browser tries to reach the server directly. If the network blocks the usual ports, it can send sound and the shared screen through a relay on the same server, including over TLS on TCP port 443. Some networks block even this route.

If the call cannot connect, try another network, for example mobile data instead of Wi-Fi. You can still send a message if the website works.

During a call, a short loss of the connection can heal by itself. The page says when it is reconnecting. Sound may be absent for a while. If the call ends, you can call again with one press.

A browser may keep a page silent until somebody has clicked in it once. A restart of the server ends all calls, without a line about them.

**Turn on camera** shows your face to the others. It is off when a call begins, and only a press turns it on. If the browser refuses or there is no camera, the call goes on without it. While somebody shows a screen, the faces become small, so the network carries the document first.

**Messages** opens the conversation of the call beside it, and closes it again. The number on the button counts what you have not read. On a phone the conversation covers the call. An arrow above it, or the phone's own Back, leads back to the call, and the red button hangs up from there too.

**Show my screen** opens the browser's own picker: choose the window with the document. One screen is shown at a time. If the other person is showing theirs, yours takes its place, and they can take over again in the same way. If the page of the person who shows is loaded again or loses its connection, their screen is not shown any more until they press the button again. On macOS the system may first ask you to allow the browser to record the screen. A browser without screen capture, today for example Chrome on Android, can only watch ([browser support](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia#browser_compatibility)).

The reader can enlarge the document with the buttons, with two fingers or with Ctrl and the wheel, move it with a finger, the mouse or the scroll bars, and fill the whole screen where the browser supports it.

The reader can also show a place in the document. The person who shows the screen sees the reader's mouse move over it, without a press. On a touchscreen a tap shows the place for four seconds. The button with the pencil turns drawing on and off: drag the mouse or a finger to underline or circle something. Every line fades by itself after four seconds. In a group everybody sees everybody's hand, with a name and a colour.

A web page cannot draw on somebody's desktop. So the person who shows the screen sees the hands and the lines in a small window that stays on top of their document and shows the part of it around the hand. Such a window exists in Chrome, Edge and Firefox on a computer; so far it has been tried only in Chrome. Elsewhere, and after the person has closed it, the same stands in the page of the call.

### Calls while the page is closed

**Turn on call alerts**, above the contacts, lets this browser show a notification when somebody calls and the page is closed. Every person decides this in each of their browsers. The first time it can take half a minute. neod knows the push services of Chrome, Edge and Firefox, and has been tried only with Chrome. In Safari, and so in every browser on an iPhone, the page says that it cannot show them.

A press on the notification answers. If the browser may use the microphone already, that one press is enough. Otherwise the page opens and rings, and the green button answers. A browser can keep back the sound of a page that nobody has touched yet. Then the other person hears you, but you hear them only after a press on **Turn on sound**, or anywhere on the page. The notification also has a button that declines. To wipe it away declines nothing. When it stops ringing, a quiet notification takes its place: the call was missed, declined, or answered on another device. If the phone has no network at that moment and stays without it for more than two minutes, the ringing notification stays until the page is opened or another call comes. A press on it then only opens the page.

On Windows leave the browser open. The page can be closed. A phone decides by itself how loud a notification is, and saving power or Do Not Disturb can delay or hide it. Nobody has measured yet how well this works on a locked phone ([issue 14](https://github.com/killabayte/neoEpyks/issues/14), [how to measure it](docs/CALL_ALERTS.md)).

The name of the caller can appear on the lock screen. The settings of the phone can hide it. The message that wakes the browser goes through the push service of its maker, for example Google for Chrome. It is encrypted and contains no names. The service still sees which browser gets a message, when, how large it is and from which server.

## Back up and move a household

`neod backup ~/family.db` saves the household in one new file, even while the server is running. Keep it private. Anybody with the file can read the messages. Never copy the running database by hand.

To move, stop the old server before the final backup and leave it stopped. Take the backup to the new host. Before starting the new server, run `neod restore ~/family.db` in a folder without a database. Compare the numbers of people and messages with those printed by `backup`. If the restore fails, do not start the server yet: without a database it begins an empty household.

Both commands use `neoepyks.db` by default. Put `-db FILE` before the name of the backup to choose another database.

A restore brings back the household as it was at the time of the backup. Later messages are lost. Browsers signed out since then may be signed in again. Before starting the server, check `neod revoke` and sign them out again with `neod revoke DEVICE`. Unused invitations are cancelled. The server also forgets which browsers have call alerts, because somebody can have turned them off since the backup. They work again after everybody has opened the page once.

At the same address, browsers that still have a valid session stay signed in. If the hostname changes, give each browser a new link with `neod invite -url https://NEW-HOST -account ID`. Messages still waiting in a browser stay at the old address.

## Development

| Command | What it does |
| --- | --- |
| `make test` | Type-checks and builds the client, then vets and tests the server |
| `make test-deploy` | Starts the server installation on this computer with volumes of its own. Checks HTTPS, the call relay, the published ports and access to the services. Needs Docker and Python 3 |
| `make e2e` | Real Chrome profiles accept invitations, leave messages, call each other and read a shared document through a real server and LiveKit |

- [docs/MVP.md](docs/MVP.md): what the MVP is and what it leaves out
- [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md): the long-term design
- [docs/research](docs/research): the research behind it
- [web/mock](web/mock): a drawing of the main window that is being built, open the pages in a browser

[MIT](LICENSE)
