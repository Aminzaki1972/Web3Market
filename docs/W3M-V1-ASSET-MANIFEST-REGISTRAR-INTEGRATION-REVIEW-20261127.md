# W3M Protocol V1 — Asset Manifest and Registrar Integration Review

Date: 2026-11-27
Branch: `w3m-v1-continuation-20261126`
Status: source review only; no runtime, database, production, registrar, Safe, wallet, or funds changes.

## 1. Verified implementation already present

1. The seller's draft manifest is stored separately from immutable signed terms. The SQL RPC canonicalizes the draft, verifies the current deal seller and project owner, binds buyer/seller IDs, rejects unsupported fields, requires at least one mandatory asset, and freezes edits after a seller-release Safe transaction exists.
2. The signing snapshot loads the database-held manifest. The TypeScript signing service canonicalizes it against server-loaded deal parties, includes it in canonical deal terms, and registers an immutable terms version. The database registration RPC compares the submitted canonical terms with the current database-derived terms before inserting a version.
3. The current schema-v1 signature already binds each DOMAIN asset's registrar provider ID and exact canonical FQDN through the asset manifest and deal terms hash. This must not be described as missing.
4. The Deal Room has a server-backed manifest panel. It displays seller/buyer identities, mandatory flags, report status, and evidence rows; it does not write directly to the manifest/evidence tables from the browser.
5. The report issuance composition reloads a service-role source snapshot, verifies the current two-party agreement, asks server-injected provider adapters for fresh evidence, constructs evidence rows, persists the report, reloads it, and verifies the persisted report. The module explicitly returns settlement/execution disabled.
6. The SQL PASS-report trigger requires one seller-control row and one buyer-control row per mandatory signed asset and checks the expected four event types in the transfer sequence.
7. Mandatory DOMAIN assets are intentionally blocked from PASS in both the server evidence composer and the SQL PASS-report trigger. Schema v1 does not bind transfer route or registry-policy snapshot, so this is a deliberate safety hold, not a bug to bypass.

## 2. Registrar interoperability status

The architecture is provider-neutral, but actual write/transfer support is not implemented.

| Registrar | Current status | Permitted conclusion |
|---|---|---|
| NiceNIC | Read-only adapter/capability | Can inspect account/domain membership and status; cannot change registrant, transfer domain, or mutate DNS. Registrant identity still needs an independent authoritative verifier. |
| GoDaddy | Planned, not integrated | No transfer or ownership capability may be assumed. |
| Namecheap | Planned, not integrated | No transfer or ownership capability may be assumed. |
| Cloudflare Registrar | Planned, not integrated | No transfer or ownership capability may be assumed. DNS hosting must not be confused with registrar control. |
| Porkbun | Planned, not integrated | No transfer or ownership capability may be assumed. |
| Dynadot | Planned, not integrated | No transfer or ownership capability may be assumed. |
| Name.com | Planned, not integrated | No transfer or ownership capability may be assumed. |
| Unknown / other registrar | Unsupported | Fail closed to REVIEW_REQUIRED. |

The protocol must distinguish a registrant/account change at the same registrar from an inter-registrar transfer. An Auth-Code is a credential, not proof of authorization or completion. DNS, DNSSEC, nameservers, hosting, and CDN are separate services and must be explicitly scoped in the signed intent.

## 3. Concrete blockers before domain assets can pass

A future separately approved schema-v2 must sign, at minimum:

- exact FQDN and source registrar identity (already present in v1);
- route: `CHANGE_OF_REGISTRANT` or `INTER_REGISTRAR_TRANSFER`;
- gaining registrar identity when route is inter-registrar;
- authoritative registrar identity source and stable identifier/snapshot;
- TLD/registry policy reference, version/effective date, and digest;
- explicit DNS/DNSSEC/nameserver/hosting scope;
- all of the above in the immutable terms hash and both parties' EIP-712 acceptances.

Provider evidence must then prove, in order, seller control, transfer request, transfer confirmation, and independent buyer control for the exact FQDN. For ccTLDs (including country-code domains), the registry-specific policy must be resolved; do not assume ICANN gTLD rules apply.

## 4. Runtime integration gate still open

The pure report issuance module accepts injected dependencies. Its existence is not proof that a live report-issuer Edge Function has wired all dependencies. Before any PASS/settlement readiness claim, verify a concrete isolated Edge Function entrypoint that supplies:

- service-role source snapshot loader;
- fresh provider dispatch with provider-specific authentication and independent identity checks;
- BNB receipt re-verification;
- protected report signing (without browser or database private keys);
- atomic report/evidence/event persistence;
- read-back verification of the exact latest report;
- current-terms and current-party-acceptance checks at report and settlement time.

Until this composition is actually wired and exercised in CI against disposable Postgres, report issuance remains an engineering boundary rather than a production-ready end-to-end workflow.

## 5. Safe next sequence

1. Keep schema-v1 and its historical hashes immutable.
2. Finish source-level mapping of the SQL canonical terms function, immutable terms-version RPC, EIP-712 acceptance, Deal Room snapshot, report source loader, and Safe snapshot.
3. Prepare a schema-v2 migration and mutation-test plan as a review document only.
4. After explicit owner approval, implement schema-v2 in the isolated branch, with SQL/TypeScript canonical parity and v1 regression fixtures.
5. Only after a separately presented and approved Domain Transfer Engine implementation plan may registrar write scopes, transfer endpoints, registrant changes, DNS changes, or paid provider operations be considered.

## 6. Explicit non-actions

No schema-v2 code or migration was applied by this review. No production database or Edge Function was changed or deployed. No registrar credentials, Auth-Codes, write scopes, transfer requests, DNS changes, Safe transactions, wallet signatures, or funds were used. PR #229 remains Draft and unmerged.
