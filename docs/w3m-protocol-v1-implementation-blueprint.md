# W3M Protocol V1 — Isolated Implementation Blueprint

**Status:** Feature-branch scaffold only  
**Branch:** `w3m-protocol-v1-isolated-20261105`  
**Production impact:** None intended. This branch must not be merged or deployed without explicit owner approval.

## 1. Objective

Introduce a deal-specific, evidence-driven verification layer between Deal Room and the existing Safe Multi-Sig settlement workflow.

The protocol is not a replacement escrow. Safe remains the custody and transaction-execution layer. W3M Protocol V1 produces a signed, time-bounded decision report and the backend settlement path must independently validate that report before preparing or executing a release.

## 2. Existing components identified in the repository

- Deal Room UI and client logic: `deal-room.html`, `js/deal-room.js`.
- Deal lifecycle and related records are referenced by existing SQL audit migrations, including `deals`, `deal_disputes`, `deal_party_agreements`, and `deal_multisig_transactions`.
- AI Passport Edge Function: `supabase/functions/public-project-passport/index.ts`.
- AI Code Audit Edge Function: `supabase/functions/w3m-code-audit/index.ts`. Completed audit records pin the repository commit SHA.
- Existing Safe release client calls are visible in `js/release-signing-fix.js` and `diagnostics/safe/deal-room-safe-diag-20260920-r3.js`.

## 3. Important integration gap

The production Safe settlement Edge Function implementations are not present in the current `main` tree or this isolated feature branch. I did locate a historical candidate source snapshot on branch `fix/deal-dispute-release-guard` (last commit 2026-10-22): `prepare-deal-release`, `prepare-safe-release-tx`, `record-safe-release-signature`, `execute-safe-release`, and `finalize-safe-release`, along with a dispute-guard migration. This historical snapshot includes important payment, dispute, delivery, Safe owner/threshold/nonce, fee-split, signature, and on-chain receipt checks. It is useful for review, but it is not evidence that those files match the currently deployed Edge Functions.

Therefore this branch deliberately does **not** change Deal Room behavior or claim that the settlement gate is enforced. Before integration, compare the historical snapshots with the actual staging/deployed function versions, then port only the verified current source into this isolated branch. Do not infer or replace production function code from frontend calls, and do not deploy or overwrite any live function.

## 4. New isolated database scaffold

Migration `20261105210000_w3m_protocol_v1_evidence_registry.sql` adds three new tables:

### `w3m_acquisition_reports`
Immutable report versions bound to a deal and project. Includes report version, status, engine version, evidence hash, report hash, signature metadata, issue time, expiry time, and supersession reference.

### `w3m_acquisition_evidence`
Evidence references and outcomes for a specific report. Supported categories:
- Project identity
- Code audit
- Ownership/control
- Asset transfer
- Deal agreement
- Payment
- Buyer acceptance
- Dispute check

### `w3m_acquisition_report_events`
Append-only lifecycle metadata for report creation, evidence attachment, signing, supersession, expiry, and settlement gate decisions.

All three tables have RLS enabled. Browser roles receive no privileges. Only server-side service-role functions receive SELECT/INSERT privileges. The service-role key must never be exposed to the browser.

The schema intentionally stores deal/project identifiers as text until the actual deployed column types and constraints are verified. This avoids guessing foreign-key types or creating an accidental dependency on production schema details.

## 5. Report decision rules

Allowed report statuses:
- `PASS`
- `INCOMPLETE`
- `BLOCKED`
- `REVIEW_REQUIRED`

A report may be `PASS` only if every mandatory evidence category required for that deal is present, current, successfully verified, and bound to the exact deal/project/parties/terms. A high Code Audit score cannot compensate for missing ownership or transfer evidence.

The report signature must cover a canonical envelope containing at least:
- Protocol and engine version
- Report ID and report version
- Deal ID and Project ID
- Buyer and seller references
- Exact Code Audit ID and commit SHA
- Evidence manifest hash
- Deal terms/payment reference
- Issue and expiry timestamps
- Decision status

The server must validate the signature against an active verifier key. Key rotation/revocation and signer authorization must be handled server-side. A hash proves integrity of submitted bytes; it does not prove that a claim is true.

## 6. Required backend workflow

1. Authenticate the caller and establish deal participation or trusted system context.
2. Load the canonical deal, project, agreement, payment, dispute, delivery, Passport, and Audit records server-side.
3. Pin the exact completed audit and commit SHA used as evidence.
4. Evaluate each mandatory evidence category independently.
5. Generate a canonical evidence manifest and SHA-256 digest.
6. Assign one of the four decision states. Never default missing evidence to PASS.
7. Persist the immutable report, evidence rows, and event records.
8. Sign the report envelope with the configured verifier key.
9. Return only the report summary and safe references to authorized Deal Room participants.

