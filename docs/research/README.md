# Research and expert reviews for the neo design

This folder keeps the research and the four review rounds behind `docs/SYSTEM_DESIGN.md` version 1.1.
Two independent experts did each round: Fable 5.2 (maximum effort) and Astra 6.2 (maximum reasoning).
Each round started from a brief by the lead architect.

| Round | Brief | What was given to the experts | Fable | Astra |
| --- | --- | --- | --- | --- |
| 1 | [BRIEF-R1.md](BRIEF-R1.md) | Design v0.2 (commit db58a97). Task: research Skype's architecture and its mistakes, then propose an independent design. | [r1-fable.md](r1-fable.md), research and design | [r1-astra.md](r1-astra.md), research and design |
| 2 | [BRIEF-R2.md](BRIEF-R2.md) | Draft v1.0, merged from both round-1 designs. | [r2-fable.md](r2-fable.md), GO with changes | [r2-astra.md](r2-astra.md), NO-GO |
| 3 | [BRIEF-R3.md](BRIEF-R3.md) | Draft v1.2, with the round-2 findings applied. Blocking findings only. | [r3-fable.md](r3-fable.md), GO with changes | [r3-astra.md](r3-astra.md), NO-GO |
| 4 | [BRIEF-R4.md](BRIEF-R4.md) | Version 1.1: version 1.0 with the owner's answers to the seven open questions. Blocking findings only. | [r4-fable.md](r4-fable.md), GO with changes | [r4-astra.md](r4-astra.md), GO with changes |

Almost all round-2 findings were applied; [BRIEF-R3.md](BRIEF-R3.md) summarises the changes.
All round-3 findings were applied.
All round-4 findings were applied except Astra finding 5, a hop grant that the server signs and spends.
Fable judged that finding not blocking. Version 1.1 only states how the per-thread hop budget and the server breaker work together.

The intermediate drafts named in the briefs (`DRAFT-v1.0.md`, `DRAFT-v1.2.md`, `SYSTEM_DESIGN-v1.0-final.md`, `SYSTEM_DESIGN-v1.1.md`, `DIFF-v1.0-v1.1.txt`) are not stored here.
The reviews in rounds 2 to 4 quote the text they refer to.
Design v0.1 is commit 9ca96a8 and v0.2 is commit db58a97; the current design is `docs/SYSTEM_DESIGN.md`.

The files are kept as written. The only change replaces local machine paths with repository paths.
