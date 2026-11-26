// W3M Protocol V1 — cryptographic verification of immutable deal acceptances.
// This module converts stored acceptance rows into verified facts only after
// rebuilding the exact EIP-712 digest and recovering each current verified wallet.
import {
  verifyDealTermsAcceptanceSignature,
  type DealTermsAcceptanceInput,
} from "./deal-agreement-eip712.ts";

type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const HASH = /^[0-9a-f]{64}$/i;

function record(value: unknown, label: string): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("W3M " + label + " is missing or malformed.");
  return value as Row;
}
function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("W3M " + label + " is missing.");
  return value.trim();
}
function verifiedWallet(profile: Row, partyId: string, label: string, nowMs: number): { wallet: string; verifiedAtMs: number } {
  if (requiredText(profile.id, label + " profile ID") !== partyId ||
      profile.wallet_verified !== true) throw new Error("W3M " + label + " wallet is not currently verified.");
  const wallet = requiredText(profile.wallet_address, label + " wallet");
  const verifiedAt = requiredText(profile.wallet_verified_at, label + " wallet verification timestamp");
  const verifiedAtMs = Date.parse(verifiedAt);
  if (!ADDRESS.test(wallet) || !Number.isFinite(verifiedAtMs) || verifiedAtMs > nowMs) {
    throw new Error("W3M " + label + " wallet or verification timestamp is invalid.");
  }
  return { wallet: wallet.toLowerCase(), verifiedAtMs };
}

export interface VerifiedDealAgreementAcceptance {
  acceptanceId: string;
  partyRole: "BUYER" | "SELLER";
  partyId: string;
  walletAddress: string;
  digest: string;
  acceptedAt: string;
  recoveredWallet: string;
}
export interface VerifiedDealAgreementResult {
  dealId: string;
  termsVersionId: string;
  termsVersion: string;
  termsHash: string;
  safeAddress: string;
  acceptances: [VerifiedDealAgreementAcceptance, VerifiedDealAgreementAcceptance];
  cryptographicallyVerified: true;
}

