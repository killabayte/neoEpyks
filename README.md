# neoEpyks

An open-source family messenger in the spirit of the old Skype, on your own server: messages, calls and screen sharing for a small circle of people, with no phone number and no vendor account.

**Status: the first steps of the [MVP](docs/MVP.md).** On one computer everything works together: people join through an invitation link, write to each other, call each other and read a document that one of them shows. It is not ready for family use: the next [issues](https://github.com/killabayte/neoEpyks/milestone/1) bring it to a server on the internet.

> This pilot encrypts traffic in transit but does not use end-to-end encryption, so the server operator can read your messages, hear your calls and see shared screens.

## Try it on your computer

You need Go 1.27 and Node.js 24 (`nvm install` reads the version from `.nvmrc`). Tested on macOS.

```sh
make dev
```

The first run builds the web client, `neod` and a pinned [LiveKit](https://github.com/livekit/livekit) server into this folder. Then press Enter twice for two invitations and open each one in its own browser or browser profile. Everybody enters a name, chooses the other person in the contacts and writes or calls. Use headphones, or the two pages will hear each other.

Everything listens on this computer only. This local trial has no HTTPS: the pages, the messages and the call signalling travel unencrypted inside your computer, only the sound and the shared screen themselves are encrypted. HTTPS comes with the first real server ([issue 2](https://github.com/killabayte/neoEpyks/issues/2)).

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
| `make e2e` | Real Chrome profiles accept invitations, leave messages, call each other and read a shared document through a real server and LiveKit |

- [docs/MVP.md](docs/MVP.md): what the MVP is and what it leaves out
- [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md): the long-term design
- [docs/research](docs/research): the research behind it
- [web/mock](web/mock): a drawing of the main window that is being built, open the pages in a browser

[MIT](LICENSE)
