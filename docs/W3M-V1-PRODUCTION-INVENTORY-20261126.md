# W3M Protocol V1 — Read-only Production Inventory
Date: 2026-11-26
Production Supabase project: `web3market` (`hzhqlexnhtukfljcvnyd`)
Repository baseline: `main` at `2c45ea7fb7c045c73708ee82e2ec7358e2a6e15b`
Scope: read-only inventory only; no production mutation performed.

## Executive correction
W3M Protocol V1 is not merely an un-deployed source candidate. The production Supabase project currently reports the V1 Edge Functions below as ACTIVE, and the production migration history contains the V1 acquisition, agreement, Safe lifecycle, dispute, refund, and payment migrations. The current repository Deal Room loads the W3M release-signing module, which calls the V1 endpoints for PREPARE, SIGN, connected-wallet execution package, submission-hash recording, and FINALIZE.

This confirms substantial production deployment and frontend wiring. It does **not** certify that a real deal has completed the full lifecycle, that every endpoint is free of defects, or that every deployment dependency matches the current main branch.

## Production Edge Function inventory
All entries below were returned by the read-only Supabase Edge Function inventory on 2026-11-26.

| Function | Status | Active version |
|---|---:|---:|
| `w3m-protocol-v1-deal-agreement` | ACTIVE | 5 |
| `w3m-protocol-v1-prepare-deal-release` | ACTIVE | 6 |
| `w3m-protocol-v1-safe-sign` | ACTIVE | 6 |
| `w3m-protocol-v1-safe-wallet-package` | ACTIVE | 6 |
| `w3m-protocol-v1-safe-wallet-submit` | ACTIVE | 5 |
| `w3m-protocol-v1-finalize-safe-release` | ACTIVE | 6 |
| `w3m-protocol-v1-dispute-decision` | ACTIVE | 5 |
| `w3m-protocol-v1-buyer-refund-request` | ACTIVE | 6 |
| `w3m-protocol-v1-buyer-refund-sign` | ACTIVE | 6 |
| `w3m-protocol-v1-buyer-refund-finalize` | ACTIVE | 6 |

The legacy Safe creation function `create-safe` also remains ACTIVE (version 60). The legacy release functions remain ACTIVE alongside the V1 endpoints: `prepare-deal-release` v47, `prepare-safe-release-tx` v41, `record-safe-release-signature` v28, `execute-safe-release` v32, and `finalize-safe-release` v29. Their continued existence is not, by itself, evidence that the new V1 release UI calls them for settlement.

## Frontend wiring verified in repository source
- `deal-room.html` loads `js/release-signing-fix.js` as a JavaScript module.
- `release-signing-fix.js` imports `js/w3m-safe-wallet-execution-client.js`.
- The release UI calls W3M PREPARE before package creation.
- The connected verified owner wallet is asked to submit the Safe transaction; the server does not hold a Safe owner key or broadcast on the user's behalf.
- The returned transaction hash is stored as unverified through `w3m-protocol-v1-safe-wallet-submit`.
- The UI then calls `w3m-protocol-v1-finalize-safe-release`, sending only the attempt ID; the server independently verifies the receipt and transfer facts before atomic finalization.
- The Deal Room source also calls `w3m-protocol-v1-deal-agreement` for EIP-712 buyer/seller agreement acceptance.

The frontend still calls legacy `create-safe` for Safe deployment. This is a separate setup stage; W3M V1 settlement authorization and release use the V1 endpoints above.

