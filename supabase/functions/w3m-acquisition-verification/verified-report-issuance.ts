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
import {
  composeW3MServerVerifiedAssetEvidence,
  type W3MServerEvidenceComposerDependencies,
} from "./server-evidence-composer.ts";
import { canonicalJson, sha256Hex, type AcquisitionEvidence } from "./decision-engine.ts";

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
  evidenceDependencies: W3MServerEvidenceComposerDependencies,
): Promise<VerifiedReportIssuanceResult> {
  // Rebuild the report's deal/party/terms context from service-role database
  // rows and cryptographically verify both current party acceptances before
  // allowing the report pipeline to sign or persist anything.
  const source = await loadW3MAcquisitionSourceSnapshot(
    serviceClient,
    input.acquisition.dealId,
  );
  // Never trust assetTransferEvents carried in the caller's orchestration
  // input. Re-fetch each mandatory asset through injected server-only adapters
  // and evaluate only that fresh, provider-authenticated sequence.
  const composedAssets = await composeW3MServerVerifiedAssetEvidence({
    source,
    now: input.acquisition.now,
    dependencies: evidenceDependencies,
  });
  const assetPortfolio = composedAssets.portfolio;
  if (assetPortfolio.decision.status !== "PASS") {
    throw new Error("W3M signed asset portfolio is not complete: " + assetPortfolio.decision.status +
      "; pending=" + assetPortfolio.decision.pendingAssetIds.join(",") +
      "; failed=" + assetPortfolio.decision.failedAssetIds.join(",") +
      "; review=" + assetPortfolio.decision.reviewAssetIds.join(","));
  }

  const assetPortfolioEvidence: AcquisitionEvidence[] = [];
  for (const state of assetPortfolio.states.filter((item) => item.definition.mandatory)) {
    const sellerEvent = state.events.find((event) => event.eventType === "SELLER_CONTROL_VERIFIED");
    const buyerEvent = state.events.find((event) => event.eventType === "BUYER_CONTROL_VERIFIED");
    if (!sellerEvent || !buyerEvent || state.status !== "BUYER_CONTROL_VERIFIED") {
      throw new Error("Mandatory signed asset is missing independent seller or buyer control proof.");
    }
    const eventSequence = state.events.map((event) => ({
      eventId: event.eventId,
      eventType: event.eventType,
      sourceProvider: event.sourceProvider,
      sourceRecordId: event.sourceRecordId,
      sourceVersion: event.sourceVersion,
      sourceEventId: event.sourceEventId,
      proofHash: event.proofHash,
      observedAt: event.observedAt,
      validUntil: event.validUntil,
      currentOwnerIdentity: event.currentOwnerIdentity ?? null,
      fromIdentity: event.fromIdentity ?? null,
      toIdentity: event.toIdentity ?? null,
    }));
    const sequenceHash = await sha256Hex(canonicalJson({
      assetId: state.definition.assetId,
      dealId: state.definition.dealId,
      projectId: state.definition.projectId,
      provider: state.definition.sourceProvider,
      providerAssetRef: state.definition.sourceAssetRef,
      sellerIdentity: state.definition.sellerIdentity,
      buyerIdentity: state.definition.buyerIdentity,
      eventSequence,
    }));
    const validUntil = state.events
      .map((event) => event.validUntil)
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    const commonMetadata = {
      assetId: state.definition.assetId,
      assetKind: state.definition.kind,
      provider: state.definition.sourceProvider,
      providerAssetRef: state.definition.sourceAssetRef,
      sellerIdentity: state.definition.sellerIdentity,
      buyerIdentity: state.definition.buyerIdentity,
      eventSequence,
      portfolioEngineStatus: state.status,
    };
    assetPortfolioEvidence.push(
      {
        id: "w3m-asset:" + state.definition.assetId + ":seller-control",
        type: "OWNERSHIP_CONTROL",
        result: "PASS",
        mandatory: true,
        dealId: input.acquisition.dealId,
        projectId: input.acquisition.projectId,
        contentHash: sellerEvent.proofHash,
        observedAt: sellerEvent.observedAt,
        validUntil,
        sourceRecordId: sellerEvent.sourceRecordId,
        sourceVersion: sellerEvent.sourceVersion,
        metadata: { ...commonMetadata, sellerControlVerified: true, sourceEventId: sellerEvent.sourceEventId },
      },
      {
        id: "w3m-asset:" + state.definition.assetId + ":buyer-control",
        type: "ASSET_TRANSFER",
        result: "PASS",
        mandatory: true,
        dealId: input.acquisition.dealId,
        projectId: input.acquisition.projectId,
        contentHash: sequenceHash,
        observedAt: buyerEvent.observedAt,
        validUntil,
        sourceRecordId: buyerEvent.sourceRecordId,
        sourceVersion: buyerEvent.sourceVersion,
        metadata: {
          ...commonMetadata,
          transferConfirmed: true,
          buyerControlVerified: true,
          sourceEventId: buyerEvent.sourceEventId,
          transferSequenceHash: sequenceHash,
        },
      },
    );
  }
  if (assetPortfolioEvidence.length !== assetPortfolio.decision.requiredAssetCount * 2) {
    throw new Error("Signed asset portfolio evidence count does not match mandatory manifest assets.");
  }
  // The orchestrator adds exactly one server-selected Code Audit record after
  // this boundary; revenue evidence is appended by the unified aggregator.
  const expectedEvidenceRows = input.acquisition.baseEvidence.length + 1 +
    assetPortfolioEvidence.length + (input.acquisition.revenueEvidence ? 1 : 0);
  if (input.evidenceRowIds.length !== expectedEvidenceRows ||
      input.eventRowIds.length !== expectedEvidenceRows + 1) {
    throw new Error("Report registry row ID allocation does not match the signed multi-asset evidence count.");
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

  const authoritativeInput: ProtocolOrchestratorInput = {
    ...input,
    acquisition: {
      ...input.acquisition,
      assetTransferEvents: composedAssets.events,
      assetPortfolioEvidence,
    },
  };
  const issuance = await issueAndPersistAcquisitionReport(authoritativeInput, signDigest, serviceClient);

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
