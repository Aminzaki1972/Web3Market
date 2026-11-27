# W3M Protocol V1 — Domain Intent V2 Cross-Layer Mutation Test Plan

Date: 2026-11-27
Branch: `w3m-v1-continuation-20261126`
Status: test-plan document only; no schema-v2 implementation or migration.

## 1. Objective

Prevent a future domain-transfer intent extension from being implemented in only one layer. Every signed field must have identical meaning and canonical representation in the TypeScript canonicalizer, SQL canonical terms builder, immutable terms snapshot, EIP-712 acceptance, Deal Room display, acquisition evidence, and settlement gate.

This plan does not authorize schema-v2 code, migrations, registrar writes, or settlement behavior changes.

## 2. Baseline that must remain true for schema v1

- Schema-v1 parser accepts exactly schemaVersion 1 and its existing strict field set.
- Schema-v1 canonical terms continue to bind registrar provider ID and exact canonical FQDN.
- Historical schema-v1 terms hashes, immutable snapshots, and acceptances are never rewritten or backfilled.
- Mandatory DOMAIN entries under schema v1 remain REVIEW_REQUIRED for automated acquisition completion.
- Generic asset transfer events cannot override this domain-specific hold.
- Existing non-domain schema-v1 assets and their historical verification behavior must remain unchanged.
- An unknown schema version must fail closed; do not silently parse v2 as v1 or v1 as v2.

## 3. Proposed schema-v2 signed fields

The schema-v2 contract must decide and freeze exact field names/types before implementation. Minimum semantic fields:

| Field | Required behavior |
|---|---|
| FQDN | Exact canonical IDNA A-label FQDN; reject URL, wildcard, IP, nameserver, or noncanonical form |
| Losing registrar | Canonical provider ID plus independently verified authoritative registrar identity; include IANA ID where authoritative data supports it |
| Route | Exactly CHANGE_OF_REGISTRANT or INTER_REGISTRAR_TRANSFER |
| Gaining registrar | Required and distinct for inter-registrar transfer; forbidden or explicitly null for same-registrar registrant change |
| Registry policy | Scope, registry/TLD identifier, stable policy reference, version/effective date, digest, and observation time |
| Operational scope | Explicit booleans for DNS, DNSSEC, nameservers, and hosting; no implied transfer |
| Parties | Seller/buyer IDs server-loaded and equal to immutable deal parties |
| Asset obligation | Existing mandatory flag retained and included in the signed hash |

Do not sign secrets, Auth-Codes, API credentials, passwords, private keys, mutable workflow states, provider callbacks, or transient evidence.

## 4. Cross-layer mutation matrix

For each row, begin with a valid v2 fixture and mutate exactly one field. The expected outcome must be asserted independently in TypeScript canonicalization, SQL canonicalization, canonical terms hash, EIP-712 digest, server source-snapshot validation, and Deal Room display.

| Mutation | Canonicalizer | Hash / signatures | Runtime outcome |
|---|---|---|---|
| Change route | Accept valid enum | Hash and digest change | Old acceptances cannot authorize latest version |
| Change losing registrar provider | Reject unsupported provider or hash changes | Hash and digest change | Provider adapter must be re-resolved |
| Change authoritative registrar ID | Reject untrusted browser value; hash changes only from trusted snapshot | Old acceptances stale | REVIEW_REQUIRED until server lookup verifies |
| Add/change gaining registrar | Required only for inter-registrar route | Hash and digest change | Unknown/planned adapter fails closed |
| Set same gaining and losing registrar for inter-registrar route | Reject | No signed version | REVIEW_REQUIRED |
| Remove gaining registrar from inter-registrar route | Reject | No signed version | REVIEW_REQUIRED |
| Add gaining registrar to registrant-change route | Reject unless the final schema explicitly defines it | No ambiguous hash | REVIEW_REQUIRED |
| Change FQDN | Canonicalize or reject; never normalize distinct assets into one | Hash and digest change | Evidence must bind exact FQDN |
| Change policy reference/version/digest | Reject incomplete/stale policy | Hash and digest change | REVIEW_REQUIRED if unresolved |
| Change gTLD scope to registry-specific ccTLD | Require matching authoritative policy | Hash and digest change | No gTLD fallback for ccTLD |
| Toggle DNS/DNSSEC/nameservers/hosting scope | Hash and digest change | Old acceptances stale | Corresponding evidence obligations change |
| Change mandatory flag | Hash and digest change | Old acceptances stale | Portfolio completeness recalculated |
| Change seller or buyer ID | Reject mismatch with server snapshot | No accepted signature | REVIEW_REQUIRED |
| Add unknown field or secret | Reject | No signed terms | No secret persisted/logged |
| Replay old terms-version acceptance | N/A | Signature remains valid only for its old digest/version | Current report/settlement rejects stale version |
| Use seller-declared registrar as authority | Reject as authoritative evidence | No PASS | REVIEW_REQUIRED |
| Provider reports transfer requested only | Signed intent unchanged | No signature change | Not complete |
| Provider says transfer complete but buyer control absent | Signed intent unchanged | No signature change | Not complete |
| Buyer clicks "received" without independent evidence | No effect on signed intent | No signature change | Not complete |

