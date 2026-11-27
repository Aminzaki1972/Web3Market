// W3M Protocol V1 — server-side report issue + persistence composition.
// The caller must load authoritative deal/evidence/signer inputs and provide a
// protected signer. The latest report sequence is read server-side; the database
// trigger remains the final concurrency authority and rejects stale concurrent writers.

import {
  prepareAcquisitionProtocolBatch,
  prepareUnsignedAcquisitionProtocolBatch,
  type ProtocolOrchestratorInput,
  type UnsignedProtocolOrchestratorResult,
} from "./protocol-orchestrator.ts";
import type { RegistrySigner, UnsignedRegistryBatch } from "./report-registry-batch.ts";
import { createW3MSigningNonceCommitment } from "./signing-request-challenge.ts";
import { mapTrustedSignerRegistryRows } from "./trusted-signer-registry-adapter.ts";
import { createW3MSigningRequestAtomically } from "./signing-request-persistence-adapter.ts";
import { loadPendingW3MSigningRequest } from "./signing-request-read-adapter.ts";
import { consumeW3MSigningRequestAtomically } from "./signing-request-consume-persistence-adapter.ts";
import { verifyTrustedEthereumReportSignature } from "./signature-verifier.ts";
import {
  persistAcquisitionRegistryBatch,
  type RegistryPersistenceResult,
  type W3MRpcClient,
} from "./supabase-rpc-adapter.ts";
import {
  loadCurrentW3MReportBundle,
  type W3MRegistryReadClient,
} from "./persisted-report-loader.ts";
import { resolveNextW3MReportSequence } from "./report-sequence.ts";

export interface IssueAndPersistReportResult {
  reportId: string;
  reportVersion: number;
  decisionStatus: "PASS" | "INCOMPLETE" | "BLOCKED" | "REVIEW_REQUIRED";
  persistence: RegistryPersistenceResult;
  settlementAuthorized: false;
  executionEnabled: false;
}

export async function issueAndPersistAcquisitionReport(
  input: ProtocolOrchestratorInput,
  signDigest: (digestHex: string) => Promise<RegistrySigner>,
  rpcClient: W3MRpcClient & W3MRegistryReadClient,
): Promise<IssueAndPersistReportResult> {
  // Never trust a browser/caller-selected report version or predecessor pointer.
  const latestBundle = await loadCurrentW3MReportBundle(rpcClient, input.acquisition.dealId);
  let latest: { id: string; deal_id: string; report_version: number } | null = null;
  if (latestBundle.reportRow) {
    const row = latestBundle.reportRow;
    if (typeof row.id !== "string" || typeof row.deal_id !== "string" ||
        typeof row.report_version !== "number") {
      throw new Error("Latest persisted W3M report row cannot establish a safe sequence.");
    }
    latest = { id: row.id, deal_id: row.deal_id, report_version: row.report_version };
  }
  const sequence = resolveNextW3MReportSequence(input.acquisition.dealId, latest);
  const authoritativeInput: ProtocolOrchestratorInput = {
    ...input,
    reportVersion: sequence.reportVersion,
    supersedesReportId: sequence.supersedesReportId,
  };

  const prepared = await prepareAcquisitionProtocolBatch(authoritativeInput, signDigest);
  const persistence = await persistAcquisitionRegistryBatch(rpcClient, prepared.registryBatch);

  if (persistence.reportId !== prepared.registryBatch.report.id) {
    throw new Error("Persisted W3M report identity does not match the prepared report.");
  }

  return {
    reportId: prepared.registryBatch.report.id,
    reportVersion: prepared.registryBatch.report.report_version,
    decisionStatus: prepared.registryBatch.report.status,
    persistence,
    settlementAuthorized: false,
    executionEnabled: false,
  };
}


export interface PreparedUnsignedAcquisitionReportResult {
  reportId: string;
  reportVersion: number;
  signingNonceHash: string;
  registryBatch: UnsignedRegistryBatch;
  aggregation: UnsignedProtocolOrchestratorResult["aggregation"];
  settlementAuthorized: false;
  executionEnabled: false;
}

/**
 * Phase 1 preparation only. Generates the nonce commitment server-side,
 * rebuilds the authoritative evidence snapshot, and returns an unsigned batch.
 * This function deliberately performs no report persistence and no signing.
 */
export async function prepareUnsignedAcquisitionReport(
  input: ProtocolOrchestratorInput,
  rpcClient: W3MRpcClient & W3MRegistryReadClient,
): Promise<PreparedUnsignedAcquisitionReportResult> {
  const latestBundle = await loadCurrentW3MReportBundle(rpcClient, input.acquisition.dealId);
  let latest: { id: string; deal_id: string; report_version: number } | null = null;
  if (latestBundle.reportRow) {
    const row = latestBundle.reportRow;
    if (typeof row.id !== "string" || typeof row.deal_id !== "string" ||
        row.deal_id !== input.acquisition.dealId ||
        typeof row.report_version !== "number" || !Number.isSafeInteger(row.report_version)) {
      throw new Error("Latest persisted W3M report sequence is malformed or belongs to another deal.");
    }
    latest = { id: row.id, deal_id: row.deal_id, report_version: row.report_version };
  }
  const sequence = resolveNextW3MReportSequence(input.acquisition.dealId, latest);
  const signingNonceHash = await createW3MSigningNonceCommitment();
  const preparedInput: ProtocolOrchestratorInput = {
    ...input,
    // Report and child row identities are server-generated, never browser-selected.
    reportId: crypto.randomUUID(),
    evidenceRowIds: [],
    eventRowIds: [],
    reportVersion: sequence.reportVersion,
    supersedesReportId: sequence.supersedesReportId,
    signingNonceHash,
  };
  const prepared = await prepareUnsignedAcquisitionProtocolBatch(preparedInput);
  return {
    reportId: prepared.registryBatch.report.id,
    reportVersion: prepared.registryBatch.report.report_version,
    signingNonceHash,
    registryBatch: prepared.registryBatch,
    aggregation: prepared.aggregation,
    settlementAuthorized: false,
    executionEnabled: false,
  };
}


