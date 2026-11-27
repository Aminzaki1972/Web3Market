# W3M Protocol V1 — Corrected Continuation Review
Date: 2026-11-26
Reviewed source: `main` at `2c45ea7fb7c045c73708ee82e2ec7358e2a6e15b`
Review branch: `w3m-v1-continuation-20261126`

## Correction to the initial continuation baseline
The initial continuation baseline described finalization-time acquisition revalidation as still missing. That conclusion was based on an older section of the gate document and is superseded by the current source review.

The current `main` source already contains the main implementation of this gate:
- `supabase/functions/w3m-acquisition-verification/safe-finalization-acquisition-adapter.ts` loads the pinned report bundle, checks report/deal/project/party/version/hash/terms bindings, reloads the Code Audit manifest, and calls `verifyPersistedW3MReport` to verify the persisted report, evidence manifest, and trusted signer.
- `bnb-safe-receipt-verifier.ts` invokes that adapter before the raw BNB receipt verifier and atomic finalizer.
- `safe-finalization-guard.ts` refuses to call the SQL RPC unless both the receipt and acquisition attestation pass.
- `20261107140000_w3m_protocol_v1_finalization_acquisition_revalidation.sql` adds immutable attempt pins, a service-role-only bundle reader, evidence append serialization, dispute/deal serialization, and a finalizer that locks/revalidates the pinned report, evidence, signer, agreement terms, and acceptances.
- `20261107150000_w3m_protocol_v1_report_signer_lock.sql` supplies the signer revocation serialization prerequisite.
- `20261107160000_w3m_protocol_v1_atomic_project_ownership_transfer.sql` is the later finalizer definition in the workflow migration order. It retains the acquisition checks and atomically transfers project ownership with settlement.
- `.github/workflows/w3m-protocol-v1-isolated.yml` includes these migrations, the SQL contract test `w3m-protocol-v1-finalization-acquisition-revalidation.test.sql`, and concurrency tests for signer revocation, disputes, project ownership, report append, and evidence append.

## What this establishes — and what it does not
The implementation exists in source and is included in the isolated workflow definition. This is stronger than a design-only proposal.

However:
- No successful Actions run was returned for the exact reviewed `main` commit during this review. The workflow's inclusion of tests is not proof that they passed on this commit.
- The SQL contract test includes source-definition assertions; it is not, by itself, proof of every behavioral edge case. The concurrency scripts are present in the workflow but require a successful run on the exact head.
- The acquisition bundle reader and finalization adapters are not proof that a production Edge Function is deployed or that production migrations were applied.
- No BNB testnet end-to-end lifecycle was verified here.
- No production Supabase or Safe state was changed.

Therefore, the correct status is: **implemented in repository source; isolated CI status on the reviewed head unverified; staging/production readiness not established.** Do not continue treating the acquisition finalization gate as an unimplemented coding task unless a fresh source/CI review finds a regression.

## Confirmed remaining integration blocker: report issuer runtime
The report issuer runtime composition gate remains open. Current source has:
- a strict authenticated request handler accepting only `deal_id`;
- a pure report protocol service;
- a server-side `issuePersistAndVerifyW3MReport` composition;
- provider adapters and report/evidence registry helpers.

But the reviewed runtime composition contract still requires a real Edge Function composition that loads authoritative deal/project/terms/payment/delivery/dispute and provider evidence, selects the exact Code Audit and commit, obtains a signature from an approved protected key-custody service, persists the immutable report batch, and verifies the exact persisted result. No production signing key may be embedded in source, browser code, or ordinary Edge Function configuration. The signing service must remain disabled until key custody and operational ownership are explicitly decided.

## Additional release blockers
1. The six isolated V1 Safe entrypoints must be reconciled with the six currently deployed legacy Safe functions. Source presence does not prove production routing.
2. Payment endpoints `verify-deal-payment` and `deal-payment-monitor` require the separately reviewed canonical receipt, strict Transfer-log, chain/token, block-pinned Safe, fee-before-write, and atomic-persistence corrections before they can be relied on as V1 funding evidence.
3. Safe singleton runtime bytecode identity still needs an independently pinned hash and a documented upgrade policy.
4. A full non-production BNB testnet rehearsal is still required, including report issue, agreement acceptance, Safe prepare/sign/execute, receipt verification, finalization, dispute, and buyer refund.
5. Production schema compatibility, provider credentials, RPC failover/reorg behavior, and rollback operations remain unverified.

## Next safe work order
1. Do not rewrite the acquisition finalization gate. First obtain a successful isolated CI run on the exact code head that includes migration order, SQL tests, and all finalizer concurrency tests.
2. Complete the report-issuer runtime design by mapping every mandatory evidence type to an authoritative source and documenting the protected signer interface. Do not activate signing until an approved key-custody decision exists.
3. Complete the source-to-production endpoint inventory and compatibility map for all six legacy Safe functions and both payment functions.
4. Address Safe runtime-code-hash pinning.
5. Only after isolated CI and a second-person review, prepare a separate BNB testnet rehearsal plan.

## Safety boundary
This branch is documentation-only. No runtime source, migrations, production database, Supabase Edge Functions, Cloudflare deployment, Safe wallet, signatures, or funds were changed.
