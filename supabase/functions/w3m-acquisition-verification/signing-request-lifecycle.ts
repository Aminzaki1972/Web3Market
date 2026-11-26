// W3M Protocol V1 — pure signing-request lifecycle policy.
// This is domain logic only: it has no database, HTTP, key, device, or wallet access.
// A caller may mark a request SIGNATURE_VERIFIED only after the server-side
// secp256k1 verifier and current trusted-signer registry check both succeed.
// Durable single-use/replay protection MUST still be enforced atomically by a
// database transaction before this model is used by any live issuer endpoint.

export const W3M_SIGNING_REQUEST_LIFECYCLE_VERSION = "w3m-signing-request-lifecycle-1.0.0";
export const W3M_SIGNING_REQUEST_MAX_LIFETIME_MS = 5 * 60 * 1000;

export type W3MSigningRequestStatus =
  | "PENDING"
  | "SIGNATURE_VERIFIED"
  | "CONSUMED"
  | "DECLINED"
  | "EXPIRED";

export interface W3MSigningRequestLifecycle {
  requestId: string;
  dealId: string;
  reportId: string;
  reportHash: string;
  evidenceRoot: string;
  signerKeyId: string;
  nonceHash: string;
  createdAt: string;
  expiresAt: string;
  status: W3MSigningRequestStatus;
  signatureHash: string | null;
  verifiedAt: string | null;
  consumedAt: string | null;
  consumedReportId: string | null;
  terminalReason: "OPERATOR_DECLINED" | "REQUEST_EXPIRED" | null;
}

export interface CreateW3MSigningRequestInput {
  requestId: string;
  dealId: string;
  reportId: string;
  reportHash: string;
  evidenceRoot: string;
  signerKeyId: string;
  nonceHash: string;
  createdAt: string;
  expiresAt: string;
}

export interface W3MVerifiedSignatureEvidence {
  signatureHash: string;
  signerKeyId: string;
  recoveredAddress: string;
  expectedSignerAddress: string;
  verifiedAt: string;
}

export type W3MSigningRequestTransition =
  | { accepted: true; idempotent: boolean; request: W3MSigningRequestLifecycle }
  | { accepted: false; idempotent: false; code: string; request: W3MSigningRequestLifecycle };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const KEY_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/;
const ADDRESS = /^0x[0-9a-f]{40}$/i;

function time(value: string): number {
  return Date.parse(value);
}

function reject(request: W3MSigningRequestLifecycle, code: string): W3MSigningRequestTransition {
  return { accepted: false, idempotent: false, code, request };
}

function accept(
  request: W3MSigningRequestLifecycle,
  idempotent = false,
): W3MSigningRequestTransition {
  return { accepted: true, idempotent, request };
}

export function createW3MSigningRequestLifecycle(
  input: CreateW3MSigningRequestInput,
): W3MSigningRequestLifecycle {
  if (!UUID.test(input.requestId) || !UUID.test(input.dealId) || !UUID.test(input.reportId)) {
    throw new Error("W3M_SIGNING_REQUEST_INVALID_ID");
  }
  if (!SHA256.test(input.reportHash) || !SHA256.test(input.evidenceRoot) ||
      !SHA256.test(input.nonceHash)) {
    throw new Error("W3M_SIGNING_REQUEST_INVALID_DIGEST_OR_NONCE_HASH");
  }
  if (!KEY_ID.test(input.signerKeyId)) throw new Error("W3M_SIGNING_REQUEST_INVALID_SIGNER_KEY_ID");
  const created = time(input.createdAt);
  const expires = time(input.expiresAt);
  if (!Number.isFinite(created) || !Number.isFinite(expires) ||
      expires <= created || expires - created > W3M_SIGNING_REQUEST_MAX_LIFETIME_MS) {
    throw new Error("W3M_SIGNING_REQUEST_INVALID_LIFETIME");
  }
  return {
    ...input,
    status: "PENDING",
    signatureHash: null,
    verifiedAt: null,
    consumedAt: null,
    consumedReportId: null,
    terminalReason: null,
  };
}

