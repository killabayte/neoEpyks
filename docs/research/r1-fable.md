# neoEpyks expert round 1: research and independent neo design

**Author:** independent expert (Fable). **Date:** 6 December 2026.
**Inputs read:** `BRIEF-R1.md`, `SYSTEM_DESIGN-v0.2.md` (current), `SYSTEM_DESIGN-v0.1.md` (history).
**Status:** proposal. I changed no file except this one. I did not read the other expert's output.

**Evidence marks.** A link with no mark is a primary source that I opened in this session. **(S)** is a secondary source or a search snippet of a primary page. **(U)** is unverified. **(E)** is my own estimate.

**Short answer.** Keep the family-first build order of v0.2. Decide four things now, because they are cheap today and expensive to retrofit:

1. Commit to MLS, through one shared protocol core on every platform.
2. Use hybrid post-quantum key exchange from the first chat message, and a hybrid identity root.
3. Give every room exactly one sequencer, and every identifier a domain.
4. Treat an agent as a visible, owned room member with its own keys.

Growth then happens by copying the small deployment, not by redesigning it.

---

## Part A. Research

### A1. Skype by generation, and its bad decisions

**What happened**

- **2003–2011, peer-to-peer.** Clients formed an overlay. A node with a public address and spare capacity could become a supernode. Only login was central. [Baset and Schulzrinne, 2004](https://arxiv.org/abs/cs/0412017) (S: I could open only the abstract) The overlay software ("Global Index") was licensed from Joltid, a company of the founders. A 2009 lawsuit put the licence at risk until a settlement transferred the rights. [Skype S-1/A](https://www.sec.gov/Archives/edgar/data/1498209/000119312511096544/ds1a.htm) · [eWeek](https://www.eweek.com/networking/ebay-skype-settle-ip-suits-with-joltid-sans-index-ventures/) (S) The protocol was secret and the binary was obfuscated. [Biondi and Desclaux, Black Hat Europe 2006](https://blackhat.com/presentations/bh-europe-06/bh-eu-06-biondi/bh-eu-06-biondi-up.pdf) (S) The audio work was good: the linear-prediction layer of Opus "is based on the SILK codec". [RFC 6716](https://www.rfc-editor.org/rfc/rfc6716.html)
- **August 2007 outage.** About two days, "as a result of an unanticipated feature of our software". [S-1/A](https://www.sec.gov/Archives/edgar/data/1498209/000119312511096544/ds1a.htm) Skype's public account: mass restarts after Windows Update exposed a bug in network resource allocation, and self-healing failed. [eWeek](https://www.eweek.com/mobile/skype-blackout-fixed-caused-by-massive-pc-restart/) (S)
- **December 2010 outage.** Overloaded offline-messaging servers answered late. Windows client 5.0.0.152 crashed on the late answers. About half of all users ran that version. 25–30% of supernodes vanished. Restarting clients flooded the rest. The network failed almost completely for about 24 hours. Recovery needed thousands of operator-run "mega-supernodes". [S-1/A](https://www.sec.gov/Archives/edgar/data/1498209/000119312511096544/ds1a.htm) · [The Register on the CIO post-mortem](https://www.theregister.com/2010/12/29/skype_explains_outage/) (S)
- **2012–2016, the move into Microsoft.** Supernodes moved to about 10,000 Linux hosts run by Microsoft. [Tom's Hardware on Kortchinsky's analysis](https://www.tomshardware.com/news/Skype-Supernote-Linux-grsecurity-peer-to-peer,15509.html) (S) From 2013 the cloud woke sleeping mobile apps by push, because the P2P design needed an always-on node. [eWeek](https://www.eweek.com/networking/skype-harnesses-the-cloud-for-the-mobile-era/) (S) Chat moved to the Messenger protocol family (MSNP24) in 2014. [Wireshark wiki](https://wiki.wireshark.org/Skype) (S) Skype for Web started in November 2014 and first needed a browser plugin for calls. [TechCrunch](https://techcrunch.com/2014/11/14/skype-web-beta) (S) Skype and Teams later shared an internal WebSocket push channel, known from client code as "Trouter". I found no official description. [.NET blog](https://devblogs.microsoft.com/dotnet/modernizing-push-notification-api-for-teams/) (S, U) The P2P and cloud stacks ran side by side for years. Microsoft's Gurdeep Pall said out-of-order messages came from having to "sync two different state machines". [Thurrott, 2016](https://thurrott.com/cloud/microsoft-consumer-services/skype/73121/skype-transitioning-modern-mobile-friendly-architecture) (S) Old P2P clients and TV clients were then cut off. [The Register](https://www.theregister.com/2016/07/21/cloud_upgrade_for_skype_will_kill_os_x_linux_clients/) (S)
- **Privacy record.** "User public keys are certified by the Skype server at login." [Wikipedia, Skype security](https://en.wikipedia.org/wiki/Skype_security) (S) So the operator could issue a false certificate and impersonate a user. That conclusion is my inference. NSA material says PRISM collection from Skype began in February 2011. [NPR on the Guardian report](https://www.npr.org/sections/thetwo-way/2013/07/11/201192986/report-microsoft-helped-nsa-fbi-get-around-encryption) (S; the Guardian page could not be fetched) In 2013 Heise showed Microsoft servers visiting HTTPS links sent in chats. [Virus Bulletin](https://www.virusbulletin.com/blog/2013/05/microsoft-found-make-requests-urls-shared-skype/) (S) The Chinese TOM-Skype build logged and filtered chats. [Citizen Lab, 2008](https://deibert.citizenlab.ca/2008/10/breaching-trust/) (S) End-to-end encryption arrived in 2018 as a separate "Private Conversations" preview. [Signal](https://signal.org/blog/skype-partnership/) Skype's own filing lists interception demands as a business risk. [S-1/A](https://www.sec.gov/Archives/edgar/data/1498209/000119312511096544/ds1a.htm) Legacy Skype exposed user IP addresses (IMC 2011, cited in v0.2). It hid them by default only in January 2016. [PCWorld](https://www.pcworld.com/article/419289/skype-now-hides-your-ip-address-to-protect-against-attacks-from-online-trolls.html) (S)
- **Platform and product churn.** The Desktop API and SkypeKit were withdrawn from 2013. [InfoWorld](https://www.infoworld.com/article/2612787/microsoft-kills-skype-third-party-tools-for-the-desktop.html) (S; end dates conflict between sources) The 2017 redesign was rolled back in 2018 (v0.2 §1). The forced move from Classic 7 to Skype 8 was delayed after protest, then enforced in November 2018. [TechCrunch](https://techcrunch.com/2018/09/27/microsoft-will-end-support-for-skype-classic-in-november/amp/) (S) The Windows app moved from React Native to Electron. [Windows Central](https://www.windowscentral.com/microsoft-swaps-skype-over-electron-windows-10) (S) Lync became Skype for Business, a different stack under the same brand. Its online service ended on 31 July 2021. [Microsoft](https://learn.microsoft.com/en-us/lifecycle/announcements/skype-for-business-online-retirement) (S)
- **Retirement.** Skype ended on 5 May 2025. Microsoft's page gives three data dates: "January 2026", deletion from 1 April 2026, export portal until 15 June 2026. Private-conversation data and bot content do not migrate to Teams. [Microsoft support](https://support.microsoft.com/en-us/skype/skype-is-retiring-in-may-2025-what-you-need-to-know-2a7d2501-427f-485e-8be0-2068a9f90472)

**Bad decisions and lessons**

| # | Decision | Why it hurt | Lesson for neoEpyks |
|---|---|---|---|
| 1 | User machines carried infrastructure (supernodes, relays). | One client bug removed 25–30% of the control plane. Restarts amplified the failure. Phones could not carry the role. | Operator-run servers carry infrastructure. A device carries only its own traffic. Backoff with jitter. Staged client rollout. |
| 2 | Core technology licensed from the founders' company. | A licence dispute threatened the service in 2009. | Own the code. Depend only on open licences and open standards. |
| 3 | Secret, obfuscated protocol. | Nobody could check security claims. Each architecture change broke integrations. | Public wire contract, open source, reference client. |
| 4 | Operator-certified identity with no user verification. | "Encrypted" depended on the operator's honesty. | Device keys certified by the user's own root key. People can verify it. Loud key-change warnings. |
| 5 | Encryption as a claim, later as an opt-in mode. | PRISM, link scanning and TOM-Skype showed server access. | E2EE is the only mode. No server plaintext path. Each claim is a test. |
| 6 | Two message stacks run in parallel. | Out-of-order and duplicate messages. | One ordered log per room from day 1. Migrate by cutover, never by dual run. |
| 7 | Multi-device and offline delivery added late. | Messages waited for the sender to come back. Devices rang after an answer elsewhere (v0.2 §1). | Server store-and-forward, per-device cursors, one winning answer. |
| 8 | Always-on P2P node on phones. | Battery drain and missed calls. | Push wake, with authoritative call state on the server. |
| 9 | Direct media by default. | Years of IP exposure. | Relay by default. |
| 10 | Closed API, then withdrawn API. | Third-party clients, phones and TVs stopped working. | Versioned open protocol. Compatibility tested in CI. |
| 11 | Many client stacks and a feature-led redesign. | Regressions in basic tasks. Forced upgrades. | One protocol core. Stable core tasks. |
| 12 | One brand over unrelated stacks (Skype, Lync, Teams). | No shared protocol. Three migrations, then shutdown. | One protocol. A new product is a new client of it. |
| 13 | Account recovery weaker than login. | 2012: accounts were hijacked with only an e-mail address. [The Register](https://www.theregister.com/2012/11/14/skype_disables_password_reset_bug) (S) | No reset path that bypasses device keys. |
| 14 | Vendor-controlled lifecycle. | Users got a deadline and an export tool. | Self-hosting, documented export, tested restore. |

One thing P2P did well: media cost the operator almost nothing. [InfoQ, a Skype architect](https://www.infoq.com/articles/learnings-five-years-skype-architect) A family server does not need that saving.

### A2. Lessons from modern systems

- **Signal.** PQXDH (2023) added a hybrid key agreement for session setup, against harvest-now-decrypt-later. [Signal](https://signal.org/blog/pqxdh/) SPQR (October 2025) added a continuous post-quantum ratchet next to the Double Ratchet. It sends the 1,184-byte ML-KEM keys in erasure-coded chunks, authenticates the negotiation against downgrade, and re-runs formal proofs in CI. [Signal](https://signal.org/blog/spqr/) Group calls use a selective forwarding unit that never holds keys. Clients encrypt frames and rotate keys on join and leave. A general-purpose open-source SFU did not scale past 8 participants for them. [Signal](https://signal.org/blog/how-to-build-encrypted-group-calls/) Sealed sender and private contact discovery hide metadata from Signal's own servers, at the price of enclaves and oblivious storage. [Signal](https://signal.org/blog/sealed-sender/) (S) *Lesson:* hybrid, not pure PQ. Large keys need care. The SFU is a hard component. Metadata privacy against the operator is costly; a self-hosted family does not need it.
- **WhatsApp.** Multi-device replaced "the phone is the source of truth" with one identity key per device, a device list, QR linking, an encrypted history bundle for the new device, and encrypted app-state sync. [Meta engineering](https://engineering.fb.com/2021/07/14/security/whatsapp-multi-device/) Backups are end-to-end encrypted under a user-held secret. [Meta engineering](https://engineering.fb.com/2021/09/10/security/whatsapp-e2ee-backups/) (S) One Erlang host held 2 million connections in 2012. [WhatsApp](https://blog.whatsapp.com/1-million-is-so-2011) (S) *Lesson:* devices are first-class. One host goes very far.
- **Matrix.** Rooms are replicated across servers and merged by state resolution. In 2025 "Project Hydra" fixed two CVEs in that mechanism and needed a new room version. [Matrix.org](https://matrix.org/blog/2025/08/project-hydra-improving-state-res/) (S) Room names, topics and other room state sit on the server in plaintext by default. [Element](https://element.io/blog/hiding-room-metadata-from-servers/) (S) MLS is still not integrated; the Foundation's board lists fragmentation around MLS and MIMI as a risk. [Matrix.org, November 2026](https://matrix.org/blog/2026/11/governing-board-report-2026h1/) (S) *Lesson:* multi-master rooms are the complexity sink. Avoid them.
- **IETF MIMI.** Each room has one hub provider. "The hub provider is responsible for ordering and distributing messages". Providers talk HTTPS with mutual TLS. [draft-ietf-mimi-protocol-07](https://datatracker.ietf.org/doc/html/draft-ietf-mimi-protocol) · [draft-ietf-mimi-arch-03](https://datatracker.ietf.org/doc/html/draft-ietf-mimi-arch) Both are still drafts. *Lesson:* copy the shape. Do not depend on the drafts.
- **Telegram.** Cloud chats use client-server encryption. Secret chats are end-to-end encrypted but bound to one device. [Telegram FAQ](https://telegram.org/faq) *Lesson:* optional E2EE is mostly unused E2EE, and it breaks multi-device if added late.
- **Zoom.** The FTC found that Zoom claimed end-to-end encryption while its servers held the keys. [FTC](https://ftc.gov/news-events/blogs/business-blog/2020/11/zooming-zooms-unfair-deceptive-security-practices-more-about) (S) It later shipped real E2EE and, in 2024, a Kyber-768 option. [Zoom](https://news.zoom.com/post-quantum-e2ee/) (S) *Lesson:* a claim must be a passing test.
- **Discord.** All voice goes through its servers, so "your IP address is never leaked". [Discord](https://discord.com/blog/how-discord-handles-two-and-half-million-concurrent-voice-users-using-webrtc) Each guild is one process that routes and fans out its events. [Discord](https://discord.com/blog/how-discord-scaled-elixir-to-5-000-000-concurrent-users) DAVE encrypts calls with MLS for group keys, a per-sender key per frame, and WebRTC encoded transforms. The voice gateway is the MLS delivery service. Codec bytes that the packetizer reads stay unencrypted. The design was audited. [Discord](https://discord.com/blog/meet-dave-e2ee-for-audio-video) Text is not end-to-end encrypted. *Lesson:* one sequencer per room scales. MLS plus frame encryption is production-proven for calls.
- **Apple.** iMessage PQ3 uses a hybrid design for setup and for periodic rekeying. [Apple](https://security.apple.com/blog/imessage-pq3/) (S) Group FaceTime distributes fresh media keys when membership grows. [Apple Platform Security](https://support.apple.com/guide/security/facetime-security-seca331c55cd/web) RCS between iPhone and Android now uses MLS. [EFF, May 2026](https://www.eff.org/deeplinks/2026/05/victory-end-end-encrypted-rcs-comes-apple-and-android-chats) (S) *Lesson:* MLS is mainstream.
- **Teams and Meet.** In Teams, E2EE for one-to-one calls is off by default and disables recording and captions. [Microsoft](https://learn.microsoft.com/microsoftteams/teams-end-to-end-encryption) (S) Google Meet uses VP9 scalable coding for cameras and VP8 simulcast for sharing, per independent analysis. [webrtcHacks](https://webrtchacks.com/the-hidden-av1-gift-in-google-meet/) (S) Its meetings are encrypted to Google by default; client-side encryption is a separate option. [Google](https://support.google.com/meet/answer/12387251) (S) *Lesson:* features that need server plaintext fight E2EE. Choose at the start.
- **Cloudflare Orange Meets.** OpenMLS compiled to WASM runs in the browser with encoded transforms. The server only broadcasts. The hard part was ordering commits without a trusted sequencer; model checking found a case where the protocol did not recover. [Cloudflare](https://blog.cloudflare.com/orange-me2eets-we-made-an-end-to-end-encrypted-video-calling-app-and-it-was/) *Lesson:* MLS in WASM works. Let the server order commits.
- **XMTP.** An MLS-based network with an agent SDK. It uses the X-Wing hybrid KEM for Welcome messages. [XMTP docs](https://docs.xmtp.org/protocol/security) (S) *Lesson:* agents as MLS members have prior art.

### A3. Technology state, December 2026

**Post-quantum standards.** FIPS 203 (ML-KEM), 204 (ML-DSA) and 205 (SLH-DSA) are final since August 2024. NIST's project page still lists Falcon and HQC as "selected for ongoing standardization", with no final standard. [NIST, page updated 4 December 2026](https://csrc.nist.gov/projects/post-quantum-cryptography) NIST IR 8547 became final on 27 October 2026. [NIST](https://csrc.nist.gov/pubs/ir/8547/final) It deprecates quantum-vulnerable public-key algorithms after 2030 and disallows them after 2035. (S)

**Transport.** [RFC 10024](https://www.rfc-editor.org/info/rfc10024) (August 2026) standardizes X25519MLKEM768 for TLS 1.3. Go enables it by default since 1.24. [Go 1.24](https://go.dev/doc/go1.24) Go 1.26 added `crypto/hpke` and two more hybrid groups. [Go 1.26](https://go.dev/doc/go1.26) Go 1.27 added `crypto/mldsa` and ML-DSA in TLS and X.509. [Go 1.27](https://go.dev/doc/go1.27) OpenSSL 3.5 (April 2025) added ML-KEM, ML-DSA and SLH-DSA and prefers hybrid groups in TLS. [OpenSSL](https://openssl-library.org/post/2025-04-08-openssl-35-final-release) (S) OpenSSL 4.1 (October 2026) is its first release with DTLS 1.3. [OpenSSL](https://openssl-library.org/post/2026-10-23-openssl-41-final-release/) (S) Firefox reports that 52% of its TLS handshakes are post-quantum protected. No publicly trusted post-quantum certificate authority exists yet. [Mozilla, 3 December 2026](https://blog.mozilla.org/en/mozilla/post-quantum-transition/)

**Libraries per platform**

| Capability | Go server | Web | iOS | Android |
|---|---|---|---|---|
| Hybrid TLS 1.3 | Default since Go 1.24 | Chrome 131+, Firefox 132+, Safari on OS 26 (S) | Default in the OS 26 network stack (S) | Chrome and WebView (S). App network stacks: (U) |
| ML-KEM | `crypto/mlkem` | Not in WebCrypto of any shipping browser as of September 2026 (S: [1](https://github.com/awslabs/aws-jwt-verify/issues/304), [2](https://github.com/WebKit/standards-positions/issues/641)). Use WASM. | CryptoKit on OS 26: ML-KEM-768/1024, X-Wing ([Apple](https://support.apple.com/guide/security/quantum-secure-cryptography-apple-devices-secc7c82e533/web), S) | No platform API found (U). Use the shared core. |
| ML-DSA | `crypto/mldsa` (1.27) | Same as above | CryptoKit ML-DSA-65/87 (S) | Keystore ML-DSA-65/87 from Android 17 ([Help Net Security](https://www.helpnetsecurity.com/2026/04/17/android-17-beta-4-released/), S) |
| MLS | Only frames and signs external proposals. A pure-Go [mls-go](https://github.com/thomas-vilte/mls-go) exists: classical suites, no audit claim. | [OpenMLS](https://github.com/openmls/openmls) via WASM: target built, not tested upstream. [ts-mls](https://github.com/LukaJCB/ts-mls) has PQ suites and states it has no audit. | OpenMLS or [mls-rs](https://github.com/awslabs/mls-rs): iOS target built, not tested upstream | Same as iOS |
| Frame encryption | Forwards opaque frames | `RTCRtpScriptTransform`, Baseline since October 2025 ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpScriptTransform)) | Needs a libwebrtc build with a frame cryptor, for example the [webrtc-sdk fork](https://github.com/webrtc-sdk/webrtc) (S) | Same as iOS |

**MLS.** [RFC 9420](https://www.rfc-editor.org/rfc/rfc9420.html) is the protocol. [RFC 9750](https://www.rfc-editor.org/rfc/rfc9750.html) is the architecture. A strongly consistent delivery service "is trusted to break ties" between simultaneous commits. The post-quantum suites are in [draft-ietf-mls-pq-ciphersuites-08](https://datatracker.ietf.org/doc/draft-ietf-mls-pq-ciphersuites/). It is with the IESG and on the 17 December 2026 telechat. It defines hybrid suites such as `MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519` (0x0010) and ML-DSA suites (0x0020–0x0022). OpenMLS implements them behind a feature flag in both of its crypto providers, RustCrypto and libcrux. It uses the code points that draft-08 requests and warns that they "may still change". Its WASM crate uses the RustCrypto provider. [OpenMLS book](https://github.com/openmls/openmls/blob/main/book/src/traits/traits.md) mls-rs has an open request for the same suites. [issue 410](https://github.com/awslabs/mls-rs/issues/410) (S) Wire's core-crypto wraps OpenMLS for mobile and web but is GPL-3.0, which does not fit this MIT project. [Cargo manifest](https://github.com/wireapp/core-crypto/blob/main/crypto/Cargo.toml) (S)

**WebRTC security.** Post-quantum key agreement needs DTLS 1.3. The hybrid key share (about 1.2 KB) pushes the first handshake message over one datagram. [W3C webrtc-extensions #207](https://github.com/w3c/webrtc-extensions/issues/207) Chrome lists "PostQuantum cryptography for DTLS in WebRTC" as a gradual rollout from Chrome 149, with a temporary opt-out policy. [Chrome Enterprise notes](https://support.google.com/chrome/a/answer/10314655) Firefox had the hybrid group in WebRTC in Nightly in November 2024; release status (U). Safari: (U). Pion made DTLS 1.3 the default on its main branch on 31 October 2026 and supports X25519MLKEM768. Version 4 was a release candidate when its maintainer wrote on 6 November. [Pion maintainer](https://joturk.net/posts/dtls) WebRTC certificates stay classical. (S) [RFC 9605](https://www.rfc-editor.org/rfc/rfc9605.html) (SFrame) defines frame encryption and a standard way to key it from MLS. It gives no per-sender authentication against other group members.

**Media.** Opus 1.6 (December 2025) improved DRED and added bandwidth extension. [Opus](https://opus-codec.org/release/stable/2025/12/15/libopus-1_6.html) Browsers do not expose DRED. (S, U) AV1 encoding is practical in Chrome and missing in Safari. (S) WebTransport reached Baseline with Safari 26.4 in March 2026. (S) Media over QUIC is still a draft; the group's milestone to request publication is 31 December 2026. [IETF MoQ](https://datatracker.ietf.org/group/moq/about/) WebRTC stays the only complete cross-browser stack for calls.

**Distributed patterns.** A cell is a complete, isolated copy of the service behind a thin router. [AWS](https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/what-is-a-cell-based-architecture.html) (S) · [Slack](https://slack.engineering/slacks-migration-to-a-cellular-architecture/) (S) Cloudflare gives every Durable Object its own SQLite database and streams its log to object storage. [Cloudflare](https://blog.cloudflare.com/sqlite-in-durable-objects) (S) Litestream does the same for a plain SQLite file. [Litestream](https://github.com/benbjohnson/litestream/releases) (S) A server-assigned sequence fits when one node owns the room. CRDTs and state resolution are needed only when several nodes write the same room. Consensus is needed only for automatic failover with zero loss, and for a shared directory that changes without an operator.

**Agents.** MCP's 2026-07-28 revision made the core stateless and tightened OAuth (issuer validation per RFC 9207, client metadata documents). [MCP blog](https://blog.modelcontextprotocol.io/posts/2026-07-28/) A2A reached 1.0 on 12 March 2026 with signed Agent Cards and three bindings. [A2A](https://a2a-protocol.org/latest/blog/2026/03/12/a2a-protocol-ships-v10-production-ready-standard-for-agent-to-agent-communication/) A formal analysis then found 11 protocol-level weaknesses in A2A, including context injection and identity loss in delegation chains. [A2ABreak](https://arxiv.org/abs/2609.10871) Agent identity is an active IETF topic with no finished standard. [draft-ietf-wimse-aims](https://datatracker.ietf.org/doc/draft-ietf-wimse-aims/) (S) Prompt injection is unsolved. OWASP ranks it first and recommends least privilege, human approval and segregation of external content. [OWASP LLM01:2025](https://genai.owasp.org/llmrisk/llm01-prompt-injection/) The working design rules are the "lethal trifecta" ([Willison](https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/), S), Meta's "Rule of Two" ([Meta](https://ai.meta.com/blog/practical-ai-agent-security/), S) and control-flow separation ([CaMeL](https://arxiv.org/abs/2503.18813)). Chat is a proven attack path: Slack AI leaked private-channel data through an injected message and a rendered link. [The Register](https://www.theregister.com/2024/08/21/slack_ai_prompt_injection/) (S) Older protocols already solved loops: mail robots must not answer auto-submitted mail ([RFC 3834](https://www.rfc-editor.org/rfc/rfc3834.html)), and IRC forbids automatic replies to NOTICE ([RFC 2812](https://www.rfc-editor.org/rfc/rfc2812.html)).

---

## Part B. Independent neo design

### B1. Core principles

1. **Servers carry infrastructure. Devices carry only their own traffic.** From the 2007 and 2010 cascades and the phone battery problem.
2. **One room, one log, one sequencer.** From Skype's two state machines, Matrix's state resets, and the MLS rule of one commit per epoch.
3. **End-to-end encryption is the only mode.** From PRISM, link scanning, opt-in Private Conversations, Zoom and Telegram. The server holds no content key and never fetches a link from a chat.
4. **Users own identity. People can verify it.** From Skype's login server as certificate authority and the 2012 reset hijack.
5. **Standards on the wire, a published contract, a headless reference client.** From the obfuscated protocol and the withdrawn APIs.
6. **One protocol core, and one path per job.** From client-stack churn and dual stacks.
7. **Hybrid post-quantum where it is cheap. Cutover per room where it is not.** From Signal and Apple. No in-band downgrade.
8. **Scale by copying the small deployment.** From the supernode cascade, cell architectures and Discord's process per guild.
9. **Agents are visible, owned, least-privilege members. Never ghosts.** From Skype bots that needed cloud plaintext, and from Slack AI.
10. **Leaving and restoring are tested features.** From the 2025 retirement.

### B2. Architecture

```
 web / iOS / Android / headless client (also the agent adapter)
   UI shell + neo-core (Rust: MLS, device certificates, envelope, SFrame keys, backup)
        | HTTPS + WebSocket, TLS 1.3 hybrid          | WebRTC: ICE, DTLS-SRTP, SFrame
        v                                            v
 +----------------------- neod: one Go binary -------------------------+
 | api | sync | rooms (log, sequencer, MLS delivery) | directory | blobs |
 | calls | notify | turn (Pion) | sfu (Pion, later) | admin             |
 +------------------- SQLite (WAL) + blob directory -------------------+
```

**Components**

- **`neod`.** One Go process, one SQLite file, one blob directory. It terminates TLS itself, so hybrid key exchange works without a proxy. Modules talk through Go interfaces (B4).
- **`neo-core`.** One Rust library used by every client: MLS (OpenMLS, MIT), device certificates, envelope encoding, SFrame key schedule, backup format. It is built to WASM for the web and bound to Swift and Kotlin. This replaces three re-implementations of the most dangerous code. Discord ships `libdave` the same way, and Cloudflare ran OpenMLS in WASM. It adds Rust to the toolchain. I accept that cost.
- **Clients.** TypeScript web client, Swift and Kotlin apps (as v0.2), and a headless command-line client. The headless client is the reference client, the CI compatibility tool and the agent adapter. One tool, three uses.

**Protocols**

| Job | Choice |
|---|---|
| Commands and sync | HTTPS and one WebSocket. JSON for control, raw bytes for MLS messages. |
| Device authentication | Challenge and response with the device signature key. No passwords. |
| Group keys and chat | MLS (RFC 9420). Application messages are always `PrivateMessage`. |
| Media | WebRTC, Opus, VP8/H.264 baseline, SFrame keyed from MLS (RFC 9605 §5.2). |
| Relay | TURN (Pion), UDP and TLS on 443. |
| Notifications | Web Push (RFC 8030, 8291, 8292) first. APNs and FCM optional. |
| Message content | A small versioned CBOR structure that maps one-to-one to the MIMI content draft. |

**Identity and device keys**

- An account is `name@domain`. The domain is the deployment. The internal key is a random 128-bit ID.
- Each account has an **account identity key (AIK)**. It is a hybrid pair: Ed25519 and ML-DSA-65. The first device creates it.
- Each device has its own MLS signature key. The AIK signs a **device certificate**: account, device ID, device public key, kind (`human` or `agent`), expiry. Other people verify the AIK once. All devices of that person follow from it.
- The MLS credential carries the account, the device ID and the hash of the certificate. The certificate itself is fetched once from the directory and checked against the hash. So the large post-quantum signature stays out of the MLS tree.
- Each account has an **account room**: an MLS group of its own devices. Linking a device means an existing device adds it to this room. The room carries the AIK private key, the backup key, read positions, settings and verification state. This is the "trusted device approves a new device" rule of v0.2, expressed in MLS.
- **Invitation equals verification.** The link is `https://host/i/<token>#<secret>`. The fragment never reaches the server. It also holds the hash of the inviter's AIK, so the new member can check the inviter. The new device sends a MAC of its AIK under the secret to the inviter's device. The inviter's client then marks the new member as verified and publishes a signed statement. Members who verified the inviter can accept that statement, or compare fingerprints in person. This beats trust-on-first-use whenever the link travelled outside the server.
- **Recovery kit.** A 256-bit secret, shown as words or a QR code. It unwraps the AIK and the backup key. With no kit and no device, the admin can only issue a new invitation. That creates a new identity, contacts see a warning, and old history is gone. An admin can block an account. An admin cannot read it or become it.

**Rooms**

- Every conversation is a room: direct, group, account, and an optional household room. A room is one MLS group plus one log. Every device is a leaf. Fifteen people with three devices each is about 45 leaves.
- The MLS group is the cryptographic truth about who can read. The server keeps a roster only for routing. Each commit arrives with a roster change. Clients compare the roster with the MLS tree and alarm on a difference. Room policy (who may add or remove) lives in the MLS group context, and clients enforce it.
- The server is an MLS external sender. On revocation it proposes the removal; the next online member commits it. Clients accept only removals from it.
- Attachments are encrypted on the client with a random key. The key travels in the message. Link previews are made by the sender's client.

**Ordering and sync**

1. The server assigns `seq` per room in the same transaction that stores the event. Display order is `seq`. Clocks are never used for order.
2. A send carries a client message ID. A retry of the same (room, device, ID) returns the first result. The client shows "sent" only after the durable commit (as v0.2).
3. A commit carries the epoch it builds on. The server accepts it only if that epoch is current. Otherwise it answers `wrongEpoch`, the client applies the winning commit and retries. This is a compare-and-swap, and it removes the hardest MLS problem.
4. Application messages show their epoch in clear. The server accepts the current epoch and a small window of past ones. Clients keep that many past epochs.
5. With each commit the client uploads a fresh `GroupInfo`. A device with lost or stale MLS state rejoins by external commit. Its certificate and the roster authorize it. Without this rule, a restored phone is locked out for good.
6. A device keeps `last_seq` per room and a small inbox for Welcome messages and call invitations. On connect it sends its cursors. The server streams the gaps, then live events. An expired cursor gets an explicit resync.
7. Read positions travel as encrypted events in the account room. The server stores only delivery cursors.

**Data model (SQLite)**

`accounts`, `devices`, `device_certs`, `key_packages`, `rooms(id, kind, epoch, next_seq)`, `members(room, account, role)`, `events(room, seq, epoch, kind, sender_device, client_id, payload)`, `inbox(device, n, payload)`, `cursors(device, room, seq)`, `blobs`, `calls`, `push_subscriptions`, `invites`, `admin_audit`. Events hold ciphertext and routing fields only.

**History, backup and export.** New members get no old history. A person's new device gets history from the **vault**: chunks of that person's history, encrypted under the backup key and stored as blobs. Export is the same vault, decrypted locally into a documented format. This trades forward secrecy of backed-up history for recovery. It is visible and can be turned off.

**Calls**

- A call is a session in a room. The server owns the state machine of v0.2: ringing, one atomic winning answer per account, terminal cancel, decline and expiry, restart-safe.
- **Phase 1** stays as v0.2: two browsers, relay-only TURN, DTLS-SRTP end to end, fingerprints signed by device keys.
- **From phase 2**, the session descriptions inside call commands are MLS application messages. The server still sees ring, answer and cancel, but not the descriptions. Media frames get SFrame with keys from the room's MLS epoch. Identity and post-quantum protection for media then come from the room, not from DTLS. The separate fingerprint signature of phase 1 is retired.
- **From the group phase**, every call uses one path: client to SFU, SFrame inside. A one-to-one call is a room session with two participants. Relay-only one-to-one calls already send all media through the host, so the SFU costs no extra bandwidth and hides addresses equally well. One path gives the same code for "answer on the laptop, move to the phone", "add a third person" and screen sharing. TURN stays as the fallback transport for networks that block UDP.
- The SFU forwards simulcast layers, the loudest few speakers and the visible tiles. It never holds a media key. A key change is an MLS commit. Old and new epochs overlap for a few seconds.
- A room member's device can derive the call keys even when it is not in the call. SFrame tags are symmetric, so a member could also forge another member's media (RFC 9605 §7.2). For a family both are acceptable. A private side call uses its own room.

**Screen sharing.** As v0.2 §5. It is one more video track with a text content hint and its own bitrate rule. AV1 is optional where both ends have it.

**Push and ringing**

- The push payload is encrypted under a per-device symmetric key. The push service sees opaque bytes. The payload holds the call ID and the caller's account ID, enough to show the system call screen at once, then the client reconciles with server state.
- **Web Push is the default.** VAPID keys are self-generated, so it needs no vendor account. On an iPhone it is a notification that opens the call, not a ringing screen (v0.2 says the same).
- **Native ringing needs an app publisher.** APNs and FCM credentials belong to whoever publishes the app. So there are three options behind one `Notifier` interface: a self-built app with the family's own credentials; the project's app with an optional, content-blind **push relay** run by the project; UnifiedPush on Android. v0.2 does not name the relay. It is a real component with a governance cost.
- **No presence protocol.** "Reachable" means a live socket or a valid push subscription. It is a hint, never a promise.

### B3. Crypto agility and the post-quantum path

**Two different threats.** Recorded traffic can be decrypted later. That threat exists today and applies to key exchange. A forged signature only works at the moment of verification. That threat starts when a capable quantum computer exists. So confidentiality goes hybrid on day 1. Signatures can wait, except for long-lived roots.

| Layer | Day 1 | Later | Cost |
|---|---|---|---|
| Client to server TLS | X25519MLKEM768. Default in Go and current browsers. | Post-quantum certificates when the web PKI offers them. | None. |
| Room keys (MLS) | Hybrid suite `MLKEM768X25519` with Ed25519, if gate G0 passes on all platforms. Otherwise suite 0x0001 and a later cutover. | ML-DSA suites by per-room `ReInit`. | Larger KeyPackages, Welcomes and commits. Small at family size. |
| Identity root (AIK) | Hybrid Ed25519 + ML-DSA-65. | None needed. | About 5 KB per device certificate, fetched once. (E) |
| Device signatures | Ed25519. | ML-DSA when the suites are an RFC and the libraries ship them. Target: before 2030. | 2.4–3.3 KB per message. |
| Media | Phase 1: whatever DTLS the two browsers negotiate. Not promised as post-quantum. | From phase 2: SFrame keys from the hybrid MLS group. | No per-frame post-quantum cost. |
| Vault, attachments, invitation secret, inner push payload | 256-bit symmetric keys. The outer Web Push envelope is classical P-256 by its RFC. | — | None. |

**Why the identity root is hybrid on day 1.** The fingerprint that people verify is the hash of both public keys. Adding a key later changes the fingerprint, and every person must verify again. Root signatures are rare, so the size is irrelevant. The root can later certify post-quantum device keys with no human step.

**Where post-quantum is cheap or expensive.** FIPS sizes: an ML-KEM-768 key is 1,184 bytes and a ciphertext 1,088 bytes. An ML-DSA-65 signature is 3,309 bytes. An Ed25519 signature is 64 bytes.

- *Cheap:* TLS, one-off key encapsulation, anything symmetric.
- *Moderate:* MLS with a hybrid KEM. A KeyPackage grows from about 0.4 KB to about 2.7 KB. A Welcome for 45 leaves grows to roughly 100–130 KB. A commit with a path grows from under 1 KB to about 15 KB. (All E; measure at G0.) This is fine for a family and bad for rooms of thousands.
- *Expensive:* signatures. MLS signs every message, so ML-DSA adds kilobytes to each chat message. Media avoids this, because SFrame uses symmetric tags only.

**Agility rules**

1. A suite is a versioned number in the discovery document and in each room. There is no negotiation inside a session.
2. A deployment has a minimum suite. A client refuses anything lower and says so.
3. A room changes suite by MLS `ReInit`: one cutover, ordered in the log. No dual stack.
4. The server stores opaque MLS bytes. A suite change needs no server change.
5. The suite code points are provisional until the RFC. With one core on all clients this is a contained risk. A `ReInit` fixes it.

### B4. From one node to distributed

**The idea.** The unit of scale is the whole small deployment: one binary and one SQLite file. Call it a cell. A larger system is more cells plus a thin router. Federation is the same link between cells of different owners. One mechanism covers both.

| Stage | What is added | Trigger |
|---|---|---|
| 0. Family | One binary, one SQLite file. | Start here. |
| 1. Durable | Litestream to object storage or a second box. Scripted restore. Recovery point of seconds instead of the 24 hours in v0.2. | Before real family use. |
| 2. Media nodes | The same binary with `--role=media` in another region. The home cell issues tokens. No shared state. | Measured latency on real family routes. |
| 3. Cells | More home cells under one domain, a signed map (account or room to cell) and a stateless router. | One host is not enough, by measurement. |
| 4. Federation | The same server-to-server link to cells of other owners, with an allow-list. | A second household wants to connect. |

**Seams that must exist on day 1**

1. **Namespaced IDs.** `name@domain` and `room@domain` at the protocol edge. Random local IDs inside. No ID encodes a host or a time order.
2. **One sequencer per room.** Every write to a room is an append to its log, with compare-and-swap on the epoch. No transaction spans two rooms. A room can then move as one unit.
3. **Discovery document.** `/.well-known/neoepyks` returns the URLs for API, sync, blobs, TURN and SFU, plus the minimum suite. On day 1 they are all the same host. Clients never assume that.
4. **Capability tokens.** Short-lived, signed by the home cell, for one device, one room and one audience. A media or blob node verifies them without a database.
5. **Storage interfaces.** `EventLog`, `Directory`, `BlobStore`, `Notifier`, `Bus`. One implementation each: SQLite, local directory, in-process channels.
6. **The server-to-server shape.** A follower cell acts as a client for many users: submit an event to the room's hub, receive fan-out, fetch KeyPackages. This is the MIMI shape. Keep the client API compatible with it. Do not build it now.
7. **Portable accounts and rooms.** Export and import are specified from the first release.

**What stays deferred.** A second node, a broker, Postgres, object storage, Kubernetes, SFU cascading, geo routing, a federation protocol, key transparency.

**When consensus is needed.** Not for message order, because one cell owns each room. Not for the cell map at first, because an operator changes it rarely and can sign and push a file. Consensus is needed for automatic failover without data loss. Then use an existing replicated store behind `EventLog`. Never write one.

**Why this does not tax the family.** Stage 0 runs zero extra processes. The seams are naming rules, interfaces and one static document. End-to-end encryption is unchanged at every stage, because MLS does not depend on server topology.

### B5. AI agents as chat participants

**Model.** neoEpyks is not an agent runtime. It gives agents an identity, a room and rules. The model and its tools run elsewhere.

- **Identity and ownership.** An agent is an account of kind `agent` with its own device key. Its certificate is signed by its own AIK and carries a delegation signed by the owner's AIK: owner, scope, expiry. A short expiry makes revocation natural. The profile may embed a signed A2A Agent Card. The badge "agent of Alice" cannot be removed or faked.
- **Two modes.**
  - *Summoned (default, the only mode in family rooms).* The agent is not a room member. A person selects messages and sends them to the agent in a one-to-one encrypted room. The reply returns as that person's message, labelled "via agent". The agent sees only what one human chose. This needs no new cryptography.
  - *Member (work rooms, opt-in per room).* The agent is an explicit MLS member. It sees everything in that room from the moment it joins and nothing earlier. Adding it is a visible membership event. The room shows a permanent "an agent can read this room" marker.
- **No ghost access.** There is no bot API with server-side plaintext. If an agent can read, it is in the MLS roster and every client shows it.
- **Permissions.** Per room: read, post, react, media. Default: read and post. An agent cannot add members, approve devices, hold an admin role, or receive call media without an explicit grant. Any human member can mute or remove an agent. Humans outrank agents.
- **MCP and A2A at the edge.** The headless client runs next to the agent. It holds the keys and exposes the room as an MCP server: list rooms, read since a cursor, send, request approval. An optional adapter maps a thread to an A2A task and carries A2A messages as a typed content part. The home server never bridges, because a bridge on the server would need plaintext.
- **Loop prevention.** Every agent message carries an `automated` flag in authenticated data, like `Auto-Submitted` in mail. The adapter never answers an automated message unless it is addressed to it and the thread's hop budget is not used up. A human message resets the budget. The server adds a circuit breaker from metadata alone: after N consecutive agent events in a room, further agent sends are refused until a human posts.
- **Quotas.** Per agent: messages per minute, bytes per day, number of rooms. Per room: number of agents. Per owner: number of agents. The server enforces them without reading content.
- **Prompt-injection containment.** Chat is untrusted input. The design removes one leg of the trifecta where it can:
  - The adapter passes each message as data with sender and trust label. It never merges chat into instructions.
  - Agent memory is per room by default.
  - Clients do not load remote content from agent messages. No auto-fetch, no remote images. This closes the rendered-link exfiltration path.
  - An agent that holds tools with outside effects must ask for **approval in chat**: a structured request that the owner signs on their own device. That is the human-approval leg of the Rule of Two.
  - The agent's profile lists its capabilities: reads room, posts, has network, tools. It is self-declared and shown as such.
- **Audit.** The room log is the audit trail of everything the agent said. The adapter keeps a local log of tool calls for the owner. neoEpyks cannot verify what a model did outside the room, and the UI must not suggest it can.

**Residual risk.** A member agent with network access can leak a room. No protocol prevents that. The defences are the default mode, the visible marker and the owner's accountability.

### B6. What not to build

| Cut | Reason |
|---|---|
| Peer-to-peer overlay, DHT, direct media by default | Skype's outages and IP leak. |
| A custom cryptographic protocol or wire obfuscation | Standards exist: MLS, SFrame, TLS, HPKE. |
| Multi-master rooms, CRDT state, state resolution | One sequencer per room is enough. Matrix shows the price. |
| Federation in the first releases | Keep the seams, defer the protocol until MIMI settles. |
| Microservices, broker, Kubernetes, Postgres | One host is enough for a family and for far more. |
| Media mixing server, SFU cascading | Mixing breaks E2EE. Cascading is for large events. |
| Media over QUIC, WebTransport media | Not finished, and no gain for 15 people. |
| Server-side search, link previews, AI features | They need plaintext. They belong on clients and agents. |
| A bot platform with server-side access | Ghost readers. See B5. |
| Key transparency log, sealed sender, private contact discovery | Built for millions of strangers. A closed family directory with verified invitations does the job. |
| Post-quantum signatures on every message now | Kilobytes per message for a threat that is not retroactive. |
| Phone numbers, global directory, PSTN, SMS | Spam, vendor accounts and regulation. |
| Electron wrapper, stories, heavy social features | Skype's churn. Add a wrapper only for a measured need (v0.2). |

### B7. Phased roadmap with gates

The v0.2 order is right: voice, chat, screen, native ringing, group calls. I add one risk gate at the start and two side tracks.

| Gate | Scope | Evidence to pass |
|---|---|---|
| **G0. Risk spikes** (parallel with G1) | (a) `neo-core` with the hybrid MLS suite in three browsers, iOS and Android. (b) SFrame through `RTCRtpScriptTransform` in three browsers. (c) TURN over TLS and HTTPS on one port 443, split by server name. | Two devices create a group, add a member, exchange messages, restart, and rejoin by external commit. Sizes recorded. Each failure selects a written fallback: classical suite now and `ReInit` later; a browser allow-list; a second IP. |
| **G1. First useful call** | As v0.2. | As v0.2. |
| **G2. Durable private chat** | MLS rooms, log and sync, account room, recovery kit, vault, export, headless client. | v0.2 chat tests, plus: a database dump contains no plaintext; two concurrent commits converge; a restored device rejoins; the previous client release passes CI against the new server; hybrid suite and hybrid AIK active. |
| **G3. Screen sharing** | As v0.2. Call setup moves into MLS messages. SFrame on one-to-one media. | v0.2 tests, plus: a call with wrong MLS keys shows no media. |
| **A1. Agents v1** (side track after G2; must not delay G4) | Agent accounts, summoned mode, member mode behind a room policy, adapter with MCP. | Loop test: two agents stop within the hop budget and the breaker fires. Injection test set: planted instructions cause no send to another room and no remote load. A human removes an agent in two actions. |
| **G4. Native ringing** | As v0.2, plus the `Notifier` options and the relay decision. | v0.2 tests. The relay log shows only opaque payloads. |
| **G5. Group calls** | SFU, SFrame, one call path for all calls. | v0.2 group tests, plus: one-to-one and group calls run the same code; removal rotates keys; the SFU host cannot decode a captured frame. Only now may the project claim post-quantum protected media. |
| **G6. Operations** | Litestream, restore drill, optional media node. | Restore on a clean host within the stated time. Clients reconcile or get an explicit resync. |
| **P1. Post-quantum signatures** (when ready) | `ReInit` rooms to an ML-DSA suite. | Suites are an RFC. The core ships them on all platforms. Measured message size is accepted. |
| **G7. Cells and federation** | Only on a measured need. | A second cell serves a room with members homed on the first. Loss of the router does not lose data. |

**Effort (E).** The shared core replaces per-client crypto work, so I expect it to be neutral against v0.2's chat and group rows. Day-1 seams: 10–20 hours. Agents v1: 60–120 hours. Cells and federation: 150–300 hours, unfunded until needed. Re-estimate after G0.

### B8. Top risks and open questions

**Risks**

1. **MLS post-quantum suites are not yet an RFC.** OpenMLS has them behind a flag. Upstream builds but does not test iOS, Android and WASM. G0 exists for this.
2. **The web client trusts the host that serves its JavaScript** (v0.2 says so). Keys in a browser are weaker than keys in an app. Treat the web as the entry tier.
3. **Frame encryption details.** Browsers' packetizers need some codec bytes in clear, as Discord and Cloudflare found. Native clients need a libwebrtc build with a frame cryptor. Both are real work.
4. **Push relay.** It is a project-run dependency for people who use the project's app. It needs an owner, a budget and a privacy statement.
5. **MLS state loss.** Restores, reinstalls and long-offline devices will desynchronize. A server restore can also leave clients ahead of the server. They must then follow the server's log again: re-submit what they kept, or rejoin by external commit. This path must be tested as hard as the happy path.
6. **The server does not validate MLS.** If a client lies or has a bug, the roster and the MLS tree can diverge, and a malformed commit can stall a room. Clients must alarm. Later the server can validate commits with the same core.
7. **One engineer, five languages.** Rust is the new one. If G0 shows the core is too heavy, the fallback is ts-mls on the web only, which has no audit.
8. **Agents can leak what they can read.** Containment reduces the risk. It does not remove it.
9. **Single host.** An outage stops calls. Litestream protects data, not availability.
10. **Metadata.** The server sees who talks to whom and when. That is acceptable when the family runs it. Federation would show it to other operators.

**Open questions for the owner**

1. Is a project-run push relay acceptable, or must every family build its own app?
2. Is the web client a long-term first-class client, or a bootstrap?
3. Where will agents run: on family hardware or at a model provider? This decides how strict the default must be.
4. Is federation a real requirement or an option to keep open? My design only keeps it open.
5. Does every member get a recovery kit, or does the household admin hold sealed kits for less technical relatives?
6. Should the AIK live on every device of a person, or only on devices marked as trusted? I chose every human device for simplicity.

### B9. Changes relative to v0.2

- MLS is a decision, not an evaluation. One Rust core carries it on all platforms.
- Hybrid post-quantum from the first chat message. Hybrid identity root.
- Account room, recovery kit, invitation as verification, external-commit rejoin.
- After the SFU exists, one call path. Media keys come from the room's MLS group.
- Web Push is the default notification path. The push relay is named as a component.
- Day-1 seams for cells and federation, at no runtime cost.
- A concrete agent model in place of "a later product decision".
- Recovery point of seconds through log streaming, instead of 24 hours.

Everything else in v0.2 stands: the Skype evidence table, the call state machine, relay-only calls, the screen-sharing rules, the release gates and the honesty about what a small pilot proves.

### Claims I could not verify against a primary source

- Skype's login server as certificate authority: from Wikipedia, not from Berson's 2005 report. Supernode details: only the abstract of the 2004 paper opened. "Trouter": no official source.
- PRISM dates and the Heise link test (press summaries only).
- NIST IR 8547 final dates of 2030 and 2035 (NIST's page confirms "final", the dates come from summaries).
- Firefox and Safari status for post-quantum DTLS in WebRTC. Chrome's status is "gradual rollout from 149", not "on for everyone".
- WebCrypto status after September 2026, and ML-KEM in Android platform APIs.
- Whether browsers will ever expose Opus DRED.
- That OpenMLS's hybrid suite runs correctly on iOS, Android and WASM. Upstream only builds those targets. This is gate G0.
- All size and effort figures marked (E).