## 5. SQL / TypeScript canonical parity

For a shared fixture corpus, compare the canonical JSON emitted by SQL and TypeScript byte-for-byte after the agreed canonical serialization rules.

Required fixtures:
- same-registrar change of registrant;
- inter-registrar transfer with distinct gaining registrar;
- valid IDN represented in canonical A-label form;
- ccTLD with registry-specific policy;
- gTLD with applicable ICANN policy;
- all operational-scope flags false;
- each operational-scope flag independently true;
- mandatory and optional domain assets;
- multiple assets in deterministic ordering.

Required negative fixtures:
- unknown route;
- missing gaining registrar;
- identical losing/gaining registrar;
- unsupported registrar;
- seller-asserted IANA ID;
- unresolved or stale policy snapshot;
- malformed FQDN, URL, wildcard, IP, nameserver;
- secret-bearing property;
- duplicate asset ID or duplicate provider/FQDN;
- buyer/seller mismatch;
- unknown schema version.

A SQL/TypeScript mismatch is a release blocker. Do not resolve mismatch by weakening either parser.

## 6. EIP-712 and immutable-version tests

1. Build a valid v2 canonical terms fixture and compute its terms hash.
2. Build the typed-data payload using the exact terms version, deal ID, parties, wallets, chain ID, Safe address, and terms hash.
3. Verify both parties' signatures against the same immutable version and digest.
4. Mutate each signed domain field independently; assert the digest changes.
5. Replay a valid signature from a previous terms version; assert the latest-version acceptance check rejects it.
6. Change the policy snapshot digest after signing; require a new immutable terms version and both parties to re-accept.
7. Preserve the previous terms version and its acceptance records unchanged for audit history.

No client-provided canonical JSON or hash is authoritative. The server rebuilds the snapshot from trusted database rows and recomputes the digest.

## 7. Deal Room and report issuance tests

- Display the exact signed route and the gaining registrar when applicable.
- Display registrar identity source and registry-policy version/digest in a human-readable evidence summary.
- Clearly separate "agreed transfer intent" from "transfer progress" and "independently verified completion".
- Do not show a green completion state based only on a party checkbox or provider request ID.
- A changed intent must display that both parties need to sign the new terms version.
- Report source snapshot must load only the latest immutable terms version and matching two-party acceptances.
- Domain evidence must bind deal ID, project ID, asset ID, exact FQDN, seller, buyer, signed terms hash, route, provider identity, and policy snapshot.
- Any stale/missing/mismatched evidence forces REVIEW_REQUIRED.
- Report PASS must require independently verified buyer control after the signed route completes.
- Safe PREPARE must re-evaluate the current terms hash and report authorization immediately before any prepare-side write.

## 8. Registrar adapter conformance

Each provider adapter must declare capabilities individually. Defaults are false. Distinguish:
- authoritative domain/registrar read;
- seller account/registrant control read;
- request transfer;
- confirm transfer / change registrant;
- buyer account/registrant control read;
- DNS / DNSSEC / nameserver operations.

A provider API key or API connection is not evidence that a capability is supported or authorized. Tests must prove unsupported methods are never called. Secrets must remain server-side and must be redacted from exceptions, traces, logs, and evidence.

NiceNIC remains read-only until a separately approved transfer implementation exists. Planned providers remain non-integrated. Unknown providers fail closed.

## 9. Backward compatibility and rollout gate

- Read schema-v1 records with the existing parser and existing canonical hash path.
- Read schema-v2 records only with an explicit v2 parser and versioned canonical hash path.
- Never reinterpret v1 payloads as v2, infer missing route/policy data, or silently upgrade old signatures.
- Mixed-history deals must pin a single latest terms version; the latest version determines required acceptances.
- Existing v1 domain deals remain REVIEW_REQUIRED until the parties create and sign an explicit v2 intent under an approved workflow.
- Rollback must disable v2 creation/acceptance without deleting or rewriting v2 history. Existing v1 reads must remain available.
- Production rollout requires isolated Deno tests, SQL tests against disposable Postgres, cross-layer golden fixtures, EIP-712 mutation tests, Deal Room integration tests, and Safe PREPARE gate regression tests.

## 10. Release-blocking conditions

Do not enable v2 if any of the following is true:
- SQL and TypeScript canonical output differs;
- any signed field mutation leaves the hash unchanged;
- a previous-version signature authorizes current terms;
- an unknown registrar or unresolved TLD policy can reach PASS;
- provider request/transfer-complete status can substitute for independent buyer control;
- the UI displays completion not supported by server evidence;
- report issuance or Safe PREPARE uses stale terms/report snapshots;
- any secret is stored in canonical terms, browser state, database evidence, or logs.

## 11. Explicit non-actions

No schema-v2 code, migration, SQL function, EIP-712 change, browser code, registrar API integration, credential, Auth-Code workflow, transfer request, registrant change, DNS mutation, paid API call, production write/deployment, Safe transaction, wallet signing, or fund movement was performed for this plan.
