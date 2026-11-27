import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { verifyMessage } from "npm:ethers@6.15.0";

const DOCUMENT_VERSION = "1.0";
const DOCUMENT_HASH = "c4b3f35d782d04382b7d1f97cf462d1afefe97671bdcc08f5f64d3f5b77d347e";
const ALLOWED_ORIGINS = new Set(["https://web3market.xyz", "https://www.web3market.xyz"]);
const cors = (origin: string) => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});

function response(body: unknown, status: number, origin: string) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(origin), "content-type": "application/json", "cache-control": "no-store" },
  });
}

function buildMessage(input: {
  dealId: string; partyRole: string; signerName: string; jurisdiction: string; signedAt: string;
}) {
  return [
    "WEB3MARKET MUTUAL NDA SIGNATURE",
    "Document: W3M-NDA",
    `Version: ${DOCUMENT_VERSION}`,
    `SHA-256: ${DOCUMENT_HASH}`,
    `Deal ID: ${input.dealId}`,
    `Party: ${input.partyRole}`,
    `Signer: ${input.signerName}`,
    `Jurisdiction: ${input.jurisdiction}`,
    `Signed At (UTC): ${input.signedAt}`,
  ].join("\n");
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin") ?? "";
  if (!ALLOWED_ORIGINS.has(origin)) return new Response(null, { status: 403 });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (request.method !== "POST") return response({ ok: false, error: "method_not_allowed" }, 405, origin);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return response({ ok: false, error: "nda_service_not_configured" }, 503, origin);

  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  if (!token) return response({ ok: false, error: "authentication_required" }, 401, origin);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await admin.auth.getUser(token);
  const actorId = authData.user?.id;
  if (authError || !actorId) return response({ ok: false, error: "invalid_session" }, 401, origin);

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return response({ ok: false, error: "invalid_json" }, 400, origin); }
  const action = String(body.action ?? "");
  const dealId = String(body.deal_id ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(dealId)) {
    return response({ ok: false, error: "invalid_deal_id" }, 400, origin);
  }

  const { data: deal, error: dealError } = await admin.from("deals")
    .select("id,buyer_id,seller_id,status,nda_required,offer_message,amount,currency").eq("id", dealId).maybeSingle();
  if (dealError || !deal) return response({ ok: false, error: "deal_not_found" }, 404, origin);
  const partyRole = String(deal.buyer_id) === actorId ? "buyer"
    : String(deal.seller_id) === actorId ? "seller" : null;
  if (!partyRole) return response({ ok: false, error: "not_a_deal_party" }, 403, origin);

  if (action === "status") {
    const [{ data: accepted, error: acceptedError }, { data: signatures, error: signaturesError }] = await Promise.all([
      admin.from("w3m_nda_offer_acceptances").select("deal_id,seller_id,agreement_date,accepted_at").eq("deal_id", dealId).maybeSingle(),
      admin.from("w3m_nda_signatures").select("party_role,party_id,signer_name,wallet_address,signed_at,document_version,document_hash,jurisdiction").eq("deal_id", dealId),
    ]);
    if (acceptedError || signaturesError) return response({ ok: false, error: "nda_status_unavailable" }, 500, origin);
    const rows = signatures ?? [];
    const [{ data: sellerProfile }, { data: buyerProfile }] = await Promise.all([
      admin.from("profiles").select("display_name").eq("id", deal.seller_id).maybeSingle(),
      admin.from("profiles").select("display_name").eq("id", deal.buyer_id).maybeSingle(),
    ]);
    const legacyUnlocked = deal.nda_required === false;
    return response({
      ok: true, deal_status: deal.status, party_role: partyRole,
      seller_name: sellerProfile?.display_name ?? "",
      buyer_name: buyerProfile?.display_name ?? "",
      offer_message: deal.offer_message ?? "",
      offer_amount: deal.amount,
      offer_currency: deal.currency,
      seller_accepted: Boolean(accepted),
      agreement_date: accepted?.agreement_date ?? null,
      buyer_signed: rows.some((row) => row.party_role === "buyer"),
      seller_signed: rows.some((row) => row.party_role === "seller"),
      signatures: rows.map((row) => ({
        party_role: row.party_role, signer_name: row.signer_name,
        wallet_address: row.wallet_address, signed_at: row.signed_at,
        document_version: row.document_version, document_hash: row.document_hash,
        jurisdiction: row.jurisdiction,
      })),
      legacy_unlocked: legacyUnlocked,
      unlocked: legacyUnlocked || (Boolean(accepted) && rows.length === 2),
    }, 200, origin);
  }

  if (action === "accept_offer") {
    if (partyRole !== "seller") return response({ ok: false, error: "only_seller_can_accept_offer" }, 403, origin);
    const { data, error } = await admin.rpc("w3m_nda_accept_offer", {
      p_deal_id: dealId, p_actor_id: actorId,
    });
    if (error) return response({ ok: false, error: error.message }, 400, origin);
    return response({ ok: true, result: data }, 200, origin);
  }

  if (action === "sign") {
    const signerName = String(body.signer_name ?? "").trim();
    const jurisdiction = String(body.jurisdiction ?? "").trim();
    const signedAt = String(body.signed_at ?? "");
    const signature = String(body.signature ?? "");
    const walletAddress = String(body.wallet_address ?? "");
    const version = String(body.document_version ?? "");
    const hash = String(body.document_hash ?? "");
    if (signerName.length < 2 || signerName.length > 160 ||
        jurisdiction.length < 2 || jurisdiction.length > 160 ||
        version !== DOCUMENT_VERSION || hash !== DOCUMENT_HASH ||
        !/^0x[0-9a-fA-F]{40}$/.test(walletAddress) ||
        !/^0x[0-9a-fA-F]{130}$/.test(signature) ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(signedAt)) {
      return response({ ok: false, error: "invalid_nda_signature_input" }, 400, origin);
    }
    const signedMs = Date.parse(signedAt);
    if (!Number.isFinite(signedMs) || Math.abs(Date.now() - signedMs) > 5 * 60 * 1000) {
      return response({ ok: false, error: "nda_signature_timestamp_expired" }, 400, origin);
    }
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("wallet_address,wallet_verified").eq("id", actorId).maybeSingle();
    if (profileError || profile?.wallet_verified !== true ||
        String(profile.wallet_address ?? "").toLowerCase() !== walletAddress.toLowerCase()) {
      return response({ ok: false, error: "verified_profile_wallet_required" }, 403, origin);
    }
    const { data: offerAcceptance, error: acceptanceError } = await admin.from("w3m_nda_offer_acceptances")
      .select("deal_id").eq("deal_id", dealId).maybeSingle();
    if (acceptanceError || !offerAcceptance) {
      return response({ ok: false, error: "seller_must_accept_offer_first" }, 409, origin);
    }
    const message = buildMessage({ dealId, partyRole, signerName, jurisdiction, signedAt });
    let recovered: string;
    try { recovered = verifyMessage(message, signature); }
    catch { return response({ ok: false, error: "invalid_wallet_signature" }, 400, origin); }
    if (recovered.toLowerCase() !== walletAddress.toLowerCase()) {
      return response({ ok: false, error: "wallet_signature_mismatch" }, 403, origin);
    }
    const { data, error } = await admin.rpc("w3m_nda_record_signature", {
      p_deal_id: dealId, p_actor_id: actorId, p_party_role: partyRole,
      p_signer_name: signerName, p_wallet_address: walletAddress, p_signature: signature,
      p_document_version: version, p_document_hash: hash,
      p_jurisdiction: jurisdiction, p_signed_at: signedAt,
    });
    if (error) return response({ ok: false, error: error.message }, 400, origin);
    return response({ ok: true, result: data }, 200, origin);
  }

  return response({ ok: false, error: "unsupported_action" }, 400, origin);
});
