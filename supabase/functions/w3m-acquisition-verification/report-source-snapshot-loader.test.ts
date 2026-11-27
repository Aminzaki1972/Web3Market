import { loadW3MAcquisitionSourceSnapshot } from "./report-source-snapshot-loader.ts";
import type { W3MRegistryReadClient, W3MRegistryReadResult, W3MRegistrySelectQuery } from "./persisted-report-loader.ts";

const DEAL = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const BUYER = "33333333-3333-4333-8333-333333333333";
const SELLER = "44444444-4444-4444-8444-444444444444";
const TERMS = "55555555-5555-4555-8555-555555555555";
const AUDIT = "66666666-6666-4666-8666-666666666666";
const WALLET_B = "0x1111111111111111111111111111111111111111";
const WALLET_S = "0x2222222222222222222222222222222222222222";
const HASH = "0x" + "a".repeat(64);
const SIGNATURE = "0x" + "b".repeat(130);

function fixtures() {
  return {
    deals: [{ id: DEAL, project_id: PROJECT, buyer_id: BUYER, seller_id: SELLER }],
    projects: [{ id: PROJECT, owner_id: SELLER }],
    profiles: [{ id: BUYER }, { id: SELLER }],
    w3m_deal_terms_versions: [{
      id: TERMS, deal_id: DEAL, project_id: PROJECT, buyer_id: BUYER, seller_id: SELLER,
      terms_hash: "terms-hash", canonical_terms: { assetManifest: { schemaVersion: 1, assets: [{ assetId: "repo-main", kind: "GITHUB_REPOSITORY", provider: "github", providerAssetRef: "https://github.com/seller/project", sellerIdentity: SELLER, buyerIdentity: BUYER, mandatory: true }] }, assets: [], codeAudit: { auditId: AUDIT, repositoryOwner: "seller", repositoryName: "project", repositoryUrl: "https://github.com/seller/project", commitSha: "c".repeat(40), auditType: "complete", completedAt: "2026-11-20T10:00:00.000Z", auditEvidenceHash: "a".repeat(64) } }, terms_version: 1,
    }],
    w3m_deal_agreement_acceptances: [
      { deal_id: DEAL, terms_version_id: TERMS, party_role: "BUYER", party_id: BUYER, terms_hash: "terms-hash", wallet_address: WALLET_B, typed_data_digest: HASH, signature: SIGNATURE },
      { deal_id: DEAL, terms_version_id: TERMS, party_role: "SELLER", party_id: SELLER, terms_hash: "terms-hash", wallet_address: WALLET_S, typed_data_digest: HASH, signature: SIGNATURE },
    ],
    w3m_deal_code_audit_snapshots: [{
      deal_id: DEAL, project_id: PROJECT, audit_id: AUDIT,
      manifest_version: "w3m-audit-manifest-v1", manifest_hash: "a".repeat(64), snapshot_version: 1,
      commit_sha: "c".repeat(40), repository_owner: "seller", repository_name: "project", repository_url: "https://github.com/seller/project",
      completed_at: "2026-11-20T10:00:00.000Z", audit_type: "complete",
    }],
    deal_disputes: [],
    w3m_deal_dispute_decisions: [],
    blockchain_transactions: [],
  } as Record<string, unknown[]>;
}
function mockClient(data: Record<string, unknown[]>): W3MRegistryReadClient {
  return {
    from(table: string) {
      let current = [...(data[table] ?? [])];
      const builder = {
        eq(column: string, value: unknown) { current = current.filter((item) => (item as Record<string, unknown>)[column] === value); return builder; },
        order(column: string, options: { ascending: boolean }) {
          current.sort((a,b) => {
            const av = (a as Record<string, unknown>)[column] as string | number;
            const bv = (b as Record<string, unknown>)[column] as string | number;
            const cmp = av < bv ? -1 : av > bv ? 1 : 0;
            return options.ascending ? cmp : -cmp;
          });
          return builder;
        },
        limit(count: number) { current = current.slice(0,count); return builder; },
        range(from: number,to: number) { current = current.slice(from,to+1); return builder; },
        async maybeSingle(): Promise<W3MRegistryReadResult> { return { data: current.length === 1 ? current[0] : null, error: null }; },
        then(resolve: (value: W3MRegistryReadResult) => unknown, reject?: (reason: unknown) => unknown) {
          return Promise.resolve({ data: current, error: null }).then(resolve,reject);
        },
      };
      return { select(_columns: string): W3MRegistrySelectQuery { return builder as unknown as W3MRegistrySelectQuery; } };
    },
  };
}
Deno.test("report source loader binds deal, parties, latest terms, both acceptances and audit snapshot", async () => {
  const result = await loadW3MAcquisitionSourceSnapshot(mockClient(fixtures()), DEAL);
  if (result.deal.id !== DEAL || result.acceptances.length !== 2 || result.auditSnapshot.audit_id !== AUDIT || result.assetManifest.assets.length !== 1 || result.assetTransferDefinitions[0].dealId !== DEAL) {
    throw new Error("source snapshot did not preserve authoritative bindings");
  }
  if (result.sourcePolicy.settlementAuthorized !== false || result.sourcePolicy.executionEnabled !== false) {
    throw new Error("read-only loader crossed settlement boundary");
  }
});
Deno.test("report source loader rejects missing or duplicate party acceptances", async () => {
  const data = fixtures();
  data.w3m_deal_agreement_acceptances.pop();
  let rejected = false;
  try { await loadW3MAcquisitionSourceSnapshot(mockClient(data), DEAL); } catch { rejected = true; }
  if (!rejected) throw new Error("missing seller acceptance was accepted");
  const duplicate = fixtures();
  duplicate.w3m_deal_agreement_acceptances.push({ deal_id: DEAL, terms_version_id: TERMS, party_role: "BUYER", party_id: BUYER, terms_hash: "terms-hash", wallet_address: WALLET_B, typed_data_digest: HASH, signature: SIGNATURE });
  rejected = false;
  try { await loadW3MAcquisitionSourceSnapshot(mockClient(duplicate), DEAL); } catch { rejected = true; }
  if (!rejected) throw new Error("duplicate party acceptance was accepted");
});
Deno.test("report source loader rejects mismatched audit and acceptance bindings", async () => {
  const data = fixtures();
  (data.w3m_deal_code_audit_snapshots[0] as Record<string, unknown>).project_id = BUYER;
  let rejected = false;
  try { await loadW3MAcquisitionSourceSnapshot(mockClient(data), DEAL); } catch { rejected = true; }
  if (!rejected) throw new Error("cross-project audit snapshot was accepted");
  const data2 = fixtures();
  (data2.w3m_deal_agreement_acceptances[0] as Record<string, unknown>).terms_hash = "other";
  rejected = false;
  try { await loadW3MAcquisitionSourceSnapshot(mockClient(data2), DEAL); } catch { rejected = true; }
  if (!rejected) throw new Error("acceptance for different terms hash was accepted");
  const data3 = fixtures();
  const canonical = (data3.w3m_deal_terms_versions[0] as Record<string, unknown>).canonical_terms as Record<string, unknown>;
  canonical.codeAudit = { ...(canonical.codeAudit as Record<string, unknown>), auditEvidenceHash: "d".repeat(64) };
  rejected = false;
  try { await loadW3MAcquisitionSourceSnapshot(mockClient(data3), DEAL); } catch { rejected = true; }
  if (!rejected) throw new Error("audit snapshot not matching immutable signed terms was accepted");
  const data4 = fixtures();
  const canonical4 = (data4.w3m_deal_terms_versions[0] as Record<string, unknown>).canonical_terms as Record<string, unknown>;
  canonical4.codeAudit = { ...(canonical4.codeAudit as Record<string, unknown>), commitSha: "invalid" };
  rejected = false;
  try { await loadW3MAcquisitionSourceSnapshot(mockClient(data4), DEAL); } catch { rejected = true; }
  if (!rejected) throw new Error("malformed signed audit binding was accepted");
});
Deno.test("report source loader rejects invalid deal IDs before database access", async () => {
  let rejected = false;
  try { await loadW3MAcquisitionSourceSnapshot(mockClient(fixtures()), "not-a-uuid"); } catch { rejected = true; }
  if (!rejected) throw new Error("invalid deal id was accepted");
});


Deno.test("report source loader rejects a signed manifest with missing mandatory assets", async () => {
  const data = fixtures();
  const terms = (data.w3m_deal_terms_versions[0] as Record<string, unknown>).canonical_terms as Record<string, unknown>;
  terms.assetManifest = { schemaVersion: 1, assets: [{ assetId: "repo-main", kind: "GITHUB_REPOSITORY", provider: "github", providerAssetRef: "https://github.com/seller/project", sellerIdentity: SELLER, buyerIdentity: BUYER, mandatory: false }] };
  let rejected = false;
  try { await loadW3MAcquisitionSourceSnapshot(mockClient(data), DEAL); } catch { rejected = true; }
  if (!rejected) throw new Error("optional-only signed asset manifest was accepted");
});