## Production migration history
The production migration inventory includes, among others:
- `20261105210000_w3m_protocol_v1_evidence_registry`
- `20261105220000_w3m_protocol_v1_trusted_signer_registry`
- `20261106000100_w3m_protocol_v1_acquisition_verification`
- `20261106230000_w3m_protocol_v1_safe_execution_attempts`
- `20261106240000_w3m_protocol_v1_safe_execution_finalizer`
- `20261107040000_w3m_protocol_v1_deal_agreement_acceptances`
- `20261107110000_w3m_protocol_v1_append_only_registry`
- `20261107120000_w3m_protocol_v1_immutable_agreements`
- `20261107130000_w3m_protocol_v1_report_version_serialization`
- `20261107130100_w3m_v1_acceptance_ledger`
- `20261107140000_w3m_protocol_v1_finalization_acquisition_revalidation`
- `20261107150000_w3m_protocol_v1_report_signer_lock`
- `20261107160000_w3m_protocol_v1_atomic_project_ownership_transfer`
- `20261107170000_w3m_protocol_v1_dispute_open_rpc_contract`
- `20261115010000_w3m_protocol_v1_bind_legal_agreement_document`
- `20261115214326_w3m_protocol_v1_immutable_dispute_decisions`
- `20261116010000_w3m_protocol_v1_safe_snapshot_dispute_decision`
- `20261116020000_w3m_protocol_v1_buyer_refund_signature_registry`
- `20261116030000_w3m_protocol_v1_atomic_buyer_refund_request`
- `20261116040000_w3m_protocol_v1_atomic_buyer_refund_finalization`
- `20261116050000_w3m_protocol_v1_atomic_deal_payment_finalization`
- `20261116060000_w3m_protocol_v1_buyer_refund_request_snapshot`

The latest listed production migration is `20261120065352_w3m_github_app_installations`. Migration history proves the database migrations were applied; it does not prove an end-to-end deal has succeeded.

## Deployed payment endpoints
The production payment endpoints are newer than the versions captured in the earlier November 17 audit:
- `verify-deal-payment`: ACTIVE v67.
- `deal-payment-monitor`: ACTIVE v49.

The read-only deployed source for both entrypoints matches the current `main` repository entrypoint byte-for-byte. Both now compose the shared BNB receipt verifier and atomic payment-finalization RPC adapter. The shared verifier explicitly checks chain ID 56, receipt transaction hash, canonical receipt block hash, and exactly one matching buyer-to-Safe Transfer event. The monitor checks candidate RPC providers for chain ID 56 before scanning.

One monitor limitation remains visible in its source: if the Safe deployment receipt is unavailable, the initial scan cursor falls back to `latest - 10000`. This can miss older funding transfers and should be replaced by a trusted deployment block or an explicit fail-closed state. The monitor should not be treated as exhaustive historical reconciliation until this is addressed.

An isolated candidate fix was added on `w3m-v1-continuation-20261126`: the monitor now requires a successful deployment receipt, exact transaction-hash binding, and a canonical block-hash match before choosing its scan start. If any fact is unavailable, the monitor fails closed instead of guessing `latest - 10000`. A dedicated Deno test suite covers missing/failed/mismatched/non-canonical receipts and out-of-range heights. This candidate is not deployed to production; the active production monitor remains v49 until a separate approved rollout.

## Important deployment/source observation
The active V1 Edge Function entrypoint contents were retrieved read-only. Their deployed imports reference immutable raw GitHub commit URLs rather than local relative paths; this is a deployment packaging pattern. The deployed entrypoint logic and the current repository entrypoint are not byte-for-byte identical because those import paths are rewritten/pinned. This inventory did not fully resolve every pinned dependency commit against the current main tree. A complete dependency-manifest reconciliation is still required before claiming exact deployment/source parity.

## Remaining hard blockers
1. **Report issuer runtime:** the production function inventory contains no W3M acquisition-report issuer endpoint. The repository has pure issuance services and an authenticated request handler, but a live composition still needs authoritative deal/provider evidence loading and an approved protected signing service. No private key may be embedded in source, browser code, or ordinary Edge Function configuration.
2. **Safe runtime identity:** the internal review still leaves independent Safe singleton runtime bytecode-hash pinning open.
3. **End-to-end proof:** no verified non-production BNB testnet lifecycle was performed during this read-only review. Active functions and applied migrations do not establish that report issuance, agreement, prepare, signature, execution, finalization, dispute, and refund have all worked together.
4. **Deployment dependency parity:** compare every raw GitHub commit pinned by deployed Edge Function imports with the intended source commit and lock the complete dependency set.
5. **Legacy overlap:** old Safe endpoints remain active. Confirm through route/call inventory and access policy that no user-facing path can bypass the V1 settlement flow. Do not delete or disable legacy functions without a separately approved compatibility and rollback plan.

## Verification boundary
This report is based on read-only Supabase project, Edge Function, migration-history, and GitHub source inspection. No production SQL write, migration, Edge Function deployment, secret change, Cloudflare deployment, Safe signature, transaction broadcast, or funds movement was performed.
