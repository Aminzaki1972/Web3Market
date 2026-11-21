// W3M Protocol V1 — read-only administrator dispute evidence endpoint.
// Requires a Supabase-verified AAL2 session and an independent admin role check.
// Uses the service role only for bounded SELECT queries; no mutations or wallet actions.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { authenticateVerifiedAdminAal2 } from "../w3m-acquisition-verification/verified-admin-aal2.ts";

const ALLOWED_ORIGINS = new Set(["https://web3market.xyz", "https://www.web3market.xyz"]);
const headers = (origin: string) => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
});
const json = (origin: string, status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: headers(origin) });

// Refuse oversized evidence responses rather than silently truncating case records.
const MAX_EVIDENCE_RESPONSE_BYTES = 512 * 1024;
const evidenceJson = (origin: string, body: Record<string, unknown>) => {
  const serialized = JSON.stringify(body);
  if (new TextEncoder().encode(serialized).byteLength > MAX_EVIDENCE_RESPONSE_BYTES) {
    return json(origin, 413, { ok: false, error: "EVIDENCE_RESPONSE_TOO_LARGE" });
  }
  return new Response(serialized, { status: 200, headers: headers(origin) });
};

type EvidenceClient = {
  auth: {
    getUser(token: string): Promise<{ data: { user: { id: string } | null }; error: unknown }>;
    mfa: {
      getAuthenticatorAssuranceLevel(token: string): Promise<{ data: { currentLevel?: string | null } | null; error: unknown }>;
    };
  };
  from(table: string): any;
};

export function createW3MAdminDisputeEvidenceHandler(dependencies: {
  getEnv?: (name: string) => string | undefined;
  createClient?: (url: string, key: string, options: Record<string, unknown>) => EvidenceClient;
} = {}) {
  const getEnv = dependencies.getEnv ?? ((name: string) => Deno.env.get(name));
  const makeClient = dependencies.createClient ?? ((url, key, options) =>
    createClient(url, key, options) as unknown as EvidenceClient);

  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get("origin") ?? "";
    if (!ALLOWED_ORIGINS.has(origin)) return new Response(null, { status: 403 });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(origin) });
    if (request.method !== "POST") return json(origin, 405, { ok: false, error: "METHOD_NOT_ALLOWED" });

    const authorization = request.headers.get("authorization") ?? "";
    const match = /^Bearer ([^\s]+)$/.exec(authorization);
    if (!match) return json(origin, 401, { ok: false, error: "UNAUTHENTICATED" });

    const supabaseUrl = getEnv("SUPABASE_URL");
    const serviceRoleKey = getEnv("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) return json(origin, 503, { ok: false, error: "NOT_CONFIGURED" });

    const supabase = makeClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const actorId = await authenticateVerifiedAdminAal2(supabase, match[1]);
    if (!actorId) return json(origin, 401, { ok: false, error: "AAL2_REQUIRED" });

    const { data: profile, error: profileError } = await supabase
      .from("profiles").select("id, role").eq("id", actorId).maybeSingle();
    if (profileError || profile?.id !== actorId || String(profile?.role ?? "").toLowerCase() !== "admin") {
      return json(origin, 403, { ok: false, error: "ADMIN_REQUIRED" });
    }

    let body: { disputeId?: unknown } = {};
    try {
      const contentLength = request.headers.get("content-length");
      if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > 16_384)) {
        return json(origin, 413, { ok: false, error: "REQUEST_TOO_LARGE" });
      }
      const reader = request.body?.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          totalBytes += value.byteLength;
          if (totalBytes > 16_384) {
            await reader.cancel();
            return json(origin, 413, { ok: false, error: "REQUEST_TOO_LARGE" });
          }
          chunks.push(value);
        }
      }
      const rawBytes = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        rawBytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const raw = new TextDecoder().decode(rawBytes);
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return json(origin, 400, { ok: false, error: "INVALID_JSON" });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json(origin, 400, { ok: false, error: "INVALID_REQUEST_BODY" });
    }
    if (body.disputeId !== undefined && (typeof body.disputeId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.disputeId))) {
      return json(origin, 400, { ok: false, error: "INVALID_DISPUTE_ID" });
    }

    try {
      if (!body.disputeId) {
        const { data, error } = await supabase.from("deal_disputes")
          .select("id,deal_id,opened_by,reason,evidence,status,created_at,updated_at")
          .in("status", ["open", "under_review"]).order("created_at", { ascending: false }).limit(100);
        if (error) throw error;
        return evidenceJson(origin, { ok: true, disputes: data ?? [] });
      }

      const { data: dispute, error: disputeError } = await supabase.from("deal_disputes")
        .select("id,deal_id,opened_by,reason,evidence,status,created_at,updated_at")
        .eq("id", body.disputeId).maybeSingle();
      if (disputeError) throw disputeError;
      if (!dispute) return json(origin, 404, { ok: false, error: "DISPUTE_NOT_FOUND" });

      const { data: deal, error: dealError } = await supabase.from("deals")
        .select("id,project_id,buyer_id,seller_id,amount,currency,status,dispute_status,payment_status,chain_id,safe_address,payment_tx_hash")
        .eq("id", dispute.deal_id).maybeSingle();
      if (dealError) throw dealError;
      if (!deal) return json(origin, 404, { ok: false, error: "DEAL_NOT_FOUND" });

      const [projectResult, messagesResult, assetsResult, auditResult, eventsResult] = await Promise.all([
        supabase.from("projects").select("id,title").eq("id", deal.project_id).maybeSingle(),
        supabase.from("deal_messages").select("id,sender_id,sender_role,message,created_at").eq("deal_id", dispute.deal_id).order("created_at", { ascending: true }).limit(200),
        supabase.from("deal_assets").select("id,asset_name,status,delivery_url,evidence,delivered_by,delivered_at,accepted_by,accepted_at,created_at").eq("deal_id", dispute.deal_id).order("created_at", { ascending: true }).limit(100),
        supabase.from("deal_audit_logs").select("id,actor_id,action,old_status,new_status,metadata,created_at").eq("deal_id", dispute.deal_id).order("created_at", { ascending: true }).limit(200),
        supabase.from("deal_events").select("id,actor_id,event_type,metadata,created_at").eq("deal_id", dispute.deal_id).order("created_at", { ascending: true }).limit(200),
      ]);
      const errors = [projectResult.error, messagesResult.error, assetsResult.error, auditResult.error, eventsResult.error]
        .filter(Boolean).map(() => "EVIDENCE_SOURCE_UNAVAILABLE");
      return evidenceJson(origin, {
        ok: true, dispute, deal, project: projectResult.data ?? null,
        messages: messagesResult.data ?? [], assets: assetsResult.data ?? [],
        auditLogs: auditResult.data ?? [], events: eventsResult.data ?? [],
        evidenceWarnings: errors,
      });
    } catch {
      return json(origin, 500, { ok: false, error: "EVIDENCE_LOAD_FAILED" });
    }
  };
}

if (import.meta.main) Deno.serve(createW3MAdminDisputeEvidenceHandler());
