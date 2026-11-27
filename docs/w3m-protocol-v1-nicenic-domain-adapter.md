# W3M Protocol V1 — NiceNIC Domain Adapter

**Status:** Read-only NiceNIC API v2 adapter and W3M evidence events added to the isolated branch.
**Production impact:** None. No NiceNIC API key was created, requested, stored, or used. No domain/contact/nameserver/transfer operation was issued.

## Verified provider capabilities

NiceNIC's current API v2 documentation lists:
- `domain_list`: paginated domain inventory, including domain name, status, expiry, nameservers, and hold status.
- `info`: domain details including registration/expiry dates, nameservers, and registrant contact fields.
- `change_contact`: changes registrant contact information.
- `transfer`: documented as transfer-in from another registrar.

The API documentation does not currently describe an account-to-account domain push or an outbound transfer endpoint. Therefore W3M does not assume that `change_contact` is a legal ownership transfer and does not call either `change_contact` or `transfer`.

NiceNIC states that API v2 access is available to all NiceNIC users without requiring reseller status or an API setup/annual fee. Paid domain services remain subject to the account's applicable pricing.

## Implementation

- Adapter: `supabase/functions/w3m-acquisition-verification/nicenic-domain-adapter.ts`
- Tests: `supabase/functions/w3m-acquisition-verification/nicenic-domain-adapter.test.ts`

Read-only observations:
1. Authenticate with the account username and API secret in the Authorization header.
2. Read the domain's details.
3. Read the authenticated account's paginated domain inventory.
4. Bind the exact FQDN to the exact connected NiceNIC account.
5. Record listing completeness, active status, and registrar hold state.

These observations establish account-level access only. They do not establish the legal registrant or prove that the account holder is the Web3Market seller or buyer. The adapter does not store registrant names, email addresses, phone numbers, or postal addresses.

## Ownership and transfer evidence — disabled pending trusted verifier

Seller-control, buyer-control, and transfer-confirmation event constructors deliberately fail closed. Earlier versions accepted a caller-provided `registrantIdentityMatched: true` boolean and a record ID; neither proves that a trusted identity verifier actually performed a match. A SHA-256 hash of those caller-supplied values does not make them authoritative.

The NiceNIC registry therefore exposes only `readDomainDetails` and `readAccountMembership`. `verifyBuyerControl` is false, and no NiceNIC account observation can satisfy mandatory ownership/transfer evidence in V1 until a server-side identity-proof verifier is integrated.

Even after that verifier exists, an account-level move must not be described as legal registrant ownership transfer unless the registrar's supported registrant-change process and independent confirmation have also been established. A pending API order or contact update is not final transfer proof.

## Security and operational limits

- API credentials are server-side only; never accept them in browser fields, URLs, logs, or client bundles.
- The API hostname is fixed to `api.nicenic.net`; callers cannot supply an arbitrary URL.
- Only GET read operations are implemented.
- Account inventory pagination is bounded. If the listing is incomplete, absence from the account cannot be used as proof.
- No automatic transfer executor exists because the currently documented API surface does not establish a safe account-to-account transfer operation.
- Cloudflare DNS control is not treated as registrar ownership evidence.

## Next provider requirement

Before enabling automatic domain transfer for NiceNIC, obtain written/provider documentation or an official API endpoint for account-to-account domain push / registrant ownership transfer, including asynchronous completion status and a buyer-side confirmation read. Until then, domain transfer requires the registrar's supported manual process, and W3M must wait for independent post-transfer evidence.
