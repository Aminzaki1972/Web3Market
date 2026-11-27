import {
  composeW3MServerVerifiedAssetEvidence,
  type W3MServerEvidenceComposerDependencies,
} from "./server-evidence-composer.ts";
import type { W3MAcquisitionSourceSnapshot } from "./report-source-snapshot-loader.ts";
import type { AssetTransferDefinition, AssetTransferEvent } from "./asset-transfer-orchestrator.ts";

const DEAL = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const SELLER = "33333333-3333-4333-8333-333333333333";
const BUYER = "44444444-4444-4444-8444-444444444444";
const NOW = "2026-11-27T12:00:00.000Z";
const DEFINITION: AssetTransferDefinition = {
  assetId: "repo-main",
  dealId: DEAL,
  projectId: PROJECT,
  kind: "GITHUB_REPOSITORY",
  sourceProvider: "github",
  sourceAssetRef: "https://github.com/seller/project",
  sellerIdentity: SELLER,
  buyerIdentity: BUYER,
  mandatory: true,
};

function source(): W3MAcquisitionSourceSnapshot {
  return {
    deal: { id: DEAL, buyer_id: BUYER, seller_id: SELLER },
    project: { id: PROJECT },
    buyerProfile: { id: BUYER },
    sellerProfile: { id: SELLER },
    termsVersion: { id: "55555555-5555-4555-8555-555555555555" },
    assetManifest: {
      schemaVersion: 1,
      assets: [{
        assetId: DEFINITION.assetId,
        kind: DEFINITION.kind,
        provider: DEFINITION.sourceProvider,
        providerAssetRef: DEFINITION.sourceAssetRef,
        sellerIdentity: SELLER,
        buyerIdentity: BUYER,
        mandatory: true,
      }],
    },
    assetTransferDefinitions: [DEFINITION],
    acceptances: [],
    auditSnapshot: {},
    disputes: [],
    disputeDecisions: [],
    paymentTransactions: [],
    sourcePolicy: {
      databaseRowsAreBindingsNotProof: true,
      paymentReceiptMustBeReverifiedOnBnb: true,
      agreementSignaturesMustBeCryptographicallyVerified: true,
      sellerAndBuyerAssetControlMustBeProviderVerified: true,
      reportSigningAndPersistenceNotPerformed: true,
      settlementAuthorized: false,
      executionEnabled: false,
    },
  } as unknown as W3MAcquisitionSourceSnapshot;
}

function validEvents(): AssetTransferEvent[] {
  const times = [
    "2026-11-27T11:59:00.000Z",
    "2026-11-27T11:59:10.000Z",
    "2026-11-27T11:59:20.000Z",
    "2026-11-27T11:59:30.000Z",
  ];
  const types: AssetTransferEvent["eventType"][] = [
    "SELLER_CONTROL_VERIFIED",
    "TRANSFER_REQUESTED",
    "TRANSFER_CONFIRMED",
    "BUYER_CONTROL_VERIFIED",
  ];
  return types.map((eventType, index) => ({
    eventId: "event-" + index,
    eventType,
    assetId: DEFINITION.assetId,
    dealId: DEAL,
    projectId: PROJECT,
    sourceProvider: "github",
    sourceRecordId: "123456",
    sourceVersion: "etag-v" + index,
    sourceEventId: "github-event-" + index,
    proofHash: "a".repeat(64),
    observedAt: times[index],
    validUntil: "2026-11-27T12:04:00.000Z",
    authoritative: true,
    ...(index === 0 ? { currentOwnerIdentity: SELLER } : {}),
    ...(index === 1 || index === 2 ? { fromIdentity: SELLER, toIdentity: BUYER } : {}),
    ...(index === 3 ? { currentOwnerIdentity: BUYER } : {}),
  }));
}

Deno.test("server evidence composer accepts only a complete fresh provider sequence", async () => {
  const events = validEvents();
  const dependencies: W3MServerEvidenceComposerDependencies = {
    async loadFreshAssetEvents({ definition }) {
      if (definition.assetId !== DEFINITION.assetId) throw new Error("wrong asset");
      return events;
    },
  };
  const result = await composeW3MServerVerifiedAssetEvidence({
    source: source(),
    now: NOW,
    dependencies,
  });
  if (result.portfolio.decision.status !== "PASS" || result.events.length !== 4 ||
      result.settlementAuthorized !== false || result.executionEnabled !== false) {
    throw new Error("server evidence composition did not preserve the fail-closed contract");
  }
});

Deno.test("server evidence composer rejects missing or incomplete provider adapters", async () => {
  let rejected = false;
  try {
    await composeW3MServerVerifiedAssetEvidence({
      source: source(),
      now: NOW,
      dependencies: { async loadFreshAssetEvents() { return []; } },
    });
  } catch { rejected = true; }
  if (!rejected) throw new Error("missing provider sequence was accepted");

  rejected = false;
  try {
    await composeW3MServerVerifiedAssetEvidence({
      source: source(),
      now: NOW,
      dependencies: undefined as unknown as W3MServerEvidenceComposerDependencies,
    });
  } catch { rejected = true; }
  if (!rejected) throw new Error("missing trusted adapter dependency was accepted");
});

Deno.test("server evidence composer rejects stale, cross-deal, and forged-party events", async () => {
  const scenarios = [
    (events: AssetTransferEvent[]) => { events[2].validUntil = "2026-11-27T11:59:19.000Z"; },
    (events: AssetTransferEvent[]) => { events[1].dealId = "99999999-9999-4999-8999-999999999999"; },
    (events: AssetTransferEvent[]) => { events[3].currentOwnerIdentity = SELLER; },
    (events: AssetTransferEvent[]) => { events[2].fromIdentity = BUYER; },
    (events: AssetTransferEvent[]) => { events[0].authoritative = false; },
    (events: AssetTransferEvent[]) => { events[1].observedAt = events[0].observedAt; },
  ];
  for (const mutate of scenarios) {
    const events = validEvents();
    mutate(events);
    let rejected = false;
    try {
      await composeW3MServerVerifiedAssetEvidence({
        source: source(),
        now: NOW,
        dependencies: { async loadFreshAssetEvents() { return events; } },
      });
    } catch { rejected = true; }
    if (!rejected) throw new Error("invalid provider evidence sequence was accepted");
  }
});

Deno.test("server evidence composer blocks mandatory DOMAIN assets before any registrar adapter call", async () => {
  const domainDefinition: AssetTransferDefinition = {
    ...DEFINITION,
    assetId: "domain-primary",
    kind: "DOMAIN",
    sourceProvider: "nicenic",
    sourceAssetRef: "example.com",
  };
  const domainSource = {
    ...source(),
    assetManifest: {
      schemaVersion: 1 as const,
      assets: [{
        assetId: domainDefinition.assetId,
        kind: "DOMAIN" as const,
        provider: "nicenic",
        providerAssetRef: "example.com",
        sellerIdentity: SELLER,
        buyerIdentity: BUYER,
        mandatory: true,
      }],
    },
    assetTransferDefinitions: [domainDefinition],
  } as unknown as W3MAcquisitionSourceSnapshot;
  let adapterCalled = false;
  let rejected = false;
  try {
    await composeW3MServerVerifiedAssetEvidence({
      source: domainSource,
      now: NOW,
      dependencies: {
        async loadFreshAssetEvents() {
          adapterCalled = true;
          return validEvents();
        },
      },
    });
  } catch (error) {
    rejected = String(error).includes("signed manifest binds the transfer route");
  }
  if (!rejected || adapterCalled) {
    throw new Error("mandatory domain asset was sent to a registrar adapter before its signed route was ready");
  }
});
