import { secp256k1 } from "jsr:@noble/curves@1.8.2/secp256k1";
import { keccak_256 } from "jsr:@noble/hashes@1.7.1/sha3";
import { completeAcquisitionSigningRequest } from "./protocol-service.ts";
import type { W3MRpcClient } from "./supabase-rpc-adapter.ts";

const ACTOR = "11111111-1111-4111-8111-111111111111";
const REQUEST = "22222222-2222-4222-8222-222222222222";
const DEAL = "33333333-3333-4333-8333-333333333333";
const REPORT = "44444444-4444-4444-8444-444444444444";
const PROJECT = "55555555-5555-4555-8555-555555555555";
const HASH = "a".repeat(64);
const NONCE_HASH = "b".repeat(64);
const KEY_ID = "test-hardware-key-01";
const NOW = "2026-11-26T20:00:00.000Z";
const PRIVATE_KEY = new Uint8Array(32);
PRIVATE_KEY[31] = 1;
function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
const ADDRESS = "0x" + hex(keccak_256(secp256k1.getPublicKey(PRIVATE_KEY, false).slice(1)).slice(12));
const digest = Uint8Array.from(HASH.match(/.{2}/g)!, (pair) => Number.parseInt(pair, 16));
const sig = secp256k1.sign(digest, PRIVATE_KEY, { prehash: false });
const SIGNATURE = "0x" + hex(new Uint8Array([...sig.toCompactRawBytes(), sig.recovery! + 27]));

const pending = {
  request_id: REQUEST, actor_id: ACTOR, deal_id: DEAL, report_id: REPORT,
  report_hash: HASH, evidence_root: HASH, signer_key_id: KEY_ID,
  nonce_hash: NONCE_HASH, expires_at: "2026-11-26T20:05:00.000Z", status: "PENDING",
  unsigned_batch: {
    report: {
      id: REPORT, deal_id: DEAL, project_id: PROJECT, report_version: 1,
      report_hash: HASH, evidence_hash: HASH,
      report_payload: {
        reportId: REPORT, dealId: DEAL, reportVersion: 1,
        evidenceHash: HASH, signingNonceHash: NONCE_HASH,
      },
    },
    evidence: [], events: [],
    canonicalEnvelope: {
      reportId: REPORT, dealId: DEAL, reportVersion: 1,
      evidenceHash: HASH, signingNonceHash: NONCE_HASH,
    },
    digestToSign: HASH,
  },
};
const signerRows = [{
  key_id: KEY_ID,
  algorithm: "ECDSA_SECP256K1_KECCAK256_RAW_DIGEST",
  public_address: ADDRESS,
  status: "ACTIVE",
  valid_from: "2026-01-01T00:00:00.000Z",
  valid_until: "2027-01-01T00:00:00.000Z",
  revoked_at: null,
}];

Deno.test("phase two verifies exact report hash and atomically consumes the pending request", async () => {
  const calls: string[] = [];
  const client: W3MRpcClient = {
    async rpc(name, args) {
      calls.push(name);
      if (name === "w3m_get_pending_signing_request") {
        if (args.p_request_id !== REQUEST || args.p_actor_id !== ACTOR) throw new Error("wrong actor binding");
        return { data: pending, error: null };
      }
      if (name === "w3m_consume_signing_request") {
        if (args.p_report_hash !== HASH || args.p_signature !== SIGNATURE ||
            args.p_recovered_signer_address !== ADDRESS) throw new Error("wrong verified signature binding");
        return {
          data: {
            consumed: true, atomic: true, request_id: REQUEST, report_id: REPORT,
            report_version: 1, report_hash: HASH, status: "CONSUMED", idempotent_replay: false,
          },
          error: null,
        };
      }
      throw new Error("unexpected RPC");
    },
  };
  const result = await completeAcquisitionSigningRequest(
    REQUEST, ACTOR, SIGNATURE, signerRows, client, () => NOW,
  );
  if (calls.join(",") !== "w3m_get_pending_signing_request,w3m_consume_signing_request" ||
      result.status !== "CONSUMED" || result.reportId !== REPORT ||
      result.reportHash !== HASH || result.settlementAuthorized !== false ||
      result.executionEnabled !== false || result.idempotentReplay) {
    throw new Error("Phase-two signing flow did not complete with expected fail-closed state.");
  }
});

Deno.test("phase two rejects a signature from a different key before the consume RPC", async () => {
  const calls: string[] = [];
  const client: W3MRpcClient = {
    async rpc(name) {
      calls.push(name);
      return { data: name === "w3m_get_pending_signing_request" ? pending : null, error: null };
    },
  };
  let rejected = false;
  try {
    await completeAcquisitionSigningRequest(
      REQUEST, ACTOR, "0x" + "2".repeat(130), signerRows, client, () => NOW,
    );
  } catch (error) {
    rejected = String(error).includes("Trusted report signature verification failed");
  }
  if (!rejected || calls.join(",") !== "w3m_get_pending_signing_request") {
    throw new Error("Invalid signature must not reach atomic consumption.");
  }
});
