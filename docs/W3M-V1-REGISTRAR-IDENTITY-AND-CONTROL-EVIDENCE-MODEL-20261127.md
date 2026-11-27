# W3M Protocol V1 — Registrar Identity and Domain Control Evidence Model

Date: 2026-11-27
Branch: `w3m-v1-continuation-20261126`
Status: design and fail-closed implementation boundary; no live registry/RDAP integration or registrar writes

## 1. Three separate facts — never collapse them

W3M must represent these as separate evidence dimensions:

1. **Registrar identity** — which registrar or registry operator is responsible for the exact FQDN at the time of observation.
2. **Registrant identity / legal registration entitlement** — who is recorded as the registrant or registered-name holder, where the TLD and source expose that fact.
3. **Account control** — whether an authenticated account can view/manage the domain through a registrar account.

An authenticated account listing is not, by itself, proof of registrant identity. A registrant contact record is not, by itself, proof that a person controls the registrar account. A provider display name or IANA number supplied by a party is not proof of registrar identity.

A fourth independent fact is **post-handover buyer control**. It must be verified after the transfer/change operation, against the exact signed FQDN and the buyer's verified account/registrant evidence.

## 2. Server-issued proof envelope (future trusted verifier contract)

A future verifier may issue a normalized proof only after it performs its own server-side source lookup. The proof contract must bind at minimum:

- exact canonical FQDN (IDNA A-label form);
- proof purpose: `REGISTRAR_IDENTITY`, `SELLER_REGISTRANT`, `SELLER_ACCOUNT_CONTROL`, `TRANSFER_STATE`, `BUYER_REGISTRANT`, or `BUYER_ACCOUNT_CONTROL`;
- canonical source kind and source identifier (registry/RDAP/registrar API);
- source response fingerprint or immutable event/reference identifier;
- registrar name and IANA registrar ID only when actually returned by the trusted source;
- canonical W3M provider mapping plus mapping-table version;
- deal ID, project ID, signed asset ID, seller/buyer internal IDs, and signed terms hash;
- observed-at, expires-at, verifier version, and revocation/status reference;
- explicit completeness, source authority, and conflict outcomes.

Do not store or log raw account passwords, API secrets, Auth-Codes, session tokens, or unnecessary registrant personal data. Persist redacted proof references and cryptographic fingerprints only.

The envelope is a target contract, not an issuer. A TypeScript interface, branded type, caller-supplied boolean, or browser payload cannot create trust. Only the server-side verifier may construct an accepted proof after validating the upstream source and binding context.

## 3. Source selection and conflict rules

- Use registry/RDAP data only where the relevant TLD's registry/RDAP service actually publishes the required field and its provenance can be established.
- Do not assume RDAP always exposes an IANA registrar ID, registrant identity, or account-control information.
- For applicable gTLDs, resolve the current registrar identity using the relevant authoritative registry/RDAP data and independently validate any IANA registrar identifier against the official registrar mapping source.
- For ccTLDs, use the registry's own documented policy and authoritative data source. Do not infer ICANN gTLD transfer rules or data availability.
- If source records conflict, are redacted, stale, incomplete, unavailable, or cannot be mapped unambiguously, return `REVIEW_REQUIRED`.
- Seller declarations and provider dashboard screenshots may be retained as supplemental evidence, never as the sole authoritative source.

## 4. TLD policy proof is separate from registrar identity

A resolved registrar does not prove that the domain is transferable. A TLD policy snapshot must independently record:
- TLD and policy jurisdiction/category;
- official policy source/version and retrieval reference;
- applicable transfer/registrant-change procedure;
- lock, expiry, dispute/hold, and eligibility restrictions;
- effective date and observation time;
- freshness deadline and policy resolver version.

A caller-supplied `registryPolicyVerified: true` is not a policy snapshot. The V1 evaluator now ignores that boolean and keeps ccTLD policy `UNRESOLVED` until a trusted server-issued registry policy proof exists. A gTLD classification label identifies a policy family only; it is not a transfer-eligibility result.

## 4A. Special handling for Egypt's .eg namespace

The current IANA root-zone record identifies the Egyptian Universities Network (EUN), Supreme Council of Universities, as the .eg manager and lists no RDAP base URL or WHOIS server. The official Domain.EG terms state that registration grants a time-limited exclusive-use licence rather than legal/IP ownership, and that a domain must not be registered for the purpose of later trading, sale, or rental.

W3M therefore must not treat `.eg`, `.com.eg`, `.net.eg`, `.edu.eg`, or any other name ending in `.eg` as a normal automated gTLD-style transfer. The code now classifies every `.eg` namespace as `EG_REGISTRY_CONFIRMATION_REQUIRED` and adds regression coverage. This is a hold signal, not a conclusion that every transfer as part of a legitimate business acquisition is categorically prohibited.

