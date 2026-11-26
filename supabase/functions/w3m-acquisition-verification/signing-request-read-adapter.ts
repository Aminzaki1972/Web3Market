// W3M Protocol V1 — private server-side pending signing-request loader.
// This RPC must be executable only by the trusted server role and must never
// return the raw nonce. It returns the immutable unsigned batch for verification.
import { canonicalJson } from "./decision-engine.ts";
import type { UnsignedRegistryBatch } from "./report-registry-batch.ts";
import type { W3MRpcClient } from "./supabase-rpc-adapter.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const KEY_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/;

export interface PendingW3MSigningRequest {
  requestId: string;
  actorId: string;
  dealId: string;
  reportId: string;
  reportHash: string;
  evidenceRoot: string;
  signerKeyId: string;
  nonceHash: string;
  expiresAt: string;
  status: "PENDING";
  unsignedBatch: UnsignedRegistryBatch;
}

export async function loadPendingW3MSigningRequest(
  client: W3MRpcClient,
  requestId: string,
  actorId: string,
  now: () => number = Date.now,
): Promise<PendingW3MSigningRequest> {
  if (!UUID.test(requestId) || !UUID.test(actorId)) {
    throw new Error("W3M signing request and actor IDs must be UUIDs.");
  }
  const { data, error } = await client.rpc("w3m_get_pending_signing_request", {
    p_request_id: requestId,
    p_actor_id: actorId,
  });
  if (error) throw new Error("W3M pending signing request lookup failed.");
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("W3M pending signing request lookup returned a malformed response.");
  }
  const row = data as Record<string, unknown>;
  if (Object.keys(row).some((key) =>
    ["nonce", "nonce_raw", "raw_nonce", "private_key", "seed", "signature"].includes(key.toLowerCase())
  )) {
    throw new Error("W3M pending signing request lookup returned forbidden secret material.");
  }
  const unsigned = row.unsigned_batch as Record<string, unknown> | undefined;
  if (!unsigned || typeof unsigned !== "object" || Array.isArray(unsigned) ||
      !unsigned.report || typeof unsigned.report !== "object" ||
      !Array.isArray(unsigned.evidence) || !Array.isArray(unsigned.events) ||
      !unsigned.canonicalEnvelope || typeof unsigned.canonicalEnvelope !== "object") {
    throw new Error("W3M pending signing request unsigned batch is malformed.");
  }
  const report = unsigned.report as Record<string, unknown>;
  const requestReportHash = row.report_hash;
  const expiresAt = row.expires_at;
  const expiryMs = typeof expiresAt === "string" ? Date.parse(expiresAt) : Number.NaN;
  const currentMs = now();
  if (row.request_id !== requestId || row.actor_id !== actorId ||
      !UUID.test(String(row.deal_id)) || !UUID.test(String(row.report_id)) ||
      !SHA256.test(String(requestReportHash)) || !SHA256.test(String(row.evidence_root)) ||
      !SHA256.test(String(row.nonce_hash)) || !KEY_ID.test(String(row.signer_key_id)) ||
      row.status !== "PENDING" || !Number.isFinite(expiryMs) || expiryMs <= currentMs ||
      report.id !== row.report_id || report.deal_id !== row.deal_id ||
      report.report_hash !== requestReportHash || report.evidence_hash !== row.evidence_root ||
      report.report_payload === null || typeof report.report_payload !== "object" ||
      (report.report_payload as Record<string, unknown>).signingNonceHash !== row.nonce_hash ||
      (report.report_payload as Record<string, unknown>).reportId !== row.report_id ||
      (report.report_payload as Record<string, unknown>).dealId !== row.deal_id ||
      (report.report_payload as Record<string, unknown>).reportVersion !== report.report_version ||
      (report.report_payload as Record<string, unknown>).evidenceHash !== report.evidence_hash ||
      canonicalJson(report.report_payload) !== canonicalJson(unsigned.canonicalEnvelope) ||
      (unsigned.canonicalEnvelope as Record<string, unknown>).signingNonceHash !== row.nonce_hash ||
      unsigned.digestToSign !== requestReportHash ||
      unsigned.evidence.some((item) => item.report_id !== row.report_id) ||
      unsigned.events.some((item) => item.report_id !== row.report_id || item.deal_id !== row.deal_id) ||
      "report_signature" in report || "signer_key_id" in report) {
    throw new Error("W3M pending signing request is expired or its immutable report bindings do not match.");
  }
  return {
    requestId,
    actorId,
    dealId: String(row.deal_id),
    reportId: String(row.report_id),
    reportHash: String(requestReportHash).toLowerCase(),
    evidenceRoot: String(row.evidence_root).toLowerCase(),
    signerKeyId: String(row.signer_key_id),
    nonceHash: String(row.nonce_hash).toLowerCase(),
    expiresAt: String(expiresAt),
    status: "PENDING",
    unsignedBatch: unsigned as unknown as UnsignedRegistryBatch,
  };
}
