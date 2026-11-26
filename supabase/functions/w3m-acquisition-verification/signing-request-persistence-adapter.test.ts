import {
  createW3MSigningRequestAtomically,
  type CreateW3MSigningRequestInput,
} from "./signing-request-persistence-adapter.ts";
import type { UnsignedRegistryBatch } from "./report-registry-batch.ts";
import type { W3MRpcClient } from "./supabase-rpc-adapter.ts";

const ACTOR = "11111111-1111-4111-8111-111111111111";
const DEAL = "22222222-2222-4222-8222-222222222222";
const REPORT = "44444444-4444-4444-8444-444444444444";
const PROJECT = "55555555-5555-4555-8555-555555555555";
const REQUEST = "33333333-3333-4333-8333-333333333333";
const HASH = "a".repeat(64);
const NONCE_HASH = "b".repeat(64);
const NOW = Date.parse("2026-11-26T20:00:00.000Z");

function unsignedBatch(overrides: Record<string, unknown> = {}): UnsignedRegistryBatch {
  const report = {
    id: REPORT,
    deal_id: DEAL,
    project_id: PROJECT,
    report_hash: HASH,
    evidence_hash: HASH,
    report_payload: { signingNonceHash: NONCE_HASH },
    ...((overrides.report as Record<string, unknown> | undefined) ?? {}),
  };
  return {
    report,
    evidence: [],
    events: [],
    canonicalEnvelope: {
      reportId: REPORT,
      dealId: DEAL,
      signingNonceHash: NONCE_HASH,
      ...((overrides.canonicalEnvelope as Record<string, unknown> | undefined) ?? {}),
    },
    digestToSign: HASH,
  } as unknown as UnsignedRegistryBatch;
}

function makeInput(overrides: Partial<CreateW3MSigningRequestInput> = {}): CreateW3MSigningRequestInput {
  return {
    actorId: ACTOR,
    signerKeyId: "w3m-hardware-key-01",
    nonceHash: NONCE_HASH,
    evidenceRoot: HASH,
    unsignedBatch: unsignedBatch(),
    ...overrides,
  };
}

function client(data: unknown, error: unknown = null) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const value: W3MRpcClient = {
    rpc: async (name, args) => {
      calls.push({ name, args });
      return { data, error };
    },
  };
  return { value, calls };
}

const input = makeInput();

Deno.test("atomic signing request RPC receives exact unsigned batch and one canonical digest", async () => {
  const c = client({ request_id: REQUEST, expires_at: "2026-11-26T20:05:00.000Z", status: "PENDING", challenge_digest: HASH });
  const result = await createW3MSigningRequestAtomically(c.value, input, () => NOW);
  const expected = {
    p_actor_id: ACTOR,
    p_deal_id: DEAL,
    p_report_id: REPORT,
    p_report_hash: HASH,
    p_evidence_root: HASH,
    p_signer_key_id: "w3m-hardware-key-01",
    p_nonce_hash: NONCE_HASH,
    p_signing_digest: HASH,
    p_unsigned_report: input.unsignedBatch.report,
    p_evidence: [],
    p_events: [],
  };
  if (c.calls.length !== 1 || c.calls[0].name !== "w3m_create_signing_request" ||
      JSON.stringify(c.calls[0].args) !== JSON.stringify(expected)) {
    throw new Error("Unexpected atomic signing request RPC call.");
  }
  if (result.requestId !== REQUEST || result.status !== "PENDING" ||
      result.expiresAt !== "2026-11-26T20:05:00.000Z" || result.challengeDigest !== HASH) {
    throw new Error("Invalid mapped signing request.");
  }
});

Deno.test("rejects malformed or mismatched request bindings before RPC", async () => {
  const cases = [
    makeInput({ actorId: "admin" }),
    makeInput({ signerKeyId: "!" }),
    makeInput({ nonceHash: "raw-nonce" }),
    makeInput({ evidenceRoot: "bad" }),
    makeInput({ unsignedBatch: unsignedBatch({ report: { id: "not-a-uuid" } }) }),
    makeInput({ unsignedBatch: unsignedBatch({ report: { report_hash: "c".repeat(64) } }) }),
    makeInput({ unsignedBatch: unsignedBatch({ report: { signer_key_id: "untrusted-key" } }) }),
    makeInput({ unsignedBatch: unsignedBatch({ canonicalEnvelope: { signingNonceHash: "d".repeat(64) } }) }),
  ];
  for (const bad of cases) {
    const c = client({ request_id: REQUEST, expires_at: "2026-11-26T20:05:00.000Z", status: "PENDING", challenge_digest: HASH });
    let rejected = false;
    try { await createW3MSigningRequestAtomically(c.value, bad, () => NOW); }
    catch { rejected = true; }
    if (!rejected || c.calls.length !== 0) throw new Error("Invalid request binding reached the RPC.");
  }
});

Deno.test("fails closed when RPC returns an error or malformed payload", async () => {
  const failed = client(null, { message: "database detail must not escape" });
  const malformed = client("not-an-object");
  for (const c of [failed, malformed]) {
    let rejected = false;
    try {
      await createW3MSigningRequestAtomically(c.value, input, () => NOW);
    } catch (error) {
      rejected = true;
      if (String(error).includes("database detail")) throw new Error("Raw database error leaked.");
    }
    if (!rejected) throw new Error("Invalid RPC response was accepted.");
  }
});

Deno.test("rejects RPC payloads containing raw nonce, challenge, digest, or signature material", async () => {
  for (const extra of [
    { nonce: "raw" }, { nonce_raw: "raw" }, { challenge: "challenge" },
    { digest: HASH }, { signature: "signature" }, { private_key: "secret" }, { seed: "secret" },
  ]) {
    const c = client({
      request_id: REQUEST, expires_at: "2026-11-26T20:05:00.000Z",
      status: "PENDING", challenge_digest: HASH, ...extra,
    });
    let rejected = false;
    try { await createW3MSigningRequestAtomically(c.value, input, () => NOW); }
    catch { rejected = true; }
    if (!rejected) throw new Error("Forbidden signing material escaped the RPC adapter.");
  }
});

Deno.test("rejects expired, overlong, non-pending, or digest-mismatched requests", async () => {
  const cases = [
    { request_id: REQUEST, expires_at: "2026-11-26T19:59:59.999Z", status: "PENDING", challenge_digest: HASH },
    { request_id: REQUEST, expires_at: "2026-11-26T20:05:00.001Z", status: "PENDING", challenge_digest: HASH },
    { request_id: REQUEST, expires_at: "2026-11-26T20:05:00.000Z", status: "SIGNATURE_VERIFIED", challenge_digest: HASH },
    { request_id: "bad", expires_at: "2026-11-26T20:05:00.000Z", status: "PENDING", challenge_digest: HASH },
    { request_id: REQUEST, expires_at: "2026-11-26T20:05:00.000Z", status: "PENDING", challenge_digest: "c".repeat(64) },
  ];
  for (const payload of cases) {
    const c = client(payload);
    let rejected = false;
    try { await createW3MSigningRequestAtomically(c.value, input, () => NOW); }
    catch { rejected = true; }
    if (!rejected) throw new Error("Invalid signing request state was accepted.");
  }
});
