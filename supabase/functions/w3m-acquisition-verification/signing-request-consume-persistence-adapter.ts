// W3M Protocol V1 — server-only atomic signature consumption adapter.
// Cryptographic recovery happens before this adapter. The private RPC must
// lock the pending request/deal, re-check report/signer state, append the signed
// registry batch, and consume the request in one database transaction.
import { sha256Hex } from "./decision-engine.ts";
import type { W3MRpcClient } from "./supabase-rpc-adapter.ts";
import type { SignatureVerificationResult } from "./signature-verifier.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const SIGNATURE = /^0x[0-9a-f]{130}$/i;
const ADDRESS = /^0x[0-9a-f]{40}$/i;

export interface ConsumeW3MSigningRequestInput {
  actorId: string;
  requestId: string;
  reportId: string;
  reportHash: string;
  signerKeyId: string;
  signature: string;
  verification: Extract<SignatureVerificationResult, { valid: true }>;
}

export interface ConsumedW3MSigningRequest {
  requestId: string;
  reportId: string;
  reportVersion: number;
  reportHash: string;
  status: "CONSUMED";
  atomic: true;
  idempotentReplay: boolean;
}

export async function consumeW3MSigningRequestAtomically(
  client: W3MRpcClient,
  input: ConsumeW3MSigningRequestInput,
): Promise<ConsumedW3MSigningRequest> {
  if (!UUID.test(input.actorId) || !UUID.test(input.requestId) || !UUID.test(input.reportId) ||
      !SHA256.test(input.reportHash) || !SIGNATURE.test(input.signature) ||
      !input.signerKeyId.trim() || input.signerKeyId.length > 128 ||
      input.verification.valid !== true ||
      input.verification.signerKeyId !== input.signerKeyId ||
      input.verification.algorithm !== "ECDSA_SECP256K1_KECCAK256_RAW_DIGEST" ||
      !ADDRESS.test(input.verification.recoveredAddress)) {
    throw new Error("W3M signing request consumption bindings are invalid.");
  }

  const signatureHash = await sha256Hex(input.signature.toLowerCase());
  const { data, error } = await client.rpc("w3m_consume_signing_request", {
    p_actor_id: input.actorId,
    p_request_id: input.requestId,
    p_report_id: input.reportId,
    p_report_hash: input.reportHash.toLowerCase(),
    p_signer_key_id: input.signerKeyId,
    p_signature: input.signature,
    p_signature_hash: signatureHash,
    p_recovered_signer_address: input.verification.recoveredAddress.toLowerCase(),
    p_signer_algorithm: input.verification.algorithm,
  });
  if (error) throw new Error("W3M signing request consumption RPC failed.");
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("W3M signing request consumption RPC returned a malformed response.");
  }
  const result = data as Record<string, unknown>;
  if (result.consumed !== true || result.atomic !== true ||
      result.request_id !== input.requestId || result.report_id !== input.reportId ||
      result.report_hash !== input.reportHash.toLowerCase() ||
      result.status !== "CONSUMED" ||
      !Number.isSafeInteger(result.report_version) || Number(result.report_version) < 1 ||
      typeof result.idempotent_replay !== "boolean") {
    throw new Error("W3M signing request consumption RPC response does not match the verified request.");
  }
  return {
    requestId: input.requestId,
    reportId: input.reportId,
    reportVersion: Number(result.report_version),
    reportHash: input.reportHash.toLowerCase(),
    status: "CONSUMED",
    atomic: true,
    idempotentReplay: result.idempotent_replay,
  };
}
