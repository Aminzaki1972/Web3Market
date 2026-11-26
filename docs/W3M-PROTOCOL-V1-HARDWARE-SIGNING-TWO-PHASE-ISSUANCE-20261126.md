# W3M Protocol V1 — hardware signing two-phase issuance contract

Status: isolated engineering design note. No production endpoint, migration, key, or hardware integration is enabled by this document.

## Why signing must be split into two phases

The current issuance path in `protocol-service.ts` calls `prepareAcquisitionProtocolBatch(..., signDigest)`, and `buildSignedRegistryBatch` computes the canonical report hash, calls the signer, then constructs the signed report row. Only after that does `persistAcquisitionRegistryBatch` write the report, evidence, and events.

Therefore a signing request cannot safely require a pre-existing row in `w3m_acquisition_reports`. A PASS row already requires a signature, and the report is not persisted until a signature has been returned. Creating a signing request against an assumed existing report would be an invalid lifecycle.

## Cryptographic binding correction — mandatory before implementation

The first challenge prototype computed a separate Keccak challenge digest while the existing report registry and trusted-signature verifier expect the signature over `reportHash`. Those are different 32-byte digests. That prototype has now been removed; the signing-request contract returns only the canonical report hash as the signing digest.

**V1 must have one canonical digest only: the final canonical report hash.** The corrected construction is:

1. Generate a fresh 32-byte random nonce on the server and compute `nonceHash = SHA-256(nonce)`.
2. Include `signingNonceHash` as a required field in the canonical report envelope before hashing it.
3. Compute the final canonical `reportHash = SHA-256(canonicalJson(envelope))`. This is the exact 32-byte raw digest the hardware device signs.
4. Return the public `reportHash` as the signing challenge digest. Do not derive a second Keccak digest.
5. Persist the same `signingNonceHash` in the canonical report payload and signing-request row. Never persist or return the raw nonce.
6. The existing report verifier continues to verify the signature against `reportHash`. Because the nonce commitment is part of the signed envelope, a fresh signing request produces a different report hash even when all other report data is identical.

The request lifecycle's durable atomic state transition (PENDING → SIGNATURE_VERIFIED → CONSUMED), exact report binding, five-minute expiry, and one-use request ID remain mandatory replay controls. The nonce commitment supplements those controls; it does not replace them.

Do not ship a flow where the device signs `challengeDigest` while the registry verifies `reportHash`. Do not silently accept either digest as interchangeable.

## Required V1 flow

1. **Prepare immutable unsigned batch**
   - Rebuild the authoritative Deal Room snapshot, buyer/seller agreement acceptances, signed Asset Manifest, mandatory asset control proofs, Code Audit manifest, revenue evidence, and current signer registry from server-side sources.
   - Allocate the report UUID and next report version server-side.
   - Generate the nonce commitment before building the report envelope.
   - Build the exact canonical report envelope, including `signingNonceHash`, and its final SHA-256 report hash.
   - Build the exact evidence rows and report event rows.
   - Do not create a PASS report row and do not claim settlement authorization.

2. **Create pending signing request atomically**
   - Persist the immutable unsigned report/evidence/event batch, request metadata, nonce hash, final report hash, actor, and expiry in one database transaction.
   - The request's public signing digest must equal the report's `reportHash` byte-for-byte.
   - Expiry must be no more than five minutes after creation.
   - The raw nonce is never returned, persisted, logged, or included in an error.
   - The final report hash may be returned to the authenticated admin so a compatible hardware signer can sign it.

3. **Obtain hardware signature**
   - The hardware device must sign the exact 32-byte `reportHash` using the registered ECDSA secp256k1 key.
   - No `personal_sign`, EIP-191 prefix, Safe `eth_sign`, or transaction-signing substitution is allowed.
   - Mock Hardware may test the interface only; it cannot produce a trusted report.
   - Keep signing disabled until a real vendor-supported iPadOS signing path is independently confirmed.

4. **Verify and consume atomically**
   - Require a freshly authenticated admin AAL2 session and active admin membership.
   - Load the persisted pending request and exact unsigned batch server-side.
   - Reject expired, declined, consumed, superseded, or mismatched requests.
   - Re-check that the report version is still latest and that the signer key is still active and valid.
   - Recover the Ethereum address from the exact persisted `reportHash` and 65-byte signature; require exact match with the trusted signer registry and canonical low-s encoding.
   - In one transaction, lock the request and deal, enforce one-use state transition, attach the verified signature to the prepared report, append report/evidence/events, and mark the request consumed.
   - A repeated consume for the same report may be idempotent; a different report/request binding must fail as replay.
   - Record the admin actor and signing lifecycle result in the audit ledger.

## Concrete private-RPC transaction contract

The existing `w3m_acquisition_reports` table requires a signature for PASS rows, and its append-only/version/signer triggers must remain authoritative. Do not weaken those constraints to accommodate a pending signature.

