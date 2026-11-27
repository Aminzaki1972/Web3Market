# W3M Protocol V1 — Continuation Baseline
Date: 2026-11-26
Base: `main` at `2c45ea7fb7c045c73708ee82e2ec7358e2a6e15b`
Working branch: `w3m-v1-continuation-20261126`

## Purpose
This document records a read-only source review and defines the next isolated engineering steps. It does not authorize production deployment, database migration, Edge Function deployment, wallet signing, Safe execution, or funds movement.

## Repository state and isolation
- The continuation branch was created directly from the current `main` commit above.
- The historical `w3m-protocol-v1-isolated-20261105` branch is heavily divergent from current main (GitHub compare reports 1,256 commits ahead and 98 behind). Do not merge it wholesale or use it as the base for new work.
- `w3m-v1-completion-20261116` is also divergent (compare reports 1,955 ahead and 98 behind, with 300 changed files). Do not merge it wholesale. Its PRs and CI evidence remain useful as review references only.
- No production resources were changed during this review.

## Current-main source inventory
The following Edge Function entrypoints exist in `main`:
- `w3m-protocol-v1-deal-agreement`
- `w3m-protocol-v1-safe-wallet-package`
- `w3m-protocol-v1-safe-wallet-submit`
- `w3m-protocol-v1-prepare-deal-release`
- `w3m-protocol-v1-finalize-safe-release`
- `w3m-protocol-v1-buyer-refund-request`
- `w3m-protocol-v1-buyer-refund-sign`
- `w3m-protocol-v1-buyer-refund-finalize`

The entrypoint source comments identify these as isolated/not deployed candidates. Their presence in Git does not establish that they are deployed or connected to production.

The following legacy production payment source files are also present in `main`:
- `verify-deal-payment/index.ts`
- `deal-payment-monitor/index.ts`

The audit records identify the active production versions at review time as version 62 and version 44 respectively. The candidate source copies in Git must not be treated as deployed fixes.

## Release-blocking findings
### 1. Finalization-time acquisition gate remains open
`docs/w3m-protocol-v1-finalization-acquisition-gate.md` explicitly marks this gate OPEN / BLOCKING FOR RELEASE. The atomic Safe finalizer must revalidate and lock, in the same database transaction, the exact report/version, report status and expiry, latest-report status, deal/project/party binding, trusted signer and revocation event, evidence set/manifest, immutable terms version/hash, and dispute state. A TypeScript preflight alone is insufficient because of TOCTOU races.

### 2. Report issuer and signer custody
The six-function patch plan states that the report issuer still needs an authoritative server-side runtime composition and protected signer custody. No private signing key may be placed in browser code or ordinary source. A secure key-management decision and independent verification of the trusted signer identity are prerequisites.

### 3. Production payment path
The deployed payment verifier/monitor audit records material issues: canonical receipt block/hash binding, strict unique Transfer-log parsing, explicit chain-ID assertion, canonical-block-pinned Safe facts, transaction-hash reuse binding, fee validation before writes, and atomic persistence. Candidate replacements require full regression tests, independent review, and separately approved rollout.

### 4. Safe implementation identity
The internal security review leaves Safe singleton runtime-code-hash pinning open. Address/version checks and non-empty bytecode checks are not equivalent to an independently pinned runtime implementation hash.

### 5. End-to-end integration
Mocked CI does not establish live Supabase schema compatibility, real JWT/role behavior, BNB reorg handling, RPC/provider behavior, or a complete Safe lifecycle. A non-production staging rehearsal with test wallets/assets and rollback procedures is still required.

## Existing validation evidence — scope-limited
The development PR history records successful isolated CI runs, including a 109-step run for refund HTTP entrypoint composition and disposable PostgreSQL checks. These results apply only to the exact commits and branches named in those records. They do not validate current `main`, do not prove production deployment, and do not close the release gates above.

No current-main workflow run was returned for the current main commit during this review. Therefore no CI pass is claimed for the continuation branch at creation.

## Next engineering sequence
1. Reconstruct an exact production-to-source inventory for the six legacy Safe functions and payment endpoints, using read-only production metadata/source hashes only.
2. Map each candidate V1 entrypoint to its legacy counterpart and list request/response contracts, auth requirements, database RPCs, and migration dependencies.
3. Implement the report-issuer runtime only after the signer custody boundary and authoritative evidence-source contracts are fully specified.
4. Close finalization-time acquisition revalidation at the SQL transaction boundary, including signer-revocation serialization and race tests.
5. Add Safe singleton runtime-code-hash verification with a documented canonical expected hash and upgrade policy.
6. Complete payment candidate behavioral tests and independent security review.
7. Run the isolated workflow and disposable PostgreSQL replay on the exact continuation head.
8. Only after all isolated gates pass, prepare a separate staging rehearsal plan. Production rollout remains a separately approved action.

## Non-negotiable safety boundaries
- No production Supabase migrations or Edge Function deployments.
- No Cloudflare production deployment.
- No main-branch merge.
- No Safe owner/threshold changes, wallet signing, transaction broadcast, or funds movement.
- No changes to the approved V1 scope without explicit user approval.
