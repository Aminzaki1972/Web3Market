# W3M V1 — Authoritative Registrar Identity Proof Gate

Date: 2026-11-27
Branch: `w3m-v1-continuation-20261126`
Status: fail-closed code hardening; no RDAP/registry integration

## Finding

The prior domain policy evaluator treated the caller-provided enum `identitySource: AUTHORITATIVE_REGISTRY` as sufficient provenance. The provider resolver also mapped a caller-supplied registrar display name and did not validate the supplied IANA registrar ID. This could produce a read-only-eligible decision without an actual trusted registry lookup.

This is a trust-boundary defect in the evaluator's design. It is not evidence that a production exploit occurred.

## Change in this commit

- A registrar name is now diagnostic candidate data only.
- A caller-supplied IANA ID is not treated as verified identity.
- The policy decision exposes `identityProofStatus: MISSING_TRUSTED_PROOF`.
- The evaluator is fail-closed and cannot currently return `READ_ONLY_EVIDENCE_ELIGIBLE`.
- Existing adapter capability flags are unchanged: NiceNIC remains read-only at its adapter boundary; all transfer, registrant-change, and DNS mutation capabilities remain false.
- The exact FQDN canonicalization boundary is unchanged.
- TLD policy classification remains separate: applicable gTLD policy is not silently applied to ccTLDs.

## What a real proof issuer must do before this gate can be reopened

A server-only trusted lookup component must obtain registrar identity from a documented authoritative source and issue a proof bound to:
- exact canonical FQDN;
- registrar name and IANA registrar ID where the source provides one;
- authoritative source identifier and source record or stable response fingerprint;
- lookup observation time, freshness deadline, and source version;
- canonical W3M provider mapping and mapping-table version;
- explicit handling for missing, conflicting, unknown, stale, or non-authoritative data.

The proof issuer must not accept a browser-supplied `identitySource` flag, registrar name, IANA ID, arbitrary URL, or seller assertion as a substitute for the source lookup. The acquisition service must load or create the proof server-side and bind it to the signed asset, deal, parties, and terms hash.

No IANA IDs are guessed or added in this change. No live RDAP endpoint is assumed to provide all registrar identity fields for every TLD.

## Tests required before reopening eligibility

- seller declaration remains REVIEW_REQUIRED;
- caller sets AUTHORITATIVE_REGISTRY but no server proof exists: REVIEW_REQUIRED;
- caller supplies a fabricated or mismatched IANA ID: REVIEW_REQUIRED;
- unknown registrar and conflicting name/ID: REVIEW_REQUIRED;
- stale or malformed source record: REVIEW_REQUIRED;
- exact FQDN mismatch: REVIEW_REQUIRED;
- trusted source proof for exact FQDN and matching provider: eligible only for the explicitly supported read-only capability;
- ccTLD without verified registry policy: REVIEW_REQUIRED.

## Explicit non-actions

No RDAP/network lookup, provider API call, registrar credential, Auth-Code, registrar write scope, transfer, Change of Registrant, DNS mutation, migration, schema-v2 change, Safe action, production write, deployment, or paid provider operation was performed or authorized.

## Follow-up hardening — 2026-11-27

The code boundary now separates two different operations:

- `resolveRegistrarProviderCandidate(registrarName)` maps a display label to a possible adapter for diagnostics only.
- `resolveRegistrarProvider(...)` always returns `unknown` because no trusted server-side proof issuer exists. A caller cannot make the result authoritative by setting `identitySource`, supplying an IANA ID, or choosing a known registrar name.
- `evaluateDomainRegistrarPolicy()` uses the candidate mapping only to explain which adapter might apply; its trusted-proof gate remains closed and the result remains `REVIEW_REQUIRED`.
- The evaluator also ignores caller-supplied `registryPolicyVerified: true`; ccTLD policy remains `UNRESOLVED` until a server-issued registry-policy snapshot exists. A gTLD category is only a policy-family classification, not proof of transfer eligibility.
- Regression coverage now includes forged ccTLD policy flags, mismatched registrar/provider claims, and unknown registrar names.

Regression tests cover both claimed source labels, a fabricated IANA ID, known registrar labels, and diagnostic candidate mapping. The NiceNIC adapter remains read-only and its seller/buyer/transfer evidence constructors remain disabled.

This is a code-level fail-closed improvement, not a completed authoritative lookup integration. CI runs associated with the latest branch head reported failure, but GitHub exposed no job steps and the job-log endpoint returned missing-log errors; the cause is therefore undetermined. No successful test run is claimed.
