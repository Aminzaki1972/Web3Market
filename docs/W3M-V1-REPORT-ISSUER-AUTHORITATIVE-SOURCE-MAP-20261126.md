# W3M Protocol V1 — Report Issuer Authoritative Source Map
Date: 2026-11-26
Branch: `w3m-v1-continuation-20261126`
Production project: `web3market` (`hzhqlexnhtukfljcvnyd`)
Scope: read-only schema/source mapping for a future server-side issuer. No production writes or deployment.

## 1. Current issuer boundary

The repository contains an authenticated `handleW3MReportIssueRequest` handler and the pure issuance pipeline (`protocol-orchestrator.ts`, `verified-report-issuance.ts`, `protocol-service.ts`, and registry batch/persistence adapters). The handler accepts exactly one caller-controlled field: `deal_id`.

The production Edge Function inventory contains no W3M report-issuer endpoint. Therefore, there is no live composition that currently connects the HTTP boundary to all authoritative source reads, provider verification, protected signing, atomic persistence, and read-back verification.

The endpoint must not accept browser-supplied evidence, audit IDs, commit SHAs, user identities, wallets, terms hashes, payment statuses, asset events, signer IDs, signatures, or settlement flags.

## 2. Read-only verified production source map

The following column mappings were read from `information_schema.columns` in production on 2026-11-26. They establish that the source fields exist; they do not prove that a future loader already reads them correctly.

| Evidence requirement | Candidate authoritative records | Required server-side validation |
|---|---|---|
| Deal and parties | `deals`, `projects`, `profiles` | Bind deal UUID, project UUID, buyer UUID, seller UUID, current status, project owner, and verified wallet identities. Never use browser values as authority. |
| Canonical terms | `w3m_deal_terms_versions`, `w3m_deal_agreement_acceptances` | Load the latest immutable terms version for the deal; verify project/buyer/seller/chain/Safe binding and both parties' accepted terms hash, typed-data digest, signature, and wallet. |
| Exact Code Audit | `w3m_deal_code_audit_snapshots`, `code_audits`, `code_audit_files`, `code_audit_findings` | Use the deal-pinned audit ID and exact commit SHA; require completed audit; rebuild the complete deterministic manifest from paginated file/finding rows; compare manifest version/hash/counts with the immutable deal snapshot. |
| Payment | `deals`, `blockchain_transactions` plus BNB Chain RPC | Treat database rows as bindings/cursors, not proof. Re-read the exact BNB transaction receipt, canonical block, chain ID 56, approved token, buyer-to-Safe Transfer, exact amount, confirmations, and Safe configuration. |
| Delivery and buyer acceptance | `deals.delivery_status`, `delivery_submitted_at`, `delivery_data`, `delivery_accepted_at`, `delivery_rejected_at` | Require the exact agreed delivery state and explicit buyer acceptance. A timestamp alone is insufficient if the V1 acceptance flow requires a signed/recorded action. |
| Dispute state | `deal_disputes`, `w3m_deal_dispute_decisions`, `deals.dispute_status` | A currently open or ambiguous dispute blocks PASS. Load the immutable decision and bind its deal, dispute, terms version/hash, outcome, and refund allocation where resolved. |
| GitHub repository control | `projects.github_url`, `w3m_github_app_installations`, `w3m_github_app_installation_repositories` plus GitHub API | Resolve immutable GitHub repository/account IDs from trusted installation data; authenticate server-side; verify seller control and, after transfer, separately verify buyer control. Textual repository URL alone is not ownership evidence. |
| Domain control | `projects.website_url`, `projects.domain_ownership`, `projects.domain_verification` plus NiceNIC API | Bind the exact agreed domain and registrar account; verify complete account-domain listing and active state. Registrar account membership is not necessarily registrant/legal ownership. Buyer control must be independently re-read after transfer. |
| Optional on-chain revenue | Signed `w3m_deal_terms_versions.canonical_terms` scope plus BNB RPC evidence | Only require revenue verification if the immutable signed terms explicitly require it. Pin chain, token, recipient set, block window, and amount definition in those terms; do not infer the scope from mutable project financial fields. |
| Report persistence and signer trust | `w3m_acquisition_reports`, `w3m_acquisition_evidence`, `w3m_acquisition_report_events`, `w3m_trusted_signer_key_status` | Persist one atomic immutable report/evidence/event batch, bind signer key ID to the trusted status view, then reload and verify the exact persisted report digest and latest version. |

### Relevant observed table details

