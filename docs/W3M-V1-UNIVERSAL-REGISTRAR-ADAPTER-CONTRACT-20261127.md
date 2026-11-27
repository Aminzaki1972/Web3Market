# W3M Protocol V1 — Universal Registrar Adapter Contract

Date: 2026-11-27
Branch: `w3m-v1-continuation-20261126`
Status: provider-neutral interface specification; no registrar write integration or execution authorization.

## 1. Contract boundary

The W3M acquisition engine consumes normalized, typed evidence. It must not contain provider-specific HTTP calls or assume that two registrars expose the same API or transfer lifecycle.

Each registrar adapter is an isolated provider module behind a common contract. The adapter translates provider-specific responses into normalized observations. It does not decide that a deal is complete, override signed terms, or authorize Safe settlement.

The central engine owns:
- deal, project, asset, seller, and buyer binding;
- signed terms version and terms hash;
- freshness and replay checks;
- registry/TLD policy resolution;
- portfolio completeness and REVIEW_REQUIRED decisions;
- report issuance and settlement gating.

The adapter owns only the provider-specific protocol needed to obtain a declared observation or, after separate approval, request a provider operation.

## 2. Normalized adapter identity

Every adapter must expose immutable metadata:

| Property | Requirement |
|---|---|
| providerId | Canonical W3M provider slug; never a display label |
| adapterVersion | Semver-like immutable adapter release |
| integrationStatus | READ_ONLY_VERIFIED, WRITE_CAPABILITIES_VERIFIED, PLANNED_NOT_INTEGRATED, or UNSUPPORTED |
| supportedCapabilities | Explicit per-operation capability declarations; all default false |
| supportedTldScopes | Explicit list or unresolved; never infer from provider brand |
| authoritativeIdentityMethods | Sources used to establish registrar identity |
| credentialProfile | Secret reference name and minimum scopes; never the secret itself |
| evidenceSchemaVersion | Version of normalized evidence emitted |

Provider display names and seller-supplied names are informational only. They cannot select an adapter or authorize a capability.

The registry must distinguish the registrar's canonical provider ID from its authoritative identity record (including IANA registrar ID where available). A numeric IANA ID supplied by a browser or seller is an untrusted claim. The server must resolve and verify the identity from a trusted source before adapter dispatch.

## 3. Capability model

Capabilities are independent and must never be inferred from one another:

| Capability | Meaning |
|---|---|
| READ_DOMAIN_DETAILS | Read status, expiry, hold, lock, and registrar details for exact FQDN |
| READ_ACCOUNT_MEMBERSHIP | Confirm exact FQDN appears in an authenticated account listing, including pagination completeness |
| VERIFY_REGISTRANT_IDENTITY | Establish registrant/registered-name-holder identity through an approved independent verifier |
| REQUEST_INTER_REGISTRAR_TRANSFER | Initiate a transfer request to a separately signed gaining registrar |
| CONFIRM_INTER_REGISTRAR_TRANSFER | Confirm final transfer completion from authoritative provider/registry evidence |
| CHANGE_REGISTRANT | Initiate/confirm a registrant change at the current registrar |
| VERIFY_BUYER_CONTROL | Independently verify buyer account and registrant control after handover |
| READ_DNS_STATE | Read DNS records / nameserver state; not proof of registrar ownership |
| READ_DNSSEC_STATE | Read DNSSEC / DS state; not proof of registrar ownership |
| UPDATE_NAMESERVERS | Change nameservers only if expressly included in signed scope |
| UPDATE_DNSSEC | Change DNSSEC/DS only if expressly included in signed scope |

A provider API key, API endpoint, account connection, or generic "domain management" permission is not proof that a specific capability exists. Capability must be confirmed against current official provider documentation/terms, least-privilege permission review, sandbox behavior, and negative tests.

Every write capability remains false unless separately reviewed and approved. A provider may be read-only even when its public API supports writes.

## 4. Read-only operation contract

A read operation receives a server-created context containing:
- dealId, projectId, signedAssetId;
- exact canonical FQDN;
- expected seller and buyer internal IDs;
- signed terms version and terms hash;
- authoritative registrar identity snapshot;
- required evidence purpose;
- freshness deadline and request correlation ID.

The adapter must not accept browser-supplied provider credentials, account IDs, identity decisions, or a replacement FQDN as authoritative.

A normalized read result must include:
- providerId and adapterVersion;
- exact canonical FQDN echoed by the provider;
- authoritative registrar identity evidence and source reference;
- provider account reference in redacted/stable form;
- domain status, expiry, lock/hold/dispute indicators where available;
- whether account pagination/listing is complete;
- observedAt and providerUpdatedAt when available;
- source record/event ID or stable response fingerprint;
- result completeness and explicit unknown fields;
- redacted proof reference/hash.

Unknown, absent, malformed, conflicting, or stale fields remain unknown. Never coerce unknown into false, active, unlocked, owned, or complete.

