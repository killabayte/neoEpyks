NO-GO

1. **A refusal can roll back an epoch that already carried acknowledged messages.**

   **Where** §6, “The server voids that commit and reopens the previous epoch.”

   **Problem** A phone merges a Commit that removes a lost laptop, sends a message in the new epoch and receives a durable receipt. A retained tablet comes online later and cannot process that Commit. Its report reopens the epoch containing the lost laptop. The acknowledged message belongs to the abandoned branch, and the phone may already have erased the secrets needed to resume the parent. MLS explicitly allows a malformed path to affect only some members. [RFC 9420 §16.12](https://www.rfc-editor.org/rfc/rfc9420.html#section-16.12) · [RFC 9750 §5.3](https://www.rfc-editor.org/rfc/rfc9750.html#section-5.3)

   **Fix** “Reject candidates that fail public checks before advancing the head. Once a successor is published, preserve its log position and receipts. On a refusal, hold new sends and compare member-authenticated checkpoints containing the group ID, epoch, tree hash and confirmed transcript hash. A stale device rejoins the verified successor. If the surviving members cannot establish that successor, members authorized by room policy append a recovery record binding a fresh MLS group to the verified current roster. G2 tests a late refusal after a removal and an acknowledged send.”

2. **Removing an account can leave one of its devices reading the room.**

   **Where** §6, “Every leaf that it adds belongs to an account on the member list, with a certificate on that account's latest signed device list (section 5).”

   **Problem** An authorized member removes Bob from the account list and removes his phone’s leaf, overlooking his laptop. The account change is authorized and the Commit adds zero leaves, so all three merge rules pass. Bob’s laptop still derives the next epoch’s keys. Its certificate can remain valid for Bob’s other rooms. The cited MIMI removal procedure explicitly removes every device of the departing account. [MIMI §3.5](https://datatracker.ietf.org/doc/html/draft-ietf-mimi-protocol-07#section-3.5)

   **Fix** “Before merging a Commit or sending after a Welcome, validate every nonblank leaf in the resulting tree against the resulting account roster, the accepted device list and the certified MLS signature key. Apply the previous epoch’s policy to the complete membership change, including leaf-only changes. Removing an account removes all its leaves in that Commit. Removing an agent from one room revokes its grants in that room. Only its owner can revoke its device certificate across rooms.”

3. **A numbered device list cannot establish freshness for a client that missed a revocation.**

   **Where** §5, “A restored or dishonest server cannot bring a revoked device back.”

   **Problem** List 8 revokes a phone. A newly installed contact receives signed list 7 and adds the phone’s still-valid KeyPackage to a new room. List 7 is the highest number that client has seen. Two managing devices can also sign different successors with the same number. The G2 test misses both cases because it asks an ordinary device to certify a *new* device, an operation already forbidden before revocation.

   **Fix** “Each account has one active device-list writer with authenticated handover. Each signed list includes its predecessor’s digest. Clients persist the accepted number and digest and suspend admissions on conflicting histories. Adding or readmitting a device requires fresh, challenge-bound confirmation of its certificate and the current list head from the account’s list writer. A revocation protects subsequent room traffic once the affected leaves are removed. G2 presents the revoked device’s existing certificate and an older signed list to a fresh client and verifies that admission stops.”

4. **A call-specific KeyPackage proves willingness to join, but the caller’s intended audience is missing.**

   **Where** §7, “A client accepts an Add only for a KeyPackage that names this call, from a human device on the latest device list of an account on the room's member list.”

   **Problem** Alice calls Bob in a room that also contains Carol. If Carol receives a misrouted invitation and taps Answer, her genuine KeyPackage passes every listed client check. The same holds for two of Bob’s devices that answer concurrently. The G5 stock-KeyPackage test passes in both implementations. Once an extra leaf is admitted, it can derive the SFrame key. [RFC 9605 §5.2](https://www.rfc-editor.org/rfc/rfc9605.html#section-5.2)

   **Fix** “The caller signs the room ID, call ID, initial MLS group ID and invited account set. Each answering device signs the invitation digest and its fresh KeyPackage reference. Before committing an Add or sending media after a Welcome, clients verify the invitation, any authorized amendments and the complete call roster. Admit at most one answering device per invited account and bind its media token to that admission. A handoff replaces the old leaf in the same Commit. G5 tests a genuine call-specific package from an uninvited room member and two genuine answers from sibling devices.”

5. **A forwarded invitation can still verify the wrong person.**

   **Where** §5, “It shows *person verified* only after the inviter confirms that the link went to the intended person over an authenticated channel, or after an in-person fingerprint check.”

   **Problem** Alice sends Bob the link in their authenticated conversation. Bob forwards it, and Carol redeems it. Alice can truthfully confirm that Bob received the link. The MAC authenticates Carol’s claim, so the first verification option lets Alice label Carol’s AIK as Bob’s. A restore adds another opportunity for a wrong claimant if the snapshot predates redemption and the invitation has yet to expire. [Signal Sesame §6.1](https://signal.org/docs/specifications/sesame/#authenticating-identity-keys)

   **Fix** “Redemption records *invite claimed*. Record *person verified* only when the intended person confirms, over an independently authenticated channel or in person, the fingerprint or verification code displayed by their own redeeming client. Bind the code to the invitation ID and both AIKs. On disaster restore, expire unused invitation records from the previous incarnation and release their reservations. G2 tests forwarding after confirmed delivery to the intended person.”

6. **A kit-only restore cannot complete the specified account-room join or recover older vault-key generations.**

   **Where** §5, “A managing device, or the recovery kit, enrolls a new device after a challenge and an explicit approval, then adds it to this room.” Also §5, “Revoking any device rotates the vault key for future chunks.”

   **Problem** A user revokes an old phone, later loses the last surviving device and still has the kit. The kit can certify the replacement, but the documented Add/Welcome path needs an existing account-room member to commit. Even if the room is recreated, the replacement receives only the current vault key. Chunks written before the rotation still require the previous key. A backup can pass every blob-hash check and still leave that history unreadable. [RFC 9420 §12.4.3](https://www.rfc-editor.org/rfc/rfc9420.html#section-12.4.3)

   **Fix** “When no account-room member survives, the kit authorizes a fresh account-room group ID under the existing AIK and signs the replacement device list. Retire the old group for writes. Label each vault chunk with its key generation and retain a recovery-wrapped key for every generation containing retained history. Persist the new wrapped key before accepting chunks under it, and distribute the new write key only to retained devices. G2 restores chunks from both sides of a revocation on a fresh device using only the kit and server backup.”

7. **Muting at the SFU does not establish cryptographic removal from a call.**

   **Where** §7, “On removal the SFU stops forwarding to the removed device at once, and a sender still on the old epoch after the overlap is muted until it catches up.”

   **Problem** A publisher loses its control connection while its media connection stays up. It misses the removal and keeps producing frames under the old key. The removed device can decrypt any of those frames it receives from the SFU, including after the server’s ten-second timer. A forwarding test can therefore pass while the G5 decryption guarantee fails. [RFC 9605 §5.2](https://www.rfc-editor.org/rfc/rfc9605.html#section-5.2)

   **Fix** “On a removal Commit, each continuing publisher stops old-epoch encryption before acknowledging the new epoch. The ten-second receive window drains frames already emitted. Report cryptographic removal complete only when every continuing publisher has confirmed retirement of its old sending key. If a publisher is unreachable, show removal pending or start a fresh call with the confirmed participants. G5 gives the removed device all frames emitted after the declared cutover and verifies that its retained keys open none.”

8. **The classical TLS explanation arrives after the client can transmit authenticated data.**

   **Where** §8, “Go's default only offers it, so `neod` enforces it itself: it completes any TLS 1.3 handshake, reads the negotiated group (`ConnectionState.CurveID`, Go 1.25), and for a classical one serves only a static page that names the reason and the fix.”

   **Problem** An enrolled client reconnects with a classical-only TLS stack and sends its authenticated sync request immediately after the handshake. Its cookie or authorization header and request metadata have already crossed a classically protected connection by the time the server returns the page. A test that examines only the HTTP response misses the exposure. [TLS 1.3 §2](https://www.rfc-editor.org/rfc/rfc8446.html#section-2)

   **Fix** “Require `X25519MLKEM768` during the TLS handshake on every origin that receives application credentials or private requests, and disable early data there. Serve the compatibility page on a separate public origin with host-isolated cookies and a certificate that cannot authenticate the API origin. G2 verifies both that a classical browser can read the help page and that a classical connection to the API fails before HTTP credentials or a request body are transmitted.”

9. **G5 has no committer if the caller disconnects before the first admission.**

   **Where** §7, “The caller's device creates the group when it starts to ring.” §12 requires the answer-to-speech result with “a caller that goes offline during setup.”

   **Problem** The caller disconnects before committing the first answering device. Two invitees can answer and the call module can propose both Adds, but the caller is still the sole MLS member. Under the specified Welcome flow, nobody online can commit either Add. The invitees wait for a Welcome that cannot be produced. [RFC 9420 §11](https://www.rfc-editor.org/rfc/rfc9420.html#section-11) · [RFC 9420 §12.1.8](https://www.rfc-editor.org/rfc/rfc9420.html#section-12.1.8)

   **Fix** “If the sole call-group member disconnects before the first admission is committed, expire that setup at the call deadline, notify every answering device and offer a redial under a fresh call ID and group ID. If an admitted member remains online, it may commit pending authorized admissions. G5 measures answer-to-speech with a surviving committer and separately verifies bounded termination and successful redial when the founder is lost before the first Add.”

10. **An enrolled device has no permitted transition from its pinned suite to P1.**

    **Where** §8, “A client remembers the strictest set it has seen, refuses anything outside it and says why.” Also §8, “The migration first checks that every retained device has a KeyPackage for the target suite.”

    **Problem** A day-one device pins `{0x0010}`. A later release supports `0x0020`, but its remembered set still excludes the target. Even if that check is bypassed, its existing certificate binds an Ed25519 MLS key. A valid `0x0020` KeyPackage needs a certified ML-DSA-44 key for the same device while its other rooms can still require Ed25519. [MLS PQ draft-08 §3.1](https://datatracker.ietf.org/doc/html/draft-ietf-mls-pq-ciphersuites-08#section-3.1) · [RFC 9420 §10](https://www.rfc-editor.org/rfc/rfc9420.html#section-10)

    **Fix** “Within a policy version, combine suite restrictions by intersection. A signed client release may define a successor policy version. Activating it requires explicit deployment-owner authorization independent of discovery, followed by authorization under the old room policy for each migration. Before `ReInit`, the AIK certifies the target-suite signing key for the same device. Keep both credential versions valid while that device belongs to rooms on both suites. P1 starts with an existing `{0x0010}` pin and migrates one room while the same device continues to use another.”