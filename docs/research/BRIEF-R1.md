# neoEpyks: expert brief, round 1 (research + independent design proposal)

## Context

neoEpyks is the owner's open-source "new Skype". The current design is v0.2 in
`docs/SYSTEM_DESIGN.md` (also copied as `SYSTEM_DESIGN-v0.2.md` next to this brief; v0.1 is
`SYSTEM_DESIGN-v0.1.md`). Read v0.2 fully before you start.

Summary of v0.2 (do not trust this summary over the file):
- Self-hosted, open source, up to 15 family members, no phone number / vendor account.
- First release: 1:1 voice, durable private (E2EE) chat, desktop screen sharing. Later: native
  mobile ringing, group calls (own SFU), agents.
- One Linux host, one Go service, SQLite (WAL), Pion TURN, relay-only 1:1 calls for IP privacy,
  WebRTC DTLS-SRTP for 1:1, MLS evaluated for chat/group keys, SFrame for group media.
- Section 1 maps documented Skype failures to decisions and regression tests.
- Agents were "a later product decision": versioned envelope + room authz only.

## The owner's request (2026-12-06, translated from Russian)

"Study the project, and together with the experts research everything possible on the topic
'Skype system design', and propose a new (neo) design based on modern technologies. We are
designing a new Skype, with the ability to extend: post-quantum cryptography, distributed server
systems, chat for AI agents. The design must be simple but very effective. Take into account all
of Skype's previous bad decisions and make an improved, modern version."

So the scope grows beyond v0.2: post-quantum crypto, distributed/scaled-out servers and AI agents
in chat are now explicit extension goals. "Simple but very effective" is the main quality bar.

## What we need from you

### Part A: research (use live web search; cite primary sources with URLs)

1. **Skype architecture across generations and its bad decisions.** 2003-2011 P2P era
   (supernodes / relay nodes, KaZaA-Joltid heritage, proprietary obfuscated protocol, SILK,
   login servers), the 2007 and December 2010 outages (root causes and recovery), the Microsoft
   era (2012-2014 move of supernodes into Microsoft datacenters, MSNP24 / "Trouter" / cloud
   chat sync, Skype for Web, Electron rewrite, Skype for Business / Lync, convergence with
   Teams), mobile battery/push problems, multi-device sync, message ordering, privacy and
   lawful-intercept trust (encryption claims vs reality, PRISM reporting), closed API and the
   killing of third-party clients, UX churn (2017-2018 redesign), and the 2025 retirement and
   data export. For each bad decision: what it was, why it hurt, and the lesson.
2. **Lessons from modern systems.** Signal (PQXDH, triple ratchet / SPQR, sealed sender,
   private contact discovery, its calling SFU), WhatsApp (multi-device, E2EE backups, scale on
   Erlang), Matrix (federation, state resolution, metadata leakage, complexity, MLS work),
   Telegram (non-E2EE default criticism), Zoom (E2EE design), Discord (Elixir scale, voice SFU,
   DAVE E2EE protocol), iMessage PQ3, FaceTime/Meet group calling, Teams. Only what is relevant
   to our design.
3. **Modern technology state as of December 2026.** Post-quantum: FIPS 203/204/205, HQC,
   hybrid X25519MLKEM768 in TLS 1.3 and in browsers/Go/OpenSSL, PQ or hybrid MLS ciphersuites,
   PQ in DTLS 1.3 / WebRTC, SFrame. Real library availability per platform (Go stdlib, Rust,
   WASM/browser, Swift/CryptoKit, Kotlin/Android). MLS RFC 9420, IETF MIMI. Media: WebRTC, SFU,
   simulcast/SVC, AV1, Opus (incl. DRED/deep-learning redundancy), Media over QUIC,
   WebTransport. Distributed patterns: cell-based architecture, federation, sequence vs CRDT,
   when consensus is needed. AI agents: MCP, A2A, agent identity and delegated authorization,
   prompt-injection risks when agents read chat.

Mark every claim you could not verify. Prefer primary sources (RFCs, NIST, vendor engineering
blogs, peer-reviewed papers, SEC filings) over secondary press.

### Part B: your independent neo design

Be concrete and opinionated. Prefer standards over custom protocols. Include:

1. **Core principles** (at most 10), each linked to a specific Skype failure or modern lesson.
2. **Architecture**: components, protocols, data model, identity and device keys, rooms,
   ordering and sync, calls (1:1 and group), screen sharing, push/ringing.
3. **Crypto agility and the PQ path**: what is post-quantum (or hybrid) on day 1 and what comes
   later, with the real library availability per client platform. Harvest-now-decrypt-later vs
   authentication threat. Where PQ is cheap (transport, KEM) vs expensive (signatures, MLS
   bandwidth, media).
4. **From one node to distributed**: how one self-hosted binary on one host grows into a
   multi-node / multi-region / federated system *without a redesign and without taxing the
   small deployment*. Which seams must exist on day 1 (IDs, sequencing, storage interfaces,
   homeserver ownership of rooms, etc.) and which infrastructure is deferred.
5. **AI agents as chat participants**: identity, ownership, permissions, E2EE (agent as
   explicit MLS member?), MCP/A2A bridging, loop prevention, quotas, prompt-injection
   containment, human visibility and audit.
6. **What NOT to build** (complexity you would cut and why).
7. **Phased roadmap with gates** (keep the family-first build order unless you argue it is
   wrong).
8. **Top risks and open questions.**

### Hard constraints from the owner

- "Simple but very effective": the smallest deployment must still be one binary on one host
  with one embedded database. Extension paths must not tax that case.
- Self-hosted and open source; no phone number and no mandatory vendor account.
- Learn from Skype's failures explicitly (cite them).
- Do not modify any file. You are read-only except for your own output.

## Output

Markdown, English, about 5,000-8,000 words, structured as Part A then Part B. Short sentences.
No filler. Put sources inline as links.
