# W3M Protocol V1 — hardware signing two-phase issuance contract

Status: isolated engineering design note. No production endpoint, migration, key, or hardware integration is enabled by this document.

## Why signing must be split into two phases

The current issuance path in `protocol-service.ts` calls `prepareAcquisitionProtocolBatch(..., signDigest)`, and `buildSignedRegistryBatch` computes the canonical report hash, calls the signer, then constructs the signed report row. Only after that does `persistAcquisitionRegistryBatch` write the report, evidence, and events.

Therefore a signing request cannot safely require a pre-existing row in `w3m_acquisition_reports`. A PASS row already requires a signature, and the report is not persisted until a signature has been returned. Creating a signing request against an assumed existing report would be an invalid lifecycle.

## Required V1 flow

1. **Prepare immutable unsigned batch**
   - Rebuild the authoritative Deal Room snapshot, buyer/seller agreement acceptances, signed Asset Manifest, mandatory asset control proofs, Code Audit manifest, revenue evidence, and current signer registry from server-side sources.
   - Allocate the report UUID and next report version server-side.
   - Build the exact canonical report envelope and its SHA-256 report hash.
   - Build the exact evidence rows and report event rows.
   - Do not create a PASS report row and do not claim settlement authorization.

2. **Create pending signing request atomically**
   - The server creates a fresh 32-byte random nonce using `crypto.getRandomValues`.
   - Compute SHA-256(nonce) for the persisted nonce commitment.
   - Compute the raw 32-byte Keccak-256 challenge digest over a versioned canonical envelope binding:
     `dealId`, `reportId`, `reportHash`, `evidenceRoot`, `signerKeyId`, and the random nonce.
   - Persist the immutable unsigned report/evidence/event batch, request metadata, nonce hash, challenge digest, actor, and expiry in one database transaction.
   - Expiry must be no more than five minutes after creation.
   - The raw nonce is never returned, persisted, logged, or included in an error.
   - The public challenge digest may be returned to the authenticated admin so a compatible hardware signer can sign it.

3. **Obtain hardware signature**
   - The hardware device must sign the exact 32-byte raw digest using the registered ECDSA secp256k1 key.
   - No `personal_sign`, EIP-191 prefix, Safe `eth_sign`, or transaction-signing substitution is allowed.
   - Mock Hardware may test the interface only; it cannot produce a trusted report.
   - Keep signing disabled until a real vendor-supported iPadOS signing path is independently confirmed.

4. **Verify and consume atomically**
   - Require a freshly authenticated admin AAL2 session and active admin membership.
   - Load the persisted pending request and exact unsigned batch server-side.
   - Reject expired, declined, consumed, superseded, or mismatched requests.
   - Re-check that the report version is still latest and that the signer key is still active and valid.
   - Recover the Ethereum address from the raw digest and 65-byte signature; require exact match with the trusted signer registry and canonical low-s encoding.
   - In one transaction, lock the request and deal, enforce one-use state transition, attach the verified signature to the prepared report, append report/evidence/events, and mark the request consumed.
   - A repeated consume for the same report may be idempotent; a different report/request binding must fail as replay.
   - Record the admin actor and signing lifecycle result in the audit ledger.

## Database contract requirements

The eventual migration must create a server-only signing-request/pending-batch store with:
- UUID request and report IDs;
- deal/report/version binding;
- report hash and evidence root;
- signer key ID;
- nonce hash and challenge digest (never raw nonce);
- immutable prepared report/evidence/event payload;
- actor ID, created/expiry timestamps, status, signature hash, verified/consumed timestamps;
- strict status constraints and indexes for expiry and deal lookup;
- RLS enabled and no direct `anon` or `authenticated` table access;
- RPC execution restricted to the trusted server role;
- atomic row locking and replay protection;
- no public route that can insert or transition requests directly.

The RPC must validate the persisted current report/signer bindings, not trust browser-supplied report fields. The Edge Function must validate the bearer token with Supabase Auth, derive AAL from the validated token, and check `admin_users` membership server-side before invoking the service-role RPC.

## Current implementation boundary

The isolated branch currently contains:
- pure signing-request lifecycle policy;
- AAL2 + active-admin HTTP boundary contract;
- server-side challenge builder;
- strict RPC adapter contract for the future atomic create RPC;
- tests for challenge binding, RPC argument shape, response secrecy, and request expiry.

The future RPC and the two-phase report-batch preparation/consumption path are not implemented yet. No Edge Function route is wired to the new adapter. Do not deploy or merge this work, and do not enable hardware signing, until the SQL migration, integration tests, and actual iPadOS hardware compatibility gate all pass.