## 7. Settlement gate requirements

The gate must be added to the authoritative server-side settlement path, not only to the browser UI.

Before preparing a Safe release and again immediately before execution, the backend must verify:
- The referenced report exists and belongs to the exact deal.
- The latest report version is PASS and has not been superseded.
- The report signature and signer key are valid and not revoked.
- The report has not expired.
- The evidence manifest still matches the report hash.
- The exact audit commit remains the commit accepted for the deal.
- Payment is confirmed by the existing trusted payment-verification path.
- Buyer delivery acceptance is recorded.
- No unresolved dispute exists.
- Safe address, chain, token, amount, fee split, owners, threshold, nonce, and signatures match the existing release policy.
- The release has not already been finalized.

Any missing, stale, mismatched, expired, or unverifiable condition must fail closed.

## 8. Critical decisions before full integration

- **Custody:** retain existing Safe Multi-Sig; do not deploy the separate escrow contract from the earlier prototype.
- **Evidence truth:** define what proves domain, repository, cloud account, wallet, social account, and other asset control. Seller declarations alone are insufficient.
- **Asset transfer:** define per-asset proof and buyer acceptance. A generic checkbox is not proof of transfer.
- **Disputes:** an open dispute blocks settlement. Dispute resolution must follow the existing authorized process; no unilateral hidden bypass.
- **Expiry/revalidation:** changes to material deal terms, repository commit, ownership, payment, asset list, or dispute state invalidate or require a new report.
- **Test isolation:** use a disposable Supabase project and BNB Testnet only. Do not point test clients at production URLs or production secrets.

## 9. Current scope and non-scope

### Included in this branch
- Initial database schema draft.
- Integration blueprint and security requirements.
- No production database operations.

### Not yet implemented
- Acquisition Verification Edge Function.
- Verifier key management and report signing.
- Passport/Audit/ownership/delivery evidence adapters.
- Safe settlement gate integration.
- ABI decoding adapter and call-site enforcement for the new pure Safe payload validator.
- Deal Room report panel.
- End-to-end staging verification.

### Explicitly prohibited in this phase
- Merging to `main`.
- Applying migrations to production.
- Deploying Edge Functions to production.
- Changing Cloudflare production settings.
- Changing Safe owners, thresholds, addresses, or funds.
- Replacing the existing Safe settlement flow.

## 10. Completion criteria for V1

V1 is not complete until staging evidence demonstrates that:
1. Missing report cannot prepare or execute settlement.
2. INCOMPLETE, BLOCKED, and REVIEW_REQUIRED reports cannot settle.
3. A report for another deal/project/party is rejected.
4. Expired, superseded, or invalidly signed reports are rejected.
5. Material evidence changes require revalidation.
6. Open disputes block settlement.
7. Duplicate release is impossible.
8. Existing Safe policy and on-chain finalization checks remain enforced.
9. The test environment is demonstrably isolated from production.

**Current conclusion:** The repository contains useful source components and an isolated evidence-registry scaffold has now been started. The protocol is not yet integrated or active. The main blocker for safe settlement integration is obtaining the authoritative server-side Safe Edge Function source in the repository/staging workflow.


## 11. Historical Safe source — static review outcome

A dedicated static security review of all five historical candidate functions has been added:
`docs/w3m-protocol-v1-historical-safe-static-security-review.md`.

Key conclusions:
- Preserve the existing participant, payment, dispute, delivery, Safe owner/threshold/nonce, fee-split, typed-data signature, and on-chain receipt checks.
- Do not treat structural MultiSend validation as proof that the transaction contains only the exact seller and platform transfers. Validate decoded inner calls and exact amounts/recipients before broadcast.
- Re-recover every stored Safe signature at execution; a stored count/status is not sufficient.
- Revalidate payment, delivery, deal/policy configuration, W3M report, dispute state, and release state at the relevant boundaries.
- Add concurrency-safe idempotency and atomic database state transitions for preparation and finalization.
- Verify matching Safe `ExecutionSuccess` before marking execution successful.
- Treat hard-coded chain/token/decimals/platform-wallet assumptions as configuration that must be reconciled with the authoritative current environment.

The reviewed historical files are absent from the current `main` tree. The frontend references release operations, but that does not prove which Edge Function versions are deployed. The actual current server-side source remains a prerequisite for safe adapter implementation. No historical code was copied into executable function paths.


## 12. Isolated exact Safe payload validator