- `deals` includes `safe_address`, `token_contract`, `expected_amount`, `payment_tx_hash`, `payment_status`, `delivery_status`, `delivery_data`, `delivery_accepted_at`, `dispute_status`, and `safe_deployment_tx_hash`.
- `w3m_deal_terms_versions` includes `terms_version`, `project_id`, `buyer_id`, `seller_id`, `chain_id`, `safe_address`, `terms_hash`, and `canonical_terms`.
- `w3m_deal_agreement_acceptances` includes `party_role`, `party_id`, `wallet_address`, `chain_id`, `safe_address`, `terms_hash`, `typed_data_digest`, `signature`, and `accepted_at`.
- `w3m_deal_code_audit_snapshots` includes `audit_id`, `commit_sha`, `manifest_version`, `manifest_hash`, `file_count`, and `finding_count`.
- `w3m_trusted_signer_key_status` exposes `key_id`, `algorithm`, `public_address`, validity interval, status, and revocation time.
- Both legacy `acquisition_reports/evidence/events` and newer `w3m_acquisition_reports/evidence/events` tables exist. The W3M issuer must use the latter registry consistently; never mix row contracts across the two registries.

## 3. Provider adapters: capability limits

### GitHub
The current `github-repository-adapter.ts` is read-only for ownership verification. It can fetch repository metadata and authenticated account identity, verify exact repository ID and personal-user owner ID, and require administrator permission. It deliberately does not perform the repository transfer. Organization-owned repositories return review-required because organization authority verification is not implemented in this adapter.

The current adapter therefore does not, by itself, complete the seller-to-buyer transfer lifecycle. The runtime must not fabricate a buyer-control event from seller control or a pending transfer intent.

### NiceNIC
The current `nicenic-domain-adapter.ts` is read-only. It can verify registrar account membership through paginated domain listing and inspect domain status/hold/registrant-contact presence. It does not change registrant data, transfer a domain, change DNS, or initiate paid operations. Account membership is not conclusive legal registrant ownership; the issuer must preserve this limitation and fail closed where the agreed evidence standard is not met.

### BNB
The revenue adapter is read-only and checks ERC-20 Transfer evidence. It does not prove off-chain revenue or commercial purpose. The runtime must use only a revenue scope explicitly captured in the signed deal terms and must not convert a seller-entered revenue number into PASS without independent chain evidence.

## 4. Important source gaps before runtime composition

1. **Asset inventory binding:** `projects.assets` is JSONB and contains project-side asset metadata. The runtime still needs a typed mapping from the immutable signed `canonical_terms` to the exact mandatory asset IDs and provider identities. Do not treat mutable project JSON as the final deal asset list.
2. **Revenue requirement:** no dedicated `require_revenue_verification` column was observed on `deals`. The requirement and its wallet/token/block scope must be derived from the immutable signed terms, or remain disabled.
3. **GitHub transfer completion:** current repository adapter verifies ownership but deliberately does not execute transfer. A separate authorized transfer workflow and independent buyer-side verification are required before the aggregator can receive a valid buyer-control event.
4. **Domain transfer completion:** current NiceNIC adapter is read-only and does not establish a completed buyer transfer. Do not treat seller account membership as buyer acceptance.
5. **Payment provenance:** a row in `blockchain_transactions` is not sufficient by itself; the canonical BNB receipt and exact Transfer facts must be independently verified.
6. **Key custody:** `w3m_trusted_signer_key_status` stores public trust metadata, not a protected signing key service. No private key may be placed in source, browser code, logs, or ordinary Edge Function configuration.
7. **Operational ownership:** no key-custody service or operational owner has been selected. Until that explicit security gate is closed, the signer adapter remains disabled and no live issuer is deployed.


### Asset inventory binding audit — 2026-11-26

A follow-up code-level audit confirms that the asset inventory gap is stronger than a missing loader query:

- `deal-terms-hash.ts` builds the immutable `canonicalTerms` from deal identity, price/currency, chain/Safe/token, the pinned agreement document, Code Audit binding, and release policy. It has no asset inventory or mandatory-asset manifest field.
- `20261115010000_w3m_protocol_v1_bind_legal_agreement_document.sql` builds `w3m_current_deal_terms_json` with the same categories and does not include an asset manifest.
- `report-source-snapshot-loader.ts` currently reads `projects.assets` as project-side JSON metadata, but does not load a deal-scoped asset inventory or immutable asset manifest.
- `unified-evidence-aggregator.ts` currently accepts one `expectedAssetId` and one seller/buyer control-event pair. It cannot establish that every mandatory asset in a multi-asset acquisition has reached buyer control.
- `asset-transfer-orchestrator.ts` already has a per-asset state machine and portfolio evaluator, but no authoritative signed-terms inventory is currently supplied to it by the report issuer.

