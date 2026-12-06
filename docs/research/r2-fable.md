# neoEpyks design v1.0: round-2 review (Fable)

**Reviewer:** independent expert (Fable). **Date:** 6 December 2026.
**Read:** `BRIEF-R2.md`, `BRIEF-R1.md`, `DRAFT-v1.0.md`, `r1-astra.md`, `r1-fable.md`, `SYSTEM_DESIGN-v0.2.md`. I changed no file except this one.

## Verdict: GO with changes

The shape is right, and the eight merge decisions hold in outline. I amend two of them, each with a concrete failure scenario: decision 4 (finding 1) and decision 7 (finding 18).

Two things must change before v1.0 replaces v0.2, because each breaks a guarantee that the draft states. The host can add a reader to a room (finding 1). The identity root sits on every device, so revocation cannot be enforced (finding 2). Both fixes are contained: new rules for clients and two small data structures. The architecture stays.

25 findings: 2 BLOCKING, 17 SHOULD, 6 NIT. My estimate of the extra work for findings 1 to 5 is 60–130 hours (E), most of it in the core row of the budget.

Every fact that the brief named is correct as of today; finding 20 tightens the wording of three of them. Two other facts are wrong: the ML-DSA row (finding 14) and the VIA row (finding 15). The list of confirmed facts is at the end.

Evidence marks are the draft's: (S) secondary source or search snippet, (U) unverified, (E) my estimate. Three PDFs (NIST IR 8547, the VIA paper, the Matrix slides) were read from their text layer.

## Findings

### 1. The host can add a reader to any room

