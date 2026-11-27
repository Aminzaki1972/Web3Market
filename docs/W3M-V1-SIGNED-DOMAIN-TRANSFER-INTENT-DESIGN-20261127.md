# W3M Protocol V1 — Signed Domain Transfer Intent (Schema Extension Design)

Date: 2026-11-27
Branch: `w3m-v1-continuation-20261126`
Status: design artifact only — **no schema, hash, EIP-712, or production changes**
Scope: bind the exact domain handover outcome into the immutable deal terms before any registrar write integration.

## 1. Current verified boundary

The current signed Asset Manifest schema v1 binds:
- exact canonical lowercase FQDN in IDNA A-label form;
- canonical registrar provider ID;
- seller and buyer identities loaded by the server;
- mandatory/optional status.

The TypeScript canonicalizer and SQL draft-manifest canonicalizer both enforce the domain FQDN boundary. A mandatory DOMAIN asset is deliberately forced to `REVIEW_REQUIRED`, even if generic transfer events appear complete. The server evidence composer blocks before invoking a registrar adapter. This prevents a generic four-event sequence from silently claiming that the agreed domain handover occurred.

Schema v1 does **not** bind:
- whether the parties agreed to Change of Registrant / same-registrar account handover or an Inter-Registrar Transfer;
- the authoritative registrar identity evidence and IANA ID snapshot;
- the exact registry/TLD policy reference and version used to assess eligibility;
- whether DNS, DNSSEC, nameservers, or hosting are included in the purchased asset.

Therefore schema v1 must remain unable to produce an automated mandatory-domain PASS.

## 2. Proposed schema-v2 domain entry

The following is a design shape, not accepted input and not currently implemented:

```json
{
  "assetId": "domain-primary",
  "kind": "DOMAIN",
  "provider": "nicenic",
  "providerAssetRef": "example.com",
  "sellerIdentity": "server-bound-seller-provider-account",
  "buyerIdentity": "server-bound-buyer-provider-account",
  "mandatory": true,
  "domainTransferIntent": {
    "route": "CHANGE_OF_REGISTRANT",
    "registrarIdentity": {
      "source": "AUTHORITATIVE_REGISTRY",
      "registrarIanaId": "verified-numeric-id",
      "canonicalProviderId": "nicenic"
    },
    "registryPolicy": {
      "scope": "ICANN_GTLDS",
      "registryId": "com",
      "policyReference": "stable-policy-reference",
      "policyVersion": "verified-version-or-effective-date",
      "policyDigest": "sha256-of-retrieved-policy-snapshot"
    },
    "operationalScope": {
      "dnsIncluded": false,
      "dnssecIncluded": false,
      "nameserversIncluded": false,
      "hostingIncluded": false
    }
  }
}
```

Allowed `route` values:
- `CHANGE_OF_REGISTRANT`: buyer becomes the registrant/registered-name holder while the registrar may remain unchanged.
- `INTER_REGISTRAR_TRANSFER`: registration moves from the losing registrar to a separately identified gaining registrar.

For `INTER_REGISTRAR_TRANSFER`, a future schema must require a distinct `gainingRegistrarProviderId` and define whether the gaining registrar must be selected by the buyer before both parties sign. The losing registrar is the authoritative registrar bound to `provider`; do not overload one field to represent both providers.

No `AUTH_CODE`, password, token, secret, or raw credential may appear in signed terms. A transfer credential is never evidence of authorization or completion.

## 3. Canonicalization and trust rules

1. Canonicalize the FQDN once, server-side, and use the same canonical value in the client display, signed terms, evidence, and report.
2. The seller's registrar label is a claim only. The authoritative lookup must be performed server-side; its result must bind both canonical provider ID and IANA registrar ID where available.
3. A numeric IANA ID must not be accepted merely because it is supplied in browser JSON. It must be derived from or independently checked against a trusted authoritative source.
4. The registry/TLD policy resolver must distinguish ICANN gTLD policy from ccTLD registry-specific policy. A suffix alone does not prove the applicable policy or its current version.
5. A ccTLD such as `.eg` remains `REVIEW_REQUIRED` until its authoritative registry and policy workflow have been identified and verified.
6. `operationalScope` is explicit. DNS, DNSSEC, nameserver, CDN, and hosting handover are separate assets/obligations; do not imply they transfer when only registration rights move.
7. Reject unknown keys, missing route fields, conflicting registrar identities, invalid provider combinations, stale policy snapshots, and unsupported transfer routes.
8. Keep all mutable progress and evidence outside the signed manifest. The signed manifest records the parties' agreed outcome; fresh provider reads record whether that outcome occurred.

