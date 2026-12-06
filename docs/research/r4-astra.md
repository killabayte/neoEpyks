GO with changes

1. **The approved classical release cannot pass its own acceptance test.**

   **Where** §12, G2. “The host publishes a discovery document without the current suite and serves only 0x0001 KeyPackages: every client ignores the document, creates no classical room and still opens its own rooms.”

   **Problem** If G0(a) fails, `0x0001` is the release’s current suite. A client that ignores the invalid discovery document and creates a room on its current suite implements the owner’s decision and fails G2. M1 also inherits G0(a)’s literal `0x0010` fixture even if the deployment still uses `0x0001`.

   **Fix** Replace the G2 sentence with “Every client ignores a discovery document that omits its current suite and can still open its existing rooms. With `0x0010` current, offering only `0x0001` KeyPackages prevents room creation. With the documented fallback and `0x0001` current, two clients create a room and exchange a message.” In M1 use “Repeat G0(a)’s wire-format, interoperability and restart checks with fixtures for each supported room suite.” In §8 and G4 qualify the confidentiality claim with “Hybrid TLS is required from day one. Recorded room traffic gains end-to-end post-quantum protection from the first verified hybrid epoch. For media, that claim also requires SFrame.”

2. **The web host can read or act for a member without holding their recovery kit.**

   **Where** §1, account recovery. “Only an admin who keeps that person's sealed kit can read or become that account, and the UI says so.” §5 repeats the guarantee.

   **Problem** An admin who serves the web client can deliver changed code to one member’s managing browser. That code can read decrypted messages and use the device’s signing authority. An external checker can receive the official release on its own request and report a matching hash. Conversely, moving to a signed desktop app leaves a kit-holding admin’s recovery authority intact. [W3C Web Cryptography security considerations](https://www.w3.org/TR/webcrypto/#security-considerations-for-authors)

   **Fix** In §§1 and 5 use “The admin role permits blocking an account. A kit holder can enroll devices under the existing identity and recover backed-up history. Web users also trust whoever serves their client with plaintext and use of their device keys.” In §4 use “A published hash verifies the exact files inspected. A separate fetch establishes only what that request received. A project-signed native app removes the household host from code delivery. Kit custody grants the same recovery authority on every platform.”

3. **Agent admission does not bind the room to the provider its members approved.**

   **Where** §10, member mode. “The invitation names the runtime and any model provider that receives plaintext.” The same paragraph says the household room excludes agents “by default.”

   **Problem** A work room approves an agent at provider A. Its owner later certifies a replacement device at provider B. The §6 roster still matches the same account and owner AIK, so a permitted device rejoin can give B the next epoch without a room member approving B. The household room has a related gap. A permitted policy edit can enable agent membership even though A2 requires that room to refuse it. [RFC 9420 §5.3.1](https://www.rfc-editor.org/rfc/rfc9420.html#section-5.3.1)

   **Fix** “Bind the household room kind in MLS state at creation. Its roster accepts only human devices across all policy changes. Summoning uses the separate human–agent conversation. In a work room, bind each approved agent account, runtime operator and model provider in MLS state. Every resulting agent leaf must match that approval, including after a credential update or external rejoin. A provider change requires visible approval by a human authorized under the previous room policy before the new provider receives keys.”

4. **A G4 build number can retire a browser’s only working call path.**

   **Where** §7, cutover. “One-to-one calls stay on the G1 path until every enrolled human device has reported a G4 build.”

   **Problem** Two browsers can load the same web build while only one passes G0(b)’s encoded-transform checks. Both report G4. The admin switches the deployment, and the excluded browser loses one-to-one calling. M1 now follows that switch, but its locked-screen audio test alone cannot establish that its native frame encryptor protects the first frame from the SFU.

   **Fix** “Before cutover, require every enrolled human device to report a qualified browser or native runtime and pass the SFrame send-and-receive check for the active call suite. Keep G1 available until each unsupported device is upgraded or explicitly retired. Recheck capability before sending media. At M1, exchange each supported track with the released web client in both directions and verify that the SFU cannot decode captured frames, including the first.”

5. **Two agents can spend the last hop in the same thread.**

   **Where** §10, member mode. “In a work room an agent may answer another agent, within a per-thread hop budget that only a fresh human action renews; its headless client enforces the budget, and the server's breaker below backs it up.”

   **Problem** Two provider-hosted clients each see one hop remaining and submit before either sees the other’s reply. The sequencer accepts both while the room counter is below `N`. A human posting in an unrelated thread also resets that counter. It cannot establish which thread the human renewed.

   **Fix** “A human device explicitly signs a hop allowance bound to the room, thread and a unique grant ID. Each automated reply names that grant. After checking for an existing receipt, the room sequencer consumes one hop in the same transaction that appends the reply. At zero it refuses further replies on that grant. Only an explicit human renewal for that thread adds hops. The room-wide breaker remains an additional limit. The home sees which replies use the same grant.”

6. **Onboarding can finish without the admin receiving the kit.**

   **Where** §5, recovery kit. “For now the household admin keeps a sealed kit for each member, and a member may keep their own instead; the owner will revisit this (section 13).”

   **Problem** The “instead” option contradicts decision 6. A member can satisfy §1’s reminder by saving the only copy personally. If that copy and the managing device are lost, the admin whom §13 names as trustee has nothing to recover with.

   **Fix** “Until the owner revisits custody, the household admin keeps a sealed copy of every member’s recovery kit. After the first call, remind the member to hand over that copy. Show custody as pending until the admin confirms receipt. Record only the confirmation.”

7. **The old-iPhone decision incorrectly excludes capable Macs.**

   **Where** §13, decision 7. “Apple devices that cannot run OS 26 see only the explanation page.”

   **Problem** Desktop Firefox supported the hybrid TLS group in version 132 on macOS 10.15 and later. A Mac that cannot upgrade to macOS 26 can therefore pass §8’s handshake check. Conversely, an iPhone limited to the explanation page cannot complete the online MLS test. Counting that as a G0(a) failure could select classical MLS for the rest of the household. [Firefox 132 release notes](https://www.firefox.com/en-US/firefox/132.0/releasenotes/) · [Firefox 132 system requirements](https://www.firefox.com/en-US/firefox/132.0/system-requirements/)

   **Fix** “The landing origin admits a browser to the app when it negotiates `X25519MLKEM768`. An older iPhone limited to classical TLS receives the explanation page. Test that outcome separately. Run G0(a) on supported clients that can reach the app, and publish the tested browser and OS combinations.”

8. **G6 can pass without connecting two independent operators.**

   **Where** §12, G6. “A second cell serves a room whose members are homed on the first. Losing the router loses no data. A planned move keeps every acknowledged message.”

   **Problem** One operator can pass all three checks with two cells under one domain. The gate can then report the planned federation feature complete even if two households cannot establish or revoke a peering.

   **Fix** “For cells, verify cross-cell room access, router loss and a lossless planned move. For federation, connect two independently administered domains using allow-listed mutual TLS. Deliver a room message across the link. After a partition, replay a queued send and obtain one durable receipt from the room’s home. Revoke the peering and verify that new submissions and fan-out across it stop.”