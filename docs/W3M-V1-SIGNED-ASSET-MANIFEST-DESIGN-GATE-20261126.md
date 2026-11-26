# W3M Protocol V1 — Signed Asset Manifest Design Gate

Date: 2026-11-26  
Branch: `w3m-v1-continuation-20261126`  
Status: design proposal only — **not implemented**  
Production impact: none

## 1. Why this gate exists

The current immutable `canonicalTerms` binds the deal, parties, amount, chain, Safe, token, legal agreement document, Code Audit, and release policy. It does not bind the assets the seller must deliver.

The current report aggregator accepts one asset ID and one seller/buyer control-event pair, while the provider-neutral asset state machine can evaluate a portfolio. The missing link is an authoritative asset inventory that is included in the signed deal terms and reloaded by the report issuer.

Using mutable `projects.assets`, browser input, or a post-signature database list as the mandatory asset inventory would permit assets to be silently added or omitted after agreement.

## 2. Proposed canonical manifest

Add one versioned object to the canonical terms:

```json
{
  "assetManifest": {
    "schemaVersion": "w3m-asset-manifest-v1",
    "assets": [
      {
        "assetId": "stable-deal-scoped-id",
        "kind": "GITHUB_REPOSITORY",
        "provider": "github",
        "providerAssetRef": "immutable-provider-resource-id",
        "sellerIdentity": "provider-account-id",
        "buyerIdentity": "provider-account-id",
        "mandatory": true
      }
    ]
  }
}
```

The example is illustrative, not a production value. The manifest must be canonicalized before hashing:
- Normalize and validate every identifier using provider-specific rules.
- Reject duplicate `assetId` values and duplicate provider resource references unless an explicit V1 rule permits them.
- Sort assets deterministically by `assetId`.
- Require non-empty manifest and at least one mandatory asset.
- Bind each asset to the same deal/project and exact seller/buyer identities.
- Keep provider credentials, secrets, transfer tokens, and mutable status out of the manifest.
- Keep evidence timestamps, provider event IDs, proof hashes, and transfer state out of signed terms; those are fresh evidence, not agreement configuration.

The exact accepted `kind` and `provider` combinations must be an allowlist. Unknown or unsupported combinations must block issuance rather than fall back to a generic provider.

## 3. Source of truth and database mapping

Before implementation, inspect the live schema and existing Deal Room write paths for `deal_assets` and any other deal-scoped asset records. The mapping must establish:
- which record is the source of the proposed manifest before terms are signed;
- whether each record has a stable provider resource ID and provider account identities;
- how a deal asset is linked to the project and the immutable terms version;
- whether the seller and buyer have both reviewed the exact asset list;
- how changes create a new terms version and require both parties to sign again.

Do not assume `projects.assets` is authoritative. Do not infer that the existing `deal_assets` table has the required columns or lifecycle without verifying its schema and callers.

## 4. Hashing and EIP-712 compatibility

The manifest must be included in `computeDealTermsHash` and in the database's canonical terms builder, so any asset addition, removal, identity change, or mandatory-flag change changes the immutable terms hash.

The current acceptance message signs the deal terms hash. If the manifest changes the terms hash, both parties must accept the new terms version. Do not reuse acceptances from a previous hash.

Before implementation, verify all of the following against the actual code and tests:
1. Client and server canonicalization produce byte-identical JSON and the same SHA-256.
2. The EIP-712 typed-data digest changes when any manifest field changes.
3. Both buyer and seller must sign the same new terms version and hash.
4. Old acceptances remain immutable and cannot be relabeled as acceptance of the new manifest.
5. The report issuer reloads the latest terms and rejects stale acceptance records.
6. Deal Room, Safe PREPARE, SIGN, and finalization readers continue to bind to the same terms version/hash.
7. Existing production terms without an asset manifest are handled explicitly as legacy/incomplete; they must not be silently interpreted as an empty, fully delivered portfolio.

No EIP-712 type change or production migration is authorized by this design document.

## 5. Report issuer integration contract

After the manifest is signed and reloaded from the latest immutable terms:
- Create one `AssetTransferDefinition` per manifest entry.
- Verify each mandatory asset's seller control, transfer lifecycle, and buyer control using authenticated provider reads.
- Replay normalized provider events through `applyAssetTransferEvent` in order.
- Evaluate the complete required portfolio using `evaluateAssetPortfolio`.
- Produce PASS only if every mandatory manifest entry reaches `BUYER_CONTROL_VERIFIED`.
- Treat pending transfers as INCOMPLETE, provider ambiguity as REVIEW_REQUIRED, and authoritative transfer failure as BLOCKED.
- Persist per-asset evidence with the exact asset ID and signed terms hash.
- Re-read provider state before report issuance; stale or mismatched evidence cannot be reused.
- Do not let a provider's `TRANSFER_CONFIRMED` event substitute for a separate buyer-owner observation.

Optional assets may be recorded for transparency but cannot replace a missing mandatory asset. The report must expose the mandatory and verified counts and list unresolved asset IDs without leaking provider secrets.

## 6. Provider capability limits

- **GitHub:** current adapter performs authenticated read-only ownership checks; it does not execute repository transfers. Organization-owned repositories need a separately verified organization permission model.
- **NiceNIC:** current adapter is read-only. Registrar account membership and DNS control do not by themselves establish registrant ownership. No domain transfer, registrant update, or paid registrar action is authorized here.
- **Other providers:** unsupported until an adapter proves seller and buyer control for the exact immutable provider resource.

Domain transfer execution remains subject to the separate user-approved implementation-plan gate. This document does not select a registrar, enable credentials, or initiate transfers.

## 7. Implementation sequence after explicit approval

1. Read-only schema audit of `deal_assets`, `projects.assets`, and Deal Room asset-write paths; document exact columns and ownership.
2. Finalize the manifest contract and provider identity semantics.
3. Update server canonical terms and client canonicalization together.
4. Add deterministic hash and EIP-712 regression tests, including old-terms replay rejection.
5. Add immutable terms/acceptance integration tests for both parties.
6. Extend the source snapshot loader to load and compare the signed manifest to the correct deal-scoped records.
7. Integrate per-asset provider evidence and portfolio replay into the report orchestrator.
8. Run isolated CI and adversarial tests; only later consider a BNB testnet lifecycle.
9. Keep production schema changes, migrations, deployments, registrar operations, Safe operations, and funds outside this work until separately approved.

## 8. Explicit non-actions

This proposal does not modify canonical terms, EIP-712 types, the approved legal agreement, database schema, production data, Edge Functions, provider permissions, GitHub repositories, domains, Safe configuration, signing keys, or funds. It is not evidence that asset transfer automation is implemented.
