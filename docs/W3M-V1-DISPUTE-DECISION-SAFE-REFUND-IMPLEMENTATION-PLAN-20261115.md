# W3M Protocol V1 — Dispute Decision and Safe-only Refund Implementation Plan

Date: 2026-11-15
Scope: isolated V1 branch only. Planning artifact; not a production migration or authorization to deploy.

## 1. Verified current state

- `open_deal_dispute(uuid,text)` is an authenticated participant-only RPC. It locks the deal row, inserts one dispute, sets `deals.status='disputed'` and `deals.dispute_status='open'`, and writes `dispute_opened`.
- `deal_disputes` currently uses the statuses `open | under_review | resolved | cancelled`, one dispute per deal, and has no authenticated participant UPDATE policy.
- `deal_multisig_transactions.action` includes `refund_to_buyer`, but an enum/check value is not an implemented refund workflow.
- The current Safe finalizer is deliberately seller-release-specific: it requires `action='release_to_seller'`, verifies exactly two USDT transfers (seller net + platform fee), then completes the deal and transfers project ownership.
- Existing independent-session tests now exercise the actual finalizer against dispute opening, signer revocation, project ownership changes, report appends, and evidence appends. The focused legacy dispute concurrency test is not a substitute for those finalizer tests.
- The owner-approved Arabic 20-article agreement is committed at `docs/legal/W3M-DEAL-AGREEMENT-AR-V1.0.md` (document ID `W3M-AGREEMENT`, version `1.0`, SHA-256 `721aaabcef891b8cdd43cdc34e1980f2166ce32282162d927da942ef8ec10531`) and is integrated into the isolated EIP-712 acceptance flow under Issue #192. On 2026-11-21, the owner explicitly approved the executable V1 allocation rule: preserve the exact `feeAmount` from the immutable signed release policy, refund the buyer's adjudicated amount, and pay the seller the remaining non-negative balance. This approval supersedes the earlier 2026-11-16 assumption that the fee must always be recomputed as 7.5% of the full original deal value. It does not modify the V1.0 legal document/hash or constitute final independent legal review or jurisdiction-specific enforceability; a new legal addendum/version and both-party acceptance remain necessary before applying clarified wording to future deals.

## 1A. Read-only live-schema inventory (2026-11-15)

The connected production schema was inspected read-only to avoid designing against guessed columns or policies. No rows were modified and no migration was applied.

- `deals`: has `status` including `disputed`, `dispute_status` values `none | open | under_review | resolved_buyer | resolved_seller | closed`, `payment_status`, `payment_tx_hash`, `funded_at`, `chain_id`, `safe_address`, `token_contract`, `expected_amount`, and locked fee fields.
- `deal_disputes`: has `id, deal_id, opened_by, reason, evidence jsonb, status, resolution, resolved_by, resolved_at`; allowed dispute statuses are `open | under_review | resolved | cancelled`; a unique index enforces one dispute per deal.
- RLS currently permits authenticated participants to INSERT disputes and permits participants/admins to SELECT them; no participant UPDATE policy was found. This supports a server-only decision path rather than browser-side updates.
- `deal_multisig_transactions`: has the `refund_to_buyer` action value, amount, chain/Safe address, nonce, destination, calldata, operation, gas fields, Safe transaction hash, status, signatures, and confirmations. Its current RLS is participant SELECT only; no working refund RPC was identified.
- `deal_release_policies`: stores the locked 7.5% fee, fee amount, seller net, platform wallet, Safe, token contract, chain, and Safe nonce.
- `blockchain_transactions`: has chain ID, tx hash, transaction type, amount, token symbol, from/to, status, block number, confirmation timestamp and metadata; a partial unique index permits one `transaction_type='payment'` record per deal. It does not have a first-class token-contract column, so refund eligibility must independently verify the deal's configured token contract and on-chain receipt rather than trusting `token_symbol` or metadata alone.
- `deal_messages`, `deal_assets`, `deal_events`, and `deal_audit_logs` are available as existing deal evidence/audit sources. Evidence references must be checked against the same deal and the actor's permitted scope.
- Existing deal-state trigger permits `disputed -> in_progress | completed | cancelled`; the dispute status column has separate values. The new RPC must update both vocabularies consistently and must not bypass the fee-lock or sensitive-field triggers.
- The isolated V1 seller finalizer now allows parent `deals.dispute_status` only in `none | resolved_seller`; a disputed seller release additionally requires an immutable decision row for that exact deal/dispute proving `seller_wins`. `resolved_buyer` and generic `closed` states block seller release. Do not map a seller-win result to generic `closed` merely to bypass the gate. The dispute row should use its allowed status `resolved` and store `buyer_wins | seller_wins` in `resolution`; the parent deal should use `resolved_buyer | resolved_seller`. Keep the deal in `disputed` while the buyer refund is pending; only the verified refund finalizer should move it to `cancelled`. A seller-win deal remains blocked until the seller-release finalizer verifies the persisted seller-win decision.
- `public.is_admin()` delegates to `private.support_is_admin()`, which checks the authenticated user's `profiles.role='admin'`. A decision endpoint must still verify the session and invoke the server-side admin check; a browser-supplied role is never authority.

