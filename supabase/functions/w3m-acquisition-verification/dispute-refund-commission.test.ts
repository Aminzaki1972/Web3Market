import { calculateW3MDisputeRefundFunding, type W3MDisputeRefundFundingInput } from "./dispute-refund-commission.ts";
function evaluate(overrides: Partial<W3MDisputeRefundFundingInput> = {}) {
  return calculateW3MDisputeRefundFunding({ originalAgreedDealValue: "100", authorizedBuyerRefundAmount: "50", signedPlatformFeeAmount: "3.75", confirmedFundedAmount: "100", confirmedSafeBalance: "100", ...overrides });
}
Deno.test("allocates confirmed funding using the fixed 50% basis and 7.5% fee", () => {
  const r=evaluate();
  if(!r.valid||r.commissionBasisAmount!=="50"||r.platformFeeAmount!=="3.75"||r.buyerRefundAmount!=="50"||r.sellerPayoutAmount!=="46.25"||r.requiredSafeBalance!=="100") throw new Error("Expected exact three-party allocation using the V1 fixed commission formula.");
});
Deno.test("rejects a legacy fee calculated on the full deal value",()=>{
  const r=evaluate({signedPlatformFeeAmount:"7.5"});
  if(r.valid||!r.issues.includes("SIGNED_PLATFORM_FEE_DOES_NOT_MATCH_FIXED_50_PERCENT_BASIS")) throw new Error("Full-deal 7.5% fee must be rejected.");
});
Deno.test("uses the fixed fee while deriving seller remainder for different partial refunds",()=>{
  const r=evaluate({authorizedBuyerRefundAmount:"80"});
  if(!r.valid||r.platformFeeAmount!=="3.75"||r.sellerPayoutAmount!=="16.25") throw new Error("The signed fixed fee must remain unchanged.");
});
Deno.test("allows zero seller payout when buyer refund and fixed fee use all deal funding",()=>{
  const r=evaluate({authorizedBuyerRefundAmount:"96.25"});
  if(!r.valid||r.sellerPayoutAmount!=="0"||r.platformFeeAmount!=="3.75") throw new Error("Zero seller remainder should be a valid fully allocated decision.");
});
Deno.test("applies the same formula to every deal size",()=>{
  const r=calculateW3MDisputeRefundFunding({originalAgreedDealValue:"200",authorizedBuyerRefundAmount:"100",signedPlatformFeeAmount:"7.5",confirmedFundedAmount:"200",confirmedSafeBalance:"200"});
  if(!r.valid||r.commissionBasisAmount!=="100"||r.platformFeeAmount!=="7.5"||r.sellerPayoutAmount!=="92.5") throw new Error("The same 50% basis and 7.5% rate must scale uniformly.");
});
Deno.test("rejects a buyer refund that would consume the platform fee",()=>{
  const r=evaluate({authorizedBuyerRefundAmount:"100"});
  if(r.valid||!r.issues.includes("BUYER_REFUND_AND_PLATFORM_FEE_EXCEED_CONFIRMED_FUNDING")) throw new Error("Buyer refund cannot displace the fixed platform fee.");
});
Deno.test("rejects an unbound funding amount and insufficient Safe balance",()=>{
  const a=evaluate({confirmedFundedAmount:"99"});
  const b=evaluate({confirmedSafeBalance:"99.99"});
  if(a.valid||!a.issues.includes("CONFIRMED_FUNDING_DOES_NOT_MATCH_ORIGINAL_DEAL_VALUE")||b.valid||!b.issues.includes("SAFE_BALANCE_INSUFFICIENT_FOR_THREE_PARTY_ALLOCATION")) throw new Error("Funding and balance bindings must fail closed.");
});
Deno.test("preserves exact 18-decimal arithmetic and fee rounding",()=>{
  const r=evaluate({originalAgreedDealValue:"100.000000000000000001",authorizedBuyerRefundAmount:"50.000000000000000001",signedPlatformFeeAmount:"3.75",confirmedFundedAmount:"100.000000000000000001",confirmedSafeBalance:"100.000000000000000001"});
  if(!r.valid||r.commissionBasisAmount!=="50.000000000000000001"||r.sellerPayoutAmount!=="46.25") throw new Error("Expected exact decimal allocation with half-up basis rounding.");
});
Deno.test("rejects malformed or over-precision amounts",()=>{
  const a=evaluate({originalAgreedDealValue:"1e2"});
  const b=evaluate({signedPlatformFeeAmount:"1.0000000000000000001"});
  if(a.valid||!a.issues.includes("AMOUNT_FORMAT_INVALID")||b.valid||!b.issues.includes("AMOUNT_FORMAT_INVALID")) throw new Error("Malformed amounts must fail closed.");
});