/** Verify exactly one buyer and one seller signature against latest immutable terms. */
export function verifySnapshotDealAgreement(input: {
  deal: Row;
  buyerProfile: Row;
  sellerProfile: Row;
  termsVersion: Row;
  acceptances: Row[];
  now: string;
}): VerifiedDealAgreementResult {
  const deal = input.deal;
  const terms = input.termsVersion;
  const canonical = record(terms.canonical_terms, "canonical terms");
  const document = record(canonical.agreementDocument, "pinned agreement document");
  const dealId = requiredText(deal.id, "deal ID");
  const projectId = requiredText(deal.project_id, "project ID");
  const buyerId = requiredText(deal.buyer_id, "buyer ID");
  const sellerId = requiredText(deal.seller_id, "seller ID");
  const termsVersionId = requiredText(terms.id, "terms version ID");
  const termsHash = requiredText(terms.terms_hash, "terms hash").replace(/^0x/i, "");
  const termsVersion = String(terms.terms_version ?? "");
  const safeAddress = requiredText(deal.safe_address, "deal Safe address");
  const nowMs = Date.parse(input.now);
  if (!UUID.test(dealId) || !UUID.test(projectId) || !UUID.test(buyerId) ||
      !UUID.test(sellerId) || buyerId === sellerId || !UUID.test(termsVersionId) ||
      !HASH.test(termsHash) || !/^[1-9][0-9]*$/.test(termsVersion) ||
      !ADDRESS.test(safeAddress) || Number(deal.chain_id) !== 56 ||
      Number(terms.chain_id) !== 56 || Number(canonical.chainId) !== 56 ||
      String(canonical.dealId) !== dealId || String(canonical.projectId) !== projectId ||
      String(canonical.buyerId) !== buyerId || String(canonical.sellerId) !== sellerId ||
      String(canonical.safeAddress).toLowerCase() !== safeAddress.toLowerCase() ||
      String(terms.safe_address).toLowerCase() !== safeAddress.toLowerCase() ||
      String(canonical.tokenContract).toLowerCase() !== String(deal.token_contract).toLowerCase() ||
      !ADDRESS.test(String(canonical.tokenContract ?? "")) ||
      !Number.isFinite(nowMs)) {
    throw new Error("W3M immutable agreement context is inconsistent or not pinned to BNB Chain 56.");
  }
  const documentVersion = requiredText(document.version, "agreement document version");
  const documentHash = requiredText(document.sha256, "agreement document hash").replace(/^0x/i, "");
  if (!HASH.test(documentHash)) throw new Error("W3M pinned agreement document hash is malformed.");
  const wallets = {
    BUYER: verifiedWallet(input.buyerProfile, buyerId, "buyer", nowMs),
    SELLER: verifiedWallet(input.sellerProfile, sellerId, "seller", nowMs),
  };
  if (wallets.BUYER.wallet === wallets.SELLER.wallet) throw new Error("W3M buyer and seller verified wallets must be distinct.");
  const termsCreatedAt = requiredText(terms.created_at, "immutable terms creation timestamp");
  const termsCreatedAtMs = Date.parse(termsCreatedAt);
  if (!Number.isFinite(termsCreatedAtMs) || termsCreatedAtMs > nowMs) {
    throw new Error("W3M immutable terms creation timestamp is invalid.");
  }
  if (!Array.isArray(input.acceptances) || input.acceptances.length !== 2) {
    throw new Error("W3M exactly two immutable party acceptances are required.");
  }
  const verified: VerifiedDealAgreementAcceptance[] = [];
  const roles = new Set<string>();
  for (const raw of input.acceptances) {
    const acceptance = record(raw, "acceptance");
    const role = requiredText(acceptance.party_role, "acceptance party role").toUpperCase();
    if (role !== "BUYER" && role !== "SELLER" || roles.has(role)) {
      throw new Error("W3M acceptance roles are duplicated or invalid.");
    }
    const partyId = role === "BUYER" ? buyerId : sellerId;
    const expectedWallet = wallets[role].wallet;
    const walletAddress = requiredText(acceptance.wallet_address, "acceptance wallet").toLowerCase();
    const acceptedAt = requiredText(acceptance.accepted_at, "acceptance timestamp");
    const acceptedMs = Date.parse(acceptedAt);
    if (requiredText(acceptance.deal_id, "acceptance deal ID") !== dealId ||
        requiredText(acceptance.terms_version_id, "acceptance terms version ID") !== termsVersionId ||
        String(acceptance.terms_version) !== termsVersion ||
        requiredText(acceptance.party_id, "acceptance party ID") !== partyId ||
        requiredText(acceptance.terms_hash, "acceptance terms hash").replace(/^0x/i, "").toLowerCase() !== termsHash.toLowerCase() ||
        Number(acceptance.chain_id) !== 56 ||
        String(acceptance.safe_address).toLowerCase() !== safeAddress.toLowerCase() ||
        walletAddress !== expectedWallet || !Number.isFinite(acceptedMs) ||
        acceptedMs < termsCreatedAtMs || acceptedMs > nowMs ||
        wallets[role].verifiedAtMs > acceptedMs) {
      throw new Error("W3M acceptance is not bound to the current party, wallet, Safe, chain, or immutable terms.");
    }
    const eip712: DealTermsAcceptanceInput = {
      dealId, projectId, buyerId, sellerId, safeAddress,
      termsHash: termsHash.toLowerCase(),
      agreementDocumentVersion: documentVersion,
      agreementDocumentHash: documentHash.toLowerCase(),
      termsVersion,
      partyRole: role === "BUYER" ? "buyer" : "seller",
    };
    const signature = requiredText(acceptance.signature, "acceptance signature");
    const result = verifyDealTermsAcceptanceSignature({
      acceptance: eip712,
      signature,
      expectedWallet,
    });
    const storedDigest = requiredText(acceptance.typed_data_digest, "acceptance typed-data digest");
    if (!result.valid || !HASH.test(storedDigest.replace(/^0x/i, "")) ||
        result.digest.toLowerCase() !== storedDigest.toLowerCase()) {
      throw new Error("W3M EIP-712 signature recovery or stored digest verification failed.");
    }
    roles.add(role);
    verified.push({
      acceptanceId: requiredText(acceptance.id, "acceptance ID"),
      partyRole: role,
      partyId,
      walletAddress,
      digest: result.digest,
      acceptedAt: new Date(acceptedMs).toISOString(),
      recoveredWallet: result.recoveredWallet!,
    });
  }
  if (!roles.has("BUYER") || !roles.has("SELLER")) throw new Error("W3M buyer and seller signatures are both required.");
  verified.sort((a, b) => a.partyRole.localeCompare(b.partyRole));
  return {
    dealId, termsVersionId, termsVersion, termsHash: termsHash.toLowerCase(),
    safeAddress: safeAddress.toLowerCase(),
    acceptances: verified as [VerifiedDealAgreementAcceptance, VerifiedDealAgreementAcceptance],
    cryptographicallyVerified: true,
  };
}