Implementation consequence: keep decision authorization and immutable decision persistence separate from Safe refund request creation and receipt finalization. Treat confirmed payment records as candidate funding evidence only after cross-checking their tx hash, chain, exact token contract, Safe recipient, amount, canonical receipt and confirmations.

## 2. Non-negotiable V1 rules

1. No independent escrow contract. Deal funds and any refund request remain Safe-only.
2. No browser-supplied decision authority, buyer wallet, refund recipient, Safe owner list, threshold, nonce, token address, or amount is trusted.
3. A dispute blocks seller release until an authorized decision is persisted and the permitted Safe path is completed.
4. Decision records and audit events are append-only; conflicting decisions fail closed.
5. Buyer refund recipient is derived from the verified buyer account/wallet binding on the server.
6. Full/partial refund amounts must be bounded by confirmed funded balance and exact approved deal asset/network.
7. Platform commission is never silently waived. For a buyer-win allocation, use the exact platform `feeAmount` already bound into the immutable signed release policy; do not recalculate it from the refund amount or assume it must equal 7.5% of the full deal value. Derive seller payout as the remaining funded balance after buyer refund and platform fee.
8. No live wallet signing, funds movement, production migration, merge, or deployment during this implementation phase.

## 3. Proposed server-side components

### A. Decision authorization and immutable decision record

Implement a server-authorized decision service/RPC that:
- derives the actor from the verified server session and an explicit administrator permission check;
- locks the active `deal_disputes` row and parent `deals` row in one documented lock order;
- accepts only enumerated outcomes: buyer wins or seller wins;
- requires a bounded reason and references to the evidence/messages already stored for that dispute;
- persists decision ID, dispute/deal IDs, outcome, decision-maker, server timestamp, exact signed terms version/hash, the active prior deal/dispute state, canonical payload hash, and prior-state reference;
- rejects duplicate/conflicting decisions and records an append-only audit event;
- transitions dispute/deal status atomically, without allowing participants to update the decision directly.

Do not add a new user-facing appeal or arbitration feature in V1 unless separately approved.

### A1. Decision table and RPC contract (implementation target)

Create an append-only `w3m_deal_dispute_decisions` table with:
- `id` UUID primary key and `dispute_id` UNIQUE (one authoritative decision per dispute);
- `deal_id`, `outcome` constrained to `buyer_wins | seller_wins`, bounded `reason`, and canonical `evidence_refs` JSONB;
- `decided_by`, server-generated `decided_at`, exact `terms_version_id`, `terms_version`, and `terms_hash`;
- prior deal/dispute state fields, canonical payload JSONB, and lowercase 64-character SHA-256 `decision_hash`.

