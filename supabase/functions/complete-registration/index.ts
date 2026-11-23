import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && (
      url.hostname === "web3market.xyz" ||
      url.hostname === "www.web3market.xyz" ||
      url.hostname.endsWith(".web3market.pages.dev")
    );
  } catch {
    return false;
  }
}
const corsFor = (origin: string | null) => ({
  ...(isAllowedOrigin(origin) ? { "Access-Control-Allow-Origin": origin as string } : { "Access-Control-Allow-Origin": "https://web3market.xyz" }),
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin"
});
const json = (body: unknown, status = 200, origin: string | null = null) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsFor(origin), "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsFor(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);

  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401, origin);
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const userClient = createClient(url, anon, { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) return json({ error: "Unauthorized" }, 401, origin);

    const requestedRole = String(user.user_metadata?.role || "").trim().toLowerCase();
    if (!["buyer", "seller"].includes(requestedRole)) return json({ error: "Invalid account role" }, 400, origin);

    const email = String(user.email || "").trim().toLowerCase() || null;
    const displayName = String(user.user_metadata?.full_name || "").trim() || null;
    const admin = createClient(url, service);
    const { data: existing, error: lookupError } = await admin.from("profiles")
      .select("id,role,wallet_address").eq("id", user.id).maybeSingle();
    if (lookupError) return json({ error: "Profile lookup failed" }, 400, origin);

    // Honor the explicitly selected role when a fresh auth trigger created
    // the default buyer profile; preserve existing intentional roles.
    const role = !existing || (existing.role === "buyer" && requestedRole === "seller")
      ? requestedRole
      : existing.role;
    const payload: { id: string; email: string | null; role: string; updated_at: string; display_name?: string } = {
      id: user.id, email, role, updated_at: new Date().toISOString()
    };
    if (displayName) payload.display_name = displayName;

    const { error } = await admin.from("profiles").upsert(payload, { onConflict: "id" });
    if (error) return json({ error: "Profile synchronization failed" }, 400, origin);
    return json({ success: true, role, wallet_verified: Boolean(existing?.wallet_address) }, 200, origin);
  } catch {
    return json({ error: "Profile synchronization failed" }, 500, origin);
  }
});
