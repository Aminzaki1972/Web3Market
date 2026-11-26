// ISOLATED W3M V1 authenticated seller asset-manifest draft endpoint.
// Not deployed. No browser-supplied identity is trusted.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { handleW3MAssetManifestRequest } from "../w3m-acquisition-verification/asset-manifest-request-handler.ts";

const ALLOWED_ORIGINS = new Set(["https://web3market.xyz", "https://www.web3market.xyz"]);
const corsHeaders = (origin: string) => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});
Deno.serve(async (request) => {
  const origin = request.headers.get("origin") ?? "";
  if (!ALLOWED_ORIGINS.has(origin)) return new Response(null, { status: 403 });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return new Response(JSON.stringify({ ok: false, error: "W3M_ASSET_MANIFEST_NOT_CONFIGURED" }), {
    status: 503, headers: { ...corsHeaders(origin), "content-type": "application/json", "cache-control": "no-store" },
  });
  const supabase = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const response = await handleW3MAssetManifestRequest(request, {
    authenticate: async (token) => {
      const { data, error } = await supabase.auth.getUser(token);
      return error || !data.user?.id ? null : data.user.id;
    },
    saveManifest: async ({ dealId, actorId, manifest }) => {
      const { data, error } = await supabase.rpc("w3m_set_deal_asset_manifest_draft", {
        p_deal_id: dealId, p_actor_id: actorId, p_manifest: manifest,
      });
      if (error) throw error;
      return data;
    },
  });
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(origin))) headers.set(key, value);
  headers.set("cache-control", "no-store");
  return new Response(response.body, { status: response.status, headers });
});
