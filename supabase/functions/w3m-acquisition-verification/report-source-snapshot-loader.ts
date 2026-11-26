// W3M Protocol V1 — read-only authoritative report source snapshot.
// This module loads source rows only. It does not convert database claims into
// verified evidence, call providers, sign reports, persist reports, or authorize settlement.
import type { W3MRegistryReadClient, W3MRegistryReadResult, W3MRegistrySelectQuery } from "./persisted-report-loader.ts";
import { parseDealCodeAuditBinding } from "./deal-code-audit-binding.ts";
import { buildAssetTransferDefinitions, canonicalizeSignedAssetManifest, type CanonicalSignedAssetManifest } from "./signed-asset-manifest.ts";
import type { AssetTransferDefinition } from "./asset-transfer-orchestrator.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ADDRESS = /^0x[0-9a-f]{40}$/i;

type Row = Record<string, unknown>;
function row(value: unknown, label: string): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("W3M " + label + " row is missing or malformed.");
  return value as Row;
}
function rows(value: unknown, label: string): Row[] {
  if (!Array.isArray(value) || value.some((item) => !item || typeof item !== "object" || Array.isArray(item))) {
    throw new Error("W3M " + label + " rows are missing or malformed.");
  }
  return value as Row[];
}
function text(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("W3M " + label + " is missing.");
  return value.trim();
}
const SELECT_COLUMNS: Record<string, string> = {
  deals: "id,project_id,buyer_id,seller_id,chain_id,safe_address,token_contract,expected_amount,payment_tx_hash,payment_status,delivery_status,delivery_data,delivery_accepted_at,dispute_status,safe_deployment_tx_hash",
  projects: "id,owner_id,github_url,website_url,assets,domain_ownership,domain_verification",
  profiles: "id,wallet_address,wallet_verified,wallet_verified_at",
  w3m_deal_terms_versions: "id,deal_id,terms_version,project_id,buyer_id,seller_id,chain_id,safe_address,terms_hash,canonical_terms,created_at",
  w3m_deal_agreement_acceptances: "id,terms_version_id,deal_id,terms_version,party_role,party_id,wallet_address,chain_id,safe_address,terms_hash,typed_data_digest,signature,accepted_at",
  w3m_deal_code_audit_snapshots: "id,deal_id,project_id,snapshot_version,audit_id,repository_owner,repository_name,repository_url,commit_sha,audit_type,completed_at,manifest_version,manifest_hash,file_count,finding_count",
  deal_disputes: "id,deal_id,status,resolution,resolved_by,resolved_at",
  w3m_deal_dispute_decisions: "id,dispute_id,deal_id,outcome,buyer_refund_amount,terms_version_id,terms_version,terms_hash,decided_by,decided_at,decision_hash",
  blockchain_transactions: "id,deal_id,chain_id,tx_hash,transaction_type,token_symbol,amount,from_address,to_address,status,block_number,confirmed_at,metadata",
};
function query(client: W3MRegistryReadClient, table: string): W3MRegistrySelectQuery {
  return client.from(table).select(SELECT_COLUMNS[table] ?? "*");
}
async function one(client: W3MRegistryReadClient, table: string, column: string, value: string): Promise<Row> {
  const result = await query(client, table).eq(column, value).maybeSingle() as W3MRegistryReadResult;
  if (result.error) throw new Error("W3M authoritative " + table + " read failed.");
  return row(result.data, table);
}
async function many(client: W3MRegistryReadClient, table: string, column: string, value: string): Promise<Row[]> {
  const result = await query(client, table).eq(column, value) as W3MRegistryReadResult;
  if (result.error) throw new Error("W3M authoritative " + table + " read failed.");
  return rows(result.data, table);
}

export interface W3MAcquisitionSourceSnapshot {
  deal: Row;
  project: Row;
  buyerProfile: Row;
  sellerProfile: Row;
  termsVersion: Row;
  assetManifest: CanonicalSignedAssetManifest;
  assetTransferDefinitions: AssetTransferDefinition[];
  acceptances: Row[];
  auditSnapshot: Row;
  disputes: Row[];
  disputeDecisions: Row[];
  paymentTransactions: Row[];
  sourcePolicy: {
    databaseRowsAreBindingsNotProof: true;
    paymentReceiptMustBeReverifiedOnBnb: true;
    agreementSignaturesMustBeCryptographicallyVerified: true;
    sellerAndBuyerAssetControlMustBeProviderVerified: true;
    reportSigningAndPersistenceNotPerformed: true;
    settlementAuthorized: false;
    executionEnabled: false;
  };
}

