# neoEpyks — Initial system design

**Version 0.1 · 5 December 2026 · Working title: Neo Skype**

neoEpyks is an open-source calling application for one family of up to 15 people. The project implements its own clients, signaling server, call protocol, data model, and release process. The first milestone is simple: one person selects a relative, the other answers, and both can hear each other.

## 1. Scope

The first prototype (M0) covers a one-to-one voice call between two open browser clients on the same computer. The next milestone is the same conversation between a device on home Wi-Fi and another on a mobile network. Video and incoming calls on a locked phone follow. The eventual group target is 15 people in the same call with their cameras on. Account capacity and simultaneous media capacity are separate acceptance tests.

The initial deployment has one administrator and one region. International reach needs field tests on the networks the family actually uses. The implementation uses standard codecs, cryptographic libraries, and operating-system media APIs. Designing a new codec, cryptographic primitive, or voice engine is outside the R&D estimate.

## 2. Smallest working system

| Component | Responsibility |
| --- | --- |
| Client | Display family contacts, place and answer calls, capture the microphone, and play remote audio. Later releases add the camera, device identities, and contact verification. |
| Server | Issue and revoke invitations, enforce membership, track connected devices, route call signaling, reject unauthorized operations, and expire abandoned calls. The internet release adds a relay path. |
| SQLite | Store accounts, invitations, device records, and any state that must survive a restart. SQLite runs inside the server process. |
| Media connection | The two clients negotiate through the server and exchange audio over WebRTC. When a direct path works, media stays off the server. Audio is never stored in SQLite. |

The separate M0 prototype uses Node.js 24, its built-in SQLite module, and a browser client written in JavaScript. It needs one server process and no npm packages. Only the design is being published in this initial repository change.

## 3. One-to-one call flow

1. **Enroll.** The administrator issues a single-use invitation. Issuing it reserves a membership slot. Two concurrent invitations for the last slot must admit at most one person. In M0, redeeming the link creates one browser session. The internet release will also bind a device key to the account.
2. **Ring.** The caller grants microphone access. The client creates a WebRTC session description (SDP offer) and sends it with the recipient's ID. The server derives the caller's identity from the session and rejects another call involving a busy participant.
3. **Answer.** The recipient accepts and sends an SDP answer. The server accepts it only from that recipient while the call is ringing. The caller applies the answer, and WebRTC establishes the media path. User acceptance and transport connectivity are distinct states. Two-way speech or media measurements at both endpoints confirm a successful call.
4. **End.** Either participant can hang up. A late answer cannot revive a canceled call.

| M0 endpoint | Behavior |
| --- | --- |
| `POST /api/login` | Redeem a single-use invitation for a session. Store hashes of invitation and session tokens. |
| `GET /api/state` | Return the caller's profile, family directory, and current call. An open M0 client polls every 700 ms. |
| `POST /api/call` | Submit a recipient ID and SDP offer. Return the new call ID. |
| `POST /api/answer` | Submit the call ID and SDP answer. Only the intended recipient can answer. |
| `POST /api/end` | Decline, cancel, or end a call by ID. |

For the family release, use a persistent event connection with sequence numbers, replay, and state reconciliation after disconnects. Give commands idempotency keys so a retry cannot create a second call. When a user has several devices, the first answer wins atomically and the other devices stop ringing. Retain active call metadata until expiry. After a server restart, clients either renegotiate media or both see that the call has ended.

## 4. Internet connectivity, mobile ringing, and group calls

### Calling across two networks

