import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { buildAssetTransferDefinitions, canonicalizeSignedAssetManifest } from "./signed-asset-manifest.ts";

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