/**
 * Load one deal's authoritative DB context. The caller supplies only a validated
 * deal UUID. Service-role access is mandatory. Provider events and chain receipts
 * are intentionally not synthesized from DB rows.
 */
export async function loadW3MAcquisitionSourceSnapshot(
  client: W3MRegistryReadClient,
  dealId: string,
): Promise<W3MAcquisitionSourceSnapshot> {
  if (!UUID.test(dealId)) throw new Error("W3M valid deal UUID is required.");

  const deal = await one(client, "deals", "id", dealId);
  if (text(deal.id, "deal ID") !== dealId) throw new Error("W3M deal identity mismatch.");
  const projectId = text(deal.project_id, "deal project ID");
  const buyerId = text(deal.buyer_id, "deal buyer ID");
  const sellerId = text(deal.seller_id, "deal seller ID");
  if (!UUID.test(projectId) || !UUID.test(buyerId) || !UUID.test(sellerId) || buyerId === sellerId) {
    throw new Error("W3M deal party/project bindings are invalid.");
  }

  const [project, buyerProfile, sellerProfile] = await Promise.all([
    one(client, "projects", "id", projectId),
    one(client, "profiles", "id", buyerId),
    one(client, "profiles", "id", sellerId),
  ]);
  if (text(project.id, "project ID") !== projectId ||
      text(buyerProfile.id, "buyer profile ID") !== buyerId ||
      text(sellerProfile.id, "seller profile ID") !== sellerId) {
    throw new Error("W3M project or party profile binding mismatch.");
  }

  const termsResult = await query(client, "w3m_deal_terms_versions")
    .eq("deal_id", dealId)
    .order("terms_version", { ascending: false })
    .limit(1)
    .maybeSingle() as W3MRegistryReadResult;
  if (termsResult.error) throw new Error("W3M immutable deal terms read failed.");
  const termsVersion = row(termsResult.data, "latest immutable deal terms");
  const termsVersionId = text(termsVersion.id, "terms version ID");
  const termsHash = text(termsVersion.terms_hash, "terms hash");
  const canonicalTerms = row(termsVersion.canonical_terms, "canonical deal terms");
  const canonicalAudit = parseDealCodeAuditBinding(canonicalTerms.codeAudit);
  const assetManifest = canonicalizeSignedAssetManifest(canonicalTerms.assetManifest, { sellerId, buyerId });
  const assetTransferDefinitions = buildAssetTransferDefinitions(assetManifest, { dealId, projectId });
  if (!UUID.test(termsVersionId) ||
      text(termsVersion.deal_id, "terms deal ID") !== dealId ||
      text(termsVersion.project_id, "terms project ID") !== projectId ||
      text(termsVersion.buyer_id, "terms buyer ID") !== buyerId ||
      text(termsVersion.seller_id, "terms seller ID") !== sellerId ||
      !termsVersion.canonical_terms || typeof termsVersion.canonical_terms !== "object") {
    throw new Error("W3M latest terms are not bound to this deal, project and parties.");
  }

  const acceptances = await many(client, "w3m_deal_agreement_acceptances", "terms_version_id", termsVersionId);
  const roles = new Set<string>();
  for (const acceptance of acceptances) {
    const role = text(acceptance.party_role, "acceptance party role").toUpperCase();
    const expectedParty = role === "BUYER" ? buyerId : role === "SELLER" ? sellerId : "";
    if (!expectedParty || roles.has(role) ||
        text(acceptance.deal_id, "acceptance deal ID") !== dealId ||
        text(acceptance.terms_version_id, "acceptance terms version ID") !== termsVersionId ||
        text(acceptance.party_id, "acceptance party ID") !== expectedParty ||
        text(acceptance.terms_hash, "acceptance terms hash") !== termsHash ||
        !ADDRESS.test(text(acceptance.wallet_address, "acceptance wallet")) ||
        !/^0x[0-9a-f]{64}$/i.test(text(acceptance.typed_data_digest, "acceptance typed-data digest")) ||
        !/^0x[0-9a-f]{130}$/i.test(text(acceptance.signature, "acceptance signature"))) {
      throw new Error("W3M agreement acceptance is malformed, duplicated or bound to different terms/party.");
    }
    roles.add(role);
  }
  if (acceptances.length !== 2 || roles.size !== 2 || !roles.has("BUYER") || !roles.has("SELLER")) {
    throw new Error("W3M requires exactly one buyer and one seller acceptance for the latest immutable terms.");
  }

  const [auditSnapshot, disputes, disputeDecisions, paymentTransactions] = await Promise.all([
    (async () => {
      const result = await query(client, "w3m_deal_code_audit_snapshots")
        .eq("deal_id", dealId)
        .order("snapshot_version", { ascending: false })
        .limit(1)
        .maybeSingle() as W3MRegistryReadResult;
      if (result.error) throw new Error("W3M deal Code Audit snapshot read failed.");
      const snapshot = row(result.data, "latest deal Code Audit snapshot");
      if (text(snapshot.deal_id, "audit snapshot deal ID") !== dealId ||
          text(snapshot.project_id, "audit snapshot project ID") !== projectId ||
          !UUID.test(text(snapshot.audit_id, "audit snapshot audit ID")) ||
          text(snapshot.manifest_version, "audit manifest version") !== "w3m-audit-manifest-v1" ||
          !/^[0-9a-f]{64}$/i.test(text(snapshot.manifest_hash, "audit manifest hash")) ||
          text(snapshot.audit_id, "snapshot audit ID") !== text(canonicalAudit.auditId, "terms audit ID") ||
          text(snapshot.commit_sha, "snapshot commit SHA").toLowerCase() !== text(canonicalAudit.commitSha, "terms audit commit SHA").toLowerCase() ||
          text(snapshot.manifest_hash, "snapshot manifest hash").toLowerCase() !== text(canonicalAudit.auditEvidenceHash, "terms audit manifest hash").toLowerCase() ||
          text(snapshot.repository_owner, "snapshot repository owner").toLowerCase() !== text(canonicalAudit.repositoryOwner, "terms repository owner").toLowerCase() ||
          text(snapshot.repository_name, "snapshot repository name").toLowerCase() !== text(canonicalAudit.repositoryName, "terms repository name").toLowerCase() ||
          text(snapshot.repository_url, "snapshot repository URL").toLowerCase() !== text(canonicalAudit.repositoryUrl, "terms repository URL").toLowerCase() ||
          Date.parse(text(snapshot.completed_at, "snapshot audit completion time")) !== Date.parse(text(canonicalAudit.completedAt, "terms audit completion time")) ||
          text(snapshot.audit_type, "snapshot audit type") !== text(canonicalAudit.auditType, "terms audit type")) {
        throw new Error("W3M Code Audit snapshot is not bound to this deal/project or has an invalid manifest.");
      }
      return snapshot;
    })(),
    many(client, "deal_disputes", "deal_id", dealId),
    many(client, "w3m_deal_dispute_decisions", "deal_id", dealId),
    many(client, "blockchain_transactions", "deal_id", dealId),
  ]);

  for (const dispute of disputes) {
    if (text(dispute.deal_id, "dispute deal ID") !== dealId) throw new Error("W3M dispute deal binding mismatch.");
  }
  for (const decision of disputeDecisions) {
    if (text(decision.deal_id, "dispute decision deal ID") !== dealId) throw new Error("W3M dispute decision deal binding mismatch.");
  }
  for (const transaction of paymentTransactions) {
    if (text(transaction.deal_id, "payment transaction deal ID") !== dealId) throw new Error("W3M payment transaction deal binding mismatch.");
  }

  return {
    deal, project, buyerProfile, sellerProfile, termsVersion,
    assetManifest, assetTransferDefinitions, acceptances,
    auditSnapshot, disputes, disputeDecisions, paymentTransactions,
    sourcePolicy: {
      databaseRowsAreBindingsNotProof: true,
      paymentReceiptMustBeReverifiedOnBnb: true,
      agreementSignaturesMustBeCryptographicallyVerified: true,
      sellerAndBuyerAssetControlMustBeProviderVerified: true,
      reportSigningAndPersistenceNotPerformed: true,
      settlementAuthorized: false,
      executionEnabled: false,
    },
  };
}
