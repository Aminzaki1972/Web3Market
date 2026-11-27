# W3M Protocol V1 — CI and Production Dependency Reconciliation
Date: 2026-11-26
Branch: `w3m-v1-continuation-20261126`
Latest branch head before this document: `d2912c2cf1204064973328f23e84558612a38437`
Main baseline: `2c45ea7fb7c045c73708ee82e2ec7358e2a6e15b`
Scope: read-only production inspection and isolated GitHub source documentation. No production mutation.

## 1. Isolated CI result — PASS

GitHub Actions workflow: `W3M Protocol V1 isolated checks`
Run: https://github.com/Aminzaki1972/Web3Market/actions/runs/45794244976
Run ID: `45794244976`
Tested commit: `f42b36af2e4446b01ac0ba69a6c545c015d519bd`
Event: push to `w3m-v1-continuation-20261126`
Started: `2026-11-26T09:41:03Z`
Completed: `2026-11-26T09:45:00Z`
Job: `decision-engine-and-schema`
Conclusion: `success`

All 107 job steps completed successfully, including:
- BNB Chain 56 Safe v1.4.1 singleton runtime bytecode hash verification.
- Deno type-checking of isolated decision, settlement, payment, and refund modules.
- Decision engine, settlement, Safe payload, Safe MultiSend, payment receipt, refund receipt, and refund lifecycle tests.
- New Safe deployment receipt resolver tests.
- Authenticated request-boundary and EIP-712 agreement tests.
- Finalization-time acquisition revalidation tests.
- Disposable PostgreSQL migration application, SQL regression tests, concurrency tests, and timestamp-sorted migration replay.

The branch head subsequently advanced to `d2912c2` through a documentation-only change to `docs/W3M-V1-PRODUCTION-INVENTORY-20261126.md`; no source code changed after the tested commit. Therefore the current code payload is the same code tested at `f42b36a`, while the current branch head includes later documentation.

## 2. Safe singleton identity — runtime check found and CI passed

The earlier inventory treated independent Safe singleton runtime verification as open. That statement is now superseded by source inspection.

- `bnb-safe-configuration-facts-reader.ts` pins the BNB Safe v1.4.1 singleton address and official runtime code hash.
- It checks both the Safe proxy's singleton storage slot and `masterCopy()` getter against the expected singleton.
- It fetches the singleton runtime bytecode at the same canonical BNB block used for the Safe configuration read, hashes the code with Keccak-256, and fails closed on mismatch.
- The expected version must be exactly `1.4.1`.
- The isolated workflow independently runs `verify-bnb-safe-v141-runtime-code-hash.ts` against BNB Chain 56, and that step passed in the CI run above.

Status: the v1.4.1 singleton address/runtime-code identity check is implemented in the runtime Safe configuration reader and passed CI/live BNB RPC verification. A future Safe version or deployment change must update the pinned identity through a reviewed source change and pass the same checks; no upgrade is silently accepted.

## 3. Direct raw-GitHub dependency pins in the ten active V1 Edge Functions

Read-only retrieval of the ten active V1 Edge Function entrypoints found four pinned repository commits:

| Pinned commit | Active functions referencing it | Direct imported paths observed | Commits behind current main | Direct imported paths changed since pin |
|---|---|---:|---:|---|
| `e5b50d2c55ee0707cb78c9686774144967ec5fcc` | deal-agreement, safe-wallet-submit | 7 | 84 | 0 |
| `22491437d7609f0d2ef6a4e38a490a08b5f82579` | prepare, safe-sign, safe-wallet-package, finalize, buyer-refund-request, buyer-refund-finalize | 36 | 77 | 1 |
| `67d8cdfb1d77068d8355bd39103c8eab11a026ca` | dispute-decision | 2 | 83 | 0 |
| `76cdbb0480b19739522c0f75092090fdb51acfde` | buyer-refund-sign | 6 | 76 | 1 |

The only direct imported source path changed between its deployed pin and current `main` is:
`supabase/functions/w3m-acquisition-verification/bnb-revenue-adapter.ts`

The deployed pins at `22491437...` and `76cdbb...` contain the earlier allowlisted RPC client without a request timeout. Current `main` adds a validated configurable timeout (default 10 seconds, maximum 60 seconds), uses `AbortSignal.timeout`, and distinguishes timeout/network failures. The old pinned version can leave an RPC request pending longer than the current implementation's intended bound.

