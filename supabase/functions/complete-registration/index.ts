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
    const requestedRoleIsValid = ["buyer", "seller"].includes(requestedRole);

    const admin = createClient(url, service);
    const { data: existing, error: lookupError } = await admin.from("profiles")
      .select("id,role,wallet_address,wallet_verified").eq("id", user.id).maybeSingle();
    if (lookupError) return json({ error: "Profile lookup failed" }, 400, origin);

    const createdAt = Date.parse(String(user.created_at || ""));
    const accountAgeMs = Date.now() - createdAt;
    const provider = String(user.app_metadata?.provider || "").trim().toLowerCase();
    const isInitialRegistration = Number.isFinite(createdAt) &&
      accountAgeMs >= 0 && accountAgeMs <= 15 * 60 * 1000 &&
      user.app_metadata?.w3m_role_locked !== true;
    const mayApplySelectedRole = isInitialRegistration &&
      ["ethereum", "github", "google"].includes(provider);

    // The selected role can be honored only during one-time initial
    // registration. Existing accounts retain their database role regardless
    // of later edits to user-editable metadata.
    const existingRole = String(existing?.role || "").trim().toLowerCase();
    if (existing && !existingRole) {
      return json({ error: "The stored account role is missing; support review is required" }, 409, origin);
    }
    if (!existing && (!isInitialRegistration || !requestedRoleIsValid)) {
      return json({ error: "The account profile is missing and requires support review" }, 409, origin);
    }
    const role = existing
      ? (mayApplySelectedRole && requestedRoleIsValid && ["buyer", "seller"].includes(existingRole) ? requestedRole : existingRole)
      : requestedRole;

    const { error } = await admin.from("profiles").upsert({
      id: user.id,
      role,
      updated_at: new Date().toISOString()
    }, { onConflict: "id" });
    if (error) return json({ error: "Profile synchronization failed" }, 400, origin);

    // Lock the initial role in server-managed app_metadata. user_metadata is
    // never used as an authorization source after this one-time step.
    if (user.app_metadata?.w3m_role_locked !== true) {
      const { error: lockError } = await admin.auth.admin.updateUserById(user.id, {
        app_metadata: { ...(user.app_metadata || {}), w3m_role_locked: true }
      });
      if (lockError) return json({ error: "Account role was saved but its server-side lock could not be confirmed. Please retry." }, 503, origin);
    }

    return json({
      success: true,
      role,
      wallet_verified: Boolean(existing?.wallet_verified)
    }, 200, origin);
  } catch {
    return json({ error: "Profile synchronization failed" }, 500, origin);
  }
});
