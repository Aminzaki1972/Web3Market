// W3M Protocol V1 — buyer-refund Safe payload validator.
// Deliberately separate from seller-release validation. The caller must decode
// the actual Safe/MultiSend calldata with a trusted ABI decoder first.
export interface DecodedSafeRefundCall {
  operation: number;
  to: string;
  value: string;
  method: string;
  recipient?: string;
  amount?: string; // token base units
}

export interface SafeRefundPayloadInput {
  chainId: number;
  safeAddress: string;
  expectedSafeAddress: string;
  outerTo: string;
  expectedMultiSendCallOnly: string;
  outerOperation: number;
  outerValue: string;
  tokenAddress: string;
  expectedTokenAddress: string;
  buyerWallet: string;
  sellerWallet: string;
  platformWallet: string;
  originalDealAmount: string; // token base units from immutable signed terms
  buyerRefundAmount: string; // separately authorized by immutable dispute decision
  sellerPayoutAmount: string; // explicit remainder from immutable dispute decision
  confirmedFundedAmount: string; // canonical confirmed funding for this deal
  platformFeeAmount: string; // fee amount from immutable signed release policy
  signedPlatformFeeAmount: string; // independently loaded from immutable signed terms
  confirmedSafeBalance: string;
  calls: DecodedSafeRefundCall[];
}