## 4. Required domain state machine

The generic asset events are insufficiently specific for registrar lifecycle. A future domain adapter must normalize provider-specific states into a domain-specific sequence, at minimum:

1. `SELLER_REGISTRANT_OR_ACCOUNT_CONTROL_VERIFIED`
2. `TRANSFER_AUTHORIZATION_CONFIRMED` — evidence that the provider-required seller authorization completed; never infer from an Auth-Code existing.
3. `DOMAIN_TRANSFER_REQUESTED`
4. `DOMAIN_TRANSFER_ACCEPTED` — gaining registrar acceptance where the route requires it.
5. `DOMAIN_REGISTRATION_CHANGE_CONFIRMED` — provider/registry confirmation of the agreed route.
6. `BUYER_REGISTRANT_AND_ACCOUNT_CONTROL_VERIFIED` — independent fresh observation against the exact FQDN and buyer identity.

The adapter may map a provider's workflow into these normalized events only when the underlying evidence supports each event. A single provider callback must not synthesize all steps. Events require source record/version, unique source event ID, observation time, expiry/freshness, proof hash, deal/asset binding, and authoritative source classification.

The state machine must also represent `LOCKED`, `EXPIRED`, `ON_HOLD`, `DISPUTED`, `TRANSFER_DENIED`, `PENDING`, and `POLICY_UNRESOLVED`. These states cannot be converted into PASS by a party click.

## 5. Independent PASS requirements

A mandatory domain can be considered complete only if:
- the exact FQDN and registrar match the immutable signed terms;
- the signed route has been completed, not merely requested;
- required seller authorization is independently evidenced;
- the new registrant/account relationship is freshly verified for the buyer;
- the registry policy snapshot is current and applicable;
- all included operational obligations (DNS/DNSSEC/nameservers, if any) are separately verified;
- the evidence is fresh, unique, replay-protected, and bound to the same deal, project, asset ID, seller, buyer, and signed terms hash.

A registrar's `transfer completed` response alone is not proof that the buyer controls the correct account or registrant identity. No domain event independently authorizes Safe execution. The full mandatory Asset Manifest portfolio remains the settlement gate.

## 6. Migration and compatibility plan — not executed

When this design is approved for implementation:
1. Introduce a new manifest schema version; do not silently reinterpret schema v1.
2. Update TypeScript canonicalization, SQL canonicalization, canonical terms hashing, Deal Room display, signing snapshot, and source snapshot validation together.
3. Ensure every field in the domain transfer intent changes the canonical terms hash and requires both buyer and seller to sign the new terms version.
4. Preserve existing v1 terms and acceptances as immutable historical records. A v1 mandatory domain remains review-required; do not backfill a route from mutable project data.
5. Add SQL and Deno tests for malformed routes, wrong IANA/provider pairing, stale or mismatched policy snapshots, ccTLD unresolved policy, old-acceptance replay, and terms-hash changes for every intent field.
6. Update report issuance to compare the signed intent against the authoritative registrar and policy snapshot before provider evidence is requested.
7. Only after the signed-intent lifecycle is independently tested should a separate registrar write/transfer implementation plan be presented.

## 7. Explicit non-actions

This design adds no registrar API calls, credentials, Auth-Code handling, transfer requests, registrant changes, DNS mutations, paid provider operations, migrations, EIP-712 changes, production database writes, deployments, Safe operations, key operations, or fund movement.

The existing approval gate remains: present the complete Domain Transfer Engine implementation plan before implementing registrar write/transfer operations.