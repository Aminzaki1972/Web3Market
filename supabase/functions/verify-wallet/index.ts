import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { verifyMessage } from "npm:ethers@6";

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

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsFor(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);

  try {
    const auth = req.headers.get("Authorization") || "";
    if (!auth.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401, origin);

    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const userDb = createClient(url, anon, { global: { headers: { Authorization: auth } } });
    const { data: { user }, error } = await userDb.auth.getUser();
    if (error || !user) return json({ error: "Unauthorized" }, 401, origin);

    const body = await req.json();
    if (String(body.action || "") === "disconnect") {
      const admin = createClient(url, service);
      const { error: disconnectError } = await admin.from("profiles")
        .update({ wallet_address: null, wallet_verified: false, wallet_verified_at: null, updated_at: new Date().toISOString() })
        .eq("id", user.id);
      if (disconnectError) return json({ error: disconnectError.message }, 400, origin);
      return json({ ok: true, disconnected: true, user_id: user.id }, 200, origin);
    }

    const address = String(body.address || "").trim();
    const signature = String(body.signature || "").trim();
    const message = String(body.message || "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address) || !/^0x[0-9a-fA-F]{130}$/.test(signature) || !message) {
      return json({ error: "Invalid wallet verification payload" }, 400, origin);
    }
    if (
      !message.includes(`Wallet: ${address}`) ||
      !message.includes(`Account: ${user.id}`) ||
      !message.includes("Chain ID: 56 (BNB Smart Chain)") ||
      !message.includes("This signature does not authorize any transaction or transfer of funds.")
    ) {
      return json({ error: "Invalid Web3Market verification message" }, 400, origin);
    }

    // The previous deployed expression double-escaped \\s and \\n,
    // so it searched for literal backslashes and rejected every valid timestamp.
    const tsMatch = message.match(/Timestamp:\s*([^\n]+)/i);
    const ts = tsMatch ? Date.parse(tsMatch[1].trim()) : NaN;
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 10 * 60 * 1000) {
      return json({ error: "Wallet verification message expired" }, 400, origin);
    }

    const recovered = verifyMessage(message, signature);
    if (recovered.toLowerCase() !== address.toLowerCase()) {
      return json({ error: "Wallet signature does not match the claimed address" }, 400, origin);
    }

    const admin = createClient(url, service);
    const normalized = address.toLowerCase();
    const { data: existing, error: lookupError } = await admin.from("profiles")
      .select("id").eq("wallet_address", normalized).neq("id", user.id).maybeSingle();
    if (lookupError) return json({ error: lookupError.message }, 400, origin);

    if (existing?.id) {
      const { data: oldProfile, error: oldLookupError } = await admin.from("profiles")
        .select("id,wallet_verified").eq("id", existing.id).maybeSingle();
      if (oldLookupError) return json({ error: oldLookupError.message }, 400, origin);
      if (oldProfile?.id && oldProfile.wallet_verified === false) {
        const { error: releaseError } = await admin.from("profiles")
          .update({ wallet_address: null, wallet_verified: false, wallet_verified_at: null, updated_at: new Date().toISOString() })
          .eq("id", oldProfile.id).eq("wallet_verified", false);
        if (releaseError) return json({ error: releaseError.message }, 400, origin);
      } else {
        return json({ error: "This wallet is already connected to another Web3Market account" }, 409, origin);
      }
    }

    const verifiedAt = new Date().toISOString();
    const { error: updateError } = await admin.from("profiles")
      .update({ wallet_address: normalized, wallet_verified: true, wallet_verified_at: verifiedAt, updated_at: verifiedAt })
      .eq("id", user.id);
    if (updateError) return json({ error: updateError.message }, 400, origin);

    return json({ ok: true, verified: true, address: normalized, user_id: user.id, wallet_verified_at: verifiedAt }, 200, origin);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 400, origin);
  }
});
