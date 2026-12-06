# neoEpyks: expert brief, round 2 (review of the merged design)

## Context

Read `BRIEF-R1.md` in this folder for the project and the owner's request. In round 1 two
independent experts wrote research + a design: `r1-fable.md` and `r1-astra.md` (both in this
folder). The lead architect merged them into `DRAFT-v1.0.md` (this folder). That draft will
replace `docs/SYSTEM_DESIGN.md` (v0.2).

### Main merge decisions (and why)

1. **MLS suite:** hybrid suite 0x0010 from the first real message if gate G0 passes on all
   clients (Fable). If it fails, the owner decides between delaying real history and classical
   + ReInit (Astra's "move the hybrid gate before real-history enrollment" risk).
2. **Hybrid identity root (AIK, Ed25519 + ML-DSA-65) on day 1** (Fable). Astra's point that a new
   key signed only by a forgeable classical identity cannot prove continuity supports it.
3. **Calls:** G1-G4 one-to-one stays v0.2 (relay-only TURN, end-to-end DTLS-SRTP, signed
   transcript in COSE, from Astra). At G5 every call is its **own short-lived MLS group**
   (Astra; so chat-only devices and room agents get no media key - Fable's room-epoch keys would
   have given member agents call keys), with SFrame, and **one call path through the SFU** for
   one-to-one and group calls (Fable).
4. **Membership:** server authorizes roster changes as control operations (Astra) + server is
   MLS external sender for removals (Fable) + epoch compare-and-swap + GroupInfo / external-commit
   rejoin (Fable).
5. **Push:** Web Push with self-generated VAPID is the default; `Notifier` interface with
   self-built app / optional project push relay / UnifiedPush (Fable).
6. **Distribution:** stages 0-5 merged from both (Fable's cells + discovery doc + capability
   tokens; Astra's writer term, planned move, disaster restore as new incarnation).
7. **Agents:** summoned mode default and member mode opt-in (Fable) + read/speak/act separation,
   policy broker, pilot limits (Astra) + automated flag and server circuit breaker (Fable). No
   call keys for agents.
8. **Budget** rows updated (G0 spikes, core, seams, agents) as estimates.

## What to do

Review `DRAFT-v1.0.md` as a hard but fair expert. You may use live web search to verify facts.
Focus on, in this order:

1. **Wrong facts or wrong citations**, especially claims that only one round-1 expert made
   (examples: RFC 10024 for X25519MLKEM768; Go 1.27 `crypto/mldsa`; Chrome 149 PQ DTLS rollout;
   Chrome 155 Web Crypto ML-KEM/ML-DSA; MLS PQ draft code point 0x0010 for
   `MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519`; OpenMLS hybrid suites behind a feature flag;
   `RTCRtpScriptTransform` Baseline Oct 2025; NIST IR 8547 dates; Skype export dates; RCS with
   MLS; Discord DAVE rollout; A2ABreak arXiv 2609.10871; MCP 2026-07-28 spec; RFC 9605 section
   numbers 5.2 and 7.2; RFC 9750 tie-breaking language).
2. **Design defects**: anything that would not work as written, contradicts itself, or breaks a
   stated guarantee (E2EE-only, one sequencer per room, agents never get call keys, no tax on the
   one-host case, relay-only IP privacy, the AIK and recovery model, call-group setup latency,
   external-commit rejoin authorization, server as external sender).
3. **Simplicity**: anything that is over-engineered for "simple but very effective", or a missing
   piece that a real implementation would need on day 1.
4. **Skype lessons**: an important Skype failure that the table misses or gets wrong.

Do not report style or wording preferences unless they change meaning. Do not re-argue a merge
decision above unless you have a concrete failure scenario.

## Output format

Markdown, English. Start with a verdict: `GO`, `GO with changes`, or `NO-GO`. Then a numbered list
of findings, most severe first. Each finding:

- **Severity:** BLOCKING (wrong fact that matters, or a design that fails) / SHOULD (real
  improvement) / NIT (minor).
- **Where:** section and the quoted sentence.
- **Problem:** what is wrong, with a source URL for any factual claim.
- **Fix:** the exact replacement text or the exact change.

At most 25 findings. Do not modify any file. Read-only.
