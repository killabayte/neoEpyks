# neoEpyks

An open-source family messenger in the spirit of the old Skype, on your own server: messages, calls and screen sharing for a small circle of people, with no phone number and no vendor account.

**Status: the first steps of the [MVP](docs/MVP.md).** Two browsers on one computer can hold a voice call and read a document together that one of them shows. Chat and calls over the internet are the next [issues](https://github.com/killabayte/neoEpyks/milestone/1). It is not ready for family use.

> This pilot encrypts traffic in transit but does not use end-to-end encryption, so the server operator can read your messages, hear your calls and see shared screens.

## Try a call on your computer

You need Go 1.27 and Node.js 24 (`nvm install` reads the version from `.nvmrc`). Tested on macOS.

```sh
make dev
```

The first run builds the web client, `neod` and a pinned [LiveKit](https://github.com/livekit/livekit) server into this folder. Then it prints two links. Open each one in its own browser or browser profile and press **Join the call**. Use headphones, or the two pages will hear each other.

**Show my screen** opens the browser's own picker: choose the window with the document. On macOS the system may first ask you to allow the browser to record the screen. A browser without screen capture, today for example Chrome on Android, can only watch ([browser support](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia#browser_compatibility)).

The reader can enlarge the document with the buttons, with two fingers or with Ctrl and the wheel, move it with a finger, the mouse or the scroll bars, and fill the whole screen where the browser supports it.

Everything listens on this computer only, and the links work for 15 minutes. This local trial has no HTTPS: the page, the links' access grants and the call signalling travel unencrypted inside your computer, only the sound and the shared screen themselves are encrypted. HTTPS comes with the first real server ([issue 2](https://github.com/killabayte/neoEpyks/issues/2)).

## Development

| Command | What it does |
| --- | --- |
| `make test` | Type-checks and builds the client, then vets and tests the server |
| `make e2e` | Two real Chrome profiles hold a call and read a shared document through a real LiveKit server |

- [docs/MVP.md](docs/MVP.md): what the MVP is and what it leaves out
- [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md): the long-term design
- [docs/research](docs/research): the research behind it
- [web/mock](web/mock): a drawing of the main window that is being built, open the pages in a browser

[MIT](LICENSE)
