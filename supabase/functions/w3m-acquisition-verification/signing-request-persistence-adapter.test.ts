import {
  createW3MSigningRequestAtomically,
  type CreateW3MSigningRequestInput,
} from "./signing-request-persistence-adapter.ts";
import type { W3MRpcClient } from "./supabase-rpc-adapter.ts";

const ACTOR = "11111111-1111-4111-8111-111111111111";
const DEAL = "22222222-2222-4222-8222-222222222222";
const REQUEST = "33333333-3333-4333-8333-333333333333";
const NOW = Date.parse("2026-11-26T20:00:00.000Z");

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

const input: CreateW3MSigningRequestInput = { actorId: ACTOR, dealId: DEAL };

Deno.test("atomic signing request RPC receives only trusted actor and deal IDs", async () => {
  const c = client({ request_id: REQUEST, expires_at: "2026-11-26T20:05:00.000Z", status: "PENDING" });
  const result = await createW3MSigningRequestAtomically(c.value, input, () => NOW);
  if (c.calls.length !== 1 || c.calls[0].name !== "w3m_create_signing_request") {
    throw new Error("Expected one atomic signing request RPC.");
  }
  if (JSON.stringify(c.calls[0].args) !== JSON.stringify({ p_actor_id: ACTOR, p_deal_id: DEAL })) {
    throw new Error("Unexpected RPC arguments.");
  }
  if (result.requestId !== REQUEST || result.status !== "PENDING" ||
      result.expiresAt !== "2026-11-26T20:05:00.000Z") {
    throw new Error("Invalid mapped signing request.");
  }
});

Deno.test("rejects non-UUID actor or deal IDs before RPC", async () => {
  for (const bad of [
    { actorId: "admin", dealId: DEAL },
    { actorId: ACTOR, dealId: "deal" },
  ]) {
    const c = client({ request_id: REQUEST, expires_at: "2026-11-26T20:05:00.000Z", status: "PENDING" });
    let rejected = false;
    try {
      await createW3MSigningRequestAtomically(c.value, bad, () => NOW);
    } catch {
      rejected = true;
    }
    if (!rejected || c.calls.length !== 0) throw new Error("Invalid identity reached the RPC.");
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

Deno.test("rejects RPC payloads that contain raw nonce, digest, or signature material", async () => {
  for (const extra of [
    { nonce: "raw" },
    { nonce_raw: "raw" },
    { challenge: "challenge" },
    { digest: "digest" },
    { signature: "signature" },
    { private_key: "secret" },
    { seed: "secret" },
  ]) {
    const c = client({
      request_id: REQUEST,
      expires_at: "2026-11-26T20:05:00.000Z",
      status: "PENDING",
      ...extra,
    });
    let rejected = false;
    try {
      await createW3MSigningRequestAtomically(c.value, input, () => NOW);
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error("Forbidden signing material escaped the RPC adapter.");
  }
});

Deno.test("rejects expired, overlong, or non-pending requests", async () => {
  const cases = [
    { request_id: REQUEST, expires_at: "2026-11-26T19:59:59.999Z", status: "PENDING" },
    { request_id: REQUEST, expires_at: "2026-11-26T20:05:00.001Z", status: "PENDING" },
    { request_id: REQUEST, expires_at: "2026-11-26T20:05:00.000Z", status: "SIGNATURE_VERIFIED" },
    { request_id: "bad", expires_at: "2026-11-26T20:05:00.000Z", status: "PENDING" },
  ];
  for (const payload of cases) {
    const c = client(payload);
    let rejected = false;
    try {
      await createW3MSigningRequestAtomically(c.value, input, () => NOW);
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error("Invalid signing request state was accepted.");
  }
});
