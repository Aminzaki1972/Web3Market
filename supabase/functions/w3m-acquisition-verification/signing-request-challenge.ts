// W3M Protocol V1 — challenge prototype; not approved for hardware use.
// Use createW3MSigningNonceCommitment + the nonce-bound canonical reportHash instead.
// The random nonce exists only in memory long enough to derive its hash and
// challenge digest. It is never returned, persisted, logged, or placed in errors.
import { keccak_256 } from "jsr:@noble/hashes@1.7.1/sha3";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const KEY_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/;
const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Generate only the nonce commitment used inside the canonical report envelope.
 * The nonce itself never leaves this function and is never persisted.
 */
export async function createW3MSigningNonceCommitment(
  randomBytes: (target: Uint8Array) => Uint8Array = (target) => crypto.getRandomValues(target),
): Promise<string> {
  const target = new Uint8Array(32);
  const nonce = randomBytes(target);
  if (nonce !== target || nonce.length !== 32 || nonce.every((byte) => byte === 0)) {
    target.fill(0);
    if (nonce instanceof Uint8Array) nonce.fill(0);
    throw new Error("W3M_SIGNING_NONCE_RANDOMNESS_INVALID");
  }
  try {
    const copy = new Uint8Array(nonce);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy.buffer as ArrayBuffer));
    copy.fill(0);
    return toHex(digest);
  } finally {
    nonce.fill(0);
  }
}

export interface W3MSigningChallengeBindings {
  dealId: string;
  reportId: string;
  reportHash: string;
  evidenceRoot: string;
  signerKeyId: string;
}

export interface W3MSigningChallenge {
  nonceHash: string;
  challengeDigest: string;
  algorithm: "ECDSA_SECP256K1_KECCAK256_RAW_DIGEST";
}

export async function createW3MSigningChallenge(
  bindings: W3MSigningChallengeBindings,
  randomBytes: (target: Uint8Array) => Uint8Array = (target) => crypto.getRandomValues(target),
): Promise<W3MSigningChallenge> {
  if (!UUID.test(bindings.dealId) || !UUID.test(bindings.reportId) ||
      !SHA256.test(bindings.reportHash) || !SHA256.test(bindings.evidenceRoot) ||
      !KEY_ID.test(bindings.signerKeyId)) {
    throw new Error("W3M_SIGNING_CHALLENGE_INVALID_BINDING");
  }

  const nonce = randomBytes(new Uint8Array(32));
  if (!(nonce instanceof Uint8Array) || nonce.length !== 32 ||
      nonce.every((byte) => byte === 0)) {
    throw new Error("W3M_SIGNING_CHALLENGE_RANDOMNESS_INVALID");
  }

  const nonceForHash = new Uint8Array(nonce);
  const nonceHashBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", nonceForHash.buffer as ArrayBuffer));
  nonceForHash.fill(0);
  const envelope = {
    domain: "W3M_SECURE_SIGNING_STATION",
    version: 1,
    purpose: "ACQUISITION_REPORT_SIGNING",
    dealId: bindings.dealId.toLowerCase(),
    reportId: bindings.reportId.toLowerCase(),
    reportHash: bindings.reportHash.toLowerCase(),
    evidenceRoot: bindings.evidenceRoot.toLowerCase(),
    signerKeyId: bindings.signerKeyId,
    // The persisted commitment is part of the challenge so an auditor can
    // recompute the digest without ever recovering or storing the raw nonce.
    nonceHash: toHex(nonceHashBytes),
  };
  const challengeDigest = toHex(keccak_256(encoder.encode(JSON.stringify(envelope))));

  // Drop the nonce reference before returning. JavaScript cannot guarantee
  // memory zeroization, so the runtime must remain a short-lived server process.
  nonce.fill(0);
  return {
    nonceHash: toHex(nonceHashBytes),
    challengeDigest,
    algorithm: "ECDSA_SECP256K1_KECCAK256_RAW_DIGEST",
  };
}
