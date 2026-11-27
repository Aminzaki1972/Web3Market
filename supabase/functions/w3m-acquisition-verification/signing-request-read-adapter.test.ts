import { loadPendingW3MSigningRequest } from "./signing-request-read-adapter.ts";
import type { W3MRpcClient } from "./supabase-rpc-adapter.ts";

const ACTOR = "11111111-1111-4111-8111-111111111111";
const REQUEST = "22222222-2222-4222-8222-222222222222";
const DEAL = "33333333-3333-4333-8333-333333333333";
const REPORT = "44444444-4444-4444-8444-444444444444";
const HASH = "a".repeat(64);
const NONCE_HASH = "b".repeat(64);
const NOW = Date.parse("2026-11-26T20:00:00.000Z");

function payload(overrides: Record<string, unknown> = {}) {
  const canonicalEnvelope = {
    reportId: REPORT, dealId: DEAL, reportVersion: 1,
    evidenceHash: HASH, signingNonceHash: NONCE_HASH,
  };
  const report = {
    id: REPORT, deal_id: DEAL, report_version: 1,
    report_hash: HASH, evidence_hash: HASH,
    report_payload: canonicalEnvelope,
  };
  return {
    request_id: REQUEST, actor_id: ACTOR, deal_id: DEAL, report_id: REPORT,
    report_hash: HASH, evidence_root: HASH, signer_key_id: "w3m-hardware-key-01",
    nonce_hash: NONCE_HASH, expires_at: "2026-11-26T20:05:00.000Z",
    status: "PENDING",
    unsigned_batch: {
      report, evidence: [], events: [],
      canonicalEnvelope,
      digestToSign: HASH,
    },
    ...overrides,
  };
}
function client(data: unknown, error: unknown = null) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const value: W3MRpcClient = {
    rpc: async (name, args) => { calls.push({ name, args }); return { data, error }; },
  };
  return { value, calls };
}

Deno.test("loads exact pending request and unsigned report binding", async () => {
  const c = client(payload());
  const result = await loadPendingW3MSigningRequest(c.value, REQUEST, ACTOR, () => NOW);
  if (c.calls.length !== 1 || c.calls[0].name !== "w3m_get_pending_signing_request" ||
      c.calls[0].args.p_request_id !== REQUEST || c.calls[0].args.p_actor_id !== ACTOR ||
      result.reportHash !== HASH || result.nonceHash !== NONCE_HASH ||
      result.unsignedBatch.digestToSign !== HASH || result.status !== "PENDING") {
    throw new Error("Pending request loader did not preserve the immutable report binding.");
  }
});

Deno.test("rejects expired, cross-actor, mismatched, or secret-bearing pending request rows", async () => {
  const cases = [
    payload({ actor_id: "55555555-5555-4555-8555-555555555555" }),
    payload({ expires_at: "2026-11-26T19:59:59.000Z" }),
    payload({ report_hash: "c".repeat(64) }),
    payload({ nonce_hash: "c".repeat(64) }),
    payload({ status: "CONSUMED" }),
    payload({ nonce: "raw-secret" }),
    payload({ unsigned_batch: { ...payload().unsigned_batch, digestToSign: "c".repeat(64) } }),
  ];
  for (const value of cases) {
    const c = client(value);
    let rejected = false;
    try { await loadPendingW3MSigningRequest(c.value, REQUEST, ACTOR, () => NOW); }
    catch { rejected = true; }
    if (!rejected) throw new Error("Invalid pending request row was accepted.");
  }
});

Deno.test("fails closed on RPC errors and malformed results", async () => {
  for (const c of [
    client(null, { message: "database internals" }),
    client("not-an-object"),
    client({ ...payload(), unsigned_batch: null }),
  ]) {
    let rejected = false;
    try { await loadPendingW3MSigningRequest(c.value, REQUEST, ACTOR, () => NOW); }
    catch (error) {
      rejected = true;
      if (String(error).includes("database internals")) throw new Error("Raw database error leaked.");
    }
    if (!rejected) throw new Error("Malformed pending request response was accepted.");
  }
});
