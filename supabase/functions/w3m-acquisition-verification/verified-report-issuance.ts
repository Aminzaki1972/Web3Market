// W3M Protocol V1 — issue, persist, reload, and verify the exact stored report.
// Server-only composition. The caller must provide a service-role client that
// supports both the write RPC and read-only registry queries. This module never
// authorizes settlement or calls Safe; it only proves report persistence integrity.

import {
  issueAndPersistAcquisitionReport,
  type IssueAndPersistReportResult,
} from "./protocol-service.ts";
import type { ProtocolOrchestratorInput } from "./protocol-orchestrator.ts";
import type { RegistrySigner } from "./report-registry-batch.ts";
import type { W3MRpcClient } from "./supabase-rpc-adapter.ts";
import {
  loadCurrentW3MReportBundle,
  type W3MRegistryReadClient,
} from "./persisted-report-loader.ts";
import { verifyPersistedW3MReport } from "./persisted-report-guard.ts";
import { verifySnapshotDealAgreement } from "./report-agreement-snapshot-verifier.ts";
import { loadW3MAcquisitionSourceSnapshot } from "./report-source-snapshot-loader.ts";
import { evaluateSignedAssetManifestPortfolio } from "./signed-asset-manifest.ts";

export interface VerifiedReportIssuanceResult {
  issuance: IssueAndPersistReportResult;
  persistedReportVerified: boolean;
  persistedReportIssues: string[];
  settlementAuthorized: false;
  executionEnabled: false;
}

export async function issuePersistAndVerifyW3MReport(
  input: ProtocolOrchestratorInput,
  signDigest: (digestHex: string) => Promise<RegistrySigner>,
  serviceClient: W3MRpcClient & W3MRegistryReadClient,
): Promise<VerifiedReportIssuanceResult> {
  // Rebuild the report's deal/party/terms context from service-role database
  // rows and cryptographically verify both current party acceptances before
  // allowing the report pipeline to sign or persist anything.
  const source = await loadW3MAcquisitionSourceSnapshot(
    serviceClient,
    input.acquisition.dealId,
  );
  const assetPortfolio = evaluateSignedAssetManifestPortfolio({
    manifest: source.assetManifest,
    dealId: input.acquisition.dealId,
    projectId: input.acquisition.projectId,
    events: input.acquisition.assetTransferEvents ?? [],
    now: input.acquisition.now,
  });
  if (assetPortfolio.decision.status !== "PASS") {
    throw new Error("W3M signed asset portfolio is not complete: " + assetPortfolio.decision.status +
      "; pending=" + assetPortfolio.decision.pendingAssetIds.join(",") +
      "; failed=" + assetPortfolio.decision.failedAssetIds.join(",") +
      "; review=" + assetPortfolio.decision.reviewAssetIds.join(","));
  }
  const agreement = verifySnapshotDealAgreement({
    deal: source.deal,
    buyerProfile: source.buyerProfile,
    sellerProfile: source.sellerProfile,
    termsVersion: source.termsVersion,
    acceptances: source.acceptances,
    now: input.acquisition.now,
  });
  const normalizedInputTermsHash = input.dealTermsHash.replace(/^0x/i, "").toLowerCase();
  if (
    agreement.dealId !== input.acquisition.dealId ||
    agreement.termsHash !== normalizedInputTermsHash ||
    source.project.id !== input.acquisition.projectId ||
    source.deal.buyer_id !== input.acquisition.buyerIdentity ||
    source.deal.seller_id !== input.acquisition.sellerIdentity
  ) {
    throw new Error("W3M source snapshot and cryptographically verified agreement do not match the requested acquisition report.");
  }

  const issuance = await issueAndPersistAcquisitionReport(input, signDigest, serviceClient);

  // Reload every report, including diagnostic non-PASS reports. A successful
  // write RPC alone is not proof that the exact issued row is now the latest
  // persisted version for this deal.
  const bundle = await loadCurrentW3MReportBundle(serviceClient, input.acquisition.dealId);
  if (!bundle.reportRow || bundle.reportRow.id !== issuance.reportId ||
      bundle.latestReportVersion !== issuance.reportVersion) {
    throw new Error("Persisted W3M report is missing, superseded, or does not match the issued report.");
  }

  // Non-PASS reports are valid diagnostic records, but are never settlement
  // candidates. Their persistence identity is checked above, but they are not
  // labeled as verified settlement reports.
  if (issuance.decisionStatus !== "PASS") {
    return {
      issuance,
      persistedReportVerified: false,
      persistedReportIssues: ["REPORT_NOT_PASS_SETTLEMENT_CANDIDATE"],
      settlementAuthorized: false,
      executionEnabled: false,
    };
  }

  const verification = await verifyPersistedW3MReport({
    expectedDealId: input.acquisition.dealId,
    expectedProjectId: input.acquisition.projectId,
    expectedBuyerId: input.acquisition.buyerIdentity,
    expectedSellerId: input.acquisition.sellerIdentity,
    currentDealTermsHash: input.dealTermsHash,
    latestReportVersion: bundle.latestReportVersion,
    now: input.acquisition.now,
    reportRow: bundle.reportRow,
    evidenceRows: bundle.evidenceRows,
    trustedSignerRegistryRows: bundle.trustedSignerRegistryRows,
  });

  if (!verification.authorized) {
    throw new Error("Persisted W3M report verification failed: " + verification.issues.join(", "));
  }

  return {
    issuance,
    persistedReportVerified: true,
    persistedReportIssues: [],
    settlementAuthorized: false,
    executionEnabled: false,
  };
}