Start with one device on home Wi-Fi and another on an independent mobile network. When ICE cannot establish a direct media path, issue short-lived credentials for a project-operated TURN relay. It can run on the same VM as signaling. Test UDP and a TURN-over-TLS fallback on an allowed TCP port. If both TURN/TLS and HTTPS need TCP 443, use a second public IP or a tested routing configuration that can distinguish the traffic. A reachable signaling endpoint alone does not prove that audio can pass. [TURN, RFC 8656](https://www.rfc-editor.org/rfc/rfc8656.html) · [WebRTC transports, RFC 8835](https://www.rfc-editor.org/rfc/rfc8835.html)

### Ringing a locked phone

Build the first native client for the platform most important to the family. On iOS, use PushKit/APNs and CallKit. On Android, integrate with Core-Telecom and an appropriate wake-up mechanism, such as FCM on devices with Google Play Services. The server owns the call state and sends a minimal notification containing the call ID. On wake-up, the client fetches the current state so a delayed notification cannot bring back a call that already ended. APNs remains an external dependency for incoming calls on a locked iPhone. [Apple PushKit](https://developer.apple.com/documentation/pushkit/responding-to-voip-notifications-from-pushkit) · [Android Core-Telecom](https://developer.android.com/develop/connectivity/telecom/voip-app/telecom) · [FCM message priority](https://firebase.google.com/docs/cloud-messaging/android-message-priority)

### Fifteen participants with video

A full mesh of 15 participants has 105 peer connections. A phone sending a 1 Mbps video stream to 14 peers would need about 14 Mbps of upload for video alone. For group calls, build a selective forwarding unit (SFU). Each device publishes one video track, optionally in multiple quality layers, and subscribes to the tracks it needs. Start with a few visible thumbnails and one selected large view. Our SFU enforces publishing permissions, maps streams to subscribers, handles packet loss and keyframe requests, adapts to bandwidth, and limits resource use. A single node can host the initial design. Signaling and room management can stay in the same deployment. [Simulcast, RFC 8853](https://www.rfc-editor.org/rfc/rfc8853.html)

| Modeled workload | SFU outbound | Transfer per hour |
| --- | ---: | ---: |
| 15 participants, each receiving 2 Mbps of video in total | 30 Mbps | 13.5 GB |
| 15 participants, each receiving fourteen 1 Mbps streams | 210 Mbps | 94.5 GB |

These are decimal GB before protocol overhead. Measure the effect of subscription limits on both bandwidth and perceived quality before sizing the host.

## 5. Privacy and trust

**Direct calls.** WebRTC encrypts media in transit, including traffic forwarded by TURN. To resist impersonation by a compromised signaling server, clients must authenticate the device identity attached to the session. For the internet release, provision a long-lived key pair per device. A trusted device or an independent verification channel approves enrollment. Bind the call ID, both parties' identities, and their DTLS fingerprints to the authenticated call setup. Surface changes to a trusted device in the client. A compromised web host can also change the JavaScript it serves. The threat model that includes a malicious host therefore requires independently verifiable installed clients. M0 trusts its local server. [WebRTC security architecture, RFC 8827](https://www.rfc-editor.org/rfc/rfc8827.html)

**Group calls.** Client-to-SFU DTLS-SRTP terminates at the SFU. Keeping the relay operator from hearing a conversation requires end-to-end encryption of the media frames on participants' devices. Evaluate SFrame with a standard group key management protocol such as MLS. Before promising group E2EE, demonstrate client library support on both target platforms, key distribution only to authorized devices, an epoch change when a participant is removed, and rejection of an unencrypted fallback. [SFrame, RFC 9605](https://www.rfc-editor.org/rfc/rfc9605.html) · [MLS, RFC 9420](https://www.rfc-editor.org/rfc/rfc9420.html)

**Operations.** The server sees some metadata, including IP addresses, intended recipients, and connection times. Limit logs to items such as duration and failure category. Exclude credentials, SDP, and call content. Back up SQLite and server secrets separately from client keys. Support revoking a lost device and enrolling its replacement. On a brief network interruption, try to recover the transport, then show both participants the outcome.

## 6. R&D milestones and estimates

Estimates cover the remaining work after the local M0 prototype, assuming one engineer working with AI assistance. Mobile calling integrations and group E2EE are the largest uncertainties. Re-estimate after the first real international call and the first native incoming calls. External security review, certification, user support, and app store review time are separate.

| Milestone | Engineering hours | Exit criteria |
| --- | ---: | --- |
| M1. Internet voice calls, device identity, TURN, and recovery | 60–120 | Two independent networks, verified peers, a forced relay path, and recovery after a network change |
| M2. First native mobile client with video | 90–160 | A locked phone rings, the user can answer or cancel, audio works both ways, and cameras can be switched |
| M3. Second native mobile client | 80–150 | The same scenarios work across iOS and Android, including Bluetooth and missed calls |
| M4. Project-owned SFU and group E2EE | 150–320 | 15 publishing clients, membership and key changes, an untrusted relay, and bandwidth measurements |
| M5. Family release and operations | 50–100 | Closed enrollment, backup restoration, lost-device revocation, updates, and field results |
| **Total before contingency** | **430–850** | Both mobile platforms and group calling |
| **Total with 25% contingency, rounded** | **540–1,065** | About 54–107 weeks at 10 hours per week |

M1 and M2 together are estimated at **150–280 hours** for secure one-to-one internet calls and the first mobile client, before contingency and additional field fixes. At an illustrative 200 PLN/hour, the full contingency-adjusted estimate represents roughly 108,000–213,000 PLN of engineering time. Local M0 has no cloud bill. Budget separately for a VM, relay traffic, a domain, physical test devices, and mobile distribution. [Example VM pricing](https://www.digitalocean.com/pricing/droplets)

### Acceptance tests

- **First two-way call.** Confirm audible speech in both directions between two browser profiles. Repeat across two real networks after adding HTTPS and ICE/TURN support. Exercise cancellation during answer and a network interruption.
- **Locked-screen mobile pilot.** Make 20 calls over Wi-Fi and LTE with the receiving phone locked. The pilot target is at least 19 of 20 calls ringing within 10 seconds, with two-way audio within 5 seconds of answering.
- **Group pilot.** Run a 20-minute call with 15 publishing clients, including at least two physical phones. Remove a participant, verify the key change, and test reconnection.

For AI-assisted development, tie each iteration to one observable call behavior. Review the implementation and failure tests separately, with particular attention to call-state transitions and key handling. A human signs off on architectural decisions and tests real speech on real devices.

## 7. Verification status

The separate M0 prototype includes an original server and browser client. Its integration test starts a real server process with SQLite and exercises single-use login, offer/answer signaling, hang-up and cancellation, rejection of a third party, overlapping calls, concurrent enrollment for the final slot, and account persistence after restart.

The automated test uses synthetic SDP. Live browser audio, connectivity across independent networks, protection against a malicious signaling server, locked-screen mobile calls, and group media are still pending verification. The first open milestone is to hear speech in both directions.