export interface CreateAcquisitionSigningRequestResult {
  requestId: string;
  expiresAt: string;
  status: "PENDING";
  challengeDigest: string;
  reportId: string;
  reportVersion: number;
  settlementAuthorized: false;
  executionEnabled: false;
}

/**
 * Phase 1 server orchestration: rebuild evidence, bind a fresh nonce commitment,
 * verify the selected trusted signer is currently active, then atomically submit
 * the unsigned batch and signing request to the private RPC contract.
 *
 * The Edge Function must pass actorId from a validated AAL2 session and active
 * admin membership; never take it from the request body.
 */
export async function createAcquisitionSigningRequest(
  input: ProtocolOrchestratorInput,
  actorId: string,
  signerKeyId: string,
  rpcClient: W3MRpcClient & W3MRegistryReadClient,
): Promise<CreateAcquisitionSigningRequestResult> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(actorId)) {
    throw new Error("Signing actor must be a validated admin UUID.");
  }
  const signerRegistry = mapTrustedSignerRegistryRows(input.trustedSignerRegistryRows);
  if (!signerRegistry.ok) {
    throw new Error("Trusted signer registry is invalid: " + signerRegistry.reason);
  }
  const signer = signerRegistry.keys.find((key) => key.keyId === signerKeyId);
  const issuedAt = Date.parse(input.issuedAt);
  if (!signer || signer.status !== "ACTIVE" || signer.revokedAt !== null ||
      !Number.isFinite(issuedAt) || Date.parse(signer.validFrom) > issuedAt ||
      (signer.validUntil !== null && Date.parse(signer.validUntil) <= issuedAt)) {
    throw new Error("Selected hardware signer is not active and valid for this report.");
  }
  const prepared = await prepareUnsignedAcquisitionReport(input, rpcClient);

  const request = await createW3MSigningRequestAtomically(rpcClient, {
    actorId,
    signerKeyId,
    nonceHash: prepared.signingNonceHash,
    evidenceRoot: prepared.registryBatch.report.evidence_hash,
    unsignedBatch: prepared.registryBatch,
  });
  return {
    requestId: request.requestId,
    expiresAt: request.expiresAt,
    status: request.status,
    challengeDigest: request.challengeDigest,
    reportId: prepared.reportId,
    reportVersion: prepared.reportVersion,
    settlementAuthorized: false,
    executionEnabled: false,
  };
}


export interface CompleteAcquisitionSigningRequestResult {
  requestId: string;
  reportId: string;
  reportVersion: number;
  reportHash: string;
  status: "CONSUMED";
  atomic: true;
  idempotentReplay: boolean;
  settlementAuthorized: false;
  executionEnabled: false;
}

/**
 * Phase 2 server orchestration. The pending request and unsigned batch are
 * loaded by actor-bound private RPC, the exact canonical report hash is
 * cryptographically verified against the active signer registry, and the
 * database consume RPC must atomically append the signed batch and consume
 * the one-use request.
 */
export async function completeAcquisitionSigningRequest(
  requestId: string,
  actorId: string,
  signature: string,
  trustedSignerRegistryRows: unknown,
  rpcClient: W3MRpcClient,
  now: () => string = () => new Date().toISOString(),
): Promise<CompleteAcquisitionSigningRequestResult> {
  const checkedAt = now();
  const checkedAtMs = Date.parse(checkedAt);
  if (!Number.isFinite(checkedAtMs)) throw new Error("W3M signing verification time is invalid.");
  const pending = await loadPendingW3MSigningRequest(
    rpcClient,
    requestId,
    actorId,
    () => checkedAtMs,
  );
  const signerRegistry = mapTrustedSignerRegistryRows(trustedSignerRegistryRows);
  if (!signerRegistry.ok) {
    throw new Error("Trusted signer registry is invalid: " + signerRegistry.reason);
  }
  const verification = await verifyTrustedEthereumReportSignature({
    digestHex: pending.reportHash,
    signature,
    signerKeyId: pending.signerKeyId,
    checkedAt,
    purpose: "SETTLEMENT",
  }, signerRegistry.keys);
  if (!verification.valid) {
    throw new Error("Trusted report signature verification failed: " + verification.code);
  }
  const consumed = await consumeW3MSigningRequestAtomically(rpcClient, {
    actorId,
    requestId: pending.requestId,
    reportId: pending.reportId,
    reportHash: pending.reportHash,
    signerKeyId: pending.signerKeyId,
    signature,
    verification,
  });
  return {
    ...consumed,
    settlementAuthorized: false,
    executionEnabled: false,
  };
}
