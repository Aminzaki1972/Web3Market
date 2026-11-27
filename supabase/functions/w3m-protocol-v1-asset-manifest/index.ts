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
    acceptDelivery: async ({ dealId, actorId }) => {
      const { data, error } = await supabase.rpc("w3m_accept_deal_asset_delivery", {
        p_deal_id: dealId,
        p_actor_id: actorId,
      });
      if (error) throw error;
      return data;
    },
    readManifest: async ({ dealId, actorId }) => {
      const { data: deal, error: dealError } = await supabase
        .from("deals")
        .select("buyer_id,seller_id,payment_status,payment_tx_hash,delivery_status,buyer_approved_at,dispute_status")
        .eq("id", dealId).maybeSingle();
      if (dealError || !deal) throw new Error("Deal not found.");
      const isParty = actorId === deal.buyer_id || actorId === deal.seller_id;
      let isAdmin = false;
      if (!isParty) {
        const { data: profile, error: profileError } = await supabase
          .from("profiles").select("role").eq("id", actorId).maybeSingle();
        if (profileError) throw profileError;
        isAdmin = String(profile?.role ?? "").toLowerCase() === "admin";
      }
      if (!isParty && !isAdmin) throw new Error("Deal participant access is required.");
      const { data: snapshotRows, error: snapshotError } = await supabase.rpc(
        "w3m_read_dealroom_terms_snapshot", { p_deal_id: dealId },
      );
      if (snapshotError) throw snapshotError;
      const snapshot = Array.isArray(snapshotRows) ? snapshotRows[0] : snapshotRows;
      if (!snapshot) throw new Error("Deal terms snapshot is unavailable.");

      const { data: terms, error: termsError } = await supabase
        .from("w3m_deal_terms_versions")
        .select("id,terms_version,terms_hash")
        .eq("deal_id", dealId)
        .order("terms_version", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (termsError) throw termsError;

      const { data: report, error: reportError } = await supabase
        .from("w3m_acquisition_reports")
        .select("id,status,report_version,issued_at,expires_at,report_hash,evidence_hash,report_payload,project_id,buyer_id,seller_id")
        .eq("deal_id", dealId)
        .order("report_version", { ascending: false })
        .order("issued_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (reportError) throw reportError;

      const { data: receipt, error: receiptError } = await supabase
        .from("w3m_deal_delivery_acceptances")
        .select("accepted_at,terms_version,terms_hash,asset_manifest_hash,report_id,report_version,report_hash")
        .eq("deal_id", dealId)
        .order("accepted_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (receiptError) throw receiptError;

      const reportMatchesCurrentAgreement = Boolean(
        report && terms &&
        report.report_payload?.dealTermsHash === terms.terms_hash &&
        report.project_id === snapshot.project_id &&
        report.buyer_id === deal.buyer_id &&
        report.seller_id === deal.seller_id
      );
      const receiptMatchesCurrentAgreement = Boolean(
        receipt && terms && report &&
        receipt.terms_hash === terms.terms_hash &&
        receipt.report_id === report.id
      );

      let evidence: Array<Record<string, unknown>> = [];
      if (report?.id) {
        const { data: rows, error: evidenceError } = await supabase
          .from("w3m_acquisition_evidence")
          .select("evidence_type,result,evidence_hash,observed_at,valid_until,details")
          .eq("report_id", report.id)
          .in("evidence_type", ["OWNERSHIP_CONTROL", "ASSET_TRANSFER"]);
        if (evidenceError) throw evidenceError;
        evidence = (rows ?? []).map((row) => ({
          evidenceType: row.evidence_type,
          result: row.result,
          evidenceHash: row.evidence_hash,
          observedAt: row.observed_at,
          validUntil: row.valid_until,
          assetId: typeof row.details?.assetId === "string" ? row.details.assetId : null,
          provider: typeof row.details?.provider === "string" ? row.details.provider : null,
          providerAssetRef: typeof row.details?.providerAssetRef === "string" ? row.details.providerAssetRef : null,
          sellerIdentity: typeof row.details?.sellerIdentity === "string" ? row.details.sellerIdentity : null,
          buyerIdentity: typeof row.details?.buyerIdentity === "string" ? row.details.buyerIdentity : null,
          transferSequenceHash: typeof row.details?.transferSequenceHash === "string" ? row.details.transferSequenceHash : null,
          sellerControlVerified: row.details?.sellerControlVerified === true,
          buyerControlVerified: row.details?.buyerControlVerified === true,
        }));
      }
      return {
        dealId,
        sellerId: deal.seller_id,
        buyerId: deal.buyer_id,
        actorRole: actorId === deal.seller_id ? "seller" :
          actorId === deal.buyer_id ? "buyer" : "platform",
        manifest: snapshot.asset_manifest ?? null,
        paymentStatus: deal.payment_status,
        paymentTxHash: deal.payment_tx_hash,
        deliveryAccepted: deal.delivery_status === "accepted" && Boolean(deal.buyer_approved_at),
        deliveryAcceptedAt: deal.buyer_approved_at,
        disputeStatus: deal.dispute_status,
        termsVersion: terms?.terms_version ?? null,
        termsHash: terms?.terms_hash ?? null,
        reportMatchesCurrentAgreement,
        receiptMatchesCurrentAgreement,
        deliveryReceipt: receipt ? {
          acceptedAt: receipt.accepted_at,
          termsVersion: receipt.terms_version,
          termsHash: receipt.terms_hash,
          assetManifestHash: receipt.asset_manifest_hash,
          reportId: receipt.report_id,
          reportVersion: receipt.report_version,
          reportHash: receipt.report_hash,
        } : null,
        report: report ? {
          status: report.status,
          reportVersion: report.report_version,
          issuedAt: report.issued_at,
          expiresAt: report.expires_at,
          reportHash: report.report_hash,
          evidenceHash: report.evidence_hash,
        } : null,
        evidence,
      };
    },
  });
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(origin))) headers.set(key, value);
  headers.set("cache-control", "no-store");
  return new Response(response.body, { status: response.status, headers });
});