A partial account listing must never prove absence or presence of seller/buyer control unless the provider contract establishes that the returned list is complete and the exact domain is matched.

## 5. Transfer and registrant-change operation contract (disabled)

These are interface requirements only. No adapter in this branch is authorized to execute them.

Before any future write operation, W3M must verify:
1. the latest immutable signed terms specify the exact route;
2. the losing and (if applicable) gaining registrar identities match those terms;
3. both parties accepted the same current terms version and hash;
4. the provider capability is explicitly enabled for this exact operation;
5. the applicable TLD/registry policy snapshot is current and resolved;
6. domain status/lock/hold/dispute/expiry checks permit the operation;
7. explicit seller authorization and any provider-required consent are independently evidenced;
8. a server-generated idempotency key is bound to deal, asset, operation, and terms hash.

A request response is only an operation receipt. It is not proof of completion. An Auth-Code is a credential, never evidence of authorization, acceptance, or completion. Raw Auth-Codes and secrets must not be returned to the client, stored in evidence, included in signed terms, or logged.

Inter-registrar transfer and Change of Registrant are distinct operations with distinct provider workflows and confirmation requirements. The gaining registrar is mandatory only for the inter-registrar route.

## 6. Evidence envelope and trust classification

Every adapter observation must be wrapped in a common envelope:

- `schemaVersion`
- `providerId`
- `adapterVersion`
- `operation`
- `dealId`, `projectId`, `assetId`
- `fqdn`
- `sellerIdentity`, `buyerIdentity`
- `termsVersion`, `termsHash`
- `authoritativeRegistrarIdentity`
- `sourceRecordId` or stable provider response fingerprint
- `observedAt`, `expiresAt`
- `status`, `completeness`
- `proofHash`, `redactedEvidenceRef`

Trust classification must be separate from the provider's status string:
- AUTHORITATIVE_PROVIDER_OBSERVATION
- INDEPENDENT_IDENTITY_VERIFICATION
- PARTY_ACKNOWLEDGMENT
- SELLER_DECLARATION
- UNVERIFIED_EXTERNAL_CLAIM

Only the first two may satisfy their explicitly scoped evidence requirement. Party acknowledgment and seller declaration never substitute for provider/identity proof.

All evidence must be immutable once used in a report. Corrections produce a new observation with a new source reference; they do not rewrite old evidence.

## 7. Error taxonomy

Adapters return normalized error classes, never raw provider payloads or secrets:

| Error | Meaning | W3M handling |
|---|---|---|
| AUTHENTICATION_FAILED | Credential rejected/expired | REVIEW_REQUIRED; alert operator without secret |
| PERMISSION_INSUFFICIENT | Requested read capability not granted | REVIEW_REQUIRED |
| CAPABILITY_UNSUPPORTED | Provider/plan does not support operation | BLOCKED or REVIEW_REQUIRED |
| RATE_LIMITED | Provider throttled request | Retry only under bounded policy; no PASS |
| PROVIDER_UNAVAILABLE | Timeout/network/server error | INCOMPLETE; retry with idempotent read |
| DOMAIN_NOT_FOUND | Authoritative exact FQDN not found | REVIEW_REQUIRED pending conflict check |
| IDENTITY_MISMATCH | Registrar/account/party mismatch | BLOCKED |
| POLICY_RESTRICTED | Lock, hold, dispute, expiry, or policy prohibition | BLOCKED or REVIEW_REQUIRED |
| INCOMPLETE_RESPONSE | Missing pagination/fields/record | INCOMPLETE |
| STALE_OBSERVATION | Evidence exceeds freshness deadline | Re-fetch; no PASS |
| REPLAY_OR_DUPLICATE | Replayed source event or idempotency key | Reject duplicate; preserve audit trace |
| UNKNOWN_PROVIDER_ERROR | Unclassified failure | Fail closed; redact payload |

Provider-specific error strings may be retained only in redacted server diagnostics under an explicit retention policy. They must never be trusted as a state transition by themselves.

## 8. Security and operational requirements

- All credentials are held in server-side secret storage; no credentials in GitHub, SQL rows, browser state, client logs, or report text.
- Prefer separate least-privilege read-only credentials per registrar and environment.
- Never reuse a registrar API credential as a buyer or seller identity proof.
- Enforce request timeouts, bounded retries, rate limits, response size limits, schema validation, and pagination caps.
- Redact Authorization headers, API secrets, passwords, Auth-Codes, contact PII, and provider tokens from logs and thrown errors.
- Verify TLS and provider endpoint allowlists; do not allow user-supplied URLs or arbitrary outbound destinations.
- Use idempotency for future writes and replay protection for provider webhooks/events.
- Webhooks are hints until independently verified by a fresh provider read.
- No adapter can call Safe, sign a wallet transaction, move funds, or change deal status directly.
- A provider event alone cannot authorize acquisition PASS or Safe PREPARE.