Before accepting an .eg domain as a transferable deal asset, W3M needs written confirmation from EUN/its authorized registry channel that the proposed change of registrant or transfer is permitted in the specific acquisition context, plus an official possession/registration confirmation for the current holder and the registry's prescribed process for changing the holder. Until then, the domain asset remains `REVIEW_REQUIRED`, and no automatic registrar route is offered.

This special case matters because the official rules also say that registering a domain does not transfer trademark or other intellectual-property rights. A sale of a business/project and a change of .eg registration holder must therefore be evaluated as separate legal/registry actions.

## 5. Acquisition state machine

```text
ASSET_DECLARED
  -> FQDN_CANONICALIZED
  -> REGISTRAR_IDENTITY_PENDING
  -> REGISTRAR_IDENTITY_VERIFIED
  -> TLD_POLICY_VERIFIED
  -> SELLER_REGISTRANT_AND_CONTROL_VERIFIED
  -> TRANSFER_INTENT_SIGNED
  -> TRANSFER_REQUESTED
  -> TRANSFER_CONFIRMED
  -> BUYER_REGISTRANT_AND_CONTROL_VERIFIED
  -> ASSET_EVIDENCE_COMPLETE
```

Any missing, stale, conflicting, unknown, or unsupported proof transitions to `REVIEW_REQUIRED`, not to a guessed success state. The signed transfer intent must distinguish:
- `CHANGE_OF_REGISTRANT`: change registration holder while remaining with the same registrar;
- `INTER_REGISTRAR_TRANSFER`: move the domain from a losing registrar to a gaining registrar.

A generic account move must not be mislabeled as a legal registrant change. A transfer request or Auth-Code issuance must not be treated as transfer completion.

## 6. Signed Asset Manifest and settlement boundary

The exact FQDN, expected provider, asset parties, transfer route, and applicable policy snapshot must be bound to the signed deal terms before any transfer execution is considered. Any change to the domain, provider, gaining registrar, route, or policy version requires a new terms version and fresh party acceptance.

The evidence composer must independently verify the ordered seller-control, transfer-request, transfer-confirmation, and buyer-control evidence against the signed manifest. A registrar identity proof alone never completes the asset. A domain asset must not pass acquisition verification until every mandatory evidence dimension is satisfied.

Safe settlement remains blocked until the acquisition report is complete, current, bound to the accepted terms and parties, and passes all mandatory assets. This document does not authorize settlement or any registrar operation.

## 7. Current implementation boundary

- NiceNIC: read domain details and account membership only; its seller/buyer/transfer event constructors remain disabled until trusted registrant verification exists.
- GoDaddy, Namecheap, Cloudflare Registrar, Porkbun, Dynadot, Name.com: planned only; all capabilities false.
- Unknown providers: unsupported and fail closed.
- The registrar name resolver is diagnostic-only; the authoritative resolver returns `unknown` until a real trusted proof issuer exists.
- The domain policy evaluator always returns `REVIEW_REQUIRED`; a caller-provided source label, IANA ID, or TLD-policy boolean cannot open the gate.
- No provider credentials, Auth-Codes, write scopes, registrar transfers, Change of Registrant, DNS mutation, migration, schema-v2 implementation, Safe operation, production write, or paid provider action is included.

## 8. Acceptance tests before any future enablement

1. Known registrar display name with forged authoritative source label remains unverified.
2. Fabricated, mismatched, or caller-supplied IANA ID remains unverified.
3. Registrar identity source and TLD policy source are independently validated.
4. Seller account membership cannot substitute for registrant identity.
5. Seller registrant evidence cannot substitute for seller account control.
6. Account movement cannot substitute for Change of Registrant confirmation.
7. Auth-Code or transfer request cannot substitute for transfer completion.
8. Buyer account membership cannot substitute for buyer registrant identity.
9. Exact FQDN, deal, asset, parties, and signed terms hash must match every proof.
10. Expired, replayed, revoked, conflicting, incomplete, or out-of-order proofs fail closed.
11. ccTLDs require their own trusted registry policy evidence.
12. Any unsupported registrar or TLD remains `REVIEW_REQUIRED`.

## 9. Source references reviewed

- IANA .eg Root Zone Database: https://www.iana.org/domains/root/db/eg.html — identifies EUN as the .eg manager and currently lists no RDAP base URL or WHOIS server.
- Domain.EG official terms and conditions: https://domain.eg/info/terms-and-conditions — describes the registration entitlement as a time-limited exclusive-use licence and prohibits registering a domain for later trading, sale, or rental.
- IANA Registrar IDs registry: https://www.iana.org/assignments/registrar-ids — authoritative registrar ID list, assigned by ICANN; this list is not itself proof that a particular FQDN is currently sponsored by a particular registrar.
- ICANN RDAP overview: https://www.icann.org/en/contracted-parties/registry-operators/resources/registration-data-access-protocol — gTLD RDAP requirements and discovery context. Do not generalize this gTLD framework to .eg.