// Call only with evidence returned by the trusted server-side signature verifier.
// This function does not perform cryptographic verification itself.
export function markW3MSigningRequestVerified(
  request: W3MSigningRequestLifecycle,
  evidence: W3MVerifiedSignatureEvidence,
  now: string,
): W3MSigningRequestTransition {
  if (request.status !== "PENDING") return reject(request, "SIGNING_REQUEST_NOT_PENDING");
  const nowMs = time(now);
  const verifiedMs = time(evidence.verifiedAt);
  const createdMs = time(request.createdAt);
  const expiresMs = time(request.expiresAt);
  if (![nowMs, verifiedMs, createdMs, expiresMs].every(Number.isFinite) ||
      nowMs < createdMs || nowMs >= expiresMs || verifiedMs < createdMs ||
      verifiedMs > nowMs || verifiedMs >= expiresMs) {
    return reject(request, "SIGNING_REQUEST_EXPIRED_OR_INVALID_TIME");
  }
  if (!SHA256.test(evidence.signatureHash)) return reject(request, "SIGNATURE_HASH_INVALID");
  if (evidence.signerKeyId !== request.signerKeyId) {
    return reject(request, "SIGNER_KEY_ID_MISMATCH");
  }
  if (!ADDRESS.test(evidence.recoveredAddress) || !ADDRESS.test(evidence.expectedSignerAddress) ||
      evidence.recoveredAddress.toLowerCase() !== evidence.expectedSignerAddress.toLowerCase()) {
    return reject(request, "RECOVERED_SIGNER_MISMATCH");
  }
  return accept({
    ...request,
    status: "SIGNATURE_VERIFIED",
    signatureHash: evidence.signatureHash.toLowerCase(),
    verifiedAt: evidence.verifiedAt,
  });
}

export function consumeW3MSigningRequest(
  request: W3MSigningRequestLifecycle,
  reportId: string,
  now: string,
): W3MSigningRequestTransition {
  if (request.status === "CONSUMED") {
    return request.consumedReportId === reportId
      ? accept(request, true)
      : reject(request, "SIGNING_REQUEST_REPLAY_CONFLICT");
  }
  if (request.status !== "SIGNATURE_VERIFIED") {
    return reject(request, "SIGNING_REQUEST_SIGNATURE_NOT_VERIFIED");
  }
  if (!UUID.test(reportId) || reportId !== request.reportId) {
    return reject(request, "SIGNING_REQUEST_REPORT_MISMATCH");
  }
  const nowMs = time(now);
  if (!Number.isFinite(nowMs) || nowMs < time(request.createdAt) || nowMs >= time(request.expiresAt)) {
    return reject(request, "SIGNING_REQUEST_EXPIRED_BEFORE_CONSUMPTION");
  }
  return accept({
    ...request,
    status: "CONSUMED",
    consumedAt: now,
    consumedReportId: reportId,
  });
}

export function declineW3MSigningRequest(
  request: W3MSigningRequestLifecycle,
  now: string,
): W3MSigningRequestTransition {
  if (request.status !== "PENDING") return reject(request, "SIGNING_REQUEST_NOT_PENDING");
  const nowMs = time(now);
  if (!Number.isFinite(nowMs) || nowMs < time(request.createdAt) || nowMs >= time(request.expiresAt)) {
    return reject(request, "SIGNING_REQUEST_EXPIRED_OR_INVALID_TIME");
  }
  return accept({ ...request, status: "DECLINED", terminalReason: "OPERATOR_DECLINED" });
}

export function expireW3MSigningRequest(
  request: W3MSigningRequestLifecycle,
  now: string,
): W3MSigningRequestTransition {
  if (request.status === "EXPIRED") return accept(request, true);
  if (request.status !== "PENDING" && request.status !== "SIGNATURE_VERIFIED") {
    return reject(request, "SIGNING_REQUEST_NOT_EXPIRABLE");
  }
  const nowMs = time(now);
  if (!Number.isFinite(nowMs) || nowMs < time(request.expiresAt)) {
    return reject(request, "SIGNING_REQUEST_NOT_YET_EXPIRED");
  }
  return accept({ ...request, status: "EXPIRED", terminalReason: "REQUEST_EXPIRED" });
}
