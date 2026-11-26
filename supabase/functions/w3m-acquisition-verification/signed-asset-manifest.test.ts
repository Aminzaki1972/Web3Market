import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { buildAssetTransferDefinitions, canonicalizeSignedAssetManifest, evaluateSignedAssetManifestPortfolio } from "./signed-asset-manifest.ts";
import type { AssetTransferEvent } from "./asset-transfer-orchestrator.ts";

const parties = { sellerId: "seller-1", buyerId: "buyer-1" };
const asset = (overrides: Record<string, unknown> = {}) => ({
  assetId: "repo-main",
  kind: "GITHUB_REPOSITORY",
  provider: "github",
  providerAssetRef: "https://github.com/example/project",
  sellerIdentity: parties.sellerId,
  buyerIdentity: parties.buyerId,
  mandatory: true,
  ...overrides,
});

Deno.test("signed asset manifest is canonicalized in stable asset ID order", () => {
  const result = canonicalizeSignedAssetManifest({
    schemaVersion: 1,
    assets: [asset(), asset({
      assetId: "domain-primary",
      kind: "DOMAIN",
      provider: "cloudflare",
      providerAssetRef: "example.com",
      mandatory: false,
    })],
  }, parties);
  assertEquals(result.assets.map((item) => item.assetId), ["domain-primary", "repo-main"]);
  assertEquals(result.schemaVersion, 1);
});

Deno.test("signed asset manifest rejects empty or optional-only inventories", async () => {
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [],
  }, parties));
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset({ mandatory: false })],
  }, parties));
});

Deno.test("signed asset manifest rejects duplicate IDs and duplicate provider references", async () => {
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset(), asset()],
  }, parties));
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset(), asset({
      assetId: "repo-copy",
    })],
  }, parties));
});

Deno.test("signed asset manifest binds each asset to the server-loaded parties", async () => {
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset({ sellerIdentity: "attacker" })],
  }, parties));
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset({ buyerIdentity: "attacker" })],
  }, parties));
});

Deno.test("signed asset manifest rejects unsupported kinds, providers and schema versions", async () => {
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 2, assets: [asset()],
  }, parties));
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset({ kind: "UNSUPPORTED" })],
  }, parties));
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset({ provider: "GitHub" })],
  }, parties));
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset({ provider: "unlisted-provider" })],
  }, parties));
});

Deno.test("signed asset manifest excludes mutable status, secrets and unapproved fields", async () => {
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset({ status: "BUYER_CONTROL_VERIFIED" })],
  }, parties));
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset({
      providerAssetRef: "https://github.com/example/project?access_token=secret",
    })],
  }, parties));
  await assertRejects(async () => canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset()],
    verified: true,
  }, parties));
});


Deno.test("signed manifest maps each entry to the existing per-asset transfer engine", () => {
  const manifest = canonicalizeSignedAssetManifest({
    schemaVersion: 1,
    assets: [asset(), asset({
      assetId: "domain-primary",
      kind: "DOMAIN",
      provider: "cloudflare",
      providerAssetRef: "example.com",
      mandatory: false,
    })],
  }, parties);
  const definitions = buildAssetTransferDefinitions(manifest, {
    dealId: "deal-1",
    projectId: "project-1",
  });
  assertEquals(definitions.map((item) => item.assetId), ["domain-primary", "repo-main"]);
  assertEquals(definitions[1].sourceProvider, "github");
  assertEquals(definitions[1].sourceAssetRef, "https://github.com/example/project");
  assertEquals(definitions.every((item) => item.dealId === "deal-1" && item.projectId === "project-1"), true);
});


function transferEvents(assetId: string, sourceProvider = "github"): AssetTransferEvent[] {
  const base = {
    assetId, dealId: "deal-1", projectId: "project-1",
    sourceProvider, sourceRecordId: "provider-record-" + assetId,
    sourceVersion: "provider-version-1", proofHash: "a".repeat(64),
    validUntil: "2026-11-27T00:00:00.000Z", authoritative: true,
  };
  const event = (
    eventId: string,
    eventType: AssetTransferEvent["eventType"],
    observedAt: string,
    extra: Partial<AssetTransferEvent> = {},
  ): AssetTransferEvent => ({
    ...base, eventId, eventType, observedAt,
    sourceEventId: eventId,
    ...extra,
  });
  return [
    event(assetId + "-seller", "SELLER_CONTROL_VERIFIED", "2026-11-26T10:00:00.000Z", {
      currentOwnerIdentity: parties.sellerId,
    }),
    event(assetId + "-request", "TRANSFER_REQUESTED", "2026-11-26T10:01:00.000Z", {
      fromIdentity: parties.sellerId, toIdentity: parties.buyerId,
    }),
    event(assetId + "-confirmed", "TRANSFER_CONFIRMED", "2026-11-26T10:02:00.000Z", {
      fromIdentity: parties.sellerId, toIdentity: parties.buyerId,
    }),
    event(assetId + "-buyer", "BUYER_CONTROL_VERIFIED", "2026-11-26T10:03:00.000Z", {
      currentOwnerIdentity: parties.buyerId,
    }),
  ];
}

Deno.test("portfolio passes only when every mandatory signed asset reaches buyer control verified", () => {
  const manifest = canonicalizeSignedAssetManifest({
    schemaVersion: 1,
    assets: [
      asset(),
      asset({
        assetId: "contract-main", kind: "SMART_CONTRACT",
        provider: "bnb-chain", providerAssetRef: "0x1111111111111111111111111111111111111111",
      }),
    ],
  }, parties);
  const now = "2026-11-26T11:00:00.000Z";
  const complete = evaluateSignedAssetManifestPortfolio({
    manifest, dealId: "deal-1", projectId: "project-1",
    events: [...transferEvents("repo-main"), ...transferEvents("contract-main", "bnb-chain")],
    now,
  });
  assertEquals(complete.decision.status, "PASS");
  assertEquals(complete.decision.requiredAssetCount, 2);
  assertEquals(complete.decision.buyerVerifiedAssetCount, 2);

  const incomplete = evaluateSignedAssetManifestPortfolio({
    manifest, dealId: "deal-1", projectId: "project-1",
    events: transferEvents("repo-main"),
    now,
  });
  assertEquals(incomplete.decision.status, "INCOMPLETE");
  assertEquals(incomplete.decision.buyerVerifiedAssetCount, 1);
});

Deno.test("portfolio does not treat transfer confirmation as buyer ownership", () => {
  const manifest = canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset()],
  }, parties);
  const events = transferEvents("repo-main").filter((event) => event.eventType !== "BUYER_CONTROL_VERIFIED");
  const result = evaluateSignedAssetManifestPortfolio({
    manifest, dealId: "deal-1", projectId: "project-1",
    events, now: "2026-11-26T11:00:00.000Z",
  });
  assertEquals(result.decision.status, "INCOMPLETE");
  assertEquals(result.decision.buyerVerifiedAssetCount, 0);
});

Deno.test("portfolio rejects provider events for assets not listed in signed terms", () => {
  const manifest = canonicalizeSignedAssetManifest({
    schemaVersion: 1, assets: [asset()],
  }, parties);
  let rejected = false;
  try {
    evaluateSignedAssetManifestPortfolio({
      manifest, dealId: "deal-1", projectId: "project-1",
      events: transferEvents("unlisted-asset"),
      now: "2026-11-26T11:00:00.000Z",
    });
  } catch { rejected = true; }
  assertEquals(rejected, true);
});
