import {
  consumeW3MSigningRequestAtomically,
  type ConsumeW3MSigningRequestInput,
} from "./signing-request-consume-persistence-adapter.ts";
import { sha256Hex } from "./decision-engine.ts";
import type { W3MRpcClient } from "./supabase-rpc-adapter.ts";
import type { SignatureVerificationResult } from "./signature-verifier.ts";

const ACTOR = "11111111-1111-4111-8111-111111111111";
const REQUEST = "22222222-2222-4222-8222-222222222222";
const REPORT = "33333333-3333-4333-8333-333333333333";
const HASH = "a".repeat(64);
const SIGNATURE = "0x" + "1".repeat(130);
const ADDRESS = "0x" + "2".repeat(40);
const VERIFIED: Extract<SignatureVerificationResult, { valid: true }> = {
  valid: true,
  signerKeyId: "w3m-hardware-key-01",
  recoveredAddress: ADDRESS,
  algorithm: "ECDSA_SECP256K1_KECCAK256_RAW_DIGEST",
};

const input: ConsumeW3MSigningRequestInput = {
  actorId: ACTOR,
  requestId: REQUEST,
  reportId: REPORT,
  reportHash: HASH,
  signerKeyId: VERIFIED.signerKeyId,
  signature: SIGNATURE,
  verification: VERIFIED,
};

function client(data: unknown, error: unknown = null) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const value: W3MRpcClient = {
    rpc: async (name, args) => { calls.push({ name, args }); return { data, error }; },
  };
  return { value, calls };
}

Deno.test("consume RPC receives verified raw-digest signature and exact report binding", async () => {
  const c = client({
    consumed: true, atomic: true, request_id: REQUEST, report_id: REPORT,
    report_version: 3, report_hash: HASH, status: "CONSUMED", idempotent_replay: false,
  });
  const result = await consumeW3MSigningRequestAtomically(c.value, input);
  const signatureHash = await sha256Hex(SIGNATURE.toLowerCase());
  const args = c.calls[0]?.args;
  if (c.calls.length !== 1 || c.calls[0].name !== "w3m_consume_signing_request" ||
      args.p_actor_id !== ACTOR || args.p_request_id !== REQUEST ||
      args.p_report_id !== REPORT || args.p_report_hash !== HASH ||
      args.p_signer_key_id !== VERIFIED.signerKeyId || args.p_signature !== SIGNATURE ||
      args.p_signature_hash !== signatureHash ||
      args.p_recovered_signer_address !== ADDRESS ||
      args.p_signer_algorithm !== VERIFIED.algorithm ||
      result.status !== "CONSUMED" || result.reportVersion !== 3 ||
      result.atomic !== true || result.idempotentReplay !== false) {
    throw new Error("Atomic consume adapter did not preserve the verified request bindings.");
  }
});

Deno.test("consume adapter rejects invalid or mismatched verification before RPC", async () => {
  const bad = [
    { ...input, actorId: "admin" },
    { ...input, requestId: "bad" },
    { ...input, reportHash: "bad" },
    { ...input, signature: "0x1234" },
    { ...input, signerKeyId: "other-key" },
    { ...input, verification: { ...VERIFIED, valid: false } as unknown as Extract<SignatureVerificationResult, { valid: true }> },
    { ...input, verification: { ...VERIFIED, recoveredAddress: "bad" } },
  ];
  for (const value of bad) {
    const c = client({});
    let rejected = false;
    try { await consumeW3MSigningRequestAtomically(c.value, value); }
    catch { rejected = true; }
    if (!rejected || c.calls.length !== 0) throw new Error("Invalid signature verification reached the consume RPC.");
  }
});

Deno.test("consume adapter fails closed on database error and malformed or mismatched response", async () => {
  const cases = [
    client(null, { message: "database internals" }),
    client("bad"),
    client({ consumed: true, atomic: false }),
    client({
      consumed: true, atomic: true, request_id: REQUEST, report_id: REPORT,
      report_version: 3, report_hash: "b".repeat(64), status: "CONSUMED", idempotent_replay: false,
    }),
  ];
  for (const c of cases) {
    let rejected = false;
    try { await consumeW3MSigningRequestAtomically(c.value, input); }
    catch (error) {
      rejected = true;
      if (String(error).includes("database internals")) throw new Error("Raw database error leaked.");
    }
    if (!rejected) throw new Error("Malformed consume response was accepted.");
  }
});