Enable RLS, revoke direct participant writes, and add a trigger rejecting UPDATE/DELETE/TRUNCATE. The only write path is the service-role-only `w3m_admin_decide_deal_dispute` RPC called by the new authenticated Edge Function `w3m-protocol-v1-dispute-decision`. The Edge Function verifies the bearer session and checks the existing `profiles.role='admin'` authority; the RPC independently sets the verified session subject and calls the existing `public.is_admin()` / `private.support_is_admin()` policy before writing.

RPC lock order must be `deal_disputes FOR UPDATE` then `deals FOR UPDATE`. The existing row-level dispute mutation trigger locks the child row before acquiring the parent deal lock; matching that effective order avoids a child/parent deadlock. The Safe finalizer locks only the parent deal and deliberately does not lock child dispute rows.Production read-only inspection confirmed `pgcrypto 1.3` is installed in the `extensions` schema; use the fully qualified `extensions.digest(..., 'sha256')` in the SQL implementation and do not alter/pin the extension version. The SQL RPC is the authority for evidence snapshots, canonical JSONB serialization, and the persisted decision hash; it must compute and persist these atomically while holding the deal/dispute/evidence locks. The TypeScript canonical builder is a deterministic reference and validation layer, not a substitute for the database transaction or its content-hash revalidation. Revalidate that the deal and dispute are active and consistently disputed, no prior decision exists, both parties accepted the latest immutable terms version, and every evidence reference belongs to the same deal. Supported evidence source keys are `deal_message`, `deal_asset`, `deal_event`, and `deal_audit_log`, mapped to `deal_messages`, `deal_assets`, `deal_events`, and `deal_audit_logs`. The RPC stores a full immutable JSONB snapshot and its server-computed SHA-256 content hash for each referenced record in the canonical decision payload.

The RPC updates the dispute row to `status='resolved'`, stores `resolution='buyer_wins'|'seller_wins'`, and updates the parent `deals.dispute_status` to `resolved_buyer | resolved_seller`. Keep `deals.status='disputed'` until the corresponding Safe settlement is chain-confirmed. The RPC returns the immutable decision ID/hash and exact resulting states; repeated identical calls may return the same decision as an idempotent replay, while a conflicting outcome must fail.

### B. Buyer-win Safe refund request

For a buyer-win decision:
- derive buyer and seller wallets, the signed platform fee, and verified funded balance from persisted server-side deal/payment records;
- validate chain ID 56, the configured official USDT contract, the deal's Safe address, current Safe owners/threshold, current nonce, and the exact transfer payload;
- create a `deal_multisig_transactions` row with action `refund_to_buyer` and status `awaiting_signatures`, then `signed`, `submitted`, and `confirmed` only as the Safe lifecycle advances;
- bind the request to decision ID, all three recipients and amounts (buyer refund, seller payout, platform fee), exact token, Safe nonce, Safe transaction hash, and immutable decision hash;
- require the configured Safe signatures and normal Safe execution process; never broadcast or sign from the decision endpoint.

Reject zero/negative amounts, amounts exceeding verified refundable balance, wrong recipient/token/network, stale nonce/owner/threshold, duplicate requests, and any mismatch between decision and transfer payload.

### C. Receipt verification and atomic refund finalization

Do not reuse the seller-release finalizer by weakening its seller/platform transfer assumptions. Implement a separate refund finalization path or a carefully discriminated shared internal verifier with separate, exhaustive action-specific invariants.

Before finalizing, independently verify:
- canonical BNB Chain receipt and configured confirmation depth;
- successful Safe execution event for the expected Safe transaction hash;
- exact token contract and the three distinct recipients: buyer, seller, and platform;
- the exact approved three-transfer set: buyer refund + seller payout + signed platform-fee amount, with no extra, duplicate, or ambiguous transfers;
- no reorg/receipt mismatch, duplicate transfer log, or conflicting prior finalization.

