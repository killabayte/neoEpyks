# The MVP

Decided on 27 December 2026. [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) v1.1 stays the long-term direction. It is not built as a whole: this page says what comes first, where the MVP departs from it and what brings the parked parts back.

**The goal.** Send a relative a message, call them, read a document they share, and show them something in return. The [issues of the MVP milestone](https://github.com/killabayte/neoEpyks/milestone/1) lead there in build order, one pull request each.

## In and out

| In the MVP | After it |
| --- | --- |
| An invitation link, a name, a browser that is remembered, a list of people | Phone numbers, passwords and a public directory never come |
| Direct text conversations with ordered history, also for someone who is offline | Files, reactions, read receipts. Group conversations were added right after the MVP ([issue 16](https://github.com/killabayte/neoEpyks/issues/16)) |
| One-to-one voice calls: ring, answer, decline, cancel, mute, missed | Group calls ([issue 17](https://github.com/killabayte/neoEpyks/issues/17)), cameras ([issue 15](https://github.com/killabayte/neoEpyks/issues/15)) and notifications of a call while the page is closed ([issue 14](https://github.com/killabayte/neoEpyks/issues/14)) were added right after the MVP |
| Screen sharing in either direction, one presenter at a time, with zoom and full screen. A browser without screen capture can only watch | Pointing and drawing on the document ([issue 13](https://github.com/killabayte/neoEpyks/issues/13)), native apps |
| Invite and revoke on the command line, backup and restore | Federation, agents |

## Kept from the system design now, because it is expensive to change later

- **Identity.** Accounts, devices, rooms and calls have separate immutable IDs. Accounts and rooms carry a home domain. A display name is never an identifier.
- **History.** One ordered, append-only log per room, stable message IDs, an acknowledgement only after the commit.
- **Boundaries.** `neod` owns identity, messages and who may join a call. LiveKit only carries media. A LiveKit room or participant is never the application's room or person.
- **Content.** Message payloads are versioned, and the server stores them without interpreting them.

## Departures

| System design v1.1 | MVP | Why, and when to look again |
| --- | --- | --- |
| End-to-end encryption is the only mode, from the first message | Encryption in transit only, and the client says so. The owner accepted this for family use on 27 December 2026 | MLS, identity keys, device lists and recovery would take months before the first family call. [Issue 19](https://github.com/killabayte/neoEpyks/issues/19) brings it back as one explicit cutover. History written before the cutover does not become confidential. |
| An own TURN relay, then an own media server (SFU) on Pion | [LiveKit](https://github.com/livekit/livekit), self-hosted, Apache 2.0 | One media path for two people or fifteen from the first call. Look again only if LiveKit fails the family. |
| One binary | Caddy, `neod` and LiveKit in one Docker Compose file | Three processes on one host, one installation. |
| A shared Rust core in every client | Go on the server, TypeScript with Preact in the browser | The core exists for MLS and returns with it. |

The interface speaks English and Russian. Whoever creates an invitation can choose the first language, otherwise it follows the browser, and the person can change it.

## Privacy

The client shows this sentence before a person joins:

> This pilot encrypts traffic in transit but does not use end-to-end encryption, so the server operator can read your messages, hear your calls and see your camera and shared screens.

The sentence holds for a deployed server, where HTTPS is mandatory. The local trial of `make dev` has no HTTPS: signalling and grants travel unencrypted, but only inside the one computer it listens on.

Media is never recorded. Message text, invitation secrets, access grants, connection descriptions and screen content never reach a log.