The branch now includes:
- `supabase/functions/w3m-acquisition-verification/safe-payload-validator.ts`
- `supabase/functions/w3m-acquisition-verification/safe-payload-validator.test.ts`

The pure validator accepts a normalized, ABI-decoded Safe transaction and checks that the outer Safe call uses the approved MultiSendCallOnly target with DELEGATECALL, the approved BNB Chain and Safe/token configuration, and exactly two inner CALLs: the exact seller-net token transfer and the exact platform-fee transfer. It rejects additional calls, unexpected methods/tokens/recipients, non-zero native value, amount mismatches, and invalid fee totals.

**Important limitation:** this is a tested domain helper, not yet an ABI decoder, Edge Function adapter, or enforced call in the Safe backend. It must be called with data decoded from the actual signed Safe transaction by a trusted server-side adapter, then wired into PREPARE, signature recording, EXECUTE, and receipt reconciliation. Its existence does not change live settlement behavior.


## 13. Strict MultiSend calldata decoder

The isolated branch also includes `safe-multisend-decoder.ts` and `safe-multisend-decoder.test.ts`. The decoder strictly parses the Safe MultiSend ABI envelope and packed inner-call boundaries, extracts ERC-20 `transfer(address,uint256)` calls, and rejects malformed offsets, truncated calls, invalid padding, and malformed packed data.

This decoder is not a transaction sender and has no network/database access. It must be composed with the exact payload validator and invoked against the actual signed Safe transaction fields by a trusted server-side adapter. No Safe Edge Function has been modified or wired to these helpers.


## 14. Current Deal Room source inventory

The current frontend call graph and current-main Edge Function inventory are recorded in `docs/w3m-protocol-v1-current-dealroom-safe-source-map.md`. It confirms the browser calls six Safe-related Edge Functions that do not have corresponding source folders in the current `main` repository tree. This is a repository inventory finding only; it does not prove that those functions are absent from the deployed Supabase project.

The exact current backend source and relevant table schema must be obtained before building authoritative evidence adapters or changing Safe execution paths.


## 15. Isolated provider adapters added after the initial scaffold

The branch now includes two provider-specific read-only adapters and a provider-neutral asset lifecycle engine.

### GitHub repository ownership
- `github-repository-adapter.ts` reads the repository and authenticated personal-user identity from GitHub REST.
- It binds immutable repository ID, owner account ID, authenticated actor ID, and administrator permission.
- It emits short-lived SHA-256 ownership events for seller and buyer control and a transfer-confirmed event only after a fresh read shows the exact buyer owns the same repository ID.
- It prepares a non-executable transfer intent only; no transfer POST is sent.
- Organization-owned repositories remain `REVIEW_REQUIRED` until a separate organization-authority adapter exists.

### BNB ERC-20 revenue evidence
- `bnb-revenue-adapter.ts` reads configured ERC-20 Transfer logs using JSON-RPC.
- It checks chain ID, token contract, recipient allowlist, excluded senders, transaction receipts, canonical block hashes, confirmation count, duplicate log handling, and exact raw token amount.
- `REVENUE_VERIFICATION` is a conditional evidence category. The server must require it only when the deal's accepted terms include an on-chain revenue claim.
- This adapter does not prove commercial purpose or total business revenue, and does not cover off-chain revenue, native BNB, DEX activity, exchange balances, or arbitrary contract events.

### Verification state

The isolated branch currently defines 109 Deno test cases across the decision engine, settlement gate, Safe decoder/validator, asset lifecycle, GitHub adapter, BNB revenue adapter, and NiceNIC domain adapter. The GitHub connector status interface did not return a check-run result for the latest push, so these newly added tests must still be treated as pending CI confirmation—not as passed.

No GitHub credentials, RPC provider, registrar account, production database, Safe, wallet, or live deployment has been configured or changed by these additions.


### NiceNIC domain ownership — current fail-closed boundary
- `nicenic-domain-adapter.ts` reads NiceNIC Domain API v2 domain details and paginated account inventory only.
- It can establish an authenticated account-level observation for an exact FQDN, including listing completeness, active status, and hold state.
- Account membership is not legal registrant identity. Caller-supplied booleans or record IDs are not trusted identity proofs.
- Seller-control, buyer-control, and transfer-confirmation event constructors are deliberately disabled until a server-side, independently verifiable registrant-identity proof service is integrated.
- The registry exposes `readDomainDetails` and `readAccountMembership`; `verifyBuyerControl`, transfer, registrant-change, and DNS mutation capabilities remain false.
- No contact-update, transfer-in, DNS, or other write endpoint is called. NiceNIC's currently documented API does not establish an account-to-account push or outbound ownership-transfer endpoint.
