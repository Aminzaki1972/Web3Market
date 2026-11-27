# W3M Protocol V1 — Universal Domain Registrar Interoperability

Date: 2026-11-27
Branch: `w3m-v1-continuation-20261126`
Status: architecture and fail-closed capability registry only
Execution status: no registrar transfer execution is implemented or authorized by this change

## 1. Protocol requirement

A domain is a first-class acquisition asset. W3M must not bind domain verification or transfer to NiceNIC or any single registrar. The protocol uses a provider-neutral contract and one adapter per registrar. The immutable deal Asset Manifest binds the exact FQDN, registrar identity, asset ID, seller, buyer, and mandatory status.

Registrar identity is distinct from:
- DNS hosting provider and authoritative nameservers;
- website hosting provider;
- CDN / reverse proxy;
- domain reseller or billing intermediary;
- registrant (registered name holder) identity.

Do not infer the registrar from nameservers or a seller-entered provider label. Resolve registrar identity from an authoritative registrar/registry source and bind its IANA registrar ID where available. If identity cannot be established, return `REVIEW_REQUIRED`.

## 2. Two separate transfer operations

1. **Change of Registrant / account ownership change:** transfer registration rights to the buyer while possibly keeping the current registrar.
2. **Inter-Registrar Transfer:** move the domain registration from the losing registrar to a gaining registrar, normally using an Auth-Code/Auth-Info code and the gaining/losing registrar authorization process.

These operations are not interchangeable. The buyer may accept the current registrar or nominate a different gaining registrar. The deal terms must state which outcome is required before either party signs.

An Auth-Code is a transfer credential, not proof that the registrant authorized the transfer, not proof that the gaining registrar accepted it, and not proof that buyer control has completed. Never store the raw code in the evidence registry, browser, logs, report, or signed Asset Manifest. If an adapter ever needs it, use a narrowly scoped short-lived server-side secret channel and store only a redacted event/result reference.

## 3. Provider-neutral adapter contract

Every provider adapter must declare its actual capabilities independently:
- read domain details;
- read complete registrar-account membership;
- verify registrant identity (normally through a separate trusted identity verifier);
- request inter-registrar transfer;
- confirm transfer completion;
- change registrant;
- independently verify buyer control;
- update nameservers / DNSSEC only when explicitly included in the signed asset scope.

No adapter may claim a capability merely because the provider has an API. API access, API permission, and provider endpoint support are separate facts. Capability registry entries default to false. Unknown providers fail closed.

## 4. Current and planned provider coverage

| Provider | Current integration status | Verified capabilities in this branch |
|---|---|---|
| NiceNIC | READ_ONLY_VERIFIED | Domain details and paginated account membership; buyer-side account control read is available, but identity matching is external |
| GoDaddy | PLANNED_NOT_INTEGRATED | None |
| Namecheap | PLANNED_NOT_INTEGRATED | None |
| Cloudflare Registrar | PLANNED_NOT_INTEGRATED | None |
| Porkbun | PLANNED_NOT_INTEGRATED | None |
| Dynadot | PLANNED_NOT_INTEGRATED | None |
| Name.com | PLANNED_NOT_INTEGRATED | None |
| Unknown / other | UNSUPPORTED until reviewed | None |

The table is a protocol roadmap, not a claim that the listed providers currently expose a particular transfer API or that W3M has credentials or partner access. Each provider requires its own official API/terms/permission review and sandbox tests before its capability flags can be enabled.

## 5. Registrar policy and TLD policy are separate

For applicable ICANN gTLDs, the protocol must account for the current ICANN Transfer Policy, including:
- registrant authorization and gaining/losing registrar confirmation;
- Auth-Code handling and registrar lock state;
- ineligible transfer windows and transfer denial reasons;
- Change of Registrant confirmation and possible 60-day inter-registrar lock;
- dispute, court-order, UDRP/URS and other policy restrictions.

ICANN gTLD rules must not be blindly applied to ccTLDs. For ccTLDs (including country-code namespaces such as .eg), the responsible registry's own policy and registrar workflow must be identified and verified. An unknown suffix or unverified registry policy remains `UNRESOLVED` and cannot produce an automated transfer PASS.

Policy references:
- https://www.icann.org/resources/pages/auth-2013-05-03-en
- https://www.icann.org/en/contracted-parties/accredited-registrars/resources/domain-name-transfers/policy
- https://www.icann.org/resources/pages/ownership-2013-05-03-en

## 6. Evidence lifecycle

