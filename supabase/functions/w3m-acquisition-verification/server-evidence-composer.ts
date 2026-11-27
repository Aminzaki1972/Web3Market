// W3M Protocol V1 — server-only provider evidence composition boundary.
// This module accepts no HTTP request, browser payload, or database evidence claim.
// Provider callbacks must be wired by a trusted Edge Function using server-side
// credentials and freshly fetched provider state. It never transfers assets,
// signs reports, persists rows, authorizes settlement, or calls Safe.

import type { W3MAcquisitionSourceSnapshot } from "./report-source-snapshot-loader.ts";
import {
  evaluateSignedAssetManifestPortfolio,
  type SignedAssetPortfolioEvaluation,
} from "./signed-asset-manifest.ts";
import type { AssetTransferDefinition, AssetTransferEvent } from "./asset-transfer-orchestrator.ts";

const REQUIRED_SEQUENCE = [
  "SELLER_CONTROL_VERIFIED",
  "TRANSFER_REQUESTED",
  "TRANSFER_CONFIRMED",
  "BUYER_CONTROL_VERIFIED",
] as const;

export interface W3MServerEvidenceComposerDependencies {
  /**
   * Server-only adapter dispatch. Must perform fresh provider reads and return
   * provider-authenticated events; never implement this from client payloads or
   * persisted event rows. A missing provider implementation must throw.
   */
  loadFreshAssetEvents(input: {
    definition: AssetTransferDefinition;
    deal: W3MAcquisitionSourceSnapshot["deal"];
    project: W3MAcquisitionSourceSnapshot["project"];
    now: string;
  }): Promise<AssetTransferEvent[]>;
}

export interface W3MComposedServerAssetEvidence {
  events: AssetTransferEvent[];
  portfolio: SignedAssetPortfolioEvaluation;
  source: "SERVER_PROVIDER_ADAPTERS";
  settlementAuthorized: false;
  executionEnabled: false;
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function assertFreshProviderSequence(
  definition: AssetTransferDefinition,
  events: AssetTransferEvent[],
  now: string,
): void {
  if (!Array.isArray(events) || events.length !== REQUIRED_SEQUENCE.length) {
    throw new Error("Provider adapter must return the complete four-step transfer sequence for each mandatory asset.");
  }
  const eventIds = new Set<string>();
  const sourceEventIds = new Set<string>();
  let previousObservedAt = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < REQUIRED_SEQUENCE.length; index += 1) {
    const event = events[index];
    if (!event || event.eventType !== REQUIRED_SEQUENCE[index] ||
        event.assetId !== definition.assetId ||
        event.dealId !== definition.dealId ||
        event.projectId !== definition.projectId ||
        event.sourceProvider !== definition.sourceProvider ||
        !event.authoritative ||
        typeof event.proofHash !== "string" || !/^[0-9a-f]{64}$/i.test(event.proofHash) ||
        typeof event.eventId !== "string" || !event.eventId.trim() ||
        typeof event.sourceEventId !== "string" || !event.sourceEventId.trim() ||
        typeof event.sourceRecordId !== "string" || !event.sourceRecordId.trim() ||
        typeof event.sourceVersion !== "string" || !event.sourceVersion.trim() ||
        !validTimestamp(event.observedAt) || !validTimestamp(event.validUntil) ||
        Date.parse(event.observedAt) > Date.parse(now) ||
        Date.parse(event.validUntil) <= Date.parse(now) ||
        Date.parse(event.validUntil) <= Date.parse(event.observedAt) ||
        Date.parse(event.observedAt) <= previousObservedAt) {
      throw new Error("Provider event sequence is malformed, stale, out of order, or bound to a different signed asset.");
    }
    if (eventIds.has(event.eventId) || sourceEventIds.has(event.sourceEventId)) {
      throw new Error("Provider event identifiers must be unique within an asset transfer sequence.");
    }
    eventIds.add(event.eventId);
    sourceEventIds.add(event.sourceEventId);
    previousObservedAt = Date.parse(event.observedAt);

    if (index === 0 && event.currentOwnerIdentity !== definition.sellerIdentity) {
      throw new Error("Fresh provider evidence does not prove seller control.");
    }
    if ((index === 1 || index === 2) &&
        (event.fromIdentity !== definition.sellerIdentity ||
         event.toIdentity !== definition.buyerIdentity)) {
      throw new Error("Provider transfer request/confirmation does not bind the exact signed seller and buyer.");
    }
    if (index === 3 && event.currentOwnerIdentity !== definition.buyerIdentity) {
      throw new Error("Fresh provider evidence does not prove buyer control after transfer.");
    }
  }
}

/**
 * Re-fetches mandatory assets through server-injected provider adapters and
 * replays the returned evidence against the immutable signed Asset Manifest.
 * The caller must pass the source snapshot loaded with service-role access.
 */
export async function composeW3MServerVerifiedAssetEvidence(input: {
  source: W3MAcquisitionSourceSnapshot;
  now: string;
  dependencies: W3MServerEvidenceComposerDependencies;
}): Promise<W3MComposedServerAssetEvidence> {
  if (!Number.isFinite(Date.parse(input.now))) {
    throw new Error("A valid server evaluation timestamp is required.");
  }
  if (!input.dependencies || typeof input.dependencies.loadFreshAssetEvents !== "function") {
    throw new Error("Trusted server-side provider adapters are required; evidence cannot be inferred from database rows.");
  }

  const mandatory = input.source.assetTransferDefinitions.filter((item) => item.mandatory);
  if (mandatory.length === 0) {
    throw new Error("The signed Asset Manifest contains no mandatory assets.");
  }
  const domainAssets = mandatory.filter((item) => item.kind === "DOMAIN");
  if (domainAssets.length > 0) {
    throw new Error(
      "Mandatory domain assets remain REVIEW_REQUIRED until the signed manifest binds the transfer route and registry-policy snapshot: " +
      domainAssets.map((item) => item.assetId).join(","),
    );
  }

  const events: AssetTransferEvent[] = [];
  for (const definition of mandatory) {
    const freshEvents = await input.dependencies.loadFreshAssetEvents({
      definition,
      deal: input.source.deal,
      project: input.source.project,
      now: input.now,
    });
    assertFreshProviderSequence(definition, freshEvents, input.now);
    events.push(...freshEvents);
  }

  const portfolio = evaluateSignedAssetManifestPortfolio({
    manifest: input.source.assetManifest,
    dealId: String(input.source.deal.id),
    projectId: String(input.source.project.id),
    events,
    now: input.now,
  });
  if (portfolio.decision.status !== "PASS") {
    throw new Error("Server-verified signed asset portfolio is not complete: " + portfolio.decision.status);
  }

  return {
    events,
    portfolio,
    source: "SERVER_PROVIDER_ADAPTERS",
    settlementAuthorized: false,
    executionEnabled: false,
  };
}