- **Severity:** BLOCKING
- **Where:** §6 "Room model": "The server checks room policy (who may add or remove) and records the approved roster change. An authorized member device then commits the MLS change. Every client checks that the MLS tree matches the approved roster and raises an alarm on any difference." §6 "Order and delivery", step 4: "A device with lost or stale MLS state rejoins by external commit. Its certificate and the roster authorize it."
- **Problem:** The server holds both things a joiner needs: the roster and the `GroupInfo`. [RFC 9750 §6.1](https://www.rfc-editor.org/rfc/rfc9750.html#section-6.1) says that "a member publishing a GroupInfo object authorizes anyone to join who has access to the GroupInfo object", unless the join is "blocked by the DS or rejected by clients". Here the DS is the party that the guarantee must hold against. The draft promises that the server "holds no content key" and that an admin "cannot read it or become it".
  Scenario: Anna and Jan have a direct room. The person who runs the host has an account too. He adds one row to `members`: his account, that room. His client now sees itself on the roster with no MLS state. That is the "lost state" case of step 4, so it joins by external commit from the stored `GroupInfo`. Anna's and Jan's clients check the tree against the roster: equal. They check his certificate against his AIK: valid, and verified long ago. He reads every message from that epoch on. No member device took part. No alarm fires, because nothing differs. A removed member whom the host puts back gets in the same way.
  Two more defects in the same text. "Raises an alarm" is too weak: a client that has merged the commit already encrypts to the intruder. And approval and commit are two steps, so every client sees a difference between them. If the committing device dies, the difference stays.
  The Matrix 2026 slides call server-controlled membership probably the biggest defect of Matrix today, and say that only room members with permission should be able to add users. [State of the Union 2026, slide 40](https://2026.matrix.org/slides/slides_BVPGVY.pdf#page=40) (my reading of the slide's text layer) MIMI carries participant-list changes as proposals inside commits; they "MUST be committed either before or simultaneously" with the MLS change. [draft-ietf-mimi-protocol-07 §5.3](https://datatracker.ietf.org/doc/html/draft-ietf-mimi-protocol-07)
- **Fix:** In "Room model", replace "**Membership is a control operation.**" and the three quoted sentences with:

  > **The MLS group is the only authority on who can read.** The account-level member list and the room policy (who may add or remove) are part of the MLS group state, as in MIMI. They change only inside a commit. The server keeps a copy for routing and for its own checks. It can refuse a change and propose a removal. It cannot add anyone. A membership change is one request: the commit, the Welcome, the new `GroupInfo` and the declared roster change. The server stores all four in one transaction, or none.
  >
  > A client merges a commit only if all of this is true. (1) Every leaf that it adds belongs to an account on the member list, with a certificate that the account's AIK signed and has not revoked (section 5). (2) Every change to the member list or the policy is allowed by the policy of the previous epoch for the committing account. (3) An external commit adds only the sender's own leaf and removes at most that device's old leaf. A client refuses any other commit, does not merge it, and reports it. A client never accepts an account because the server's roster lists it.

  In step 4, replace the second quoted sentence with: "Its certificate and the member list inside the group authorize it. The server's roster alone never does."
  Add after step 3: "**Repair.** A member device that refuses a commit reports it to the server. The server voids that commit and reopens the previous epoch. A device that had merged it rejoins by external commit. A report from a device that the declared change removed does not count." Without this rule one refused commit stalls the room for good; risk 6 already admits that.
  Add to G0 evidence: "A commit sets and changes the member-list extension." Add to G2 evidence: "A script on the host adds an account to `members` and submits an external commit for it. Every client refuses the commit, the room continues, and that device reads no later message."

### 2. The AIK private key is on every device, so revocation and expiry cannot be enforced

- **Severity:** BLOCKING
- **Where:** §5 "Account room": "The room carries the AIK private key, the vault key, read positions, settings and verification state." §5: "**Revocation.** A person can revoke a lost device from any other device." §13 open question 7: "This design chooses every human device for simplicity." §8: "or start on suite 0x0001 with a written harvest-now-decrypt-later risk and `ReInit` later."
- **Problem:** (a) Every device that was ever in the account room can sign a certificate for a new device, for ever. The recovery path must accept an AIK-signed certificate from a device with no session, because that is how the kit works. So the server cannot tell the owner with her kit from a thief with a copy of the key.
  Scenario: malware copies Ola's laptop browser profile. She revokes the laptop from her phone. The thief has the AIK private key and the vault key. He makes a device key, signs a certificate, enrols through the recovery path, rejoins every room by external commit and reads the whole vault. Contacts see the same fingerprint. A second revocation changes nothing. Certificate expiry has the same weakness: a device that holds the AIK renews itself. The design has no AIK rotation and no vault-key rotation. So revocation works only while the lost device stays locked, and only while the server is honest and not restored from an old backup. §9 already admits that "An old database can forget a revocation".
  (b) Under the G0 fallback, the AIK private key (both halves) and the vault key travel in the account room under X25519. The server log, its backups and its WAL replicas keep that ciphertext. A later quantum attacker gets the "hybrid" root and all vault history. A `ReInit` does not help. Open question 1 understates this risk.
- **Fix:** In "Account room", replace the quoted sentence with: "The room carries read positions, settings, verification state and, under a hybrid suite only, the current vault key. It never carries the AIK private key." Add after "Device certificates":

  > - **Where the AIK lives.** The AIK private key exists in two forms only: wrapped under the recovery kit, and in protected storage on *managing devices*. The first device is one. Another device becomes one only when the person enters the kit on it. A managing device signs the certificate of each new device. An ordinary device cannot create devices.
  > - **Device list.** The AIK signs a numbered list of the account's valid device certificates. Revocation is the next list without that device. The person's devices post each new list in their rooms. Clients keep the highest number seen for each contact, refuse a leaf that is not on the list, and commit its removal. A restored or dishonest server cannot bring a revoked device back.
  > - **Identity reset.** If a managing device is lost unlocked, or its storage was copied, revocation is not enough. The person creates a new AIK on a clean device. Contacts see the warning and verify again. The vault key changes. This is the "new identity" path, used on purpose.

  Replace the "Revocation" bullet with: "A person revokes a lost device from a managing device by signing the next device list. The server refuses the device at once and proposes its removal in every room (section 6). The vault key rotates for new chunks."
  In §8 "If G0 fails", add: "Under suite 0x0001 no long-term secret travels in a room. A device gets the vault key from the recovery kit."
  Replace §13 open question 7 with the decision: "The AIK lives on managing devices only (section 5)."
  Add to G2 evidence: "Copy the browser profile of an ordinary linked device, revoke that device, then enrol a new device from the copy: every client refuses it. Restore the server from a backup older than the revocation: clients still refuse the revoked device."
  Cost of this fix: a person who loses the kit and every managing device can still chat on ordinary devices, but can add or revoke a device only through the identity reset. If the owner keeps the AIK on every device instead, the draft must say that revoking a device that may have been unlocked means a new AIK and a new verification by every contact.

### 3. The host sets the minimum suite, so the host can downgrade

- **Severity:** SHOULD
- **Where:** §8 "Agility rules", rules 1 and 2: "A suite is a versioned number in the discovery document and in each room." "A deployment and each room have a minimum suite." §9 seam 4: "`/.well-known/neoepyks` lists the URLs for API, sync, blobs, TURN and SFU, and the minimum suite." §6 "Data model": `rooms(id, home, kind, epoch, next_seq, min_suite)`.
- **Problem:** Principle 7 says "No in-band downgrade", and §1 promises that "a downgrade fails visibly". But the floor comes from a document and a table that the host controls. Scenario: a compromised host publishes suite 0x0001 as the minimum. Clients read the document, start to publish classical KeyPackages and create new rooms on 0x0001, inside the rules. Existing rooms stay hybrid. Every new room is harvestable. The G5 test "An incompatible client cannot lower the floor" covers clients, not the host. Round 1 (Astra) had the right rule: bind the minimum to "authenticated credentials and group state". The merge lost it.
- **Fix:** Replace rules 1 and 2 with:

  > 1. A suite is a versioned number. Each room's suite and minimum suite are in its MLS group state, so every member holds an authenticated copy. There is no negotiation inside a session.
  > 2. Every client release has a built-in minimum suite. The discovery document may raise the minimum for a deployment, never lower it. A client remembers the highest minimum it has seen, refuses anything lower and says why. It never creates or joins a room below that minimum, even when the directory offers only lower KeyPackages for a member; it reports that member's device as out of date. An incompatible client cannot lower a room's floor; it is refused with the exact reason.

  In the data model, mark `min_suite` as a copy. Add to G2 evidence: "The host lowers the minimum in the discovery document and serves only 0x0001 KeyPackages: no client creates a classical room."

### 4. One device key signs MLS messages and server challenges

- **Severity:** SHOULD
- **Where:** §4 "Protocols": "Device authentication | Challenge and response with the device signature key." §5 "Device certificates": "Each device has its own MLS signature key."
- **Problem:** MLS signs a `SignContent` structure: a label that starts with "MLS 1.0 " and the content. [RFC 9420 §5.1.2](https://www.rfc-editor.org/rfc/rfc9420.html#section-5.1.2) The draft uses the same key for a challenge that the server chooses. Unless the challenge format rules it out, the server can send bytes that are a valid `SignContent`. Two answers are enough: one for a leaf node, one for the framing of an external commit. The server can compute both inputs from the stored `GroupInfo`. It then joins the room as a new leaf of that device, with path keys that it made itself, and reads every later message; an external committer derives the secrets of the new epoch. [RFC 9420 §12.4.3.2](https://www.rfc-editor.org/rfc/rfc9420.html#section-12.4.3.2) The fix of finding 1 does not stop this, because the leaf carries a valid certificate. Round 1 (Astra) kept separate keys for device authentication and MLS. The merge dropped that.
- **Fix:** Replace the table cell with: "Challenge and response with a device authentication key. It is separate from the MLS signature key. The device certificate binds both. No passwords on devices." Add one sentence to §5 "Device certificates": "Every signature outside MLS (challenge, call transcript, approval, statement, device list) covers a fixed context label, so it can never be read as an MLS `SignContent`."

### 5. The server is not "opaque bytes only": it needs an MLS framing codec in Go

- **Severity:** SHOULD
- **Where:** §8 "Agility rules", rule 4: "The server stores opaque MLS bytes. A suite change needs no server change." §8 "Library availability" table, row "MLS with the hybrid suite", Go column: "Not needed; the server orders opaque bytes". Against §6: "the server acts as an MLS external sender: it proposes the removal and refuses that device."
- **Problem:** These contradict each other. An external proposal is an MLS `PublicMessage` that the server builds and signs: "An external proposal MUST be sent as a PublicMessage object." [RFC 9420 §12.1.8](https://www.rfc-editor.org/rfc/rfc9420.html#section-12.1.8) A `Remove` names a leaf index, so the server must read the tree in each `GroupInfo`. The compare-and-swap needs the epoch from the MLS header, not from a client's JSON. The signature uses the scheme of the room's suite, so the move to ML-DSA (P1) does need a server release. A proposal is bound to its epoch: if a commit lands that did not include it, the server must issue it again. The room must also name the server's key in its `external_senders` extension. G0 tests none of this, and the budget has no line for it.
- **Fix:** Replace rule 4 with: "The server never decrypts. It reads MLS framing: group ID, epoch and content type of each message, and the tree in each uploaded `GroupInfo`. It signs external proposals with the signature scheme of the room's suite. So a signature change (P1) needs a server release. A KEM change does not."
  Replace the table cell with: "Framing only: a small Go codec for `MLSMessage` headers, `GroupInfo` trees and external proposals (Ed25519 now, `crypto/mldsa` at P1). No HPKE and no key schedule."
  Add to §6 "Room model": "Each room names the server's signing key in its `external_senders` extension from creation."
  Add to G0 scope: "(d) `neo-core` accepts an external `Remove` built and signed by the Go codec. After a commit that missed it, the server issues it again for the new epoch." Add 20–40 hours (E) to the G0 row.
  Optional, decide at G0: send proposals and commits as `PublicMessage`. The server already knows the membership, and the same codec then lets it refuse a commit that does not match the declared change. [RFC 9750 §6.1](https://www.rfc-editor.org/rfc/rfc9750.html#section-6.1)

### 6. The G5 call group is not specified where it matters

- **Severity:** SHOULD
- **Where:** §7 "Group calls and the single call path": "The caller's device creates the group; the server-chosen answering device joins by Welcome. A join or leave is a commit and a new epoch." "Call negotiation moves into MLS application messages of the call group." "On removal, stop forwarding to the removed device, advance the epoch and hold senders until they have the new key."
- **Problem:** (a) Nobody is named to commit a join after the caller has left, or a leave when a device drops. A device cannot commit its own removal ([RFC 9420 §12.2](https://www.rfc-editor.org/rfc/rfc9420.html#section-12.2)), and a crashed device commits nothing. Fourteen relatives who join within ten seconds race for the epoch with no rule.
  (b) After G5 each client negotiates WebRTC with the SFU. The SFU is part of the server and must read that negotiation. It cannot be inside MLS messages that the server cannot read. The sentence is left from the round-1 peer-to-peer phase.
  (c) The rule "hold senders until they have the new key" stops audio on every epoch change. In a fifteen-person call that is up to fourteen gaps while people join.
  (d) No latency rule. Done in sequence (answer, fetch a KeyPackage, commit, Welcome, then connect to the SFU), the call group adds two server round trips before speech (E).
  (e) The call group is not bound to its room, so nothing says who may be in it. Nothing stops the server from handing the caller a stock KeyPackage of a device that never answered, for example a room agent. That breaks "A room agent gets no call key" against the host.
  Discord's DAVE shows the working pattern. The voice gateway is the external sender and proposes adds and removes. "The voice gateway broadcasts the first commit it receives for a given epoch." Media continues on the old epoch until the transition, and receivers keep the previous keys for up to ten seconds. [DAVE protocol](https://daveprotocol.com/)
- **Fix:** In the first bullet of "Group calls and the single call path", replace the text from "The caller's device creates the group" to the end with:

  > The group context names the room ID and the call ID. The caller's device creates the group when it starts to ring. A device that answers or joins sends a fresh KeyPackage that names the call ID. The call module is the external sender of the call group: it proposes the Add, and it proposes a Remove when a device leaves, drops or is removed. Any device in the call commits. The server takes the first valid commit for the epoch, as in section 6. The joiner gets a Welcome. A client accepts an Add only for a KeyPackage that names this call, from a human device whose account is on the room's member list, or from an agent that a human in the call asked for. Call-group messages are ordered in memory and never enter the room log.

  Replace "Call negotiation moves into MLS application messages of the call group." with: "Each client negotiates its WebRTC session with the SFU over the authenticated API. Only call state between participants (track labels, mute, screen start and stop) moves into MLS application messages of the call group."
  Replace the first sentence of "Removal" with: "A sender switches to the new epoch as soon as it holds the key. Receivers keep the previous epoch for at most ten seconds. On removal the SFU stops forwarding to the removed device at once, and a sender still on the old epoch after the overlap is muted until it catches up. Media never pauses for a join."
  Add to G5 evidence: "Median time from answer to two-way speech is within 300 ms of the G1 path on the same devices and networks. Fourteen devices join within ten seconds and each decrypts within two seconds of joining. The server offers a stock KeyPackage of a device that did not answer: every client refuses the Add."

### 7. The SFrame key and counter rule was lost in the merge

- **Severity:** SHOULD
- **Where:** §7 "Group calls and the single call path": "**Media uses SFrame**, keyed by the MLS exporter as in RFC 9605 §5.2."
- **Problem:** A device sends several streams at once: voice, each camera layer, the screen. Each encoder counts on its own. With one key per sender, two streams use the same key and counter. That breaks the cipher for both frames. RFC 9605 requires that "each (KID, CTR) combination is used for exactly one SFrame encryption operation" (§4.3) and gives the KID a sender-chosen `context` field "to allow a single sender to send multiple, uncoordinated outbound media streams" (§5.2). [RFC 9605](https://www.rfc-editor.org/rfc/rfc9605.html) The same failure happens when a browser tab reloads, restores the call state and starts its counter at zero. Round 1 (Astra) had both rules: "Give simultaneously active streams distinct key/counter spaces. After counter-state loss, require a fresh key before sending."
- **Fix:** Add after the quoted sentence: "Each stream that a device sends at the same time uses its own KID `context` value, so no two encoders share a key and a counter. Call-group state is never saved. A client that reloads or restarts joins again as a new leaf and gets a new key before it sends." Add to G5 evidence: "Reload a publishing tab during a call: no (KID, CTR) pair repeats in the capture."

### 8. Browsers delete the keys of a web client that is not used for a week

- **Severity:** SHOULD
- **Where:** §5 "Device keys at rest": "The web client has one transactional owner of its crypto state across tabs." §13 risk 3: "Keys in a browser are weaker than keys in an app."
- **Problem:** The first family release is web only. WebKit "deletes all cookies created in JavaScript and all other script-writeable storage after 7 days of no user interaction with the website"; the list includes IndexedDB. A Home Screen web app is exempt. [WebKit tracking prevention](https://webkit.org/tracking-prevention/) Elsewhere storage is best-effort unless persistence is granted, and WebKit "grants a request based on heuristics like whether the website is opened as a Home Screen Web App". [WebKit storage policy](https://webkit.org/blog/14403/updates-to-storage-policy/) A relative who opens neoEpyks in a Safari tab once a fortnight loses the device key, the MLS state and, as designed, the AIK each time. Recovery works, but it is the hardest flow in the product.
- **Fix:** Add to "Device keys at rest": "A browser may delete a site's storage. The web client asks for persistent storage at enrolment and shows the answer. On an iPhone or iPad it asks the person to add the app to the Home Screen before real use; Web Push there needs that step anyway. A wiped profile is a lost device: recovery kit, new certificate, rejoin by external commit." Add to G2 evidence: "A Safari tab client left unused for eight days still has its keys, or the person recovers with the kit in under five minutes."

### 9. Relay-only calls fail on a host that cannot reach its own public address

- **Severity:** SHOULD
- **Where:** §7 "One-to-one calls (gates G1 to G4)": "Media is relay-only: signaling never carries host or server-reflexive candidates, TURN credentials are short-lived and scoped, and both ends inspect the selected pair." §9 stage 0: "One binary, one SQLite file, one blob directory."
- **Problem:** With relay candidates at both ends, every call is a path from one relayed port of the household relay to another relayed port of the same relay, addressed to the relay's own public address. A host with the public address on its own interface delivers that locally. A host behind address translation sends the packet to its gateway, and the call fails unless the gateway sends it back. The Pion TURN issue for this case describes AWS EC2 with an Elastic IP: "If I use `ICETransportPolicyRelay` (use relay only), two pion nodes wouldn't connect with each other." The maintainer closed it in January 2026 as not planned: "I don't think we can solve this at the software layer." (S: [pion/turn #82](https://github.com/pion/turn/issues/82)) A home router without hairpin support behaves the same (E). After G5 the TURN fallback to the SFU has the same path. The draft does not say where the host may stand.
- **Fix:** Add after the quoted §7 sentence: "Both relayed addresses are on the household relay, so the host must reach its own public address. Supported: the public address is on the host's interface, or it is added to the loopback interface. At start `neod` allocates two relayed ports and sends a packet from one to the other. If the test fails, `neod` reports calls as unavailable and prints the fix." In stage 0, add: "The host can reach its own public address (section 7)." Add to G1 evidence: "The relay self-test passes on the real host." If the family's host cannot meet this, `neod` must hand such packets over in memory; estimate that at G1.

### 10. A hard TLS-group requirement cannot explain itself, and it locks out older iPhones

- **Severity:** SHOULD
- **Where:** §8 table "What is post-quantum, and when": "`X25519MLKEM768` required on the internet endpoint." Against §1: "A missing mandatory security capability fails with a clear message."
- **Problem:** If the server refuses the handshake, the browser shows a generic connection error. No page from `neod` can load, so the clear message is impossible. The excluded set is real. Apple devices offer the group only from OS 26: "In iOS 26, iPadOS 26, macOS Tahoe 26 and visionOS 26, TLS-protected connections will automatically advertise support". [Apple](https://support.apple.com/en-gb/122756) The draft's own library table says "Safari on OS 26". iOS 26 needs an iPhone 11 or later. (S: [9to5Mac](https://9to5mac.com/2025/06/09/ios-26-supports-these-recent-iphones-but-drops-three-models/)) A relative with an iPhone XR cannot open the invitation link in Safari and does not learn why. The gain is small here: content is already under hybrid MLS, so hybrid TLS protects metadata and short-lived tokens. The same listener serves TURN over TLS; which group each ICE agent offers there is (U).
- **Fix:** Replace the first sentence of the cell with: "`X25519MLKEM768` offered first on every listener and required for the API and sync. `neod` completes any TLS 1.3 handshake, reads the negotiated group (`ConnectionState.CurveID`, [Go 1.25](https://go.dev/doc/go1.25)), and for a classical one serves only a static page that names the reason and the fix. The TURN/TLS name is exempt: it carries media that is already encrypted end to end." Add to G0 evidence for (c): "Record the TLS group that each ICE agent offers." Add an open question: "Is it acceptable to exclude iPhones that cannot run iOS 26? If not, the requirement becomes a preference that is recorded per device."

### 11. "One path for every call" has no cutover, so two call stacks will run in parallel

- **Severity:** SHOULD
- **Where:** §7 "Group calls and the single call path": "**One path for every call.** After G5, a one-to-one call is a call group with two leaves on the same SFU path."
- **Problem:** I do not reopen the decision. It needs a cutover rule. Scenario: the web client updates itself on the day `neod` is upgraded to G5. Grandmother's phone app is still the G4 build. Her grandson calls her. Either the call fails until she updates, which is a forced upgrade of the core task and a Skype failure in §1. Or the web client keeps the G1 path and picks per call, which is two stacks in parallel; §1 forbids that too: "Migrations happen by cutover, never by running two stacks". The draft does not say which.
- **Fix:** Add a bullet: "**Cutover.** The server records the build of every enrolled human device. Group calls need a G5 build. One-to-one calls stay on the G1 path until every enrolled human device has reported a G5 build. Then the admin switches the deployment once, and the next release removes the G1 path. No call chooses between the two paths." Add to G5 evidence: "Before the switch, the previous client release completes a one-to-one call. After it, that release gets a clear upgrade message."

### 12. Remote content is blocked only for agent messages, so a member can still learn another member's address

- **Severity:** SHOULD
- **Where:** §10 "Prompt-injection containment": "Clients load no remote content from agent messages: no automatic fetch, no remote images." §4 "Protocols": "A small versioned CBOR structure that maps one to one to the MIMI content draft."
- **Problem:** The MIMI content format has an `ExternalPart` with a `url` field. [draft-ietf-mimi-content-10 §4.4](https://datatracker.ietf.org/doc/html/draft-ietf-mimi-content) A one-to-one mapping includes it. A member (later: a federated peer) sends a part that points to his own server. The receiver's client fetches it and shows its IP address. That defeats the relay-only rule of §1 ("No host or server-reflexive address reaches the peer") without any call. Skype's address leak needed no answered call either: the IMC 2011 authors "design a scheme that calls an identified targeted user inconspicuously to find his IP address". [IMC 2011 paper](https://arxiv.org/abs/1109.4039) A link preview that the sender's client fetches while the sender types shows the sender's address to the linked site.
- **Fix:** Move the rule to §4 "Trust boundary" and make it general: "A client never fetches a URL named in a message, from a person or an agent, without a tap: no remote images and no external parts on other hosts. Attachments come only from the home's blob store. The sender's client makes a link preview only when the sender asks for one." In the "Message content" cell add: "External parts with a foreign URL are not mapped." Add to the §1 test for relay-only media: "A message with an external image URL causes no request from the receiving client."

### 13. Summoned mode contradicts "No ghost access"

- **Severity:** SHOULD
- **Where:** §10 "Identity and modes": "If an agent can read, it is in the MLS roster and every client shows it." Against: "The agent is not a room member. A person selects messages and sends them to the agent in a one-to-one encrypted room. The reply comes back as that person's message, labelled "via agent"."
- **Problem:** In the default mode an agent, and its model provider, read room messages while the agent is in no roster and no client shows it. The first sentence is false as written. Also, "comes back as that person's message" allows automatic posting. A planted instruction in the selected messages then puts text into the family room under a relative's name.
- **Fix:** Replace the first quoted sentence with: "An agent reads room content in two ways only: as a member in the MLS roster, which every client shows, or because a member forwarded chosen messages to it. Forwarding is that member's own act, and their client posts a visible note in the room ('Anna shared 3 messages with her agent')." Replace the last quoted sentence with: "The person reads the reply and posts it. It is their message, labelled 'via agent'. Nothing an agent writes enters a family room without that tap."

### 14. The post-quantum signature plan names a size and a construction that do not match the standards

- **Severity:** SHOULD
- **Where:** §8 table "What is post-quantum, and when": "ML-DSA with the MLS suite change. Target: before 2030. | 3,309 bytes per ML-DSA-65 signature instead of 64." §5: "Each account has one hybrid key pair: Ed25519 and ML-DSA-65. Both signatures must verify." §8 "Library availability" table: "`neo-core` uses RustCrypto anyway."
- **Problem:** (a) draft-08 has three ML-DSA suites. Only 0x0020, `MLS_128_MLKEM768X25519_CHACHA20POLY1305_SHA384_MLDSA44`, keeps the hybrid KEM, and it uses ML-DSA-44 (2,420-byte signatures). The ML-DSA-65 suite, 0x0021 `MLS_192_MLKEM768_AES256GCM_SHA384_MLDSA65`, uses ML-KEM-768 alone and drops X25519. [draft-ietf-mls-pq-ciphersuites-08](https://datatracker.ietf.org/doc/html/draft-ietf-mls-pq-ciphersuites-08) So the 3,309-byte row means leaving the hybrid KEM, against principle 7. All three suites sign with ML-DSA alone, with no classical half.
  (b) The AIK is a home-made pair of signatures, while §11 cuts custom cryptography. A standard now exists: Composite ML-DSA, `id-MLDSA65-Ed25519-SHA512`. Both parts sign one labelled message, and it is valid "if and only if all component signatures were successfully validated". [RFC 10073](https://www.rfc-editor.org/rfc/rfc10073.html) (November 2026)
  (c) The RustCrypto `ml-dsa` crate states that it "has never been independently audited" ([docs.rs](https://docs.rs/crate/ml-dsa/latest)). It had three advisories in 2025–2026, among them a timing leak ([RUSTSEC-2025-0144](https://rustsec.org/advisories/RUSTSEC-2025-0144)) and a verification flaw (S: [CVE-2026-24850](https://nvd.nist.gov/vuln/detail/CVE-2026-24850)). That matters for a root key.
- **Fix:** Replace the last three cells of the "Device signatures" row with: "Ed25519. | Suite 0x0020 by per-room `ReInit`: the only draft-08 suite with ML-DSA and a hybrid KEM. Target: before 2030. | 2,420 bytes per ML-DSA-44 signature instead of 64. The ML-DSA-65 suite (0x0021) drops X25519. Device signatures then have no classical half." Replace the two AIK sentences with: "Each account has one composite key, `id-MLDSA65-Ed25519-SHA512` as in RFC 10073. Both parts sign the same labelled message and both must verify." Replace "`neo-core` uses RustCrypto anyway" with: "`neo-core` picks its ML-DSA provider at G0 by review status. libcrux, already an OpenMLS provider, is the first candidate."

### 15. The VIA row misstates its source

- **Severity:** SHOULD
- **Where:** §1 table: "**Quality was measured as network numbers.** A study of 430 million rated Skype calls linked latency, jitter and loss to perceived quality."
- **Problem:** Two errors. The 430 million calls were not all rated: "For a small random fraction of calls in Skype, users label the call quality on a discrete 5-point scale." And the paper shows the opposite of the row title: Skype's own practice already used user ratings ("Consistent with the operational practice in Skype, we deem the calls with a rating of 1 or 2 as 'poor'"). What the study does show: more than 15% of calls ran on paths past its limits (round trip over 320 ms, loss over 1.2% or jitter over 12 ms), and international calls were two to three times worse. [VIA study](https://www.cs.cmu.edu/~junchenj/application/publication-2-via-sigcomm-2016.pdf) The failure was dependence on the default Internet path, not the metric.
- **Fix:** Replace the first two cells of the row. Keep the rule and the test.

  ```markdown
  | **Calls rode whatever path the Internet gave them.** In a study of 430 million Skype calls, of which a small random fraction carried user ratings, more than 15% ran on paths past its limits for delay, loss or jitter. International calls were two to three times worse. Poor ratings followed all three. [VIA study](https://www.cs.cmu.edu/~junchenj/application/publication-2-via-sigcomm-2016.pdf) | Calls that "connected" but could not be understood, most often between countries. |
  ```

### 16. Skype lesson missed: one bad message bricked the client

- **Severity:** SHOULD
- **Where:** §1 table (no row). Nearest rules: "One reconnect loop per device, with backoff and jitter." and "An unknown optional event is skipped."
- **Problem:** In June 2015 the eight characters `http://:` crashed Skype on Windows, Android and iOS. The message stayed in the history and came back from the cloud, so the app crashed at every start. The victim could not fix it. (S: [VentureBeat](https://venturebeat.com/security/these-8-characters-crash-skype-and-once-theyre-in-your-chat-history-the-app-cant-start)) neoEpyks is more exposed than Skype was. The server is blind and cannot remove a bad event. The log is durable. One Rust core runs in every client, so one parser bug stops every device at once. That is the December 2010 pattern, where one client version on about half of all users took the network down. A commit that clients refuse (finding 1) has the same effect on a room.
- **Fix:** Add a row:

  ```markdown
  | **One bad message bricked the client.** In June 2015 the eight characters `http://:` crashed Skype on three platforms. The message stayed in the history, so the app crashed at every start. [VentureBeat](https://venturebeat.com/security/these-8-characters-crash-skype-and-once-theyre-in-your-chat-history-the-app-cant-start) (S) | A crash loop that the victim could not end. | The server is blind, so the client is the filter. An event that fails to parse, fails to decrypt or crashes the parser twice becomes a placeholder, and the cursor moves on. A refused commit is voided by the repair rule (section 6). No client retries a bad event for ever. | Append a malformed envelope, an oversize field, an undecryptable message and an invalid commit to a room. Every client stays usable, shows a placeholder and catches up. CI fuzzes the content parser. |
  ```

### 17. Two day-1 operations rules are missing

- **Severity:** SHOULD
- **Where:** (a) "The design on one screen", item 1: "It terminates TLS itself, so hybrid post-quantum key exchange is on by default." (b) §6 "Order and delivery", step 5: "An expired cursor gets an explicit resync."
- **Problem:** (a) Nothing says how `neod` gets its certificate. v0.2 left it to the operator. Let's Encrypt moves to 45-day certificates by February 2028 (S: [Let's Encrypt](https://letsencrypt.org/2025/12/02/from-90-to-45.html)), so manual certificates are not an option for a household. ACME has a challenge that needs only the port that `neod` already owns: `tls-alpn-01`, "This connection MUST use TCP port 443." [RFC 8737](https://www.rfc-editor.org/rfc/rfc8737.html)
  (b) The draft has no retention rule and no size limits, yet cursors "expire". v0.2 §4 had the rule: keep committed ciphertext until owner-authorized deletion or a declared limit, reject new writes visibly at the quota, "Never silently truncate accepted history." It fell out in the merge.
- **Fix:** (a) In the `neod` row of "Components" add: "It gets and renews its certificate by ACME with the `tls-alpn-01` challenge on port 443. A TLS-terminating proxy in front of `neod` is outside the tested configuration." (b) Add after step 5: "The server keeps committed ciphertext until the owner deletes it or a declared storage limit is reached. At the limit it rejects new writes visibly. It never drops accepted history silently. Size limits for messages, attachments and KeyPackages, and the cursor expiry period, are part of the wire contract."

### 18. Agents v1 is too large for "simple", and neoEpyks cannot test part of it

- **Severity:** SHOULD
- **Where:** §12 gate A1: "Agent accounts, summoned mode, member mode behind room policy, MCP adapter, broker." §10: "**A policy broker sits between the model and every tool.**" "An adapter never answers an automated message unless it is addressed to it and the thread's hop budget remains." "An agent is an account of kind `agent` with its own AIK and device key." "The badge "agent of Alice" cannot be removed or faked."
- **Problem:** (a) §10 opens with "neoEpyks is not an agent runtime", then specifies a broker that holds credentials, validates tool arguments and limits network egress. That is the core of a runtime. Gate A1 demands "no tool call without signed approval", which neoEpyks can show only for its own adapter.
  (b) Loop control has six mechanisms: the flag, the hop budget, the human reset, the server breaker, the pilot limits and the quotas. The flag is self-declared. Scenario: an adapter with a bug omits it, a second agent answers, and only the breaker stops them. The breaker and one rule are enough.
  (c) The agent's own AIK adds a second root and a second ceremony. It proves nothing that the owner's signature does not.
  (d) "Cannot be faked" is too strong. A person can run automation under their own human account, and no protocol shows it.
  This trims merge decision 7. It does not reverse it.
- **Fix:** Gate A1 scope: "Agent accounts, summoned mode, and the MCP room server in the headless client with a signed-approval primitive." Move member mode, the A2A adapter and the broker to a later gate "A2, on demand", and write the broker as guidance for the owner of the runtime.
  Replace the first three "Loops, quotas and audit" bullets (flag, breaker, pilot limits) with: "An agent answers only a message that a human device sent and addressed to it. Clients and the server take 'human' or 'agent' from the sender's certificate, not from a flag. The server refuses agent sends after N agent events in a row until a human posts."
  Replace the first two sentences of the identity bullet with: "An agent is an account of kind `agent`. The owner's AIK signs the certificate of its device: kind, runtime operator, scope, expiry."
  After "cannot be removed or faked" add: "by anyone but the owner. A person can always run automation under their own account. The protocol cannot show that."
  A1 evidence: "An agent message never triggers an agent. The breaker fires at N. Planted instructions cause no send to another room and no remote load. The approval primitive rejects anything that is not a signed message from the owner's device for that exact request. A human removes an agent in two actions."

### 19. Skype lesson missed: the first call needed an account and an install

- **Severity:** SHOULD
- **Where:** §1 table (no row). §12 gate G3 tests relatives who are already enrolled.
- **Problem:** Skype had the users and the brand in March 2020 and lost the surge. It promoted call links that needed no sign-up and no download ("Meet Now") only on 3 April 2020, and they worked in Edge and Chrome only. (S: [Engadget](https://www.engadget.com/2020-04-03-skype-meet-now-zoom.html), [Bloomberg Opinion](https://www.bloomberg.com/opinion/articles/2021-06-04/how-microsoft-let-skype-lose-out-to-zoom)) neoEpyks has the right mechanism in the invitation link. It then adds identity keys, a recovery kit and, on an iPhone, a Home Screen step. No gate measures the way from the link to the first call.
- **Fix:** Add a row:

  ```markdown
  | **The first call needed an account and an install.** Skype promoted account-free, install-free call links only in April 2020, in two browsers. [Engadget](https://www.engadget.com/2020-04-03-skype-meet-now-zoom.html) (S) | In 2020 people moved to products where a guest joined from a link. | The invitation link is the whole onboarding. Before the first call the client asks only for a name and the microphone. It then reminds the person to save the recovery kit until they do. | A relative with only the link, on their own phone, reaches a two-way call without coaching. Record the time and every question asked. |
  ```

  Add the same test to G3 evidence.

### 20. Four small fact corrections

- **Severity:** NIT
- **Where and fix:**

  | Quoted text | Problem | Replacement |
  | --- | --- | --- |
  | §10: "A formal analysis of A2A found protocol-level weaknesses" | The paper is a preprint. Its method is "LLM-assisted extraction of a verified finite-state machine" from the specification, at 73.3% precision. [arXiv 2609.10871](https://arxiv.org/abs/2609.10871) | "A model-based security analysis of A2A (a preprint) reports 11 protocol-level weaknesses" |
  | §1: "In 2013 Skype moved to cloud push for mobile." | The 2013 source is the architect's explanation. He says the move "started well before the Microsoft acquisition". [InfoQ](https://www.infoq.com/news/2013/06/Skype-Servers/) | "By 2013 Skype's architect described the fix: cloud services that wake a sleeping client by push." |
  | §8: "NIST IR 8547 is final and sets 2030 for deprecating and 2035 for disallowing quantum-vulnerable public-key algorithms.", with the mark "(dates: S)" | The final report states the dates itself: "NIST will deprecate quantum-vulnerable public-key cryptography after 2030 and disallow its use under NIST standards and guidelines after 2035." [NIST IR 8547](https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf) Its signature table lists EdDSA with the same dates. | "NIST IR 8547 is final. NIST will deprecate quantum-vulnerable public-key algorithms after 2030 and disallow them after 2035." Remove "(dates: S)". |
  | §2: "MLS is now mainstream: RCS between iPhone and Android uses it." | The feature is "still marked as beta on Apple devices" and depends on the carrier. [EFF](https://www.eff.org/deeplinks/2026/05/victory-end-end-encrypted-rcs-comes-apple-and-android-chats) | "MLS is reaching the mainstream: encrypted RCS between iPhone and Android uses it (in beta, May 2026)." |

### 21. Risk 7 describes a problem that merge decision 4 removed

- **Severity:** NIT
- **Where:** §13 risk 7: "A removal waits for an online member to commit. Measure how long a room pauses when the only capable device is offline."
- **Problem:** With the server as external sender, "The next online member commits it" (§6). Any member that wants to send is online and can commit first. No device is "the only capable device". The risk is left from round 1 (Astra), where only an authorized endpoint could produce the change.
- **Fix:** Replace risk 7 with: "**Removal needs a client that commits before it sends.** A pending removal blocks sends until a member device commits it. Every client must do that step automatically. Test a room where the first device to come online is the oldest supported build."

### 22. A web push on an iPhone is never silent, and push services are missing from the trust boundary

- **Severity:** NIT
- **Where:** §7 "Push and ringing": "A superseded call closes immediately." §4 "Trust boundary": "TURN sees endpoint addresses and traffic patterns."
- **Problem:** WebKit requires a visible notification for every push; after three silent pushes the subscription is removed. (S: [Apple](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers), [WebKit](https://webkit.org/blog/16535/meet-declarative-web-push/)) So a Home Screen web app cannot quietly withdraw a ring. A push for a message must also show something, and a service worker that decrypts it would be a second owner of the MLS state. Web Push is the default path, and the push services of the browser vendors see each wake.
- **Fix:** After the quoted §7 sentence add: "On the web the client cannot close it silently: the cancel arrives as a push that replaces the ring with a 'missed call' notification. A push for a message shows a fixed text; the service worker does not touch MLS state." In "Trust boundary" add: "A push service sees the device's push address and the time and size of each wake."

### 23. The export does not say which age recipient type it uses

- **Severity:** NIT
- **Where:** §6 "History, vault and export": "then encrypted with age under the user's recovery secret."
- **Problem:** The age format has a passphrase type (scrypt, symmetric only), a classical X25519 type and hybrid post-quantum types. [age specification](https://github.com/C2SP/C2SP/blob/main/age.md) An X25519 recipient would make the one long-lived archive a harvest target. The §8 row for symmetric secrets does not list the export. The recovery secret would also be used directly in two protocols.
- **Fix:** Replace with: "then encrypted with age in passphrase mode under a key derived from the recovery secret with its own label." Add "export archive" to the §8 row "Vault, attachments, invitation secret, push payload".

### 24. An invitation link must not be consumed by a GET

- **Severity:** NIT
- **Where:** §5 "Invitation is verification": "An invitation link is `https://host/i/<token>#<secret>`."
- **Problem:** Invitations travel through mail and chat apps. Their link scanners and preview fetchers request the URL. If that request redeems the single-use token or starts the slot timer, the relative gets a dead link.
- **Fix:** Add: "A GET of the link only serves the client. The client redeems the token with a POST that carries a proof derived from the fragment secret."

### 25. Two claims run ahead of their gates

- **Severity:** NIT
- **Where:** "The design on one screen", item 3: "MLS (RFC 9420) protects chat rooms, each person's set of devices, and every call." §12 gate G1: "signed fingerprints".
- **Problem:** Calls use MLS only from G5. G1 comes before `neo-core`, the AIK and device certificates (G2), so the keys that sign G1 fingerprints are vouched for by the server's roster alone. That is fine for a pilot, but it is the model that §1 criticises in Skype.
- **Fix:** In item 3 write "and, from G5, every call". In G1 add: "Device keys at G1 are test keys that the server vouches for. No G1 enrolment survives G2."

## Facts checked and confirmed (no change needed)

- **RFC 10024** exists (August 2026, Standards Track) and defines `X25519MLKEM768`: client share 1,216 bytes, server share 1,120 bytes. [RFC 10024](https://www.rfc-editor.org/rfc/rfc10024.html)
- **Go 1.27** adds `crypto/mldsa`, ML-DSA keys and signatures in `crypto/x509`, and ML-DSA signatures in TLS 1.3. [Go 1.27](https://go.dev/doc/go1.27)
- **Chrome 149**: the enterprise release notes list post-quantum key agreement for DTLS in WebRTC as a gradual rollout from 149; the opt-out policy goes in Chrome 159. [Chrome notes](https://support.google.com/chrome/a/answer/10314655)
- **Chrome 155** release notes list "Algorithm Updates in WebCrypto" (ML-KEM, ML-DSA, X-Wing), marked "Pending review". The draft's word "Listed" is right. [Chrome 155](https://chromestatus.com/release-notes/155)
- **draft-ietf-mls-pq-ciphersuites-08** (18 November 2026): 0x0010 is `MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519`. The code points are requested, not assigned. The draft is on the IESG telechat of 17 December 2026. [Datatracker](https://datatracker.ietf.org/doc/draft-ietf-mls-pq-ciphersuites/)
- **OpenMLS**: MIT; iOS, Android and WASM are built, not tested; the suites are behind the `draft-ietf-mls-pq-ciphersuites` feature in both providers, with the note "They may still change as the draft changes." [README](https://github.com/openmls/openmls) · [book](https://github.com/openmls/openmls/blob/main/book/src/traits/traits.md)
- **`RTCRtpScriptTransform`**: "Baseline 2025", newly available since October 2025. [MDN](https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpScriptTransform)
- **NIST IR 8547**: final, 27 October 2026; dates as in finding 20. [NIST](https://csrc.nist.gov/pubs/ir/8547/final)
- **Skype dates**: retired 5 May 2025; deletion from 1 April 2026; export portal until 15 June 2026; "Private conversations data will not be migrated." [Microsoft](https://support.microsoft.com/en-us/skype/skype-is-retiring-in-may-2025-what-you-need-to-know-2a7d2501-427f-485e-8be0-2068a9f90472)
- **RCS with MLS**: confirmed, with the wording fix in finding 20.
- **Discord**: migration to DAVE completed "at the beginning of March 2026"; all clients must support it. [Discord](https://discord.com/blog/every-voice-and-video-call-on-discord-is-now-end-to-end-encrypted)
- **A2ABreak**: arXiv 2609.10871 exists (9 September 2026); wording fix in finding 20.
- **MCP 2026-07-28** authorization page exists; servers "MUST NOT accept or transit any other tokens". [MCP](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- **RFC 9605**: §5.2 is "MLS"; §7.2 is "No Per-Sender Authentication". [RFC 9605](https://www.rfc-editor.org/rfc/rfc9605.html)
- **RFC 9750 §5.2.1**: "The Delivery Service is trusted to break ties when two members send a Commit message at the same time." [RFC 9750](https://www.rfc-editor.org/rfc/rfc9750.html)
- Also confirmed: the Pall quote on "two different state machines" (Thurrott, 20 July 2016); the eBay 10-Q on Joltid (quarter to 30 September 2009); the MSRC post of August 2007; the December 2010 post-mortem; Mozilla's "no publicly trusted post-quantum certificate authorities" (3 December 2026); the Matrix 2026 slides 37–39 on MLS; A2A 1.0; ts-mls (post-quantum suites, "has not undergone a formal security audit"); mls-rs (no post-quantum suite in its README); the budget sums and the SFU bandwidth table.
- **Not verifiable by me:** the NSA slide PDF is images only; I could not read the Skype date in it.

## Note on `DRAFT-v1.1.md` (outside the brief)

`DRAFT-v1.1.md` appeared in the folder while I worked. This review is of v1.0, as the brief says, and the severities above are for v1.0. I did not review v1.1. I only checked which findings its text already touches: a search for the sentences I quote, then a read of the passages that changed.

- **Covered in v1.1:** 7 (an SFrame profile with a key ID per sender and stream), 15 (the VIA row), the first half of 25 (item 3 of the one-screen summary).
- **Mostly covered, with a residue:**
  - 1: commits are public, the server checks them, clients reject an unauthorized change before the merge, and an external commit is only a resync of a device that is already in the tree. Residue: the client rule is loose ("checks revocation and the resulting leaf set"), and v1.1 does not say where a client gets the policy that makes a change "authorized". If the answer is the server's record, finding 1 stands.
  - 2: the AIK is on trusted devices only and never in the account room; the vault key and the AIK rotate. Residue: "A person can revoke a lost device from any other device" has no stated authorization, and revocation still lives only in the server's records. The signed device list of finding 2 closes both.
  - 5: the contradiction is gone; the server checks the public handshake parts with `neo-core` built as WASM. Residue: G0 does not test an external `Remove` that the server signs, and `neo-core` inside `neod` has no spike and no budget line.
  - 24: redeeming now needs a MAC under the link secret, so a bare GET cannot redeem. One sentence should say so.
- **Partly covered:** 3 (allowed suites are "pinned at enrollment", but the discovery document still lists them and the "authorized transition" has no named authority), 6 (negotiation and latency are fixed; who commits after the caller has left, and "hold senders", are not), 13 (the reply is now a private draft; the "No ghost access" sentence is unchanged), 20 (the IR 8547 mark is gone and the RCS sentence has primary sources; the A2A and 2013 rows are unchanged).
- **Not covered, and stronger in v1.1:** 10. v1.1 restricts Go's `CurvePreferences` to the hybrid group, so the refused client gets no explanation at all.
- **Not covered, apply as written:** 4, 8, 9, 11, 12, 14, 16, 17, 18, 19, 21, 22, 23, and the second half of 25 (the G1 device keys).

Against v1.1, neither BLOCKING finding stands in full. Each leaves one precise change: the residues above.
