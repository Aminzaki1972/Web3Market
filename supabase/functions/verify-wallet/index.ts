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
  ...(isAllowedOrigin(origin)
    ? { "Access-Control-Allow-Origin": origin as string }
    : { "Access-Control-Allow-Origin": "https://web3market.xyz" }),
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-w3m-wallet-handoff",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin"
});
const json = (body: unknown, status = 200, origin: string | null = null) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsFor(origin), "Content-Type": "application/json", "Cache-Control": "no-store" }
  });

function randomNonce(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function buildChallenge(
  userId: string,
  address: string,
  role: "buyer" | "seller",
  purpose: string,
  nonce: string,
  expiresAt: string
): string {
  return [
    "Web3Market Wallet Ownership Verification",
    "",
    "I am connecting this wallet to my authenticated Web3Market account.",
    "",
    "Domain: web3market.xyz",
    "Account: " + userId,
    "Role: " + role,
    "Purpose: " + purpose,
    "Wallet: " + address,
    "Chain ID: 56 (BNB Smart Chain)",
    "Nonce: " + nonce,
    "Expiration: " + expiresAt,
    "",
    "This signature does not authorize any transaction or transfer of funds.",
    "This signature is proof of wallet ownership only.",
    "It does not authorize a transaction, token approval, or transfer of funds."
  ].join("\n");
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsFor(origin) });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);

  try {
    const auth = req.headers.get("Authorization") || "";
    const handoffCredential = req.headers.get("X-W3M-Wallet-Handoff") || "";
    const url = Deno.env.get("SUPABASE_URL");
    const anon = Deno.env.get("SUPABASE_ANON_KEY");
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !anon || !service) return json({ error: "Wallet verification service is not configured" }, 503, origin);

    const admin = createClient(url, service);
    const body = await req.json();
    const action = String(body.action || "");

    // Redeem the URL fragment ticket once. The ticket itself never grants
    // database access and is exchanged for a narrowly scoped in-memory capability.
    if (action === "handoff-redeem") {
      const ticket = String(body.ticket || "");
      if (!/^[0-9a-f]{64}$/.test(ticket)) return json({ error: "Invalid or expired wallet handoff" }, 400, origin);
      const ticketHash = await sha256Hex(ticket);
      const now = new Date().toISOString();
      const { data: pending, error: pendingError } = await admin.from("wallet_connection_handoffs")
        .select("id,role,purpose")
        .eq("ticket_hash", ticketHash)
        .is("redeemed_at", null)
        .gt("expires_at", now)
        .maybeSingle();
      if (pendingError || !pending) return json({ error: "This wallet handoff has expired or was already used. Return to Web3Market and try again." }, 409, origin);

      const capability = randomNonce();
      const capabilityExpiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      const { data: redeemed, error: redeemError } = await admin.from("wallet_connection_handoffs")
        .update({
          redeemed_at: now,
          capability_hash: await sha256Hex(capability),
          capability_expires_at: capabilityExpiresAt
        })
        .eq("id", pending.id)
        .is("redeemed_at", null)
        .gt("expires_at", now)
        .select("id,role,purpose")
        .maybeSingle();
      if (redeemError || !redeemed) return json({ error: "This wallet handoff was already opened. Return to Web3Market and try again." }, 409, origin);
      return json({ ok: true, capability, role: redeemed.role, purpose: redeemed.purpose, expires_at: capabilityExpiresAt }, 200, origin);
    }

    let userId = "";
    let handoffContext: {
      id: string;
      user_id: string;
      role: string;
      purpose: string;
      challenge_started_at: string | null;
      verification_nonce_hash: string | null;
    } | null = null;

    if (auth.startsWith("Bearer ")) {
      const userDb = createClient(url, anon, { global: { headers: { Authorization: auth } } });
      const { data: { user }, error: authError } = await userDb.auth.getUser();
      if (authError || !user) return json({ error: "Unauthorized" }, 401, origin);
      userId = user.id;
    } else if (handoffCredential && (action === "challenge" || action === "verify")) {
      if (!/^[0-9a-f]{64}$/.test(handoffCredential)) return json({ error: "Invalid wallet handoff capability" }, 401, origin);
      const capabilityHash = await sha256Hex(handoffCredential);
      const { data: capability, error: capabilityError } = await admin.from("wallet_connection_handoffs")
        .select("id,user_id,role,purpose,challenge_started_at,verification_nonce_hash")
        .eq("capability_hash", capabilityHash)
        .is("consumed_at", null)
        .gt("capability_expires_at", new Date().toISOString())
        .maybeSingle();
      if (capabilityError || !capability) return json({ error: "Wallet handoff expired. Return to Web3Market and try again." }, 401, origin);
      handoffContext = capability;
      userId = capability.user_id;
    } else {
      return json({ error: "Unauthorized" }, 401, origin);
    }

    if (action === "handoff-create") {
      const role = String(body.role || "");
      const purpose = String(body.purpose || "");
      if (role !== "buyer" || purpose !== "buyer_wallet_ownership") {
        return json({ error: "Invalid wallet handoff purpose" }, 400, origin);
      }
      const { data: buyerProfile, error: buyerProfileError } = await admin.from("profiles")
        .select("id,role")
        .eq("id", userId)
        .maybeSingle();
      if (buyerProfileError || !buyerProfile || String(buyerProfile.role || "").toLowerCase() !== "buyer") {
        return json({ error: "Only an active buyer account can start this wallet handoff" }, 403, origin);
      }
      const token = randomNonce();
      const expiresAt = new Date(Date.now() + 2 * 60 * 1000).toISOString();
      const { error: createError } = await admin.from("wallet_connection_handoffs").insert({
        user_id: userId,
        role,
        purpose,
        ticket_hash: await sha256Hex(token),
        expires_at: expiresAt
      });
      if (createError) return json({ error: "Could not prepare the secure wallet handoff. Please retry." }, 400, origin);
      return json({ ok: true, ticket: token, expires_at: expiresAt }, 200, origin);
    }

    if (handoffContext && action !== "challenge" && action !== "verify") {
      return json({ error: "This handoff can only verify wallet ownership" }, 403, origin);
    }

    if (action === "disconnect") {
      const { error } = await admin.from("profiles")
        .update({
          wallet_address: null,
          wallet_verified: false,
          wallet_verified_at: null,
          updated_at: new Date().toISOString()
        })
        .eq("id", userId);
      if (error) return json({ error: "Could not disconnect the profile wallet" }, 400, origin);
      return json({ ok: true, disconnected: true, user_id: userId }, 200, origin);
    }

    if (action === "set-primary") {
      const walletId = String(body.wallet_id || "");
      if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(walletId)) {
        return json({ error: "A valid wallet record is required" }, 400, origin);
      }
      const { data: wallet, error: walletError } = await admin.from("wallets")
        .select("id,address,chain_id,is_verified,verified_at")
        .eq("id", walletId)
        .eq("user_id", userId)
        .eq("is_verified", true)
        .maybeSingle();
      if (walletError || !wallet || Number(wallet.chain_id) !== 56) {
        return json({ error: "Only your own verified BNB wallet can be selected as primary" }, 404, origin);
      }
      const normalizedWalletAddress = String(wallet.address).toLowerCase();
      const { data: existingProfile, error: existingProfileError } = await admin.from("profiles")
        .select("id").ilike("wallet_address", normalizedWalletAddress).neq("id", userId).maybeSingle();
      if (existingProfileError) return json({ error: "Could not check primary wallet conflicts" }, 400, origin);
      if (existingProfile?.id) return json({ error: "This wallet is already connected to another Web3Market account" }, 409, origin);
      const verifiedAt = wallet.verified_at || new Date().toISOString();
      const { error: profileError } = await admin.from("profiles")
        .update({
          wallet_address: normalizedWalletAddress,
          wallet_verified: true,
          wallet_verified_at: verifiedAt,
          updated_at: new Date().toISOString()
        })
        .eq("id", userId);
      if (profileError) return json({ error: "Could not update the primary wallet" }, 400, origin);
      return json({ ok: true, primary: true, wallet_id: wallet.id, address: normalizedWalletAddress }, 200, origin);
    }

    const address = String(body.address || "").trim();
    const normalized = address.toLowerCase();
    const chainId = Number(body.chain_id);
    if (!/^0x[0-9a-fA-F]{40}$/.test(address) || chainId !== 56) {
      return json({ error: "A valid BNB Smart Chain wallet address is required" }, 400, origin);
    }

    if (action === "challenge") {
      const { data: accountProfile, error: accountProfileError } = await admin.from("profiles")
        .select("id,role")
        .eq("id", userId)
        .maybeSingle();
      if (accountProfileError || !accountProfile) {
        return json({ error: "Could not verify the account role for wallet ownership" }, 403, origin);
      }
      const role = String(accountProfile.role || "").trim().toLowerCase();
      if (handoffContext && role !== handoffContext.role) {
        return json({ error: "The wallet handoff role no longer matches this account" }, 403, origin);
      }
      const purpose = handoffContext ? handoffContext.purpose : String(body.purpose || "");
      const validPurpose =
        (role === "buyer" && (purpose === "buyer_wallet_ownership" || purpose === "deal_room_wallet_ownership")) ||
        (role === "seller" && (purpose === "seller_wallet_ownership" || purpose === "deal_room_wallet_ownership"));
      if (!validPurpose) {
        return json({ error: "Invalid wallet verification purpose for this account role" }, 403, origin);
      }

      if (handoffContext) {
        const { data: claimed, error: claimError } = await admin.from("wallet_connection_handoffs")
          .update({ challenge_started_at: new Date().toISOString() })
          .eq("id", handoffContext.id)
          .is("challenge_started_at", null)
          .is("consumed_at", null)
          .gt("capability_expires_at", new Date().toISOString())
          .select("id")
          .maybeSingle();
        if (claimError || !claimed) return json({ error: "This wallet handoff has already started or expired. Return to Web3Market and try again." }, 409, origin);
      }

      // A profile-level wallet address must not silently move between accounts.
      const { data: profileOwner, error: profileLookupError } = await admin.from("profiles")
        .select("id").ilike("wallet_address", normalized).neq("id", userId).maybeSingle();
      if (profileLookupError) return json({ error: "Could not check wallet ownership conflicts" }, 400, origin);
      if (profileOwner?.id) {
        return json({ error: "This wallet is already connected to another Web3Market account" }, 409, origin);
      }

      let { data: wallet, error: walletLookupError } = await admin.from("wallets")
        .select("id,user_id,is_verified")
        .eq("user_id", userId)
        .eq("chain_id", 56)
        .ilike("address", normalized)
        .maybeSingle();
      if (walletLookupError) return json({ error: "Could not load the wallet record" }, 400, origin);

      if (!wallet) {
        const { data: addressOwner, error: addressLookupError } = await admin.from("wallets")
          .select("id,user_id").eq("chain_id", 56).ilike("address", normalized).maybeSingle();
        if (addressLookupError) return json({ error: "Could not check wallet ownership conflicts" }, 400, origin);
        if (addressOwner?.user_id && addressOwner.user_id !== userId) {
          return json({ error: "This wallet is already registered to another Web3Market account" }, 409, origin);
        }
        const { data: inserted, error: insertError } = await admin.from("wallets")
          .insert({
            user_id: userId,
            address: normalized,
            chain_id: 56,
            network: "bnb",
            is_verified: false
          })
          .select("id,user_id,is_verified")
          .single();
        if (insertError || !inserted) {
          return json({ error: "Could not create the pending wallet record. Please retry." }, 409, origin);
        }
        wallet = inserted;
      }

      // Supersede any older pending challenge for this same wallet.
      await admin.from("wallet_verifications")
        .update({ status: "expired" })
        .eq("wallet_id", wallet.id)
        .eq("status", "pending");

      const nonce = randomNonce();
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      const message = buildChallenge(userId, normalized, role as "buyer" | "seller", purpose, nonce, expiresAt);
      const { error: challengeError } = await admin.from("wallet_verifications").insert({
        wallet_id: wallet.id,
        user_id: userId,
        wallet_address: normalized,
        chain_id: 56,
        nonce,
        message,
        expires_at: expiresAt,
        status: "pending"
      });
      if (challengeError) return json({ error: "Could not create a wallet verification challenge" }, 400, origin);

      if (handoffContext) {
        const { data: linked, error: linkError } = await admin.from("wallet_connection_handoffs")
          .update({ verification_nonce_hash: await sha256Hex(nonce) })
          .eq("id", handoffContext.id)
          .is("verification_nonce_hash", null)
          .is("consumed_at", null)
          .select("id")
          .maybeSingle();
        if (linkError || !linked) {
          await admin.from("wallet_verifications").update({ status: "expired" }).eq("nonce", nonce);
          return json({ error: "Could not securely bind this wallet challenge to the handoff. Please start again." }, 409, origin);
        }
      }

      return json({ ok: true, nonce, message, expires_at: expiresAt }, 200, origin);
    }

    if (action !== "verify") return json({ error: "Unsupported wallet verification action" }, 400, origin);

    if (handoffContext && !handoffContext.challenge_started_at) {
      return json({ error: "Wallet handoff challenge was not started" }, 409, origin);
    }

    const nonce = String(body.nonce || "");
    const message = String(body.message || "");
    const signature = String(body.signature || "").trim();
    if (!/^[0-9a-f]{64}$/.test(nonce) || !/^0x[0-9a-fA-F]{130}$/.test(signature) || !message) {
      return json({ error: "Invalid wallet verification payload" }, 400, origin);
    }
    if (handoffContext && (!handoffContext.verification_nonce_hash ||
        await sha256Hex(nonce) !== handoffContext.verification_nonce_hash)) {
      return json({ error: "This signature challenge does not belong to the current wallet handoff" }, 403, origin);
    }

    const { data: challenge, error: challengeLookupError } = await admin.from("wallet_verifications")
      .select("id,wallet_id,user_id,wallet_address,chain_id,nonce,message,status,expires_at")
      .eq("nonce", nonce)
      .eq("user_id", userId)
      .eq("wallet_address", normalized)
      .eq("chain_id", 56)
      .maybeSingle();
    if (challengeLookupError || !challenge) return json({ error: "Wallet verification challenge was not found" }, 400, origin);
    if (challenge.status !== "pending" || Date.parse(challenge.expires_at) <= Date.now()) {
      return json({ error: "Wallet verification challenge expired or was already used" }, 409, origin);
    }
    if (challenge.message !== message) return json({ error: "Signed message does not match the server challenge" }, 400, origin);

    const recovered = verifyMessage(challenge.message, signature);
    if (recovered.toLowerCase() !== normalized) {
      return json({ error: "Wallet signature does not match the claimed address" }, 400, origin);
    }

    const { data: profileOwner, error: profileLookupError } = await admin.from("profiles")
      .select("id").ilike("wallet_address", normalized).neq("id", userId).maybeSingle();
    if (profileLookupError) return json({ error: "Could not check wallet ownership conflicts" }, 400, origin);
    if (profileOwner?.id) {
      return json({ error: "This wallet is already connected to another Web3Market account" }, 409, origin);
    }

    // Database RPC atomically consumes the nonce and marks the matching wallet
    // verified. Replays and concurrent duplicate submissions fail at this step.
    const { data: consumed, error: consumeError } = await admin.rpc("w3m_consume_wallet_verification", {
      p_nonce: nonce,
      p_user_id: userId,
      p_wallet_address: normalized,
      p_chain_id: 56,
      p_signature: signature
    });
    if (consumeError || !consumed?.verified) {
      return json({ error: "Wallet challenge could not be consumed. It may have expired or already been used." }, 409, origin);
    }

    const verifiedAt = String(consumed.verified_at || new Date().toISOString());
    const { error: profileUpdateError } = await admin.from("profiles")
      .update({
        wallet_address: normalized,
        wallet_verified: true,
        wallet_verified_at: verifiedAt,
        updated_at: verifiedAt
      })
      .eq("id", userId);
    if (profileUpdateError) {
      return json({ error: "Wallet proof was verified, but profile synchronization failed. Please retry or contact support." }, 500, origin);
    }

    if (handoffContext) {
      const { data: consumedHandoff, error: handoffConsumeError } = await admin.from("wallet_connection_handoffs")
        .update({ consumed_at: verifiedAt })
        .eq("id", handoffContext.id)
        .is("consumed_at", null)
        .select("id")
        .maybeSingle();
      if (handoffConsumeError || !consumedHandoff) {
        return json({ error: "Wallet proof was verified, but the handoff could not be closed. Please contact support if the dashboard does not refresh." }, 409, origin);
      }
    }

    return json({
      ok: true,
      verified: true,
      address: normalized,
      user_id: userId,
      wallet_id: consumed.wallet_id,
      wallet_verified_at: verifiedAt
    }, 200, origin);
  } catch (error) {
    console.error("verify-wallet failed", error);
    return json({ error: "Wallet verification request failed" }, 400, req.headers.get("Origin"));
  }
});
