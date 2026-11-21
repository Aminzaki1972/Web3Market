import { calculateW3MDisputeRefundFunding, type W3MDisputeRefundFundingInput } from "./dispute-refund-commission.ts";
function evaluate(overrides: Partial<W3MDisputeRefundFundingInput> = {}) {
  return calculateW3MDisputeRefundFunding({ originalAgreedDealValue: "100", authorizedBuyerRefundAmount: "50", signedPlatformFeeAmount: "7.5", confirmedFundedAmount: "100", confirmedSafeBalance: "100", ...overrides });
}
Deno.test("allocates confirmed funding across buyer, seller and signed platform fee", () => {
  const r=evaluate();
  if(!r.valid||r.buyerRefundAmount!=="50"||r.platformFeeAmount!=="7.5"||r.sellerPayoutAmount!=="42.5"||r.requiredSafeBalance!=="100") throw new Error("Expected exact three-party allocation.");
});
Deno.test("uses the signed policy fee instead of recalculating commission from refund amount",()=>{
  const r=evaluate({authorizedBuyerRefundAmount:"80",signedPlatformFeeAmount:"7.5"});
  if(!r.valid||r.platformFeeAmount!=="7.5"||r.sellerPayoutAmount!=="12.5") throw new Error("Signed fee must remain unchanged while seller receives the remainder.");
});
Deno.test("allows zero seller payout when buyer refund and signed fee use all deal funding",()=>{
  const r=evaluate({authorizedBuyerRefundAmount:"92.5"});
  if(!r.valid||r.sellerPayoutAmount!=="0"||r.platformFeeAmount!=="7.5") throw new Error("Zero seller remainder should be a valid fully allocated decision.");
});
Deno.test("honors a signed fee amount whose commission basis is not the full deal amount",()=>{
  const r=evaluate({authorizedBuyerRefundAmount:"50",signedPlatformFeeAmount:"3.75"});
  if(!r.valid||r.platformFeeAmount!=="3.75"||r.sellerPayoutAmount!=="46.25") throw new Error("Refund allocation must use the exact fee amount in signed deal terms, not recalculate from full deal value.");
});
Deno.test("rejects a buyer refund that would consume the platform fee",()=>{
  const r=evaluate({authorizedBuyerRefundAmount:"100"});
  if(r.valid||!r.issues.includes("BUYER_REFUND_AND_PLATFORM_FEE_EXCEED_CONFIRMED_FUNDING")) throw new Error("Buyer refund cannot displace the signed platform fee.");
});
Deno.test("rejects an unbound funding amount and insufficient Safe balance",()=>{
  const a=evaluate({confirmedFundedAmount:"99"});
  const b=evaluate({confirmedSafeBalance:"99.99"});
  if(a.valid||!a.issues.includes("CONFIRMED_FUNDING_DOES_NOT_MATCH_ORIGINAL_DEAL_VALUE")||b.valid||!b.issues.includes("SAFE_BALANCE_INSUFFICIENT_FOR_THREE_PARTY_ALLOCATION")) throw new Error("Funding and balance bindings must fail closed.");
});
Deno.test("preserves exact 18-decimal arithmetic",()=>{
  const r=evaluate({originalAgreedDealValue:"100.000000000000000001",authorizedBuyerRefundAmount:"50.000000000000000001",signedPlatformFeeAmount:"7.5",confirmedFundedAmount:"100.000000000000000001",confirmedSafeBalance:"100.000000000000000001"});
  if(!r.valid||r.sellerPayoutAmount!=="42.5") throw new Error("Expected exact decimal remainder.");
});
Deno.test("rejects malformed or over-precision amounts",()=>{
  const a=evaluate({originalAgreedDealValue:"1e2"});
  const b=evaluate({signedPlatformFeeAmount:"1.0000000000000000001"});
  if(a.valid||!a.issues.includes("AMOUNT_FORMAT_INVALID")||b.valid||!b.issues.includes("AMOUNT_FORMAT_INVALID")) throw new Error("Malformed amounts must fail closed.");
});
