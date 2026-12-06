# neoEpyks: expert brief, round 4 (check of the owner-decision edits, BLOCKING only)

Context: `BRIEF-R1.md` to `BRIEF-R3.md`, the round-3 reviews `r3-astra.md` and `r3-fable.md`.
All round-3 findings were applied; the result was `SYSTEM_DESIGN-v1.0-final.md` (version 1.0).

The owner then answered the seven open questions. The lead architect applied the answers and produced
`SYSTEM_DESIGN-v1.1.md` (version 1.1, identical to the file in the repository). The word diff is in
`DIFF-v1.0-v1.1.txt`.

The owner's answers (6 December 2026), as given:
1. If the hybrid MLS suite fails G0: start classical with a written harvest risk, migrate later. "MVP and start matter more."
2. No per-family app builds: one app for everyone (so a project-run push relay).
3. The web client is a long-term first-class client.
4. Agents run at the model provider. neoEpyks stores their conversation history and communication so that they coordinate better.
5. Federation is a planned future feature, like post-quantum cryptography.
6. Recovery kits: undecided, discuss later; for now the admin holds them.
7. Yes, old iPhones may see only the explanation page. Focus now is the web client; macOS and Windows clients later if needed; mobile after that.

Main edits: version 1.1; web-first order; gates renumbered (old G5 group calls -> G4, old G6 operations -> G5,
old G7 cells/federation -> G6; old G4 native ringing -> M1 after a new D1 desktop gate); one app per platform
for every deployment, Notifier without a self-built option; web trust boundary text (CSP, published release
hashes); recovery kit default with the admin; agents at model providers, work rooms with member agents,
per-thread hop budget enforced by the headless client and backed by the server breaker, A2 planned and
budgeted, A2A later; federation planned; budget recomputed; open questions replaced by owner decisions.

## What to do

Read `SYSTEM_DESIGN-v1.1.md` with the diff. Report **only BLOCKING** findings that the v1.0 -> v1.1 edits
introduced or exposed: something that would not work as written, a contradiction between sections (for
example a stale gate number or a sentence that still assumes native apps or the old agent model), a stated
guarantee that the new text breaks, a wrong fact, a wrong budget sum, or an owner answer that was applied
wrongly or not at all. Do not re-review text the edits did not touch, do not repeat earlier-round findings,
do not report wording or style, and do not re-argue the owner's decisions. You may use live web search.

## Output

Markdown, English. Verdict first: `GO` or `GO with changes` or `NO-GO`. Then at most 8 findings, most severe
first, each with: Where (section + quoted sentence), Problem (with a concrete failure scenario), Fix (exact
replacement text). If there is nothing BLOCKING, say `GO` and stop. Do not modify any file.