**Security consequence:** neither mutable `projects.assets` nor a caller-provided list may be used to decide which assets are mandatory. Doing so could omit an asset from the buyer-transfer gate or add an asset that was never included in the signed deal. The acquisition report must remain unable to produce a trusted PASS for asset ownership until the exact mandatory asset set and provider identities are bound to the immutable deal terms and independently reloaded.

**Safe boundary:** this audit makes no change to the approved agreement document, terms hash, database schema, transfer behavior, registrar integration, or provider permissions. The next design step is to specify a versioned asset-manifest contract (asset ID, kind, provider, immutable provider reference, seller identity, buyer identity, mandatory flag) and its inclusion in the signed canonical terms, then separately review its compatibility with the existing EIP-712 acceptance and immutable-terms flow before implementing it. Domain transfer execution remains gated by the previously required implementation-plan approval.

### BNB payment verifier reuse check — 2026-11-26

The isolated branch already contains `bnb-deal-payment-receipt-verifier.ts` and dedicated Deno tests. The verifier checks chain ID 56, exact transaction hash and buyer/token sender/target, successful receipt, transaction/receipt block binding, minimum confirmations, canonical block hash, exactly one buyer-to-Safe transfer, exact token contract and amount, removed/malformed logs, and duplicate log indices. It is read-only and does not persist or authorize settlement.

This component should be reused by a future issuer runtime rather than reimplemented. The remaining gap is composition: the source snapshot loader currently returns payment transaction rows as lookup/binding data, but no report-issuer runtime yet constructs the expected receipt facts exclusively from the authoritative deal snapshot, calls this verifier, and converts its verified result into the exact mandatory PAYMENT evidence consumed by the orchestrator.

## 5. Safe implementation sequence

1. Implement and test a read-only server-side deal/terms/audit/payment/dispute snapshot loader with strict schema mapping and consistent deal/project/party bindings.
2. Implement provider evidence composition only for capabilities that the existing adapters can actually prove; represent unsupported transfer states as INCOMPLETE or REVIEW_REQUIRED.
3. Add a server-only issuer Edge Function entrypoint around the existing authenticated request handler, but keep report signing unavailable until a protected signer service and operational owner are explicitly established.
4. Test fake DB/provider/signer boundaries, stale evidence, cross-deal evidence, wrong commit, payment mismatch, dispute open, incomplete asset transfer, and registry read-back mismatch.
5. Perform a non-production BNB testnet lifecycle only after the isolated CI suite passes and key custody is resolved.
6. Keep production deployment, secrets, database writes, Safe operations, and funds outside this work until a separately approved release.

## 6. Non-actions

This document did not read or expose secrets, create signing keys, select a key-custody vendor, write production data, apply migrations, deploy Edge Functions, change GitHub App permissions, call registrar transfer APIs, sign transactions, or move funds.


## 6. Read-only source snapshot loader added on the isolated continuation branch

Added:
- `supabase/functions/w3m-acquisition-verification/report-source-snapshot-loader.ts`
- `supabase/functions/w3m-acquisition-verification/report-source-snapshot-loader.test.ts`

The loader accepts only a deal UUID and reads the authoritative deal, project, buyer/seller profiles, latest immutable terms version, both party acceptances, latest independent Code Audit snapshot, dispute rows/decisions, and deal-bound blockchain transaction rows.

It rejects missing/ambiguous source rows, cross-deal/project/party bindings, duplicate or missing buyer/seller acceptances, acceptance records for a different terms hash, and malformed audit snapshot identities.

Important boundary:
- This is a read-only source-row loader, not a complete evidence verifier.
- Database payment rows remain lookup/binding material; canonical BNB Chain receipts must still be independently checked.
- EIP-712 acceptances must still undergo cryptographic recovery against the current verified profile wallets and the immutable terms digest.
- GitHub/NiceNIC seller and buyer control events must still be fetched and independently verified by provider adapters.
- The loader does not derive a PASS decision, invoke the signer, persist a report, or authorize settlement.
- It is not yet wired into a deployed Edge Function. No production schema, function, key, Safe, or funds were changed.

The isolated workflow now type-checks this loader and includes its dedicated Deno test step. The final CI conclusion for the latest code commit must be read from GitHub Actions before marking this component validated.


### Loader hardening and verification update

The loader now parses the immutable `canonical_terms.codeAudit` with the existing strict `parseDealCodeAuditBinding` validator, then compares the persisted independent audit snapshot against the signed terms for audit ID, repository owner/name/URL, exact commit SHA, audit type, completion timestamp, and manifest hash.

