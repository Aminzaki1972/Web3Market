// W3M Protocol V1 — authenticated hardware-signing request boundary.
// Admin AAL2 and active admin membership are both required. The dependency that
// creates the request must generate nonce material server-side and persist it
// atomically; this HTTP boundary never accepts a nonce, digest, signer, or key.
import { extractW3MBearerToken } from "./bearer-token.ts";

export interface W3MSigningOperatorIdentity {
  userId: string;
  aal: string | null;
}
export interface W3MSigningRequestBoundaryDependencies {
  authenticate(token: string): Promise<W3MSigningOperatorIdentity | null>;
  isActiveAdmin(userId: string): Promise<boolean>;
  createRequest(input: { actorId: string; dealId: string }): Promise<{
    requestId: string;
    expiresAt: string;
    challengeDigest: string;
  }>;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
export async function handleW3MSigningRequestCreate(
  request: Request,
  dependencies: W3MSigningRequestBoundaryDependencies,
): Promise<Response> {
  if (request.method !== "POST") return json(405, { ok: false, error: "POST_REQUIRED" });
  const token = extractW3MBearerToken(request.headers.get("authorization"));
  if (!token) return json(401, { ok: false, error: "AUTHENTICATION_REQUIRED" });

  let identity: W3MSigningOperatorIdentity | null;
  try { identity = await dependencies.authenticate(token); }
  catch { return json(401, { ok: false, error: "AUTHENTICATION_FAILED" }); }
  if (!identity || typeof identity.userId !== "string" || !identity.userId.trim()) {
    return json(401, { ok: false, error: "AUTHENTICATION_FAILED" });
  }
  // AAL must come from server-validated auth claims, never request JSON or headers.
  if (identity.aal !== "aal2") return json(403, { ok: false, error: "ADMIN_AAL2_REQUIRED" });

  let body: unknown;
  try { body = await request.json(); }
  catch { return json(400, { ok: false, error: "INVALID_JSON" }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json(400, { ok: false, error: "INVALID_REQUEST" });
  }
  const value = body as Record<string, unknown>;
  if (Object.keys(value).length !== 1 || typeof value.deal_id !== "string" || !UUID.test(value.deal_id)) {
    return json(400, { ok: false, error: "INVALID_DEAL_ID_OR_UNTRUSTED_FIELDS" });
  }

  try {
    if (!(await dependencies.isActiveAdmin(identity.userId))) {
      return json(403, { ok: false, error: "ACTIVE_ADMIN_REQUIRED" });
    }
    const created = await dependencies.createRequest({ actorId: identity.userId, dealId: value.deal_id });
    if (!created || !UUID.test(created.requestId) || !Number.isFinite(Date.parse(created.expiresAt)) ||
        !/^[0-9a-f]{64}$/i.test(created.challengeDigest)) {
      return json(503, { ok: false, error: "SIGNING_REQUEST_CREATION_INCOMPLETE" });
    }
    return json(201, {
      ok: true,
      request_id: created.requestId,
      expires_at: created.expiresAt,
      challenge_digest: created.challengeDigest.toLowerCase(),
      status: "PENDING",
      nonce_returned: false,
      signing_enabled: false,
    });
  } catch {
    return json(409, { ok: false, error: "SIGNING_REQUEST_CREATION_BLOCKED" });
  }
}