The intended lifecycle is:
1. Read authoritative registrar identity and exact domain state.
2. Verify seller's control using registrar account evidence plus independent registrant-identity verification where required.
3. Confirm the signed terms specify same-registrar ownership change or inter-registrar transfer.
4. Obtain the seller's explicit authorization through the registrar's required workflow.
5. Submit or guide the provider transfer using the provider's supported method.
6. Track pending, rejected, expired, locked, disputed, and completed states without treating a request as completion.
7. Independently re-read the gaining/buyer account and registrant state.
8. Verify the buyer's control using fresh provider evidence and independent identity binding.
9. Record redacted, immutable evidence bound to the signed Asset Manifest.
10. Allow acquisition PASS only when every mandatory asset is independently verified.

The protocol must also preserve relevant domain operational state (expiry, renewal status, transfer lock, hold, DNSSEC/DS record and nameservers) as evidence where included in the signed asset scope. A transfer that silently breaks DNS or DNSSEC must not be described as a successful operational handover if those items were promised in the deal.

## 7. Fail-closed state mapping

| Condition | W3M result |
|---|---|
| Registrar unknown or cannot be authoritatively resolved | REVIEW_REQUIRED |
| Provider adapter not integrated | REVIEW_REQUIRED |
| Account list incomplete or stale | INCOMPLETE |
| Seller account access without registrant identity match | REVIEW_REQUIRED |
| Auth-Code generated but no registrar confirmation | TRANSFER_REQUESTED / TRANSFER_PENDING |
| Provider reports lock, hold, expiry, dispute, or ineligible window | BLOCKED or REVIEW_REQUIRED |
| Transfer request accepted but buyer control not independently verified | INCOMPLETE |
| Buyer control verified against exact signed domain and parties | Eligible for portfolio evaluation |
| Any mandatory domain asset not verified | No acquisition PASS and no Safe release |

A seller/buyer click is useful as party acknowledgment but is not provider proof. A registrar API response is useful only within the exact capability and trust level declared by that adapter.

## 8. Security boundaries

- Registrar API credentials stay server-side and are never committed to GitHub or returned to clients.
- Use least-privilege, per-provider credentials and read-only scopes wherever possible.
- Transfer/write scopes remain disabled until a separately reviewed implementation plan is approved.
- Never request, persist, log, or expose registrar passwords or raw Auth-Codes.
- Bind all evidence to deal ID, project ID, signed asset ID, normalized FQDN, registrar ID, seller identity, buyer identity, source record/version, observation time, and proof hash.
- Use idempotency and replay protection for provider events.
- Re-fetch buyer control at acquisition verification time; do not trust stale transfer callbacks or database flags.
- No registrar event can independently authorize Safe settlement. It is only one evidence input to the complete signed Asset Manifest portfolio.

## 9. Current implementation boundary

This branch adds a typed capability registry and tests only. NiceNIC remains read-only. Other providers are explicitly marked planned and expose no executable capabilities. There is no transfer API call, registrant change, DNS mutation, credential setup, paid registrar operation, production write, or deployment in this change.

The previously agreed W3M Domain Transfer Engine implementation plan must be presented for approval before any provider write/transfer implementation begins. This architecture does not bypass that gate.


## 2026-11-27 implementation continuation — signed domain asset boundary

The V1 schema-1 manifest now applies stricter semantics to `DOMAIN` entries:

- `provider` is the canonical registrar provider ID, not a DNS host, nameserver provider, or web host.
- `providerAssetRef` is the exact lowercase ASCII FQDN in canonical IDNA A-label form (punycode where applicable), not a URL, dashboard link, nameserver, wildcard, or path.
- The same canonical FQDN/provider validation is applied in the TypeScript manifest canonicalizer and the isolated SQL draft-manifest canonicalizer.
- A separate policy evaluator requires authoritative registrar identity, a match with the registrar ID bound in the manifest, a verified adapter, and a resolved TLD policy scope before read-only evidence collection can be considered eligible.
- Seller-declared registrar identity and unresolved ccTLD registry policy remain `REVIEW_REQUIRED`. A verified registrar read adapter does not imply transfer capability.

**Important V1 limitation / fail-closed rule:** schema version 1 does not yet bind the agreed transfer route (Change of Registrant vs Inter-Registrar Transfer) or a versioned registry-policy snapshot into the signed manifest. Therefore every mandatory `DOMAIN` asset is forced to `REVIEW_REQUIRED` by the TypeScript portfolio evaluator, and the SQL PASS-report guard independently rejects a PASS report containing a mandatory DOMAIN asset. This is deliberate: a generic transfer event sequence must not silently decide which domain transfer mechanism the buyer and seller agreed to.

No registrar write API, Auth-Code flow, registrant update, DNS/nameserver mutation, credential storage, or paid provider operation was added. The next domain milestone is a separately reviewed signed-manifest schema extension for transfer route and registry-policy binding; implementation of registrar write/transfer operations remains gated on presenting and approving their own plan.
