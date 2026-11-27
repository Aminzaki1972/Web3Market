// Authenticated seller boundary for saving a draft asset manifest.
// The database RPC independently verifies seller identity and canonicalizes the manifest.
import { extractW3MBearerToken } from "./bearer-token.ts";

export interface W3MAssetManifestRequestDependencies {
  authenticate(token: string): Promise<string | null>;
  saveManifest(input: { dealId: string; actorId: string; manifest: unknown }): Promise<unknown>;
  readManifest(input: { dealId: string; actorId: string }): Promise<unknown>;
  acceptDelivery(input: { dealId: string; actorId: string }): Promise<unknown>;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
export async function handleW3MAssetManifestRequest(
  request: Request,
  dependencies: W3MAssetManifestRequestDependencies,
): Promise<Response> {
  if (request.method !== "POST") return json(405, { ok: false, error: "POST_REQUIRED" });
  const token = extractW3MBearerToken(request.headers.get("authorization"));
  if (!token) return json(401, { ok: false, error: "AUTHENTICATION_REQUIRED" });
  let actorId: string | null;
  try { actorId = await dependencies.authenticate(token); }
  catch { return json(401, { ok: false, error: "AUTHENTICATION_FAILED" }); }
  if (typeof actorId !== "string" || !actorId.trim()) {
    return json(401, { ok: false, error: "AUTHENTICATION_FAILED" });
  }
  let body: unknown;
  try { body = await request.json(); }
  catch { return json(400, { ok: false, error: "INVALID_JSON" }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json(400, { ok: false, error: "INVALID_REQUEST" });
  }
  const value = body as Record<string, unknown>;
  if (typeof value.deal_id !== "string" || !UUID.test(value.deal_id)) {
    return json(400, { ok: false, error: "INVALID_DEAL_ID" });
  }
  const mode = value.mode === undefined ? "save" : value.mode;
  if (mode === "read") {
    try {
      const result = await dependencies.readManifest({ dealId: value.deal_id, actorId });
      return json(200, { ok: true, result });
    } catch {
      return json(404, { ok: false, error: "W3M_ASSET_MANIFEST_READ_BLOCKED" });
    }
  }
  if (mode === "accept_delivery") {
    try {
      const result = await dependencies.acceptDelivery({ dealId: value.deal_id, actorId });
      return json(200, { ok: true, result });
    } catch {
      return json(409, { ok: false, error: "W3M_BUYER_DELIVERY_ACCEPTANCE_BLOCKED" });
    }
  }
  if (mode !== "save") return json(400, { ok: false, error: "INVALID_MODE" });
  if (!value.manifest || typeof value.manifest !== "object" || Array.isArray(value.manifest)) {
    return json(400, { ok: false, error: "INVALID_ASSET_MANIFEST" });
  }
  try {
    const result = await dependencies.saveManifest({
      dealId: value.deal_id,
      actorId,
      manifest: value.manifest,
    });
    return json(200, { ok: true, result });
  } catch {
    return json(409, { ok: false, error: "W3M_ASSET_MANIFEST_SAVE_BLOCKED" });
  }
}
