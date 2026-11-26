// W3M Protocol V1 — server-only atomic signing-request RPC adapter.
// The RPC owns nonce generation, hashing, request persistence, report binding,
// expiry, and replay controls. This adapter never accepts or returns nonce material.
import type { W3MRpcClient } from "./supabase-rpc-adapter.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_LIFETIME_MS = 5 * 60 * 1000;

export interface CreateW3MSigningRequestInput {
  actorId: string;
  dealId: string;
}

export interface CreatedW3MSigningRequest {
  requestId: string;
  expiresAt: string;
  status: "PENDING";
}

export async function createW3MSigningRequestAtomically(
  client: W3MRpcClient,
  input: CreateW3MSigningRequestInput,
  now: () => number = Date.now,
): Promise<CreatedW3MSigningRequest> {
  if (!UUID.test(input.actorId) || !UUID.test(input.dealId)) {
    throw new Error("Signing request actor and deal IDs must be UUIDs.");
  }

  const { data, error } = await client.rpc("w3m_create_signing_request", {
    p_actor_id: input.actorId,
    p_deal_id: input.dealId,
  });
  if (error) throw new Error("W3M signing request RPC failed.");
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("W3M signing request RPC returned a malformed response.");
  }

  const result = data as Record<string, unknown>;
  if (Object.keys(result).some((key) =>
    ["nonce", "nonce_raw", "challenge", "digest", "signature", "private_key", "seed"].includes(key.toLowerCase())
  )) {
    throw new Error("W3M signing request RPC returned forbidden signing material.");
  }

  const requestId = result.request_id;
  const expiresAt = result.expires_at;
  const status = result.status;
  const expiryMs = typeof expiresAt === "string" ? Date.parse(expiresAt) : Number.NaN;
  const currentMs = now();

  if (typeof requestId !== "string" || !UUID.test(requestId) ||
      typeof expiresAt !== "string" || !Number.isFinite(expiryMs) ||
      status !== "PENDING" || expiryMs <= currentMs ||
      expiryMs > currentMs + MAX_LIFETIME_MS) {
    throw new Error("W3M signing request RPC returned an invalid or overlong request.");
  }

  return { requestId, expiresAt, status: "PENDING" };
}
