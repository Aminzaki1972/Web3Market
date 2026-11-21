import {
  validateSafeRefundPayload,
  type SafeRefundPayloadInput,
} from "./safe-refund-payload-validator.ts";

const SAFE = "0x1111111111111111111111111111111111111111";
const MULTISEND = "0x2222222222222222222222222222222222222222";
const TOKEN = "0x3333333333333333333333333333333333333333";
const BUYER = "0x4444444444444444444444444444444444444444";
const SELLER = "0x6666666666666666666666666666666666666666";
const PLATFORM = "0x5555555555555555555555555555555555555555";
const UNIT = 10n ** 18n;

function input(overrides: Partial<SafeRefundPayloadInput> = {}): SafeRefundPayloadInput {
  return {
    chainId: 56,
    safeAddress: SAFE,
    expectedSafeAddress: SAFE,
    outerTo: MULTISEND,
    expectedMultiSendCallOnly: MULTISEND,
    outerOperation: 1,
    outerValue: "0",
    tokenAddress: TOKEN,
    expectedTokenAddress: TOKEN,
    buyerWallet: BUYER,
    sellerWallet: SELLER,
    platformWallet: PLATFORM,
    originalDealAmount: (100n * UNIT).toString(),
    buyerRefundAmount: (50n * UNIT).toString(),
    sellerPayoutAmount: (425n * UNIT / 10n).toString(),
    confirmedFundedAmount: (100n * UNIT).toString(),
    platformFeeAmount: (75n * UNIT / 10n).toString(),
    signedPlatformFeeAmount: (75n * UNIT / 10n).toString(),
    confirmedSafeBalance: (100n * UNIT).toString(),
    calls: [
      { operation: 0, to: TOKEN, value: "0", method: "transfer", recipient: BUYER, amount: (50n * UNIT).toString() },
      { operation: 0, to: TOKEN, value: "0", method: "transfer", recipient: SELLER, amount: (425n * UNIT / 10n).toString() },
      { operation: 0, to: TOKEN, value: "0", method: "transfer", recipient: PLATFORM, amount: (75n * UNIT / 10n).toString() },
    ],
    ...overrides,
  };
}
function assertValid(candidate: SafeRefundPayloadInput, label: string) {
  const result = validateSafeRefundPayload(candidate);
  if (!result.valid) throw new Error(label + ": " + result.issues.join(", "));
}
function assertDenied(candidate: SafeRefundPayloadInput, code: string) {
  const result = validateSafeRefundPayload(candidate);
  if (result.valid || !result.issues.includes(code)) {
    throw new Error("Expected rejection " + code + ", got " + JSON.stringify(result));
  }
}

Deno.test("accepts exact three-party refund allocation from signed policy", () => {
  assertValid(input(), "valid buyer refund payload");
});

Deno.test("rejects a fee that differs from immutable signed policy", () => {
  const x = input({ platformFeeAmount: (69n * UNIT / 10n).toString() });
  x.calls[2].amount = x.platformFeeAmount;
  assertDenied(x, "ALLOCATION_DOES_NOT_MATCH_SIGNED_DECISION_AND_TERMS");
});

Deno.test("rejects a fully allocated refund when Safe balance is below the exact transfer total", () => {
  const x = input({ confirmedSafeBalance: (9999n * UNIT / 100n).toString() });
  assertDenied(x, "SAFE_BALANCE_INSUFFICIENT_FOR_THREE_PARTY_ALLOCATION");
});

Deno.test("rejects a full-value refund plus fee when the confirmed deal funding cannot cover both", () => {
  const x = input({
    buyerRefundAmount: (100n * UNIT).toString(),
    confirmedSafeBalance: (1075n * UNIT / 10n).toString(),
  });
  x.calls[0].amount = x.buyerRefundAmount;
  assertDenied(x, "THREE_PARTY_ALLOCATION_DOES_NOT_RECONCILE_TO_CONFIRMED_FUNDING");
});

Deno.test("rejects partial refunds when seller allocation is missing", () => {
  const x = input({ buyerRefundAmount: (50n * UNIT).toString() });
  x.calls[0].amount = x.buyerRefundAmount;
  assertDenied(x, "PARTIAL_REFUND_ALLOCATION_NOT_APPROVED");
});

Deno.test("bounds the refund by confirmed funding even if Safe has excess funds", () => {
  const x = input({
    buyerRefundAmount: (101n * UNIT).toString(),
    confirmedFundedAmount: (100n * UNIT).toString(),
    confirmedSafeBalance: (200n * UNIT).toString(),
  });
  x.calls[0].amount = x.buyerRefundAmount;
  assertDenied(x, "BUYER_REFUND_EXCEEDS_CONFIRMED_FUNDED_AMOUNT");
});

Deno.test("rejects extra or missing transfer calls", () => {
  const extra = input();
  extra.calls.push({ operation: 0, to: TOKEN, value: "0", method: "transfer", recipient: BUYER, amount: "1" });
  assertDenied(extra, "MULTISEND_MUST_CONTAIN_EXACTLY_BUYER_SELLER_AND_PLATFORM_TRANSFERS");
  const missing = input({ calls: [] });
  assertDenied(missing, "MULTISEND_MUST_CONTAIN_EXACTLY_BUYER_AND_PLATFORM_TRANSFERS");
});

Deno.test("rejects wrong buyer recipient, token, and chain", () => {
  const recipient = input();
  recipient.calls[0].recipient = PLATFORM;
  assertDenied(recipient, "EXACT_BUYER_REFUND_TRANSFER_MISSING_OR_DUPLICATED");
  const token = input();
  token.calls[0].to = BUYER;
  assertDenied(token, "UNEXPECTED_INNER_TOKEN");
  assertDenied(input({ chainId: 97 }), "CHAIN_NOT_APPROVED");
});

Deno.test("rejects nonzero native value and inner delegatecall", () => {
  const native = input();
  native.calls[0].value = "1";
  assertDenied(native, "INNER_NATIVE_VALUE_NOT_ZERO");
  const operation = input();
  operation.calls[1].operation = 1;
  assertDenied(operation, "INNER_OPERATION_MUST_BE_CALL");
});

Deno.test("rejects malformed amounts and invalid fee", () => {
  assertDenied(input({ buyerRefundAmount: "-1" }), "AMOUNT_FORMAT_INVALID");
  assertDenied(input({ platformFeeAmount: "1" }), "ALLOCATION_DOES_NOT_MATCH_SIGNED_DECISION_AND_TERMS");
});

Deno.test("rejects confirmed funding that differs from original deal amount",()=>{
  assertDenied(input({confirmedFundedAmount:(101n*UNIT).toString()}),"CONFIRMED_FUNDING_DOES_NOT_MATCH_ORIGINAL_DEAL_AMOUNT");
});