export interface SafeRefundPayloadDecision {
  valid: boolean;
  issues: string[];
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const UINT = /^(0|[1-9][0-9]*)$/;

function sameAddress(a: string, b: string): boolean {
  return ADDRESS.test(a || "") && ADDRESS.test(b || "") && a.toLowerCase() === b.toLowerCase();
}
function validUint(value: string): boolean {
  return UINT.test(value || "");
}

/**
 * Validates the exact three Safe MultiSend token transfers: buyer refund,
 * seller payout and signed platform fee. It does not sign, submit, or finalize.
 * originalDealAmount must already be verified against the signed deal terms.
 */
export function validateSafeRefundPayload(input: SafeRefundPayloadInput): SafeRefundPayloadDecision {
  const issues: string[] = [];
  if (input.chainId !== 56) issues.push("CHAIN_NOT_APPROVED");
  if (!sameAddress(input.safeAddress, input.expectedSafeAddress)) issues.push("SAFE_ADDRESS_MISMATCH");
  if (!sameAddress(input.outerTo, input.expectedMultiSendCallOnly)) issues.push("MULTISEND_TARGET_MISMATCH");
  if (input.outerOperation !== 1) issues.push("OUTER_OPERATION_MUST_BE_DELEGATECALL");
  if (!validUint(input.outerValue) || input.outerValue !== "0") issues.push("OUTER_NATIVE_VALUE_NOT_ZERO");
  if (!sameAddress(input.tokenAddress, input.expectedTokenAddress)) issues.push("TOKEN_ADDRESS_MISMATCH");
  if (!ADDRESS.test(input.buyerWallet || "")) issues.push("BUYER_WALLET_INVALID");
  if (!ADDRESS.test(input.sellerWallet || "")) issues.push("SELLER_WALLET_INVALID");
  if (!ADDRESS.test(input.platformWallet || "")) issues.push("PLATFORM_WALLET_INVALID");
  if ([input.buyerWallet, input.sellerWallet, input.platformWallet].every((wallet) => typeof wallet === "string" && ADDRESS.test(wallet)) &&
      new Set([input.buyerWallet.toLowerCase(), input.sellerWallet.toLowerCase(), input.platformWallet.toLowerCase()]).size !== 3) {
    issues.push("REFUND_RECIPIENTS_MUST_BE_DISTINCT");
  }

  const amounts = [
    input.originalDealAmount,
    input.buyerRefundAmount,
    input.sellerPayoutAmount,
    input.confirmedFundedAmount,
    input.platformFeeAmount,
    input.signedPlatformFeeAmount,
    input.confirmedSafeBalance,
  ];
  if (amounts.some((value) => !validUint(value))) {
    issues.push("AMOUNT_FORMAT_INVALID");
  } else {
    const original = BigInt(input.originalDealAmount);
    const refund = BigInt(input.buyerRefundAmount);
    const seller = BigInt(input.sellerPayoutAmount);
    const funded = BigInt(input.confirmedFundedAmount);
    const fee = BigInt(input.platformFeeAmount);
    const signedFee = BigInt(input.signedPlatformFeeAmount);
    const balance = BigInt(input.confirmedSafeBalance);
    if (original <= 0n) issues.push("ORIGINAL_DEAL_AMOUNT_INVALID");
    if (refund <= 0n) issues.push("BUYER_REFUND_AMOUNT_INVALID");
    if (funded <= 0n) issues.push("CONFIRMED_FUNDED_AMOUNT_INVALID");
    if (funded !== original) issues.push("CONFIRMED_FUNDING_DOES_NOT_MATCH_ORIGINAL_DEAL_AMOUNT");
    if (refund > funded) issues.push("BUYER_REFUND_EXCEEDS_CONFIRMED_FUNDED_AMOUNT");
    if (seller < 0n || fee < 0n || fee !== signedFee) issues.push("ALLOCATION_DOES_NOT_MATCH_SIGNED_DECISION_AND_TERMS");
    if (refund + seller + fee !== funded) issues.push("THREE_PARTY_ALLOCATION_DOES_NOT_RECONCILE_TO_CONFIRMED_FUNDING");
    if (funded > balance) issues.push("SAFE_BALANCE_INSUFFICIENT_FOR_THREE_PARTY_ALLOCATION");
  }

  if (!Array.isArray(input.calls) || input.calls.length !== 3) {
    issues.push("MULTISEND_MUST_CONTAIN_EXACTLY_BUYER_SELLER_AND_PLATFORM_TRANSFERS");
  } else {
    const buyerCalls = input.calls.filter((call) =>
      call.method === "transfer" &&
      sameAddress(call.to, input.expectedTokenAddress) &&
      sameAddress(call.recipient || "", input.buyerWallet) &&
      call.amount === input.buyerRefundAmount
    );
    const sellerCalls = input.calls.filter((call) =>
      call.method === "transfer" && sameAddress(call.to, input.expectedTokenAddress) &&
      sameAddress(call.recipient || "", input.sellerWallet) && call.amount === input.sellerPayoutAmount
    );
    const feeCalls = input.calls.filter((call) =>
      call.method === "transfer" &&
      sameAddress(call.to, input.expectedTokenAddress) &&
      sameAddress(call.recipient || "", input.platformWallet) &&
      call.amount === input.platformFeeAmount
    );

    for (const call of input.calls) {
      if (call.operation !== 0) issues.push("INNER_OPERATION_MUST_BE_CALL");
      if (!validUint(call.value) || call.value !== "0") issues.push("INNER_NATIVE_VALUE_NOT_ZERO");
      if (call.method !== "transfer") issues.push("UNEXPECTED_INNER_METHOD");
      if (!sameAddress(call.to, input.expectedTokenAddress)) issues.push("UNEXPECTED_INNER_TOKEN");
      if (!call.recipient || !ADDRESS.test(call.recipient)) issues.push("INNER_RECIPIENT_INVALID");
      if (!validUint(call.amount || "")) issues.push("INNER_AMOUNT_INVALID");
    }
    if (buyerCalls.length !== 1) issues.push("EXACT_BUYER_REFUND_TRANSFER_MISSING_OR_DUPLICATED");
    if (sellerCalls.length !== 1) issues.push("EXACT_SELLER_PAYOUT_TRANSFER_MISSING_OR_DUPLICATED");
    if (feeCalls.length !== 1) issues.push("EXACT_PLATFORM_FEE_TRANSFER_MISSING_OR_DUPLICATED");
  }

  return { valid: issues.length === 0, issues: [...new Set(issues)] };
}
