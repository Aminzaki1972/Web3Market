// W3M Protocol V1 — server-only atomic signing-request RPC adapter.
// The Edge Function creates nonce material and the raw-digest challenge. This
// adapter persists only the nonce hash and digest; it never returns either.
import type { W3MRpcClient } from "./supabase-rpc-adapter.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const KEY_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/;
const MAX_LIFETIME_MS = 5 * 60 * 1000;

export interface CreateW3MSigningRequestInput {
  actorId: string;
  dealId: string;
  reportId: string;
  reportHash: string;
  evidenceRoot: string;
  signerKeyId: string;
  nonceHash: string;
  challengeDigest: string;
}

export interface CreatedW3MSigningRequest {
  requestId: string;
  expiresAt: string;
  status: "PENDING";
  challengeDigest: string;
}

export async function createW3MSigningRequestAtomically(
  client: W3MRpcClient,
  input: CreateW3MSigningRequestInput,
  now: () => number = Date.now,
): Promise<CreatedW3MSigningRequest> {
  if (!UUID.test(input.actorId) || !UUID.test(input.dealId) || !UUID.test(input.reportId)) {
    throw new Error("Signing request actor, deal, and report IDs must be UUIDs.");
  }
  if (!SHA256.test(input.reportHash) || !SHA256.test(input.evidenceRoot) ||
      !SHA256.test(input.nonceHash) || !SHA256.test(input.challengeDigest) ||
      !KEY_ID.test(input.signerKeyId)) {
    throw new Error("Signing request report, evidence, nonce, challenge, or signer binding is invalid.");
  }

  const { data, error } = await client.rpc("w3m_create_signing_request", {
    p_actor_id: input.actorId,
    p_deal_id: input.dealId,
    p_report_id: input.reportId,
    p_report_hash: input.reportHash.toLowerCase(),
    p_evidence_root: input.evidenceRoot.toLowerCase(),
    p_signer_key_id: input.signerKeyId,
    p_nonce_hash: input.nonceHash.toLowerCase(),
    p_challenge_digest: input.challengeDigest.toLowerCase(),
  });
  if (error) throw new Error("W3M signing request RPC failed.");
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("W3M signing request RPC returned a malformed response.");
  }

  const result = data as Record<string, unknown>;
  if (Object.keys(result).some((key) =>
    ["nonce", "nonce_raw", "challenge", "challenge_digest", "digest", "signature", "private_key", "seed"].includes(key.toLowerCase())
  )) {
    throw new Error("W3M signing request RPC returned forbidden signing material.");
  }

  const requestId = result.request_id;
  const expiresAt = result.expires_at;
  const status = result.status;
  const expiryMs = typeof expiresAt === "string" ? Date.parse(expiresAt) : Number.NaN;
  const currentMs = now();

  if (typeof requestId !== "string" || !UUID.test(requestId) ||
      typeof expiresAt !== "string" || !Number.isFinite(expiryMs) ||
      typeof result.challenge_digest !== "string" || !SHA256.test(result.challenge_digest) ||
      status !== "PENDING" || expiryMs <= currentMs ||
      expiryMs > currentMs + MAX_LIFETIME_MS) {
    throw new Error("W3M signing request RPC returned an invalid or overlong request.");
  }

  return { requestId, expiresAt, status: "PENDING", challengeDigest: result.challenge_digest.toLowerCase() };
}