Use a separate private pending store, e.g. `w3m_pending_signing_requests`, with one row per request and the following immutable bindings:
- `request_id`, `actor_id`, `deal_id`, `report_id`, `report_version`, `supersedes_report_id`;
- `report_hash`, `evidence_root`, `signer_key_id`, `nonce_hash`;
- `unsigned_report`, `evidence_rows`, `event_rows` as JSONB snapshots;
- `status`, `created_at`, `expires_at`, `signature_hash`, `verified_at`, `consumed_at`.

The raw nonce is never a column. The unsigned report JSON must contain `signingNonceHash`, and its canonical SHA-256 hash must equal `report_hash`. The signing digest returned to the device is exactly that same `report_hash`.

The three private RPC contracts used by the adapters are:

1. `w3m_create_signing_request`: accept actor/deal/report bindings, signer key ID, nonce hash, report hash, evidence root, and the unsigned report/evidence/event arrays. Under the same per-deal advisory lock used by report-version append/finalization, re-read latest report version, validate the active signer row, validate every child row's report/deal binding, and insert the pending row with a maximum five-minute expiry. Return only request ID, expiry, PENDING, and the same report hash as `challenge_digest`.
2. `w3m_get_pending_signing_request`: require the same actor ID that created the request; return only an unexpired PENDING request and its exact immutable unsigned batch. Never return raw nonce, private material, or a signature.
3. `w3m_consume_signing_request`: lock the request and deal; require PENDING, matching actor/report/hash/signer, non-expiry, latest report version, and currently active signer key. Require the server-verified recovered address to match the locked trusted signer registry row. Attach the 65-byte signature and signer key ID to the stored unsigned report, call the existing atomic `w3m_insert_acquisition_registry_batch` inside the same transaction, then mark the request CONSUMED with signature hash and verification/consumption timestamps. Any failure rolls back both the report append and request transition.

All three functions must be in a non-client execution path, have RLS/privileges reviewed, and have EXECUTE revoked from PUBLIC, `anon`, and `authenticated`; grant only the minimum server role. Keep the existing report append-only triggers, per-deal version lock, and active-signer lock. Do not grant direct client access to the pending table.

**Migration gate:** the schema and RPCs above are a design contract only. Do not hand-author a migration filename or apply SQL to the connected Supabase project. Create a migration only through the supported Supabase CLI migration workflow, then test it on disposable PostgreSQL and run security advisors before any staging or production action.

## Database contract requirements

The eventual migration must create a server-only signing-request/pending-batch store with:
- UUID request and report IDs;
- deal/report/version binding;
- canonical report hash and evidence root;
- signer key ID;
- nonce hash (never raw nonce);
- immutable prepared report/evidence/event payload, including the same nonce hash in the report envelope;
- actor ID, created/expiry timestamps, status, signature hash, verified/consumed timestamps;
- strict status constraints and indexes for expiry and deal lookup;
- RLS enabled and no direct `anon` or `authenticated` table access;
- RPC execution restricted to the trusted server role;
- atomic row locking and replay protection;
- no public route that can insert or transition requests directly.

The RPC must validate the persisted current report/signer bindings, not trust browser-supplied report fields. The Edge Function must validate the bearer token with Supabase Auth, derive AAL from the validated token, and check active admin membership server-side before invoking the service-role RPC.

## Current implementation boundary

The isolated branch currently contains:
- pure signing-request lifecycle policy;
- AAL2 + active-admin HTTP boundary contract;
- server-only nonce-commitment generation; only its SHA-256 commitment enters the canonical report envelope;
- separate unsigned registry-batch and unsigned acquisition-orchestrator preparation functions;
- a protocol-service preparation path that loads the current report sequence, generates the nonce commitment and report UUID server-side, allocates evidence/event UUIDs server-side, and constructs the unsigned batch without signing or persisting it;
- an RPC adapter contract that submits the exact unsigned report/evidence/event batch with the pending signing request, and requires the returned signing digest to equal the canonical report hash;
- a private pending-request loader bound to the authenticated actor, which returns only the immutable unsigned batch and nonce commitment;
- an RPC adapter contract for signature consumption that accepts only a server-verified raw-digest signature and expects the database to append the signed batch and consume the request atomically;
- a service-level phase-two flow that verifies the exact report hash against the active signer registry before calling the atomic consume adapter;
- tests for unsigned batch construction, nonce binding, create/read/consume RPC contracts, cryptographic service integration, response secrecy, and request expiry.

The atomic SQL RPC implementations, live pending-request store, Edge Function routes, and phase-two signature-consumption/persistence transaction are not implemented yet. The service layer and adapters now define both phases and have isolated integration coverage, but they cannot complete the database lifecycle until the migration/RPCs and authenticated Edge Function are implemented. Do not deploy or merge this work, and do not enable hardware signing, until the corrected digest binding, SQL migration, integration tests, and actual iPadOS hardware compatibility gate all pass.
