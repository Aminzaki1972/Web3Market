// W3M Protocol V1 — server-only atomic signing-request + unsigned-batch RPC adapter.
// The adapter persists the immutable unsigned report/evidence/event batch and request
// metadata together. The only signing digest is the canonical report hash.
import type { UnsignedRegistryBatch } from "./report-registry-batch.ts";
import type { W3MRpcClient } from "./supabase-rpc-adapter.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const KEY_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/;
const MAX_LIFETIME_MS = 5 * 60 * 1000;

export interface CreateW3MSigningRequestInput {
  actorId: string;
  signerKeyId: string;
  nonceHash: string;
  evidenceRoot: string;
  unsignedBatch: UnsignedRegistryBatch;
}

export interface CreatedW3MSigningRequest {
  requestId: string;
  expiresAt: string;
  status: "PENDING";
  challengeDigest: string;
}

function validateUnsignedBatch(input: CreateW3MSigningRequestInput): {
  dealId: string;
  reportId: string;
  reportHash: string;
} {
  const batch = input.unsignedBatch;
  if (!batch || typeof batch !== "object" || !batch.report ||
      !Array.isArray(batch.evidence) || !Array.isArray(batch.events)) {
    throw new Error("Unsigned signing batch is malformed.");
  }
  const report = batch.report;
  if (!UUID.test(report.id) || !UUID.test(report.deal_id) ||
      !UUID.test(report.project_id) || !UUID.test(input.actorId)) {
    throw new Error("Signing request actor, deal, report, or project IDs must be UUIDs.");
  }
  if (!SHA256.test(report.report_hash) || !SHA256.test(report.evidence_hash) ||
      !SHA256.test(input.evidenceRoot) || !SHA256.test(input.nonceHash) ||
      !KEY_ID.test(input.signerKeyId)) {
    throw new Error("Signing request report, evidence, nonce, or signer binding is invalid.");
  }
  if (report.report_hash.toLowerCase() !== batch.digestToSign.toLowerCase() ||
      report.evidence_hash.toLowerCase() !== input.evidenceRoot.toLowerCase() ||
      batch.canonicalEnvelope.reportId !== report.id ||
      batch.canonicalEnvelope.dealId !== report.deal_id ||
      batch.canonicalEnvelope.signingNonceHash !== input.nonceHash.toLowerCase() ||
      report.report_payload.signingNonceHash !== input.nonceHash.toLowerCase()) {
    throw new Error("Unsigned report hash, envelope, nonce commitment, or evidence root does not match.");
  }
  if ("report_signature" in report || "signer_key_id" in report) {
    throw new Error("Unsigned report must not contain signer or signature fields.");
  }
  if (batch.evidence.some((row) => row.report_id !== report.id) ||
      batch.events.some((row) => row.report_id !== report.id || row.deal_id !== report.deal_id)) {
    throw new Error("Unsigned evidence and events must bind to the exact report and deal.");
  }
  return { dealId: report.deal_id, reportId: report.id, reportHash: report.report_hash.toLowerCase() };
}

export async function createW3MSigningRequestAtomically(
  client: W3MRpcClient,
  input: CreateW3MSigningRequestInput,
  now: () => number = Date.now,
): Promise<CreatedW3MSigningRequest> {
  const binding = validateUnsignedBatch(input);
  const signingDigest = binding.reportHash;

  const { data, error } = await client.rpc("w3m_create_signing_request", {
    p_actor_id: input.actorId,
    p_deal_id: binding.dealId,
    p_report_id: binding.reportId,
    p_report_hash: binding.reportHash,
    p_evidence_root: input.evidenceRoot.toLowerCase(),
    p_signer_key_id: input.signerKeyId,
    p_nonce_hash: input.nonceHash.toLowerCase(),
    p_signing_digest: signingDigest,
    p_unsigned_report: input.unsignedBatch.report,
    p_evidence: input.unsignedBatch.evidence,
    p_events: input.unsignedBatch.events,
  });
  if (error) throw new Error("W3M signing request RPC failed.");
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("W3M signing request RPC returned a malformed response.");
  }

  const result = data as Record<string, unknown>;
  if (Object.keys(result).some((key) =>
    ["nonce", "nonce_raw", "challenge", "digest", "signature", "private_key", "seed"].includes(key.toLowerCase())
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
      result.challenge_digest.toLowerCase() !== signingDigest ||
      status !== "PENDING" || expiryMs <= currentMs ||
      expiryMs > currentMs + MAX_LIFETIME_MS) {
    throw new Error("W3M signing request RPC returned an invalid or overlong request.");
  }

  return { requestId, expiresAt, status: "PENDING", challengeDigest: signingDigest };
}
