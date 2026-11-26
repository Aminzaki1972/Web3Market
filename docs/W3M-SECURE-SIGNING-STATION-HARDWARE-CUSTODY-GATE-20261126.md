# W3M Secure Signing Station — Hardware Custody Implementation Gate

Date: 2026-11-26
Target: W3M Protocol V1
Branch: w3m-v1-continuation-20261126
Status: approved architecture decision; implementation gate / no live signer
Production impact: none

## 1. Approved custody decision

- Primary report-signing key: a dedicated hardware wallet controlled by the platform owner.
- Recovery: the device vendor's recovery material, kept offline and physically secured separately from the device.
- The recovery phrase/private key must never be entered into Web3Market, a browser, Supabase, GitHub, Cloudflare, a support channel, or an ordinary server environment.
- The hardware device is not a Safe owner key. It signs W3M acquisition-report digests only.
- This decision does not authorize generation/import of a real key, device purchase, production registration, deployment, or signing of a live report.

## 2. Existing code boundary

The isolated source already defines a report-signing callback that receives a canonical 32-byte report digest and returns `{ signerKeyId, signature }`. The orchestrator verifies the resulting 65-byte secp256k1 signature against the registered public address before returning a report batch.

The accepted report signature format is specifically ECDSA secp256k1 over the raw 32-byte digest, with canonical low-s encoding and Ethereum recovery parity 0/1 or 27/28. It is not EIP-191 `personal_sign`, EIP-155 transaction signing, or Safe `eth_sign` v=31/32.

The trusted signer registry stores public verification metadata and lifecycle events only. It is not a private-key vault or signing service.

## 3. Hardware compatibility gate — do not assume support

Before selecting or integrating a hardware wallet, verify from vendor documentation and a disposable test device that the exact model and firmware can:

1. Create a secp256k1 key whose public address can be registered.
2. Sign an arbitrary 32-byte digest without adding a personal-message prefix or changing the digest.
3. Return a canonical 65-byte recoverable signature with an accepted recovery value.
4. Enforce physical user confirmation for every signing request.
5. Expose enough device identity and firmware information for operational allowlisting.
6. Support recovery using an offline recovery process without exporting the private key.

If any condition is unsupported, do not adapt the report verifier to accept a weaker or ambiguous signature format. Keep the signer disabled and evaluate a compatible hardware model or a separately reviewed signing protocol.

A device that displays only an opaque digest may not let an operator meaningfully inspect the report. Prefer a trusted display or an independently verifiable review flow that binds the displayed report summary to the exact digest. Never claim that a generic device confirmation proves the user reviewed the report contents.

## 4. Runtime architecture

The Admin Dashboard is a control and review surface only. It never receives the private key.

1. The authenticated issuer creates a pending, one-time signing request from server-derived report data.
2. The request binds request ID, deal ID, report ID, report hash, evidence root, schema version, key ID, creation time, expiry, and a server-generated nonce.
3. A separately installed local signing agent, paired to the platform owner's workstation, retrieves only pending requests using a narrowly scoped short-lived credential. It must not use the Supabase service-role key.
4. The agent independently validates request shape, expiry, nonce, report hash, and expected key ID, then presents the review information.
5. The owner physically confirms on the hardware device.
6. The agent returns only the signature, public address, device/model metadata, and request ID. It never exports key material.
7. The server re-reads the current trusted-key status, checks request freshness and single-use state, cryptographically verifies the signature, and only then permits atomic report persistence.
8. A read-back check confirms the persisted report hash, signer key ID, signature, and report version.

The local agent must initiate outbound communication. Do not expose an unauthenticated inbound signing port on the owner's computer. Browser JavaScript must not be treated as a trusted hardware bridge.

## 5. Offline recovery policy

- Use only the hardware vendor's documented recovery procedure.
- Keep the recovery phrase or recovery material offline, physically secured, and separate from the device.
- Do not create a plaintext digital copy, photograph, cloud copy, email, chat message, or repository file.
- Do not place recovery material in the admin dashboard or local signing agent.
- Test recovery only with a disposable test device and test-only key before considering an operational key.
- Define a two-person recovery procedure and an emergency revocation/rotation procedure before the live key is created.
- If the device is lost or suspected compromised, revoke its public key ID in the trusted registry and activate a newly generated key under a new key ID. Never overwrite an old key record.

The exact physical storage method, recovery test, and custody owner must be documented before production key generation.

## 6. Required controls

- Admin MFA/AAL2 and role authorization for report review and request creation.
- Separate permission for key registration, activation, revocation, and rotation.
- One-time request IDs, unpredictable nonce, strict expiry, idempotency, and replay rejection.
- Server-side revalidation of deal, terms, evidence, report hash, key status, and revocation immediately before persistence.
- Append-only audit events for request creation, review, device approval/decline, signature receipt, verification, expiry, rejection, revocation, and recovery.
- No private keys, seed phrases, device PINs, unlock codes, or local-agent credentials in logs or telemetry.
- No signing of non-PASS reports for settlement. Diagnostic reports must remain explicitly non-settlement artifacts.
- Fail closed if the hardware device, local agent, registry, or verification service is unavailable.

## 7. Implementation sequence on the isolated branch

A. Complete read-only inspection of the current trusted signer registry, report batch, issuance callback, Admin MFA, and audit-log boundaries.

B. Add a vendor-neutral TypeScript interface for a protected signer transport and strict request/response validation. This interface must have no real device implementation and must default to unavailable.

C. Add test-only mock transport tests for malformed digest, wrong key ID, wrong public address, unsupported algorithm, expired request, replay, user-declined confirmation, malformed signature, and cryptographic verification failure.

D. Add an isolated signing-request lifecycle model and tests only after the database authorization model is reviewed. The browser must never be able to mark a request as signed or bypass physical confirmation.

E. Select an exact hardware model and firmware only after confirming raw-digest signature compatibility. Then build and test a local agent for that device. No vendor-specific implementation before this gate.

F. Run the full isolated CI suite and a disposable hardware test using a test-only key. Record the device model, firmware, signature format, recovered address, and test results without recording any recovery material.

G. Keep the live issuer endpoint disabled until the provider evidence composition, protected signer, operational custody owner, and complete non-production lifecycle have all passed review.

## 8. Explicit exclusions

- No real key generation, import, registration, or signing.
- No private key or recovery phrase in source, browser, Supabase, Edge Function secrets, logs, or GitHub Actions.
- No production migration, Edge Function deployment, secret change, database write, Cloudflare deployment, Safe operation, transaction broadcast, or funds movement.
- No change to the approved V1 agreement or EIP-712 party-acceptance protocol.
- No domain registrar automation.

## 9. Acceptance criteria

The station is not complete until a supported physical device signs the exact raw digest, the server recovers the expected registered address, declined/expired/replayed requests fail, the key never leaves the hardware device, recovery has been tested with a disposable key, and the report is reloaded and verified after atomic persistence.

A mock signer or passing unit tests alone do not establish hardware custody or a trusted production report.
