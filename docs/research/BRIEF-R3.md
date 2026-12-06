# neoEpyks: expert brief, round 3 (final check, BLOCKING only)

Context: `BRIEF-R1.md` and `BRIEF-R2.md` in this folder. Round 2 reviews: `r2-astra.md` and
`r2-fable.md`. The lead architect applied almost all round-2 findings from both reviewers and
produced `DRAFT-v1.2.md` (this folder; also now at
`docs/SYSTEM_DESIGN.md`).

Main changes from v1.0 to v1.2:
- Membership lives in MLS group state (member list, policy, allowed suite set); the server can
  refuse or propose removal, never add; client merge rules; repair rule that voids a refused
  commit; commits/proposals as PublicMessage checked by `neo-core` (WASM inside `neod`).
- Identity: composite AIK (RFC 10073 ML-DSA-65 + Ed25519) only on managing devices and in the
  recovery kit; signed numbered device list; separate device-auth key; context labels; identity
  reset path; vault key only in hybrid account rooms.
- Send retries: logical ID + attempt ID; one committed event per sender and logical ID.
- Calls: one winner per invited account; relay policy before gathering + relay hairpin self-test;
  G5 call group with call module as external sender, KeyPackage naming the call, human devices
  only, SFU negotiation outside MLS, SFrame profile, 10 s epoch overlap, cutover rule.
- PQ: allowed suite sets (no ordering), built-in client set that discovery can only shrink; TLS
  hybrid enforced by `neod` with an explanation page; P1 via suite 0x0020 (ML-DSA-44).
- Ops: ACME tls-alpn-01; backups include blobs; stage 1 optional; disaster restore fences the
  old host; retention rule; placeholders for bad events.
- Agents: A1 small (summoned mode, MCP room server, signed approval); A2 on demand (member mode,
  A2A with hop budget); runtime broker as guidance only.

## What to do

Read `DRAFT-v1.2.md` fully. Report **only BLOCKING** findings: something that would not work as
written, a contradiction between sections, a stated guarantee that the text breaks, or a wrong
fact that changes a decision. Focus on problems the round-2 edits introduced or left unresolved.
Do not repeat round-2 findings that were applied, do not report wording or style, and do not
re-argue decisions without a concrete failure scenario. You may use live web search.

## Output

Markdown, English. Verdict first: `GO` or `GO with changes` or `NO-GO`. Then at most 10 findings,
most severe first, each with: Where (section + quoted sentence), Problem (with a concrete failure
scenario), Fix (exact replacement text). If there is nothing BLOCKING, say `GO` and stop.
Do not modify any file.