This is a real dependency drift, but it is not evidence that the deployed endpoint is currently bypassing its authorization or transaction-verification checks. It is a resilience/availability hardening gap. The production functions were not redeployed.

### Dependency-parity limitation

This pass enumerated and compared direct raw-GitHub import paths in the ten retrieved V1 entrypoints. It did not yet prove the full transitive import closure for every relative import made by those pinned modules. Do not claim complete source-to-production dependency parity until the transitive closure and package/runtime versions are also recorded.

Recommended next safe action: prepare a deployment dependency manifest that records every entrypoint, active version, raw pin, direct import path, transitive relative dependency, and source blob SHA. Any production pin update remains a separate reviewed release and is not performed by this branch task.

## 4. Report issuer runtime — still the principal blocker

The repository contains:
- `report-issue-request-handler.ts`: authenticated boundary; request accepts only a UUID `deal_id`.
- `protocol-orchestrator.ts` and `unified-evidence-aggregator.ts`: pure evidence aggregation and decision composition.
- `verified-report-issuance.ts`: issue, persist, reload, and verify the exact stored report.
- `report-registry-batch.ts`: canonical signed report/evidence/event batch builder.
- Provider adapters for GitHub and NiceNIC, plus BNB evidence adapters.

The production Edge Function inventory still contains no W3M acquisition-report issuer endpoint. A handler and pure issuance service do not constitute a live issuer.

### Production schema facts read-only verified on 2026-11-26

The production schema exposes these candidate authoritative records:
- `deals`: deal/project/buyer/seller IDs, chain, Safe, token, expected amount, payment hash/status, delivery fields, dispute status, and Safe deployment receipt fields.
- `projects`: owner, GitHub/domain URLs, asset metadata, and project ownership declarations.
- `profiles`: user IDs and verified wallet addresses.
- `code_audits`: audit identity, repository, commit SHA, status, audit type, scores, and completion timestamps.
- `w3m_deal_code_audit_snapshots`: deal/project-bound audit ID, repository, exact commit SHA, manifest version/hash, file count, and finding count.
- `blockchain_transactions`: transaction hash, chain, amount, sender/recipient, status, block number, and deal binding.
- `w3m_deal_agreement_acceptances`: terms version/hash, party role/ID, wallet, chain, Safe, EIP-712 digest, signature, and acceptance time.
- `deal_disputes` and `w3m_deal_dispute_decisions`: dispute state and immutable decision outcome/refund terms.
- `w3m_acquisition_reports`, `w3m_acquisition_evidence`, and `w3m_acquisition_report_events`: the newer report registry and append-only evidence/event records.
- Legacy `acquisition_reports`, `acquisition_evidence`, and `acquisition_report_events` also exist; runtime code must explicitly use the intended W3M registry and must not mix the two schemas.

The pure aggregator requires authoritative base evidence plus seller-control and buyer-control provider events bound to the exact deal, project, asset, and identities. The current source allows GitHub and NiceNIC as provider identifiers; optional BNB revenue evidence is mandatory only when the deal configuration requires it. These provider facts must be loaded server-side, not supplied by the browser.

### Signing boundary — deliberately remains disabled

A live issuer still needs an approved protected key-custody service and an operational owner. The report signer must be verified against the trusted signer registry and must never be implemented by placing a private key in browser code, repository source, logs, or ordinary Edge Function configuration.

No key-custody vendor or operational owner was selected in this continuation. Accordingly, no signing service was activated and no issuer endpoint was deployed. This is a deliberate security gate, not a missing code test.

## 5. Current status and safe next sequence

1. Isolated CI: PASS on code commit `f42b36a`; current branch head `d2912c2` differs only by documentation.
2. Payment monitor receipt fallback: isolated fail-closed replacement is tested and passed CI; production remains `deal-payment-monitor` v49.
3. Safe singleton identity: v1.4.1 runtime address/code hash checks are implemented and passed CI/live BNB RPC.
4. Direct dependency pins: one stale direct imported file identified; transitive closure remains to be audited.
5. Report issuer: production runtime absent; authoritative schema mapping is now partially grounded; protected signer/key custody remains blocked by the explicit security decision.
6. End-to-end lifecycle: no full BNB testnet rehearsal has been demonstrated for report issue, agreement, PREPARE, owner signing, execution, receipt verification, finalization, dispute, and buyer refund.

No production database, migration, Edge Function, Cloudflare deployment, Safe wallet, signing key, transaction, or funds were changed.