## 9. Conformance test suite

Every adapter must pass a common provider-neutral test suite plus provider-specific tests.

### Identity and asset binding
- rejects seller-declared registrar as authoritative;
- rejects provider mismatch against signed manifest;
- rejects IANA ID mismatch or untrusted IANA ID;
- rejects FQDN mismatch, subdomain confusion, punycode mismatch, URL, wildcard, and nameserver input;
- rejects evidence from another deal, project, asset, party, terms version, or terms hash.

### Read integrity
- detects incomplete pagination;
- detects duplicate/missing domain rows;
- detects stale observations and invalid timestamps;
- preserves unknown status/hold/lock fields as unknown;
- detects provider response for a different FQDN;
- does not treat account membership as registrant identity;
- does not treat nameserver/DNS data as registrar ownership.

### Transfer lifecycle (contract tests only until write implementation approved)
- request receipt does not imply completion;
- Auth-Code presence does not imply authorization;
- pending/locked/expired/on-hold/disputed states never pass;
- gaining registrar must match signed intent;
- final completion requires a fresh independent buyer-control read;
- repeated operation IDs are idempotent and cannot create duplicate events;
- stale or replayed webhook cannot move state forward.

### Security
- credentials and Auth-Codes absent from outputs, errors, logs, database evidence, and client responses;
- provider payload cannot inject instructions or alter W3M state;
- unsupported capability method is never called;
- arbitrary provider URL is rejected;
- retry exhaustion returns INCOMPLETE, never PASS.

## 10. Current provider conformance status

| Provider | Status | Permitted operations now |
|---|---|---|
| NiceNIC | READ_ONLY_VERIFIED | Existing read-only domain details and account-membership adapter only; registrant identity still requires independent verifier |
| GoDaddy | PLANNED_NOT_INTEGRATED | None |
| Namecheap | PLANNED_NOT_INTEGRATED | None |
| Cloudflare Registrar | PLANNED_NOT_INTEGRATED | None |
| Porkbun | PLANNED_NOT_INTEGRATED | None |
| Dynadot | PLANNED_NOT_INTEGRATED | None |
| Name.com | PLANNED_NOT_INTEGRATED | None |
| Other/unknown | UNSUPPORTED | None |

This table describes W3M integration status, not the providers' full product/API capabilities.

## 11. Required implementation sequence after approval

1. Freeze the contract types and evidence envelope.
2. Add pure normalization and validation tests with mock provider payloads.
3. Add a read-only adapter registry and dispatch path; keep every write capability false.
4. Add NiceNIC conformance tests and prove the independent registrant-identity verifier boundary.
5. Add each additional provider only after official documentation/terms, permission, and sandbox review.
6. Separately present the Domain Transfer Engine implementation plan for owner approval before implementing any write capability.
7. Only after schema-v2 is separately approved, bind route, gaining registrar, and registry policy into immutable terms and EIP-712 acceptance.
8. Require cross-layer tests and disposable-Postgres integration before any PASS/Safe PREPARE behavior is enabled.

## 12. Explicit non-actions

This contract document adds no adapter runtime, provider API call, credentials, Auth-Code flow, registrar write scope, transfer request, registrant update, DNS/DNSSEC/nameserver mutation, paid provider operation, schema migration, EIP-712 change, production write/deployment, Safe transaction, wallet signature, or fund movement.


## 13. Source-review finding — authoritative registrar identity is not yet a verified proof object

A review of the current V1 capability registry found that `resolveRegistrarProvider()` accepts `registrarIanaId` but does not use it when resolving the provider. It resolves the provider from the registrar name plus the caller-supplied `identitySource` enum. The current function therefore does not itself validate an IANA ID or prove that the name/ID pair came from an authoritative lookup.

Consequences:
- Do not describe the current resolver as IANA-ID verified.
- Do not allow a caller to turn a seller-entered name into an authoritative identity merely by setting `identitySource: AUTHORITATIVE_REGISTRY`.
- The adapter contract's authoritative identity must become a server-created, validated proof object whose provenance is established by the trusted lookup component, not a free-form input flag.
- The proof object should bind canonical FQDN, registrar name, IANA ID when available, lookup source, source record/fingerprint, observedAt, expiry/freshness, and the canonical W3M provider mapping.
- Provider mapping must fail closed if the authoritative registrar name/ID pair is unknown, conflicting, missing where required, or stale. Do not guess an IANA ID from a brand label.
- The mapping table itself needs a version and tests for exact known pairs, mismatch, unknown IDs, absent IDs, aliases, and conflicting registry data.

This is a source-review finding, not a claim that a production exploit occurred. No resolver code was changed in this documentation step. Before implementation, add a pure identity-proof type and unit tests, then update all call sites so only the server-side authoritative lookup module can construct that proof. Keep the existing read-only/write capability flags unchanged until those tests pass.
