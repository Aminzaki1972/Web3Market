# W3M Protocol V1 — Live Asset Schema Audit and Implementation Boundary (2026-11-26)

## Scope and safety

This is a read-only schema audit of the connected `web3market` Supabase production project plus source inspection on `w3m-v1-continuation-20261126`. No SQL was written, no migration was applied, no Edge Function was deployed, and no production setting or data was changed.

## Verified production schema

The live `public.deal_assets` table exists and has RLS enabled. Its current columns are:

- `id` UUID primary key
- `deal_id` UUID foreign key to `public.deals(id)`
- `asset_name` text
- `status` constrained to `pending | delivered | accepted | rejected`
- `delivery_url` text nullable
- `evidence` text nullable
- `delivered_by`, `delivered_at`, `accepted_by`, `accepted_at`
- `created_at`, `updated_at`

This is a legacy delivery/acceptance record, not a sufficient signed asset manifest. It has no typed asset kind, provider, provider-scoped asset reference, explicit seller/buyer identities, mandatory flag, provider evidence version, or immutable manifest version/hash.

The live `public.projects.assets` column is JSONB and mutable. It is useful as project/listing metadata but must not be trusted as the authoritative list of assets in a signed deal.

The live `public.w3m_deal_terms_versions` table already stores immutable `canonical_terms` JSONB, `terms_hash`, and monotonically increasing `terms_version`. This is the correct immutable record in which the signed manifest must be embedded.

The live `public.w3m_deal_agreement_acceptances` table binds buyer/seller EIP-712 acceptances to a specific terms-version ID, version number, terms hash, digest, wallet and signature. A changed manifest must therefore create a new terms version and require both parties to sign again.

The live `public.w3m_acquisition_reports` table stores report payload/hash and references evidence rows, but does not independently define which deal assets are mandatory.

## Verified signing-path gaps

1. `w3m_read_deal_agreement_signing_snapshot` currently returns deal, policy, project ownership/status, buyer/seller verified wallet data, and Code Audit binding. It does not return a deal-scoped typed asset manifest.
2. `w3m_current_deal_terms_json` currently builds canonical terms from deal identity/economics, Safe/token, agreement document, Code Audit, and release policy. It does not include an asset manifest.
3. `w3m_register_deal_terms_version` locks the deal and release policy, checks current project owner and verified wallets, and compares submitted canonical terms to the database-built canonical terms. It does not lock or snapshot a typed deal asset inventory.
4. `w3m_insert_deal_agreement_acceptance` rechecks the current canonical terms against the immutable version before recording acceptance. This existing stale-terms protection should be preserved and extended to include the manifest.
5. `report-source-snapshot-loader.ts` reads `projects.assets` but currently has no authoritative deal-scoped signed manifest to load.
6. `unified-evidence-aggregator.ts` is currently shaped around one `expectedAssetId` and one seller/buyer event pair. It cannot prove all mandatory assets in a multi-asset deal.
7. `asset-transfer-orchestrator.ts` already supports per-asset definitions and portfolio evaluation; it should be driven by manifest entries loaded from the latest immutable terms version, never from browser input or mutable listing metadata.

## Implementation decision

Do not retrofit legacy `deal_assets` as the signed manifest source. Preserve it as a legacy delivery/evidence surface.

Introduce a dedicated, server-authoritative deal-scoped draft manifest source for the seller's selected assets. The exact table/API shape must be chosen only after inspecting current RLS policies and all writers for `deal_assets` and any existing Deal Room asset UI. The signing RPC must lock the deal and the draft-manifest row(s) in a consistent order, validate that every manifest entry is bound to the deal's project and parties, and build the exact same canonical JSON as TypeScript.

The immutable `canonical_terms.assetManifest` should contain:
- `schemaVersion`
- `assets[]`, deterministically sorted by `assetId`
- per asset: `assetId`, `kind`, `provider`, `providerAssetRef`, `sellerIdentity`, `buyerIdentity`, `mandatory`

Validation requirements:
- manifest is non-empty and contains at least one mandatory asset;
- unique stable asset IDs and unique provider asset references where required;
- only supported `AssetKind` values and normalized provider identifiers;
- seller/buyer identities must equal the server-loaded deal participants;
- no secrets, access tokens, mutable statuses, or user-supplied verification claims inside signed terms;
- TypeScript and SQL canonical JSON must match byte-for-byte after canonical serialization;
- changing any manifest field changes `terms_hash` and EIP-712 digest;
- old acceptances remain immutable and cannot satisfy a new terms version;
- Safe prepare/sign/finalize and dispute/refund flows continue to bind the same latest terms hash;
- legacy deals without a manifest are explicitly incomplete and cannot receive an Acquisition Verification PASS.

## Acquisition Verification requirements

For every signed manifest entry, the issuer must:
1. load the latest immutable terms version and confirm both buyer and seller acceptances for that exact version/hash;
2. construct one `AssetTransferDefinition` from the signed manifest entry;
3. load and verify provider evidence server-side, with deal/project/asset/provider binding, freshness, provenance and replay protection;
4. replay the evidence through `applyAssetTransferEvent`;
5. evaluate all states through `evaluateAssetPortfolio`;
6. require every mandatory asset to reach `BUYER_CONTROL_VERIFIED` before report status can be `PASS`.

A `TRANSFER_CONFIRMED` event alone is not proof of buyer control. Domain registrar work remains read-only verification only; no automated registrar transfer is included in this implementation.

## Current blocker before schema implementation

The design is approved, but production schema inspection is read-only and confirms that the legacy `deal_assets` table is not a sufficient manifest source. Before writing the isolated migration, inspect the exact current RLS policies, triggers, grants and every application writer/reader for `deal_assets`, then create a dedicated draft-manifest persistence boundary and integrate it into both TypeScript and SQL canonical builders.

## Verification and non-goals

- Keep all code and migrations on `w3m-v1-continuation-20261126`.
- Do not apply migrations to production, deploy functions, merge to `main`, or change Safe/wallet/funds.
- Do not implement a registrar/domain transfer API.
- CI must include the new canonicalization tests, SQL schema/RPC tests, stale-acceptance tests, and multi-asset portfolio tests before this work can be considered integrated.