One database transaction must then mark the Safe transaction confirmed, record tx/receipt references, resolve the dispute/deal to the buyer outcome, update the refund state, and append immutable audit events. Replaying the same verified tx must be idempotent; a different tx or payload must fail closed.

### C1. Atomic buyer-refund finalization RPC contract (implementation pending)

The isolated branch now contains the SQL finalization RPC and append-only receipt ledger, plus the matching TypeScript receipt verifier and persistence boundary. This remains an isolated implementation pending successful CI and review; it is not deployed.

- RPC name: `public.w3m_finalize_buyer_refund`; execute permission must be revoked from `PUBLIC`, `anon`, and `authenticated`, and granted only to `service_role`.
- Adapter arguments: `p_actor_id`, `p_deal_id`, `p_request_id`, `p_decision_id`, `p_decision_hash`, `p_terms_hash`, `p_safe_tx_hash`, `p_broadcast_tx_hash`, `p_verified_receipt`, and `p_server_authorization`. The RPC must not trust these values merely because the adapter sent them; it must validate every binding against locked database rows.
- The receipt ledger is the append-only `w3m_buyer_refund_receipts` table with one unique finalization per request and a unique broadcast transaction hash. It stores immutable request/deal/dispute/decision IDs, Safe transaction hash, broadcast hash, canonical block number/hash, confirmation count, exact token/Safe/three-recipient allocation facts, and server-recorded timestamp. RLS is enabled and direct browser-role access is revoked.
- Lock order must be documented and consistent with the existing refund request/SIGN path: parent deal, dispute/decision, immutable refund request, linked Safe transaction, then signature rows/receipt ledger. Revalidate the buyer-win decision hash and exact terms hash, deal remains disputed with `resolved_buyer`, request is the sole request for that decision, Safe transaction action is `refund_to_buyer`, transaction is `signed` or `submitted`, and exactly two distinct signatures belong to two of the three owners in the immutable 2-of-3 request snapshot.
- Validate the server attestation's BNB Chain ID 56, successful receipt status, canonical block reference and confirmation depth, outer transaction recipient equals the expected Safe, Safe `ExecutionSuccess` for the exact Safe transaction hash, exact USDT contract, exact buyer refund transfer, exact seller payout transfer, exact platform fee amount from the signed release policy, and absence of any extra/duplicate/ambiguous transfers. Bind decision and terms hashes and all exact amounts to the immutable request/decision/terms.
- In one transaction, insert the immutable receipt-ledger row, set the linked `deal_multisig_transactions` row to `confirmed` and persist the broadcast hash, transition the parent deal from `disputed` to `cancelled` with dispute status `closed`, and append an audit event. Do not change project ownership or mark the project sold on a buyer-win refund. Do not UPDATE the immutable refund request or signature rows; the request's `status` column is its creation-time snapshot, while the linked Safe transaction is the live lifecycle state.
- Same request + same broadcast hash + identical verified receipt must return an idempotent replay. A different hash, receipt, block binding, decision, or transfer set for an already-finalized request must fail closed without changing any row.
- Expected RPC response: `finalized=true`, exact `request_id` and `deal_id`, `status='confirmed'`, `idempotent_replay`, `receipt_id`, and exact `broadcast_tx_hash`. This matches the current isolated TypeScript adapter contract.

The immutable decision schema now records `buyer_refund_amount`, `seller_payout_amount`, and `platform_fee_amount`. The decision RPC derives seller payout from the confirmed deal amount and the exact signed `releasePolicy.feeAmount`; the buyer refund is the adjudicated amount. The request builder, Safe MultiSend encoder, request RPC, signature registry, receipt verifier, and finalization RPC must all bind the same three transfers and require `buyer refund + seller payout + platform fee = confirmed funded amount`, while requiring the total not to exceed the Safe balance. The signed fee amount is authoritative; no code path may recompute the fee from the buyer refund or silently substitute a full-original-value formula. A zero seller residual is permitted and is represented by a zero-value seller transfer so the exact three-recipient allocation remains explicit.

