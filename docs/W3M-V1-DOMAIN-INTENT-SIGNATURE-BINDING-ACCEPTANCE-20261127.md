# W3M Protocol V1 — Domain Intent Signature-Binding Acceptance Matrix

Date: 2026-11-27
Branch: `w3m-v1-continuation-20261126`
Status: isolated acceptance specification — no runtime/schema/signing changes

## Purpose

Define the security tests required before a future, separately approved signed-manifest schema version can include domain-transfer intent. This document does not enable registrar operations and does not make schema-v1 domain assets eligible for automated PASS.

## Existing signing boundary observed

- Deal terms are represented as canonical JSON and the browser agreement client recomputes a SHA-256 digest over the canonical terms object before accepting the server-prepared EIP-712 payload.
- The immutable terms version stores a canonical terms snapshot and terms hash; the source snapshot loader reloads the latest terms and requires both buyer and seller acceptances to reference that exact terms version and hash.
- The current Asset Manifest schema is version 1 and does not include a domain transfer route, gaining registrar, registry-policy snapshot, or DNS/DNSSEC scope.
- Consequently, do not add these fields to schema v1 or infer them from mutable project metadata.

## Required future schema-v2 invariants

When separately approved for implementation, the canonical domain entry must bind:

1. Exact canonical FQDN.
2. Losing registrar provider identity, supported by server-side authoritative lookup and IANA ID where available.
3. Route: `CHANGE_OF_REGISTRANT` or `INTER_REGISTRAR_TRANSFER`.
4. For inter-registrar transfer, a distinct gaining registrar provider identity.
5. Applicable registry/TLD policy reference, version/effective date, and digest.
6. Explicit operational scope for DNS, DNSSEC, nameservers, and hosting; each is excluded unless separately included and verified.
7. Server-loaded seller and buyer identities and mandatory/optional status.

No Auth-Code, password, API token, private key, or other secret may be part of canonical terms.

## Signature-binding acceptance tests

| Mutation after initial signing | Expected result |
|---|---|
| Change route from registrant change to inter-registrar transfer | Canonical terms hash changes; both parties must sign new version |
| Change losing registrar provider or authoritative IANA identity | Hash changes; old acceptances invalid for latest version |
| Change gaining registrar | Hash changes; old acceptances invalid |
| Change exact FQDN, including subdomain or punycode representation | Canonical asset reference/hash changes or input is rejected |
| Change TLD policy reference, version, or digest | Hash changes; stale policy snapshot is rejected |
| Toggle DNS, DNSSEC, nameserver, or hosting inclusion | Hash changes; separately scoped evidence becomes mandatory |
| Change seller or buyer identity | Server-side party binding rejects the entry |
| Add unknown property or secret field | Strict canonicalizer rejects input |
| Replay acceptance from previous terms version | Source snapshot loader rejects acceptance/version/hash mismatch |
| Use seller-declared registrar identity | Remains REVIEW_REQUIRED; cannot authorize adapter dispatch |
| Use unknown or planned registrar adapter | Fail closed; no automated PASS |
| Use unresolved ccTLD registry policy | REVIEW_REQUIRED; no gTLD policy fallback |

## Evidence and settlement invariants

- Signed intent records what the parties agreed to; it is not evidence that transfer occurred.
- Provider observations remain separate, fresh, server-authenticated evidence bound to deal, project, asset ID, exact FQDN, seller, buyer, and signed terms hash.
- Auth-Code possession never proves seller authorization, provider acceptance, or buyer control.
- A provider's transfer-completed status alone is insufficient; buyer registrant/account control must be independently rechecked.
- No domain-specific result alone authorizes Safe execution. The complete mandatory Asset Manifest and all existing settlement gates remain required.
- Any changed signed intent requires a new immutable terms version and fresh buyer and seller acceptance. Historical terms and acceptances remain immutable.

## Implementation gate

Before implementation, produce a migration and compatibility plan covering TypeScript canonicalization, SQL canonicalization, canonical terms hashing, Deal Room rendering, signing snapshot, source snapshot validation, report issuance, and rollback/compatibility behavior. Preserve schema-v1 history without backfilling route data.

## Explicit non-actions

This specification creates no migration, schema-v2 parser, registrar API integration, credentials, Auth-Code workflow, transfer/registrant changes, DNS mutation, paid API calls, EIP-712 change, production write, deployment, Safe operation, key operation, or fund movement.
