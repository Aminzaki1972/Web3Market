# W3M V1 — NiceNIC Registrant Identity Fail-Closed Review

Date: 2026-11-27
Branch: `w3m-v1-continuation-20261126`
Status: defensive code change; no live provider credentials or API writes used

## Finding

The NiceNIC adapter reads domain details and account membership. Its seller, transfer-confirmation, and buyer event constructors also accepted caller-provided booleans such as `registrantIdentityMatched: true` and a caller-provided record ID. The pure seller verifier likewise accepted a boolean and could return `SELLER_CONTROL_VERIFIED`.

Those values do not independently prove that the registrant is the Web3Market seller or buyer. A hash of the supplied values does not upgrade their trustworthiness. The adapter therefore risked promoting account-level membership into identity and ownership evidence.

## V1 hardening

- NiceNIC account membership and domain details remain read-only observations.
- `verifyNiceNicSellerControl` can no longer return `SELLER_CONTROL_VERIFIED`; it returns `REGISTRANT_IDENTITY_UNVERIFIED` after account/domain/status checks.
- Seller, buyer, and transfer-confirmation event constructors fail closed until trusted registrant identity proof verification is integrated.
- NiceNIC `verifyBuyerControl` capability is now false. `readDomainDetails` and `readAccountMembership` remain available.
- No other registrar capabilities were enabled. All write, transfer, registrant-change, and DNS mutation capabilities remain false.
- Tests now assert that caller-supplied true booleans cannot produce ownership/transfer events.

## Required future verifier

A server-side identity-verification service must independently verify registrant identity, issue a source-backed proof record, bind it to exact FQDN + deal + party + role, enforce freshness/revocation, and allow only the trusted server evidence composer to consume it. A record ID supplied by the browser or a boolean flag is never sufficient.

## Explicit non-actions

No NiceNIC credentials, real API calls, registrar write scopes, Auth-Codes, domain transfer, Change of Registrant, DNS mutation, database migration, schema-v2 change, production write, deployment, Safe action, or paid operation was performed.
