import {
  unavailableW3MHardwareSigner,
  validateW3MHardwareSignerResult,
  validateW3MSigningRequest,
  W3M_REPORT_SIGNING_ALGORITHM,
  type W3MHardwareSignerResult,
  type W3MSigningRequest,
} from "./hardware-signer-interface.ts";

const BASE: W3MSigningRequest = {
  requestId: "11111111-1111-4111-8111-111111111111",
  dealId: "22222222-2222-4222-8222-222222222222",
  reportId: "33333333-3333-4333-8333-333333333333",
  reportHash: "a".repeat(64),
  evidenceRoot: "b".repeat(64),
  schemaVersion: "w3m-acquisition-report-v1",
  signerKeyId: "w3m-hardware-test-key-01",
  nonce: "c".repeat(64),
  createdAt: "2026-11-26T10:00:00.000Z",
  expiresAt: "2026-11-26T10:02:00.000Z",
  algorithm: W3M_REPORT_SIGNING_ALGORITHM,
};
const NOW = "2026-11-26T10:01:00.000Z";
const RESULT: W3MHardwareSignerResult = {
  requestId: BASE.requestId,
  signerKeyId: BASE.signerKeyId,
  signature: "0x" + "1".repeat(130),
  publicAddress: "0x1234567890123456789012345678901234567890",
  deviceModel: "TEST-ONLY-MOCK-DEVICE",
  firmwareVersion: "0.0-test",
  userConfirmed: true,
};
function equal(actual: unknown, expected: unknown, label: string) {
  if (actual !== expected) throw new Error(label + ": expected " + expected + ", got " + actual);
}

Deno.test("accepts a well-formed short-lived raw-digest hardware request", () => {
  equal(validateW3MSigningRequest(BASE, NOW).valid, true, "request validity");
});
Deno.test("rejects malformed request identities and digest", () => {
  equal(validateW3MSigningRequest({ ...BASE, reportId: "bad" }, NOW).valid, false, "report ID");
  equal(validateW3MSigningRequest({ ...BASE, reportHash: "0x123" }, NOW).valid, false, "digest");
});
Deno.test("rejects malformed nonce and unsupported algorithm", () => {
  equal(validateW3MSigningRequest({ ...BASE, nonce: "12" }, NOW).valid, false, "nonce");
  equal(validateW3MSigningRequest({ ...BASE, algorithm: "PERSONAL_SIGN" as never }, NOW).valid, false, "algorithm");
});
Deno.test("rejects expired, future-created, and overlong requests", () => {
  equal(validateW3MSigningRequest({ ...BASE, expiresAt: "2026-11-26T10:01:00.000Z" }, NOW).valid, false, "expired");
  equal(validateW3MSigningRequest({ ...BASE, createdAt: "2026-11-26T10:02:00.000Z" }, NOW).valid, false, "future created");
  equal(validateW3MSigningRequest({ ...BASE, expiresAt: "2026-11-26T10:10:00.000Z" }, NOW).valid, false, "long lifetime");
});
Deno.test("accepts only a response bound to the exact request and physical confirmation", () => {
  equal(validateW3MHardwareSignerResult(BASE, RESULT).valid, true, "valid result");
  equal(validateW3MHardwareSignerResult(BASE, { ...RESULT, requestId: "wrong" }).valid, false, "request binding");
  equal(validateW3MHardwareSignerResult(BASE, { ...RESULT, signerKeyId: "other-key" }).valid, false, "key binding");
  equal(validateW3MHardwareSignerResult(BASE, { ...RESULT, userConfirmed: false as never }).valid, false, "physical confirmation");
});
Deno.test("rejects malformed signatures, addresses, and device metadata", () => {
  equal(validateW3MHardwareSignerResult(BASE, { ...RESULT, signature: "0x1234" }).valid, false, "signature");
  equal(validateW3MHardwareSignerResult(BASE, { ...RESULT, publicAddress: "0x123" }).valid, false, "address");
  equal(validateW3MHardwareSignerResult(BASE, { ...RESULT, deviceModel: "" }).valid, false, "device model");
});
Deno.test("default hardware signer is unavailable and fails closed", async () => {
  equal(unavailableW3MHardwareSigner.available, false, "availability");
  let rejected = false;
  try { await unavailableW3MHardwareSigner.sign(BASE); } catch (error) {
    rejected = error instanceof Error && error.message === "W3M_HARDWARE_SIGNER_UNAVAILABLE";
  }
  equal(rejected, true, "unavailable signer rejection");
});
