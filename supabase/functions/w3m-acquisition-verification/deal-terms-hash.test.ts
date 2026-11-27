import { assertEquals, assertNotEquals, assertRejects } from "jsr:@std/assert@1";
import { computeDealTermsHash, type DealTermsSnapshot } from "./deal-terms-hash.ts";

function snapshot(): DealTermsSnapshot {
  return {
    dealId: "deal-terms-1",
    projectId: "project-terms-1",
    buyerId: "buyer-terms-1",
    sellerId: "seller-terms-1",
    amount: "100.00000000",
    currency: "usdt",
    expectedAmount: "100.0",
    chainId: 56,
    safeAddress: "0x2222222222222222222222222222222222222222",
    tokenContract: "0x3333333333333333333333333333333333333333",
    assetManifest: {
      schemaVersion: 1,
      assets: [{
        assetId: "repo-main", kind: "GITHUB_REPOSITORY", provider: "github",
        providerAssetRef: "https://github.com/Aminzaki1972/Web3Market",
        sellerIdentity: "seller-terms-1", buyerIdentity: "buyer-terms-1", mandatory: true,
      }],
    },
    codeAudit: {
      auditId: "22222222-2222-4222-8222-222222222222",
      repositoryOwner: "Aminzaki1972",
      repositoryName: "Web3Market",
      repositoryUrl: "https://github.com/Aminzaki1972/Web3Market",
      commitSha: "a".repeat(40),
      auditType: "code",
      completedAt: "2026-11-01T10:00:00.000Z",
      auditEvidenceHash: "c".repeat(64),
    },
    policy: {
      dealAmount: "100",
      feePercent: "7.5000",
      feeAmount: "7.50000000",
      sellerNetAmount: "92.50000000",
      chainId: 56,
      safeAddress: "0x2222222222222222222222222222222222222222",
      tokenContract: "0x3333333333333333333333333333333333333333",
      sellerWallet: "0x4444444444444444444444444444444444444444",
      platformWallet: "0x2B15cC63eE3b833F502C065767695Fa2B584f8c9",
      safeNonce: "7",
      status: "locked",
    },
  };
}

Deno.test("deal terms hash normalizes exact decimals and EVM addresses", async () => {
  const first = await computeDealTermsHash(snapshot());
  const second = await computeDealTermsHash({
    ...snapshot(),
    amount: "100",
    expectedAmount: "100.000",
    policy: {
      ...snapshot().policy,
      dealAmount: "100.000",
      feePercent: "7.5",
      feeAmount: "7.5",
      sellerNetAmount: "92.5",
      chainId: 56,
      safeAddress: "0x2222222222222222222222222222222222222222",
      tokenContract: "0x3333333333333333333333333333333333333333",
    },
    safeAddress: snapshot().safeAddress.toUpperCase().replace("0X", "0x"),
  });
  assertEquals(first.dealTermsHash, second.dealTermsHash);
});

Deno.test("deal terms hash changes when a recipient or economic term changes", async () => {
  const base = await computeDealTermsHash(snapshot());
  const changed = await computeDealTermsHash({
    ...snapshot(),
    policy: {
      ...snapshot().policy,
      sellerWallet: "0x5555555555555555555555555555555555555555",
    },
  });
  assertNotEquals(base.dealTermsHash, changed.dealTermsHash);
});

Deno.test("deal terms hash changes when the selected audit manifest changes", async () => {
  const base = await computeDealTermsHash(snapshot());
  const changed = await computeDealTermsHash({
    ...snapshot(),
    codeAudit: { ...snapshot().codeAudit, auditEvidenceHash: "d".repeat(64) },
  });
  assertNotEquals(base.dealTermsHash, changed.dealTermsHash);
});

Deno.test("deal terms hash rejects malformed or unsupported audit bindings", async () => {
  const base = snapshot();
  await assertRejects(() => computeDealTermsHash({
    ...base, codeAudit: { ...base.codeAudit, commitSha: "bad" },
  }));
  await assertRejects(() => computeDealTermsHash({
    ...base, codeAudit: { ...base.codeAudit, auditEvidenceHash: "bad" },
  }));
  await assertRejects(() => computeDealTermsHash({
    ...base, codeAudit: { ...base.codeAudit, repositoryUrl: "https://github.com/other/repo" },
  }));
});

Deno.test("deal terms hash rejects unsafe numeric input and mismatched policy amount", async () => {
  await assertRejects(() => computeDealTermsHash({ ...snapshot(), amount: 100 as unknown as string }));
  await assertRejects(() => computeDealTermsHash({
    ...snapshot(),
    policy: { ...snapshot().policy, dealAmount: "99" },
  }));
});

Deno.test("deal terms hash blocks amounts where production fee precision rules disagree", async () => {
  const base = snapshot();
  await assertRejects(() => computeDealTermsHash({
    ...base,
    amount: "0.00000001",
    expectedAmount: "0.00000001",
    policy: {
      ...base.policy,
      dealAmount: "0.00000001",
      feeAmount: "0",
      sellerNetAmount: "0.00000001",
    },
  }));
});


Deno.test("deal terms hash changes when a signed mandatory asset changes", async () => {
  const base = await computeDealTermsHash(snapshot());
  const changed = await computeDealTermsHash({
    ...snapshot(),
    assetManifest: {
      schemaVersion: 1,
      assets: [{
        assetId: "repo-main", kind: "GITHUB_REPOSITORY", provider: "github",
        providerAssetRef: "https://github.com/Aminzaki1972/AnotherProject",
        sellerIdentity: "seller-terms-1", buyerIdentity: "buyer-terms-1", mandatory: true,
      }],
    },
  });
  assertNotEquals(base.dealTermsHash, changed.dealTermsHash);
});

Deno.test("deal terms hash rejects missing, optional-only, or party-mismatched asset manifests", async () => {
  const base = snapshot();
  const manifest = base.assetManifest as { schemaVersion: 1; assets: Array<Record<string, unknown>> };
  await assertRejects(() => computeDealTermsHash({ ...base, assetManifest: null }));
  await assertRejects(() => computeDealTermsHash({
    ...base,
    assetManifest: { schemaVersion: 1, assets: [{ ...manifest.assets[0], mandatory: false }] },
  }));
  await assertRejects(() => computeDealTermsHash({
    ...base,
    assetManifest: { schemaVersion: 1, assets: [{ ...manifest.assets[0], sellerIdentity: "attacker" }] },
  }));
});
