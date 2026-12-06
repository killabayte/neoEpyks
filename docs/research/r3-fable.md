# Verdict: GO with changes

**neoEpyks design v1.2, round-3 review (Fable) · 6 December 2026.**
Read: `BRIEF-R3.md`, `DRAFT-v1.2.md`, `r2-fable.md`, `r2-astra.md`, and the v1.1 → v1.2 diff. I changed no file except this one.

Four BLOCKING findings. All four are in text that the round-2 edits added or rewrote. Each fix is a rule change in sections 5, 6 or 8. The architecture, the gates and the build order stay. My estimate of the extra work is 30–60 hours (E), in the core row. The rest of the round-2 edits hold; the list is at the end.

`DRAFT-v1.3.md` and `r3-astra.md` appeared in the folder while this review was in progress. The four findings are against v1.2, as the brief asks, and were written before I opened either file. I then tightened the fix texts so that they also fit v1.3. The addendum after finding 4 says how each finding stands in v1.3: finding 1 is half applied there; findings 2, 3 and 4 are open.

## 1. The repair rule is a rollback with no bound and no proof

- **Where:** §6 "Order and delivery", step 4: "A member device that refuses a commit, or cannot process it, reports it. The server voids that commit and reopens the previous epoch. A device that had merged it resyncs by step 5." Also the §1 row ("A refused commit is voided by the repair rule"), §13 risk 6 and the G2 evidence ("An invalid commit arrives first; it is voided and an honest member restores progress").
- **Problem:** The rule has no limit in time, no check of the report, and no rule for what was built on the commit. Two scenarios.

  **(a) An honest fault rolls the room back.** Household room. Anna's laptop commits C1 (epoch 7 → 8). Ola's devices merge it. That evening Anna and Ola exchange 40 messages in epoch 8; all show *sent*. Ola's phone commits C2 (8 → 9) and adds her tablet. Jan's phone was off. In the morning it cannot process C1: a bad path secret for its subtree, or its own damaged state. It cannot tell which, so it reports. By the text the server "voids that commit and reopens the previous epoch". Nothing says what happens to C2, to the tablet's Welcome, or to 40 acknowledged messages. Every device that had merged it "resyncs by step 5", one external commit after another. A device with damaged state repeats this each time it comes online. That breaks step 7 ("It never drops accepted history silently") and the meaning of *sent* in step 8.
  RFC 9420 describes this exact case and gives the opposite rule: the commit "will be accepted by the group, and the resulting state will possibly be used as the basis for further Commits", and the late members "will need to either add themselves back with an external Commit or reinitialize the group from scratch". [RFC 9420 §16.12](https://www.rfc-editor.org/rfc/rfc9420.html#section-16.12)

  **(b) The host undoes a removal.** The person who runs the host has an account, Bob. Anna removes Bob from a room: commit C, merged by all, shown as done. The host marks C void. No client can check that a member refused it, because the report goes only to the server. Each device that merged C "resyncs by step 5": an external commit on "the current `GroupInfo`", which is now the one from before C, with Bob on the member list and in the tree. All three merge rules pass. Bob reads the room again, and every honest device gave him the new keys. A refused commit never looks done; this one did. So the text breaks "It can refuse a change and propose a removal. It cannot add anyone." and risk 6 ("it cannot add a reader").
  RFC 9750 warns about this recovery pattern: the client "trusts that the GroupInfo provided by the DS faithfully represents the state of the group, and not, say, an earlier state containing a compromised leaf node". [RFC 9750 §5.3](https://www.rfc-editor.org/rfc/rfc9750.html#section-5.3)

  The void was needed for a blind server. In v1.2 commits are `PublicMessage` and the server runs `neo-core`, so it can refuse a rule-breaking commit before it enters the log. Only a bad path secret can still pass, and for that case the answer is resync, not rollback.

- **Fix:** Replace step 4 with:

  > 4. **Repair without rollback.** The server never voids a stored commit and never reopens an epoch. It applies the three merge rules to the public parts of every commit, with the same `neo-core` code as the clients, and refuses a commit that breaks one before it enters the log. Only a bad path secret can still pass. A device that cannot process a stored commit, for that reason or because its own state is damaged, resyncs by step 5 and shows placeholders for the messages it missed. Nothing that other devices merged is undone. A client that the merge rules forbid to accept a stored commit never resyncs onto it: it stops sending in that room and shows the conflict, because the host or a member has broken the rules. If honest clients' checkpoints still diverge, sends stop until a verified recovery. [RFC 9420 §16.12](https://www.rfc-editor.org/rfc/rfc9420.html#section-16.12)

  In step 3, replace "The server cannot check encrypted path secrets or the client merge rules above." with "The server cannot check encrypted path secrets."

  Add the next paragraph after the three merge rules. Without it honest clients disagree with each other and with an honest server, and the room stops. Example: a device is off while a contact revokes a device. It learns the new list in another room, then replays an older commit that added the revoked device, and by rule 1 it must refuse a commit that everyone else merged.

  > These rules use only the commit, the group state and the certificates, so every honest client and the server reach the same answer, also when a device replays an old commit. Whether a device is still on its account's newest signed list, and whether its certificate on that list has expired, is not a merge rule. It is a duty of the sender: a client never adds such a device, and when it finds such a leaf it commits the removal before it sends, and posts the newer list in the room if the room lacks it (section 5). The server refuses a commit that adds such a device.

  For the same reason merge rule 1 loses its device-list clause; finding 2 gives its full text. In §5 "Device list", replace "refuse a leaf that is not on the list, and commit its removal" with "never add or send to a device that is not on the list or whose certificate has expired, and commit the removal of its leaf first".

  Add the next sentence to step 5, after "A stale device first replays the log it missed." The host can still make one device resync, by sending it bytes that it cannot process, and can then serve a `GroupInfo` from before a committed removal. So the resync needs its own check:

  > A device that still holds an epoch state accepts a `GroupInfo` only for a later epoch, and only if its tree and transcript hash follow from that state and the public parts of the commits since.

  In the §1 row, replace "A refused commit is voided by the repair rule (section 6)." with "A commit that a device cannot process is repaired by resync, never by rollback (section 6)." In its test, replace "an undecryptable message and an invalid commit to a room. Every client stays usable, shows a placeholder and catches up." with "and an undecryptable message to a room, and submit an invalid commit. Every client stays usable, shows a placeholder and catches up; the invalid commit never enters the log."

  In the G2 evidence, replace "An invalid commit arrives first; it is voided and an honest member restores progress." with:

  > A commit that breaks a merge rule arrives first: the server refuses it and an honest member's commit is accepted. A commit with a bad path secret for some devices is stored: those devices resync, and no acknowledged message disappears for the devices that merged it. A device that was off during a revocation replays the older commits without a refusal. The host offers a `GroupInfo` from before a committed removal: no client that holds a later state joins it. After a server restore from before a revocation, the revoked device rejoins by external commit: the first client that holds the newer list commits the removal before it sends, and no room stops.

  In risk 6, replace "Affected clients refuse it and the repair rule voids it (section 6). A malicious member could abuse refusals to slow a room; others can remove it." with "Affected devices resync by external commit (section 6). A malicious member could send such commits to slow a room; others can remove it."

  If the owner later wants automatic repair of a commit that no device but its sender can process, add the acknowledgements that RFC 9420 §16.12 describes. Do not bring back an unconditional void.

## 2. An identity reset moves a member's seat to a key that the server names

- **Where:** §5: "**Identity reset.** … The person creates a new AIK on a clean device. Contacts see a key change and verify again." §6: "The account-level member list, the room policy (who may add or remove) and the allowed suite set are part of the MLS group state, as in MIMI." Merge rule 1: "Every leaf that it adds belongs to an account on the member list, with a certificate on that account's latest signed device list (section 5)." Against §4: "The server holds no content key and cannot add anyone to a room." and §1: "An admin can block an account, but cannot read it or become it."
- **Problem:** The member list names accounts, not keys. MIMI's list is the same: a user URI and a role. [draft-ietf-mimi-protocol-07 §4.3.1](https://datatracker.ietf.org/doc/html/draft-ietf-mimi-protocol-07) So the link from an account to its AIK lives outside the group, and the reset path replaces it. v1.2 does not say who may start a reset, or what a room does with the new key. v1.1 had "the admin can only issue a new invitation"; that sentence is gone.

  Scenario: the host owner runs a script. It publishes a new AIK for the account `anna` as an identity reset, signs a device list under it with one device of his own, and sends an external commit to each of Anna's rooms. Jan's client shows "Anna's key changed". Then rule 1 holds: the leaf belongs to an account on the member list, and its certificate is on that account's latest signed list. Rule 3 holds. The client merges. The host reads every room that Anna is in, from that epoch on. The same clients "refuse a leaf that is not on the list, and commit its removal", so they put Anna's real devices out. The G2 test does not catch this: its script writes to `members`; this one writes to the directory.

  The other reading fails too. If a client keeps the old AIK until its user verifies the new one, clients that have verified and clients that have not disagree on rule 1, and the room stops. A relative who lost the phone and the kit cannot return to the household room until all 14 others have verified the new key.

  And if any of the person's devices may ask for the reset, a stolen ordinary device replaces the root. That breaks "So a stolen ordinary device cannot certify another one."

- **Fix:** In §6 "Room model", add after the quoted sentence:

  > Unlike MIMI, each member-list entry names the account together with the fingerprint of its AIK; for an agent account that is the owner's AIK.

  Replace merge rule 1 with the text below. It must cover the whole resulting tree: when a fingerprint changes, the leaves under the old AIK have to leave in the same commit.

  > 1. Every leaf in the resulting tree belongs to an account on the resulting member list. It uses the MLS signature key that its certificate names, and that certificate verifies under the AIK that the list names for that account (section 5). Removing an account removes all its leaves in the same commit.

  Replace the "Identity reset" bullet in §5 with:

  > - **Identity reset.** If a managing device was lost unlocked, or its storage was copied, revocation is not enough. The admin blocks the old devices and issues a new invitation for the same account. The person creates a new AIK on a clean device. No room follows by itself: each member list still names the old AIK, so no client accepts a leaf under the new one. A member whom the room policy allows re-admits the person with one commit that replaces the fingerprint and drops the old AIK's leaves, after the key-change warning and, where possible, a fingerprint check. That member's client offers the same step for every room where the policy allows it. The server, the admin and an ordinary device cannot move a seat to another AIK. The vault key changes. The same path serves a person who lost every device and the kit; their old history is then gone.

  In §1, replace the test "An admin reset gives no access to history and adds no device without a visible warning to contacts." with: "An admin reset gives no access to history and no seat in any room until a member of that room re-admits the new identity."

  Add to the G2 evidence: "A script on the host publishes a new AIK and a device list for a member and submits an external commit under it: every client refuses it and that device reads nothing."

## 3. "Remove only" lets the host pick the weakest suite, or none

- **Where:** §8 "Agility rules", rule 2: "The discovery document may remove suites from it for a deployment, never add one. A client remembers the strictest set it has seen, refuses anything outside it and says why." and "So a compromised host cannot downgrade new rooms." §9 seam 4. §12 G2: "The host removes the hybrid suite from discovery and serves only 0x0001 KeyPackages: no client creates a classical room."
- **Problem:** Rule 1 says it: "Suite numbers have no security order". Then removal has no safe direction either. The host chooses which suites survive.
  - **Two suites built in.** Both planned transitions ship such a release: the G0 fallback ("start on suite 0x0001 … and migrate later", so one release holds 0x0001 and 0x0010) and P1 (0x0010 and 0x0020). A compromised host removes the stronger one. That is a legal removal. Every client now creates rooms on the weaker suite and refuses the migration, and it *remembers* that set, so the downgrade stays after the host is cleaned. The G2 test fails in this case.
  - **One suite built in (day 1 when G0 passes).** The only possible removal leaves an empty set. One bad discovery document, from an attacker or from a typing error, makes every client refuse its own rooms and remember that. Putting the document right does not bring the clients back. The G2 test passes here only because no client can create any room.
- **Fix:** Replace rule 2 with:

  > 2. Every client release has a built-in allowed set and names one suite in it as *current*. The others are *legacy*: a client stays in a room that is already on a legacy suite until the room migrates, and never creates a room on one or migrates a room to one. The discovery document may retire legacy suites for a deployment: a client then joins no room on that suite, and remembers this. A room that the device is already in stays open and can still migrate. The document cannot retire the current suite and cannot add a suite; a client ignores a document that tries, and reports it. A client never creates or joins a room outside its set, even when the directory offers only other KeyPackages for a member; it reports that member's device as out of date. So a compromised host cannot move any room to a weaker suite, and no document can lock a client out of its rooms. An incompatible client cannot weaken a room; it is refused with the exact reason.

  In §9 seam 4, replace "and may remove suites from the clients' built-in allowed set (section 8)" with "and may retire legacy suites from the clients' built-in allowed set (section 8)".
  In the G2 evidence, replace the quoted sentence with: "The host publishes a discovery document without the current suite and serves only 0x0001 KeyPackages: every client ignores the document, creates no classical room and still opens its own rooms."

## 4. A stolen ordinary device can lock the owner out and stop its own revocation

- **Where:** §5: "**Revocation.** Any of the person's devices can ask the server to block a lost device at once; the server refuses it and proposes its removal in every room (section 6). The cryptographic revocation is the next signed device list, from a managing device or the kit." With §6: "every client does that step automatically".
- **Problem:** The block has no authority check, and a block wins over the key that can revoke. Scenario: Ola's phone, an ordinary device, is stolen unlocked. The thief asks the server to block Ola's laptop (her managing device) and her tablet. The server refuses both at once and proposes their removal in every room. The family's clients commit those removals automatically. Ola is out of every room. The thief's phone is still a valid leaf and reads everything. Ola's laptop holds the AIK and can sign the list that ends this, but the server refuses the laptop, so the list never arrives. With no kit at hand she needs the admin or an identity reset. The first device to ask wins, and the thief asks first.
- **Fix:** Replace the "Revocation" bullet with:

  > - **Revocation.** Any of the person's devices can ask the server to hold a lost device at once: the server stops serving that device. A hold removes no leaf. The revocation itself is the next signed device list, from a managing device or the kit. The server accepts a newer signed list, and a release of a hold that the AIK signed, on any connection, also from a held device. It refuses every device that the list drops and proposes the removal of those in every room (section 6). Only such a release, or the admin, ends a hold; a routine new list does not. A person with no managing device and no kit asks the admin, who can end a hold, or block a device: the server then refuses it and proposes its removal. Revoking any device rotates the vault key for future chunks.

  In §6 "Removals by the server", replace "For a blocked or revoked device" with "For a device that a signed list dropped or the admin blocked".

## Addendum: how the findings stand in `DRAFT-v1.3.md`

I did not review v1.3 as a whole. I checked only the sentences that the four findings touch.

**Finding 1: half applied.** v1.3 removes the rollback. Step 4 is now "Never roll back a published commit", and step 3, the §1 row, the G2 evidence and risk 6 agree with it. Skip my replacements for those places. The replacement for the §1 test still applies: its anchor is unchanged, and "Append … an invalid commit" no longer fits step 3 ("a commit that fails is never published"). Two parts of the fix are still missing.

1. *One answer to the merge rules.* v1.3 makes this gap wider. Rule 1 now tests "Every leaf in the resulting tree" against "that account's accepted device list". A client holds one such list for each contact ("Clients keep the number and digest they accepted for each contact"), and the server tested the commit against "its copies" at the time of the commit.

   Scenario, with an honest host. Jan's tablet is off from Thursday. On Friday a commit in the household room adds Anna's new tablet. Ola's phone is in the resulting tree and on her list 7. On Monday Ola revokes the phone: list 8, and a commit removes the leaf. On Tuesday Jan's tablet syncs its direct room with Ola first and accepts list 8. Then it replays Friday's commit in the household room. The phone is in the resulting tree and is not on list 8, so rule 1 fails. Step 4 says "Only a faulty or hostile server publishes a commit that breaks the merge rules". So the tablet refuses an honest commit, holds sends and blames the host. Every device that is off during a revocation can do this, and "A wiped profile is a lost device", so revocations are routine.

   The 30-day renewal does the same without any revocation. Each leaf carries "the certificate hash", and only its own device can update it. As written, when the old certificate leaves the list, every leaf that its device has not yet updated fails rule 1, in every room. With the texts below a renewal changes no leaf: the old certificate still verifies under the AIK, and the sender's duty looks at the device's certificate on the newest list.

   Apply three texts: the rule 1 text from finding 2; the paragraph "These rules use only the commit…" from finding 1, after the merge rules; and the §5 "Device list" replacement from finding 1, whose anchor is still in v1.3. Then, in step 3, replace "and the merge rules above, using its copies of the member list, the policy and the signed device lists." with "and the merge rules above. It also refuses a commit that adds a device that is not on its copy of the account's newest signed list, or whose certificate has expired."

   Add to the G2 evidence: "A device that was off during a revocation replays the older commits without a refusal. After a server restore from before a revocation, the revoked device rejoins by external commit: the first client that holds the newer list commits the removal before it sends, and no room stops."

2. *The check of the `GroupInfo` on resync.* Step 5 still says only "using the current `GroupInfo`". The host can make a device resync, and can then serve a `GroupInfo` from before a committed removal. Add the step 5 sentence from finding 1, and add to the G2 evidence: "The host offers a `GroupInfo` from before a committed removal: no client that holds a later state joins it."

**Finding 2: open.** The "Identity reset" bullet, the "as in MIMI" sentence and the §1 test are unchanged. Apply the fix as written; its rule 1 text replaces v1.3's rule 1.

v1.3 also makes the reset the normal end for some people. "Device certificates expire after 30 days, and only a managing device renews them." So the devices of a person "With no kit and no surviving managing device" are refused within 30 days, while the same sentence still says "the person can still chat on ordinary devices". Replace those words with "the person can still chat on ordinary devices until their certificates expire".

**Finding 3: open.** Rule 2 is unchanged up to "it is refused with the exact reason." Replace that part with my text. Keep v1.3's two sentences about the successor set and add after them: "A successor set names its own current suite." Without it no room could migrate to 0x0020. The seam 4 and G2 anchors are unchanged.

**Finding 4: open.** The first two sentences of the "Revocation" bullet are unchanged. Replace them with my text up to "the server then refuses it and proposes its removal."; keep v1.3's sentences from "Revoking any device rotates the vault key" on. The §6 anchor "For a blocked or revoked device" is unchanged.

v1.3 also changes items that I list as sound below: call admission, removal in a call, TLS on the app name, the path to P1. I judged them non-blocking in v1.2, and I did not review the new text.

## Checked and sound in v1.2

- **Facts re-checked today.** draft-08 lists 0x0010 with HPKE KEM 0x647a, and 0x0020 is its only suite with ML-DSA and a hybrid KEM. [draft-08](https://datatracker.ietf.org/doc/html/draft-ietf-mls-pq-ciphersuites-08) An external sender may send `add` and `remove` ([RFC 9420 §12.1.8](https://www.rfc-editor.org/rfc/rfc9420.html#section-12.1.8)), and released OpenMLS 0.9.2 has `ExternalProposal::new_add` and `new_remove`. [docs.rs](https://docs.rs/openmls/latest/openmls/messages/external_proposals/struct.ExternalProposal.html) Go 1.25 added `ConnectionState.CurveID`. [Go 1.25](https://go.dev/doc/go1.25) RFC 10073 defines `id-MLDSA65-Ed25519-SHA512`, and both parts must verify. [RFC 10073](https://www.rfc-editor.org/rfc/rfc10073.html) OpenMLS #2354 (draft-08 code points) was merged on 4 December 2026. [OpenMLS #2354](https://github.com/openmls/openmls/pull/2354)
- **Round-2 edits with no blocking defect.** Logical ID and attempt ID; one winner per invited account; relay policy before gathering and the hairpin self-test; the call group with the call module as external sender, the KeyPackage that names the call, human devices only; SFU negotiation outside MLS; the SFrame profile; the ten-second overlap; the call cutover; hybrid TLS by `CurveID` with the explanation page; P1 through 0x0020; ACME `tls-alpn-01`; backups with blobs; optional stage 1; the fenced restore; the retention rule; placeholders; the A1/A2 split. The budget sums are right.
