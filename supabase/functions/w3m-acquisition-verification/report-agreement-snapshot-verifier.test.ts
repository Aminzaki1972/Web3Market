import { assertEquals, assertThrows } from "jsr:@std/assert@1.0.14";
import { secp256k1 } from "jsr:@noble/curves@1.8.2/secp256k1";
import { keccak_256 } from "jsr:@noble/hashes@1.7.1/sha3";
import { computeDealTermsAcceptanceDigest, verifyDealTermsAcceptanceSignature, type DealTermsAcceptanceInput } from "./deal-agreement-eip712.ts";
import { verifySnapshotDealAgreement } from "./report-agreement-snapshot-verifier.ts";

const DEAL = "71000000-0000-4000-8000-000000000001";
const PROJECT = "72000000-0000-4000-8000-000000000002";
const BUYER = "73000000-0000-4000-8000-000000000003";
const SELLER = "74000000-0000-4000-8000-000000000004";
const TERMS = "75000000-0000-4000-8000-000000000005";
const SAFE = "0x2222222222222222222222222222222222222222";
const TOKEN = "0x55d398326f99059ff775485246999027b3197955";
const TERMS_HASH = "ab".repeat(32);
const DOC_HASH = "72".repeat(32);
const NOW = "2026-11-26T12:00:00.000Z";

function hex(bytes: Uint8Array) { return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join(""); }
function sign(digestHex: string, keyByte: number) {
  const key = new Uint8Array(32); key[31] = keyByte;
  const digest = Uint8Array.from(digestHex.match(/.{2}/g)!, p => Number.parseInt(p, 16));
  const sig = secp256k1.sign(digest, key, { prehash: false });
  const wallet = "0x" + hex(keccak_256(secp256k1.getPublicKey(key, false).slice(1)).slice(12));
  return { wallet, signature: "0x" + hex(new Uint8Array([...sig.toCompactRawBytes(), sig.recovery! + 27])) };
}
function fixture() {
  const deal = { id: DEAL, project_id: PROJECT, buyer_id: BUYER, seller_id: SELLER, chain_id: 56, safe_address: SAFE, token_contract: TOKEN };
  const termsVersion = {
    id: TERMS, terms_version: 4, chain_id: 56, safe_address: SAFE, terms_hash: TERMS_HASH, created_at: "2026-11-25T09:00:00.000Z",
    canonical_terms: { dealId: DEAL, projectId: PROJECT, buyerId: BUYER, sellerId: SELLER, chainId: 56, safeAddress: SAFE, tokenContract: TOKEN, agreementDocument: { version: "1.0", sha256: DOC_HASH } },
  };
  const buyer = sign(computeDealTermsAcceptanceDigest({
    dealId: DEAL, projectId: PROJECT, buyerId: BUYER, sellerId: SELLER, safeAddress: SAFE,
    termsHash: TERMS_HASH, agreementDocumentVersion: "1.0", agreementDocumentHash: DOC_HASH,
    termsVersion: "4", partyRole: "buyer",
  }).slice(2), 1);
  const seller = sign(computeDealTermsAcceptanceDigest({
    dealId: DEAL, projectId: PROJECT, buyerId: BUYER, sellerId: SELLER, safeAddress: SAFE,
    termsHash: TERMS_HASH, agreementDocumentVersion: "1.0", agreementDocumentHash: DOC_HASH,
    termsVersion: "4", partyRole: "seller",
  }).slice(2), 2);
  const acceptances = [
    { id: "76000000-0000-4000-8000-000000000006", deal_id: DEAL, terms_version_id: TERMS, terms_version: 4, party_role: "BUYER", party_id: BUYER, chain_id: 56, safe_address: SAFE, terms_hash: TERMS_HASH, wallet_address: buyer.wallet, typed_data_digest: computeDealTermsAcceptanceDigest({ dealId: DEAL, projectId: PROJECT, buyerId: BUYER, sellerId: SELLER, safeAddress: SAFE, termsHash: TERMS_HASH, agreementDocumentVersion: "1.0", agreementDocumentHash: DOC_HASH, termsVersion: "4", partyRole: "buyer" }), signature: buyer.signature, accepted_at: "2026-11-25T10:00:00.000Z" },
    { id: "77000000-0000-4000-8000-000000000007", deal_id: DEAL, terms_version_id: TERMS, terms_version: 4, party_role: "SELLER", party_id: SELLER, chain_id: 56, safe_address: SAFE, terms_hash: TERMS_HASH, wallet_address: seller.wallet, typed_data_digest: computeDealTermsAcceptanceDigest({ dealId: DEAL, projectId: PROJECT, buyerId: BUYER, sellerId: SELLER, safeAddress: SAFE, termsHash: TERMS_HASH, agreementDocumentVersion: "1.0", agreementDocumentHash: DOC_HASH, termsVersion: "4", partyRole: "seller" }), signature: seller.signature, accepted_at: "2026-11-25T11:00:00.000Z" },
  ];
  return {
    deal, termsVersion, acceptances,
    buyerProfile: { id: BUYER, wallet_address: buyer.wallet, wallet_verified: true, wallet_verified_at: "2026-11-24T09:00:00.000Z" },
    sellerProfile: { id: SELLER, wallet_address: seller.wallet, wallet_verified: true, wallet_verified_at: "2026-11-24T09:00:00.000Z" },
  };
}