This is a design contract only. The RPC, ledger, SQL fixture/tests, concurrency tests, and composed Edge Function must be implemented and pass disposable PostgreSQL CI before this path is usable. No production schema change is authorized.

### D. Seller-win outcome

Resolve/close the dispute without creating a buyer refund. Any subsequent seller release must still pass the existing seller-release finalizer and all acquisition, agreement, signer, Safe, and evidence gates. The dispute decision must not directly release funds.

## 4. Required test matrix

- unauthenticated and non-admin decision attempts;
- non-participant and non-active dispute;
- duplicate and conflicting decisions;
- invalid decision reason and missing evidence references;
- buyer wallet missing/unverified or changed after decision;
- full refund and partial refund bounds against confirmed funded balance;
- zero, negative, over-funded, wrong-recipient, wrong-token, wrong-chain amounts;
- stale Safe nonce, owners, threshold, or Safe address;
- invalid/reorged/unconfirmed receipt and wrong Safe execution event;
- duplicate/ambiguous transfer logs and exact amount mismatch;
- replay of same tx and conflicting tx replay;
- concurrency between decision/refund finalization and seller finalization/dispute state changes;
- atomic rollback assertions for every failure;
- seller-win path creates no refund and does not bypass seller release gates.

All race tests must use independent PostgreSQL sessions and the actual RPC/finalizer functions, with committed disposable fixtures and bounded waits.

## 5. Commission/legal blocker

The owner-approved Arabic 20-article agreement is present at `docs/legal/W3M-DEAL-AGREEMENT-AR-V1.0.md`, registered as `W3M-AGREEMENT-V1.0` with SHA-256 `721aaabcef891b8cdd43cdc34e1980f2166ce32282162d927da942ef8ec10531`. The isolated EIP-712 acceptance flow binds the canonical document version/hash. The owner's 2026-11-16 commission-base decision is a subsequent material clarification and is not covered by the old V1.0 hash or prior acceptances; create a new immutable version/addendum and obtain both parties' acceptance for future deals before using the clarified rule. This does not establish final independent legal review, jurisdiction-specific enforceability, production activation, or signatures by actual deal parties.