Database reads now use explicit column projections for the deal, project, profiles, immutable terms, acceptances, audit snapshot, disputes, dispute decisions, and payment transaction rows. This avoids fetching unrelated profile fields such as email and bio.

Verification on the latest code commit `d6ea1c05a1f62e294556c6e06a33a9e888c16de4`:
- Type-check step: PASS.
- Dedicated read-only source snapshot loader test step: PASS, including the immutable signed-terms/audit-snapshot binding.
- The full isolated workflow has not yet completed; its disposable-PostgreSQL tail is still running. Do not mark the whole workflow PASS until GitHub Actions reports its final conclusion.

### Report issuer composition security review — 2026-11-27

A code-level review of the current isolated branch confirms the signed-manifest decision is fail-closed when it receives a complete, valid event stream, but the runtime trust boundary is not yet complete:

1. `loadW3MAcquisitionSourceSnapshot()` reloads the signed manifest from the latest immutable terms and validates its deal/project/party bindings. It intentionally does not load provider events or synthesize ownership proof.
2. `issuePersistAndVerifyW3MReport()` currently reads `input.acquisition.assetTransferEvents` and passes those events to the pure manifest evaluator. The evaluator checks event shape, provider/asset/deal bindings, sequence, authoritative flag, proof hash, and freshness; it does not authenticate the provider itself.
3. The HTTP handler accepts only `deal_id`, which is the correct browser boundary. However, the repository still has no deployed W3M report-issuer Edge Function that composes the authenticated handler with service-role source reads, provider adapters, BNB receipt verification, protected signing, atomic persistence, and exact read-back verification.
4. Consequently, the internal event array must be constructed only inside a server-side issuer after fresh provider reads. It must never be copied from request JSON, browser state, a client-callable RPC, or a mutable database row merely because that row says `authoritative=true`. Persisted event records are audit references, not a substitute for re-reading GitHub/NiceNIC.
5. The current provider capabilities remain deliberately limited: GitHub verifies personal-user repository control but does not transfer repositories; NiceNIC reads account/domain status and requires separately matched registrant identity, but does not execute domain transfer; BNB payment verifier checks a canonical exact receipt but is not yet composed into the issuer. Organization-owned GitHub repositories remain REVIEW_REQUIRED.
6. NiceNIC has distinct seller-control, transfer-confirmed, and buyer-control event builders. The issuer must call all required phases from fresh seller/buyer account snapshots and must not infer buyer control from transfer confirmation alone.

**Release gate:** do not expose or deploy a report-issuance endpoint, do not issue a settlement-candidate PASS, and do not connect this result to Safe preparation until the server-only composition exists and has integration tests proving: request body accepts only `deal_id`; all evidence is freshly fetched by trusted adapters; every mandatory signed asset receives seller-control, transfer, and buyer-control proof; payment is independently re-verified on canonical BNB Chain; disputes and signed terms are reloaded; signer custody is protected; the exact persisted report is reloaded and verified; and every failure returns a non-PASS/blocking result.

This review is documentation-only. It does not change provider permissions, deploy functions, apply migrations, write production data, operate registrars, sign, or move funds.

### Server evidence composer boundary — 2026-11-27

Added `server-evidence-composer.ts` with a narrow server-only contract and regression tests:

- The composer receives the source snapshot loaded by the service-role reader and a server-injected provider adapter dispatcher. It has no HTTP request or browser payload input.
- Every mandatory signed asset must return exactly four fresh, strictly ordered events: seller control, transfer requested, transfer confirmed, and buyer control.
- Every event is checked against the signed asset/deal/project/provider binding, exact seller/buyer identities, authoritative flag, unique identifiers, SHA-256 proof, monotonic observation times, and a still-valid expiry.
- Missing adapter, missing event, stale event, cross-deal event, forged party identity, or incomplete sequence throws and cannot produce a PASS portfolio.
- Tests cover a valid sequence and fail-closed cases for missing dependencies, incomplete sequence, stale evidence, wrong deal, wrong party, non-authoritative event, and out-of-order events.

The isolated workflow now type-checks and runs these tests. The latest commit is `e77e0461ca37d0a53aa39ee59e82661f07156ce6`.

**Important remaining integration gate:** this is a composition boundary, not a deployed issuer. It is not yet wired to concrete GitHub/NiceNIC transfer adapters, the BNB receipt verifier, server-loaded base evidence, dispute revalidation, protected signing, and report persistence. Until a dedicated server Edge Function composes those sources and tests the full request-to-persisted-report path, this helper alone must not be treated as production-ready or as permission to settle.