Deno.test("verifies both buyer and seller EIP-712 acceptances against latest immutable terms and verified wallets", () => {
  const f = fixture();
  for (const acceptance of f.acceptances) {
    const role = acceptance.party_role.toLowerCase() as "buyer" | "seller";
    const eip712: DealTermsAcceptanceInput = { dealId: DEAL, projectId: PROJECT, buyerId: BUYER, sellerId: SELLER, safeAddress: SAFE, termsHash: TERMS_HASH, agreementDocumentVersion: "1.0", agreementDocumentHash: DOC_HASH, termsVersion: "4", partyRole: role };
    const expectedWallet = role === "buyer" ? f.buyerProfile.wallet_address : f.sellerProfile.wallet_address;
    assertEquals(verifyDealTermsAcceptanceSignature({ acceptance: eip712, signature: acceptance.signature, expectedWallet }).valid, true);
  }
  const result = verifySnapshotDealAgreement({ ...f, now: NOW });
  assertEquals(result.cryptographicallyVerified, true);
  assertEquals(result.acceptances.length, 2);
  assertEquals(result.acceptances.map(x => x.partyRole), ["BUYER", "SELLER"]);
});
Deno.test("rejects a signature changed after acceptance", () => {
  const f = fixture(); f.acceptances[0].signature = "0x" + "00".repeat(65);
  assertThrows(() => verifySnapshotDealAgreement({ ...f, now: NOW }));
});
Deno.test("rejects an unverified or changed current profile wallet", () => {
  const f = fixture(); f.buyerProfile.wallet_verified = false;
  assertThrows(() => verifySnapshotDealAgreement({ ...f, now: NOW }));
  const g = fixture(); g.sellerProfile.wallet_address = "0x3333333333333333333333333333333333333333";
  assertThrows(() => verifySnapshotDealAgreement({ ...g, now: NOW }));
});
Deno.test("rejects altered terms version, stored digest, and future acceptance", () => {
  const f = fixture(); f.acceptances[0].terms_version = 3;
  assertThrows(() => verifySnapshotDealAgreement({ ...f, now: NOW }));
  const g = fixture(); g.acceptances[1].typed_data_digest = "0x" + "00".repeat(32);
  assertThrows(() => verifySnapshotDealAgreement({ ...g, now: NOW }));
  const h = fixture(); h.acceptances[1].accepted_at = "2026-11-27T00:00:00.000Z";
  assertThrows(() => verifySnapshotDealAgreement({ ...h, now: NOW }));
});
Deno.test("rejects cross-deal or mismatched Safe/chain bindings", () => {
  const f = fixture(); f.acceptances[0].deal_id = "78000000-0000-4000-8000-000000000008";
  assertThrows(() => verifySnapshotDealAgreement({ ...f, now: NOW }));
  const g = fixture(); g.termsVersion.canonical_terms.safeAddress = "0x3333333333333333333333333333333333333333";
  assertThrows(() => verifySnapshotDealAgreement({ ...g, now: NOW }));
});

Deno.test("rejects acceptance created before immutable terms or before wallet verification", () => {
  const beforeTerms = fixture();
  beforeTerms.acceptances[0].accepted_at = "2026-11-25T08:59:59.000Z";
  assertThrows(() => verifySnapshotDealAgreement({ ...beforeTerms, now: NOW }));
  const beforeWalletVerification = fixture();
  beforeWalletVerification.buyerProfile.wallet_verified_at = "2026-11-25T10:00:01.000Z";
  assertThrows(() => verifySnapshotDealAgreement({ ...beforeWalletVerification, now: NOW }));
  const missingWalletVerificationTime = fixture();
  Reflect.deleteProperty(missingWalletVerificationTime.sellerProfile, "wallet_verified_at");
  assertThrows(() => verifySnapshotDealAgreement({ ...missingWalletVerificationTime, now: NOW }));
});
