// W3M Protocol V1 — exact three-party dispute allocation arithmetic.
// The platform fee is loaded from the immutable signed release policy; this module
// never recomputes or changes the deal's commission basis.
const SCALE = 10n ** 18n;
const DECIMAL = /^(0|[1-9][0-9]*)(?:\\.([0-9]{1,18}))?$/;

export interface W3MDisputeRefundFundingInput {
  originalAgreedDealValue: string;
  authorizedBuyerRefundAmount: string;
  signedPlatformFeeAmount: string;
  confirmedFundedAmount: string;
  confirmedSafeBalance: string;
}

export interface W3MDisputeRefundFundingDecision {
  valid: boolean;
  issues: string[];
  feePercent: "7.5";
  platformFeeAmount: string | null;
  buyerRefundAmount: string | null;
  sellerPayoutAmount: string | null;
  confirmedSafeBalance: string | null;
  requiredSafeBalance: string | null;
  unallocatedSafeBalance: string | null;
}

function parseUnits(value: string): bigint {
  if (typeof value !== "string" || !DECIMAL.test(value)) throw new Error("AMOUNT_FORMAT_INVALID");
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * SCALE + BigInt((fraction + "0".repeat(18)).slice(0, 18));
}
function formatUnits(value: bigint): string {
  const whole = value / SCALE;
  const fraction = (value % SCALE).toString().padStart(18, "0").replace(/0+$/, "");
  return fraction ? whole.toString() + "." + fraction : whole.toString();
}

/**
 * Allocates confirmed deal funding to buyer, seller and platform. The signed
 * policy fee is immutable; seller receives the exact non-negative remainder.
 * Extra Safe funds outside this deal allocation remain untouched.
 */
export function calculateW3MDisputeRefundFunding(
  input: W3MDisputeRefundFundingInput,
): W3MDisputeRefundFundingDecision {
  const result: W3MDisputeRefundFundingDecision = {
    valid: false, issues: [], feePercent: "7.5", platformFeeAmount: null,
    buyerRefundAmount: null, sellerPayoutAmount: null, confirmedSafeBalance: null,
    requiredSafeBalance: null, unallocatedSafeBalance: null,
  };
  let original: bigint, refund: bigint, fee: bigint, funded: bigint, balance: bigint;
  try {
    original = parseUnits(input.originalAgreedDealValue);
    refund = parseUnits(input.authorizedBuyerRefundAmount);
    fee = parseUnits(input.signedPlatformFeeAmount);
    funded = parseUnits(input.confirmedFundedAmount);
    balance = parseUnits(input.confirmedSafeBalance);
  } catch (error) {
    result.issues.push(error instanceof Error ? error.message : "AMOUNT_FORMAT_INVALID");
    return result;
  }
  if (original <= 0n) result.issues.push("ORIGINAL_DEAL_VALUE_MUST_BE_POSITIVE");
  if (refund <= 0n) result.issues.push("BUYER_REFUND_MUST_BE_POSITIVE");
  if (fee < 0n) result.issues.push("SIGNED_PLATFORM_FEE_MUST_NOT_BE_NEGATIVE");
  if (funded <= 0n) result.issues.push("CONFIRMED_FUNDED_AMOUNT_MUST_BE_POSITIVE");
  if (balance < 0n) result.issues.push("SAFE_BALANCE_MUST_NOT_BE_NEGATIVE");
  if (refund > funded) result.issues.push("BUYER_REFUND_EXCEEDS_CONFIRMED_FUNDED_AMOUNT");
  if (fee > funded) result.issues.push("SIGNED_PLATFORM_FEE_EXCEEDS_CONFIRMED_FUNDING");
  if (result.issues.length) return result;

  result.platformFeeAmount = formatUnits(fee);
  result.buyerRefundAmount = formatUnits(refund);
  result.confirmedSafeBalance = formatUnits(balance);
  if (funded !== original) result.issues.push("CONFIRMED_FUNDING_DOES_NOT_MATCH_ORIGINAL_DEAL_VALUE");
  const seller = funded - refund - fee;
  if (seller < 0n) result.issues.push("BUYER_REFUND_AND_PLATFORM_FEE_EXCEED_CONFIRMED_FUNDING");
  const required = refund + fee + (seller > 0n ? seller : 0n);
  result.requiredSafeBalance = formatUnits(required);
  if (required > balance) result.issues.push("SAFE_BALANCE_INSUFFICIENT_FOR_THREE_PARTY_ALLOCATION");
  if (result.issues.length) return result;

  result.sellerPayoutAmount = formatUnits(seller);
  result.unallocatedSafeBalance = formatUnits(balance - required);
  result.valid = true;
  return result;
}
