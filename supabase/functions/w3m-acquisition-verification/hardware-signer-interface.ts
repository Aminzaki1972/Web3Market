// W3M Protocol V1 — vendor-neutral protected signer boundary.
// This module contains no key material, device driver, network listener, or
// production transport. The default adapter is deliberately unavailable.
// A validated response is only transport-shape validation; callers must still
// run the server-side cryptographic verifier against the trusted signer registry.
import type { RegistrySigner } from "./report-registry-batch.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const KEY_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const SIGNATURE_65 = /^0x[0-9a-f]{130}$/i;
const NONCE_32 = /^[0-9a-f]{64}$/i;

export const W3M_HARDWARE_SIGNER_INTERFACE_VERSION = "w3m-hardware-signer-interface-1.0.0";
export const W3M_REPORT_SIGNING_ALGORITHM = "ECDSA_SECP256K1_KECCAK256_RAW_DIGEST" as const;

export interface W3MSigningRequest {
  requestId: string;
  dealId: string;
  reportId: string;
  reportHash: string;
  evidenceRoot: string;
  schemaVersion: string;
  signerKeyId: string;
  nonce: string;
  createdAt: string;
  expiresAt: string;
  algorithm: typeof W3M_REPORT_SIGNING_ALGORITHM;
}

export interface W3MHardwareSignerResult extends RegistrySigner {
  requestId: string;
  publicAddress: string;
  deviceModel: string;
  firmwareVersion: string;
  // Advisory transport metadata only. Never treat this boolean as proof of
  // physical confirmation or authorization; the device UX and recovered
  // cryptographic signature are the security boundary.
  userConfirmed: true;
}

export interface W3MProtectedSigner {
  readonly kind: "hardware";
  readonly available: boolean;
  sign(request: W3MSigningRequest): Promise<W3MHardwareSignerResult>;
}

export type W3MSigningRequestValidation =
  | { valid: true; expiresAtMs: number }
  | { valid: false; code: string };

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function validateW3MSigningRequest(
  request: W3MSigningRequest,
  now: string,
): W3MSigningRequestValidation {
  if (!request || typeof request !== "object") return { valid: false, code: "INVALID_REQUEST" };
  if (!UUID.test(request.requestId) || !UUID.test(request.dealId) || !UUID.test(request.reportId)) {
    return { valid: false, code: "INVALID_REQUEST_IDENTITY" };
  }
  if (!SHA256.test(request.reportHash) || !SHA256.test(request.evidenceRoot)) {
    return { valid: false, code: "INVALID_REPORT_DIGEST" };
  }
  if (!KEY_ID.test(request.signerKeyId) || !nonEmpty(request.schemaVersion) ||
      request.schemaVersion.length > 64) {
    return { valid: false, code: "INVALID_SIGNER_OR_SCHEMA" };
  }
  if (!NONCE_32.test(request.nonce)) return { valid: false, code: "INVALID_NONCE" };
  if (request.algorithm !== W3M_REPORT_SIGNING_ALGORITHM) {
    return { valid: false, code: "UNSUPPORTED_SIGNING_ALGORITHM" };
  }
  const createdAtMs = Date.parse(request.createdAt);
  const expiresAtMs = Date.parse(request.expiresAt);
  const nowMs = Date.parse(now);
  if (![createdAtMs, expiresAtMs, nowMs].every(Number.isFinite) ||
      expiresAtMs <= createdAtMs || createdAtMs > nowMs || nowMs >= expiresAtMs) {
    return { valid: false, code: "REQUEST_EXPIRED_OR_INVALID_TIME" };
  }
  // Signing requests are intentionally short-lived; maximum lifetime is 5 minutes.
  if (expiresAtMs - createdAtMs > 5 * 60 * 1000) {
    return { valid: false, code: "REQUEST_LIFETIME_TOO_LONG" };
  }
  return { valid: true, expiresAtMs };
}

export function validateW3MHardwareSignerResult(
  request: W3MSigningRequest,
  result: W3MHardwareSignerResult,
): { valid: true } | { valid: false; code: string } {
  if (!result || typeof result !== "object") return { valid: false, code: "INVALID_SIGNER_RESPONSE" };
  if (result.requestId !== request.requestId) return { valid: false, code: "REQUEST_ID_MISMATCH" };
  if (result.signerKeyId !== request.signerKeyId) return { valid: false, code: "SIGNER_KEY_ID_MISMATCH" };
  if (!ADDRESS.test(result.publicAddress)) return { valid: false, code: "INVALID_SIGNER_ADDRESS" };
  if (!SIGNATURE_65.test(result.signature)) return { valid: false, code: "INVALID_SIGNATURE_FORMAT" };
  if (result.userConfirmed !== true) return { valid: false, code: "PHYSICAL_CONFIRMATION_REQUIRED" };
  if (!nonEmpty(result.deviceModel) || result.deviceModel.length > 128 ||
      !nonEmpty(result.firmwareVersion) || result.firmwareVersion.length > 64) {
    return { valid: false, code: "INVALID_DEVICE_ATTESTATION" };
  }
  return { valid: true };
}

// Safe default: no device is connected. This adapter can never sign.
export const unavailableW3MHardwareSigner: W3MProtectedSigner = Object.freeze({
  kind: "hardware",
  available: false,
  async sign(_request: W3MSigningRequest): Promise<W3MHardwareSignerResult> {
    throw new Error("W3M_HARDWARE_SIGNER_UNAVAILABLE");
  },
});

// Deliberately no private-key, seed, PIN, or recovery fields exist in these
// contracts. Cryptographic address recovery remains the responsibility of
// signature-verifier.ts after transport-level validation.
