# W3M V1 — Domain Intent Signing Compatibility Plan

Date: 2026-11-27
Branch: `w3m-v1-continuation-20261126`
Status: source-reviewed implementation plan; no runtime or database changes

## Verified current implementation

1. `signed-asset-manifest.ts` accepts only schema version 1 and strict entry keys:
   `assetId`, `kind`, `provider`, `providerAssetRef`, `sellerIdentity`, `buyerIdentity`, `mandatory`.
2. For DOMAIN entries, `providerAssetRef` is canonicalized as an exact lowercase ASCII FQDN (IDNA A-label form), not a URL or nameserver.
3. `deal-agreement-service.ts` loads the manifest from the server-side signing snapshot, canonicalizes it against server-loaded buyer/seller IDs, and passes it into `computeDealTermsHash`.
4. `deal-terms-hash.ts` includes the canonical manifest in canonical deal terms. Therefore, changing the current schema-v1 domain provider or FQDN already changes the deal terms hash.
5. `w3m-deal-agreement-client.js` recomputes SHA-256 over canonical terms before signing the server-prepared EIP-712 payload. The EIP-712 message binds the resulting terms hash and terms version.
6. `evaluateSignedAssetManifestPortfolio` deliberately changes mandatory DOMAIN outcomes to REVIEW_REQUIRED because schema v1 does not sign a transfer route or a registry policy snapshot.
7. `domain-asset-binding.ts` and the registrar capability registry can classify a provider for read-only evidence eligibility; this is not a transfer or settlement approval.

## Important distinction

The existing signature flow already binds the current schema-v1 registrar identifier and exact FQDN. Do not reimplement that protection or claim it is absent.

The missing signed intent is narrower and specific:
- transfer route: `CHANGE_OF_REGISTRANT` versus `INTER_REGISTRAR_TRANSFER`;
- gaining registrar identity for an inter-registrar move;
- authoritative registrar identity evidence and IANA identifier snapshot;
- registry/TLD policy reference, version/effective date and digest;
- explicit inclusion/exclusion of DNS, DNSSEC, nameservers, hosting, and related services.

These fields cannot be added as optional properties to schema v1. Its strict-key validation and immutable historical terms must remain intact.

## Proposed compatibility sequence (requires separate owner approval before code changes)

### Phase A — model and canonicalization
- Introduce a separately versioned schema-v2 domain-entry type.
- Keep non-domain asset entries backward-compatible where possible, but require explicit schema versioning for domain route fields.
- Canonicalize FQDN using the existing IDNA A-label convention.
- Require route enum and exact provider identity. For inter-registrar transfer, require a distinct gaining registrar.
- Represent DNS/DNSSEC/nameserver/hosting scope as explicit booleans or typed scope entries; no implied inclusion.
- Pin policy metadata as a stable reference, version/effective date, and SHA-256 digest. Do not put secrets in terms.

### Phase B — hash and SQL parity
- Extend the TypeScript deal terms canonicalizer to accept and validate the new manifest version.
- Extend the SQL canonical terms builder in the same migration set, with byte-for-byte JSON parity.
- Add fixtures proving that each route/provider/FQDN/policy/scope mutation changes the canonical terms hash.
- Add fixtures proving schema-v1 historical canonical JSON and hashes remain unchanged.
- Reject unknown keys, missing required route fields, unresolved registry policy, same losing/gaining registrar where route semantics prohibit it, and secrets.

### Phase C — immutable version and signing
- Keep the current EIP-712 primary type stable if it continues to bind the canonical terms hash and terms version; do not change the typed-data schema without proving necessity.
- Register a new immutable terms version whenever schema-v2 intent changes.
- Require both parties to sign the same current terms version/hash.
- Ensure old acceptances cannot authorize the new version; retain historical records read-only.

### Phase D — Deal Room and evidence
- Render the exact signed route, source registrar, gaining registrar (if applicable), policy scope, and service scope from server-prepared canonical terms.
- Keep provider observations separate from signed intent.
- Bind every provider observation to deal, project, asset ID, exact FQDN, parties, and terms hash.
- Require seller-control proof, provider transfer evidence, and independent buyer-control proof.
- A read-only verified provider adapter does not imply that a write/transfer endpoint exists.
- Unknown provider or unresolved ccTLD policy remains REVIEW_REQUIRED.

### Phase E — settlement gate and regression
- Recompute latest terms hash and verify both current signatures at report/settlement gates.
- Require all mandatory signed assets to reach verified buyer control.
- Keep all existing Safe permissions, owner signatures, receipt, dispute, and settlement gates unchanged.
- Add disposable-Postgres SQL tests, Deno unit tests, and CI coverage before any readiness claim.

## Non-goals and safety boundary

This plan does not implement or authorize registrar API writes, registrar credentials, Auth-Code handling, domain transfer, registrant changes, DNS/DNSSEC mutation, paid provider operations, production migration/deployment, Safe transactions, wallet signing, or fund movement.

The domain-transfer engine remains blocked pending a separately presented implementation plan and explicit owner approval.