The owner has now explicitly decided (recorded on Issue #195 on 2026-11-16) that the 7.5% Web3Market commission is calculated on the **original agreed deal value**, for both full and partial buyer-refund outcomes, and is deducted from funds held in the deal Safe rather than collected separately from the seller. The commission base does not shrink with the refund amount.

Canonical arithmetic rule:
- `commission_base = original_agreed_deal_value` from the immutable, signed deal terms / locked deal amount; never use the refund amount, seller residual, or post-dispute balance as the base.
- `platform_fee = round(commission_base * 7.5 / 100, 18)`, using the same exact decimal precision and rounding convention already enforced by the V1 release policy.
- Calculate and bind this fee once to the original deal terms. Full and partial refunds do not prorate, waive, or recalculate it.
- The buyer refund amount remains a separately authorized amount in the immutable dispute decision; do not infer it from the commission formula.
- Preserve the agreement's distinction between a full refund and a partial refund. A full refund of the original deal value plus the fixed 7.5% fee requires a confirmed Safe balance sufficient for both amounts (for example, a 100 USDT refund plus 7.5 USDT fee requires at least 107.5 USDT). If the Safe contains only the original 100 USDT, do not silently relabel a 92.5 USDT net payment as a "full refund"; fail closed until the authorized decision/settlement and the new signed agreement wording resolve the allocation.
- The exact Safe transfer set must account for the fixed platform fee and the approved buyer refund (and any separately authorized seller residual, if applicable) without exceeding the confirmed Safe-held balance. If the decision, signed terms, or available balance cannot support the exact allocation, fail closed and create no Safe request.
- Do not alter the existing seller-release validator's exact two-transfer invariants to accommodate refunds. Buyer refunds require their own action-specific validator and tests.

Agreement/version gate:
- The currently approved `W3M-AGREEMENT-V1.0` text and SHA-256 remain immutable; its Article 5 currently leaves the commission base to deal details and does not yet state this newly approved original-value rule explicitly.
- Before this rule is used for a newly signed deal, publish a new immutable agreement version or explicit signed addendum, compute its new SHA-256, bind it into the EIP-712 terms flow, and require both parties to accept that exact version/hash.
- Do not rewrite the V1.0 file in place or claim old signatures cover the amendment. Existing deals remain governed by their own exact signed terms; do not retroactively change them without valid agreement by the parties.

## 6. Implementation order

1. Finish the current isolated CI run and resolve any failures.
2. Inventory exact live-schema definitions for disputes, messages/evidence, wallet bindings, funded payment records, multisig transaction constraints, audit triggers, and RLS.
3. Design and review the decision schema/RPC lock order; add migration and rollback only to the isolated branch.
4. Add decision authorization and immutable-decision tests.
5. Add buyer refund request builder and payload-binding tests.
6. Add independent Safe receipt verification and action-specific refund finalizer tests.
7. Add full/partial refund and concurrency tests.
8. Re-run complete isolated CI, migration ordering checks, static security review, and consistency review.
9. Keep PR #190 Draft and unmerged until all V1 completion gates are met.

## 7. Current status

The owner-approved Arabic V1.0 agreement and SHA-256 registry are committed; Issue #192 is complete on the isolated branch. For Issue #195, the immutable decision table, service-role-only decision RPC, admin-only Edge Function, evidence snapshots/content hashes, latest-terms and both-party acceptance checks, and seller-wins-only Safe release gate are implemented on the isolated branch. The decision/schema CI and migration checks passed in prior run #1602. The buyer-refund request builder, persistence adapter, admin-only request boundary, atomic request RPC, refund-specific append-only signature registry/RPC, authenticated SIGN boundary, canonical BNB Safe receipt verifier, receipt-finalization HTTP boundary, and strict finalization persistence adapter now exist as isolated components with tests. The finalization boundary requires two distinct signer wallets to be members of the live three-owner Safe snapshot and enforces the 2-of-3 threshold before accepting a verified receipt. The remaining critical gap is the database RPC `w3m_finalize_buyer_refund` and its immutable receipt/finalization ledger, plus the composed Edge Function that reloads fresh DB/BNB context and wires authentication, Safe/signature verification, receipt verification, and the atomic RPC. The request/signature/receipt modules are not yet end-to-end composed or connected to Deal Room UI; the admin dispute review/refund UI remains pending. The request row is intentionally append-only and its initial `status` is not advanced; current signing state is carried by the linked Safe transaction, and the eventual finalizer must preserve the immutable request row while atomically confirming the transaction and recording a separate immutable receipt result. The commission base is the original agreed deal value, but the new agreement version/addendum and both-party acceptance are still required for future deals; insufficient or ambiguous Safe balance remains fail-closed. The Deal Room now dynamically loads the EIP-712 agreement client, displays the exact Arabic legal document and canonical structured terms for review, checks the verified connected wallet on BNB Chain, and submits the typed signature through the agreement Edge Function; the isolated test that rejects legacy timestamp-only consent passed. CI run #1706 completed successfully (95/95 steps), including TypeScript/unit tests, disposable PostgreSQL migration application, and timestamp-ordered migration replay on a second disposable database. The finalization persistence adapter was then strengthened to revalidate the fixed 7.5% allocation against its pinned expectation; latest full run #1713 also completed successfully (95/95 steps), including that adapter change and both disposable PostgreSQL migration checks. No production migration, merge, deployment, wallet signing, or fund movement has occurred.
