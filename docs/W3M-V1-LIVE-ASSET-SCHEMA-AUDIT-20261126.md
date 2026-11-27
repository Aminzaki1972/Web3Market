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

This is a legacy delivery/acceptance record, not a sufficient signed asset manifest. It has no typed asset kind, provider, provider-scoped asset reference, explicit seller/buyer identities, mandatory flag, provider evidence version, or immutable manifest version/hash. Its live RLS policies permit seller INSERT, participant SELECT, and participant UPDATE (buyer or seller); authenticated users have no DELETE grant. The `protect_deal_asset_updates` trigger limits some participant edits, but still treats this as a mutable delivery workflow: sellers may change delivery state and buyers may accept/reject delivered rows. It is not an immutable manifest boundary. The existing trigger function is `SECURITY DEFINER` with `search_path = public`; this audit does not alter it.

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

## Additional live access-control findings

- RLS is enabled on `public.deal_assets`.
- `deal_assets_participants_insert`: authenticated seller of the associated deal may insert.
- `deal_assets_participants_select`: buyer, seller, or admin user may select.
- `deal_assets_participants_update`: buyer or seller may update, subject to the trigger.
- Authenticated role has INSERT, SELECT, UPDATE grants; no DELETE grant was found.
- `protect_deal_asset_updates()` sets `delivered_by` for seller updates and `accepted_by`/`accepted_at` for buyer acceptance, but its purpose is legacy delivery/acceptance authorization, not signing an immutable asset inventory.

The Deal Room client source inspected for this audit does not provide a clear canonical asset-manifest writer. Repository search results for `deal_assets` primarily identify the legacy dispute-evidence path and SQL fixtures. Do not infer a complete user-facing asset management flow from the table's existence.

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

## Isolated code added after this audit

Added `signed-asset-manifest.ts` and focused tests on the isolated branch. The helper validates schema version, non-empty inventory, at least one mandatory asset, unique asset IDs and provider references, supported asset kinds, an explicit V1 provider allowlist, deterministic ASCII asset-ID ordering, exact seller/buyer binding to server-loaded identities, and rejects mutable status/verification fields or credential-bearing references. The CI workflow now includes the helper and test in its explicit type-check and test steps.

This helper also maps canonical entries to the existing `AssetTransferDefinition` shape, with focused tests for deal/project binding. It is deliberately a pure boundary only. It is not yet called by `computeDealTermsHash`, the SQL canonical-terms builder, signing snapshot/RPCs, or the report issuer. It does not load an authoritative inventory or verify asset ownership. Do not describe the signed manifest as integrated until those paths and database tests are complete.

## Follow-on implementation added on the isolated branch

- Migration `20261126010000_w3m_v1_signed_asset_manifest.sql` creates `w3m_deal_asset_manifest_drafts` with RLS enabled and no client/service-role table grants. The seller-authenticated Edge Function calls a service-role-only RPC; the RPC independently checks that the actor is the current project owner and deal seller.
- SQL canonicalization validates schema v1, exact fields, 1–100 assets, at least one mandatory asset, provider allowlist, unique asset IDs/provider references, and seller/buyer identities bound to the deal. It sorts by ASCII asset ID.
- Draft writes and terms registration both lock the deal row first. Terms registration then locks the draft row and refuses to create a terms version without a manifest. This serializes edits against signing. Draft edits are also frozen once a seller-release Safe transaction row exists, preventing an edit-vs-sign/execute race that V1 has no safe in-place rewrite path for.
- `w3m_current_deal_terms_json` now includes `assetManifest`; the signing snapshot returns the same draft. TypeScript canonical terms hashing independently canonicalizes the same manifest and includes it in the EIP-712 terms hash.
- The Deal Room PREPARE snapshot RPC now returns the current draft manifest, and both Deal Room and pre-lock Safe PREPARE recompute the current terms hash with it. Safe EXECUTE separately reloads the current draft, compares it byte-for-byte (canonical JSON) with the immutable signed manifest, and blocks if the seller changed the draft after acceptance. Safe wallet package composition uses this fresh checked manifest.
- Report source loading reads the immutable manifest from the latest `w3m_deal_terms_versions.canonical_terms`, not from mutable project metadata.
- The report issuance boundary now replays trusted per-asset events through the existing state machine and fails closed unless every mandatory asset reaches `BUYER_CONTROL_VERIFIED`. It creates separate seller-control and buyer-transfer evidence rows per mandatory asset, with a hash over the full event sequence.
- A deferred SQL constraint trigger now rejects any `PASS` report that does not persist exactly one mandatory `OWNERSHIP_CONTROL` and one mandatory `ASSET_TRANSFER` evidence row for every mandatory asset in the latest signed manifest. It checks seller/buyer identities, provider/reference binding, the required transfer event types, independent current-owner observations, and the transfer-sequence hash.
- Focused tests cover hash changes, EIP-712 digest changes, authenticated seller save boundary, immutable source loading, full portfolio pass, missing asset, and rejection of `TRANSFER_CONFIRMED` without buyer ownership verification.

## Remaining integration gaps

The migration has not been applied to production. The Edge Function has not been deployed. The report issuer still needs its complete runtime entrypoint and server-side provider adapters to populate `assetTransferEvents`; this is an intentional fail-closed boundary. The pure event replay and persistence checks do not themselves authenticate GitHub or registrar APIs. The existing report aggregation schema/evidence persistence must also be verified to ensure every per-asset proof is represented in the persisted report, not merely checked before issuance. Until these are completed and CI passes, this is not a complete end-to-end Acquisition Verification implementation.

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

The design is approved. The production schema, RLS policies, grants, and update trigger have now been inspected read-only. They confirm that the legacy `deal_assets` table is mutable and is not a safe source for signed manifest membership. The next implementation task is to add a dedicated draft-manifest persistence boundary with least-privilege server-controlled writes, then wire its locked snapshot into both TypeScript and SQL canonical builders. This should not expand privileges on the legacy table.

## Verification and non-goals

- Keep all code and migrations on `w3m-v1-continuation-20261126`.
- Do not apply migrations to production, deploy functions, merge to `main`, or change Safe/wallet/funds.
- Do not implement a registrar/domain transfer API.
- CI must include the new canonicalization tests, SQL schema/RPC tests, stale-acceptance tests, and multi-asset portfolio tests before this work can be considered integrated.
