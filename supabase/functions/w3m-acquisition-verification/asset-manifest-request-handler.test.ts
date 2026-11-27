import { assertEquals } from "jsr:@std/assert@1.0.14";
import { handleW3MAssetManifestRequest } from "./asset-manifest-request-handler.ts";
const dealId = "71000000-0000-4000-8000-000000000001";
const sellerId = "74000000-0000-4000-8000-000000000004";
const manifest = { schemaVersion: 1, assets: [{ assetId: "repo", kind: "GITHUB_REPOSITORY", provider: "github", providerAssetRef: "https://github.com/seller/repo", sellerIdentity: sellerId, buyerIdentity: "73000000-0000-4000-8000-000000000003", mandatory: true }] };
function request(body: unknown, token = "session", method = "POST") {
  return new Request("https://isolated.invalid/assets", {
    method, headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
}
Deno.test("manifest save uses authenticated session identity and ignores browser actor fields", async () => {
  let received: unknown;
  const response = await handleW3MAssetManifestRequest(request({
    deal_id: dealId, manifest, actor_id: "attacker", seller_id: "attacker",
  }), {
    authenticate: async () => sellerId,
    saveManifest: async (input) => { received = input; return { revision: 1 }; },
    readManifest: async () => ({ manifest: null, evidence: [] }),
    acceptDelivery: async () => ({ accepted: true }),
    acceptDelivery: async () => ({ accepted: true }),
  });
  assertEquals(response.status, 200);
  assertEquals(received, { dealId, actorId: sellerId, manifest });
});
Deno.test("manifest save rejects unauthenticated requests before persistence", async () => {
  let called = false;
  const response = await handleW3MAssetManifestRequest(request({ deal_id: dealId, manifest }, ""), {
    authenticate: async () => null,
    saveManifest: async () => { called = true; return {}; },
    readManifest: async () => { called = true; return {}; }, acceptDelivery: async () => { called = true; return {}; },
  });
  assertEquals(response.status, 401);
  assertEquals(called, false);
});
Deno.test("manifest save rejects malformed requests and non-POST methods", async () => {
  let called = false;
  const deps = { authenticate: async () => sellerId, saveManifest: async () => { called = true; return {}; }, readManifest: async () => { called = true; return {}; }, acceptDelivery: async () => { called = true; return {}; } };
  const badDeal = await handleW3MAssetManifestRequest(request({ deal_id: "bad", manifest }), deps);
  const badManifest = await handleW3MAssetManifestRequest(request({ deal_id: dealId, manifest: [] }), deps);
  const badMethod = await handleW3MAssetManifestRequest(request({}, "session", "GET"), deps);
  assertEquals(badDeal.status, 400);
  assertEquals(badManifest.status, 400);
  assertEquals(badMethod.status, 405);
  assertEquals(called, false);
});
Deno.test("database failures return a generic blocked response", async () => {
  const response = await handleW3MAssetManifestRequest(request({ deal_id: dealId, manifest }), {
    authenticate: async () => sellerId,
    saveManifest: async () => { throw new Error("private database detail"); },
    readManifest: async () => ({ manifest: null, evidence: [] }),
    acceptDelivery: async () => ({ accepted: true }),
    acceptDelivery: async () => ({ accepted: true }),
  });
  assertEquals(response.status, 409);
  assertEquals(await response.json(), { ok: false, error: "W3M_ASSET_MANIFEST_SAVE_BLOCKED" });
});

Deno.test("manifest read is participant-scoped and uses authenticated identity", async () => {
  let received: unknown;
  let saved = false;
  const result = { manifest, report: { status: "PASS", reportVersion: 1 }, evidence: [] };
  const response = await handleW3MAssetManifestRequest(request({
    mode: "read", deal_id: dealId, actor_id: "attacker",
  }), {
    authenticate: async () => sellerId,
    saveManifest: async () => { saved = true; return {}; },
    readManifest: async (input) => { received = input; return result; },
    acceptDelivery: async () => ({ accepted: true }),
  });
  assertEquals(response.status, 200);
  assertEquals(received, { dealId, actorId: sellerId });
  assertEquals((await response.json()).result, result);
  assertEquals(saved, false);
});


Deno.test("single buyer asset receipt uses the authenticated actor and ignores browser actor fields", async () => {
  let received: unknown;
  const receipt = { accepted: true, idempotent: false, terms_version: 1, report_version: 1 };
  const response = await handleW3MAssetManifestRequest(request({
    mode: "accept_delivery", deal_id: dealId, actor_id: "attacker", buyer_id: "attacker",
  }), {
    authenticate: async () => "73000000-0000-4000-8000-000000000003",
    saveManifest: async () => ({}),
    readManifest: async () => ({}),
    acceptDelivery: async (input) => { received = input; return receipt; },
  });
  assertEquals(response.status, 200);
  assertEquals(received, { dealId, actorId: "73000000-0000-4000-8000-000000000003" });
  assertEquals((await response.json()).result, receipt);
});

Deno.test("buyer asset receipt failures return a generic blocked response", async () => {
  const response = await handleW3MAssetManifestRequest(request({
    mode: "accept_delivery", deal_id: dealId,
  }), {
    authenticate: async () => "73000000-0000-4000-8000-000000000003",
    saveManifest: async () => ({}),
    readManifest: async () => ({}),
    acceptDelivery: async () => { throw new Error("private database details"); },
  });
  assertEquals(response.status, 409);
  assertEquals(await response.json(), { ok: false, error: "W3M_BUYER_DELIVERY_ACCEPTANCE_BLOCKED" });
});

Deno.test("manifest read failures do not expose private database details", async () => {
  const response = await handleW3MAssetManifestRequest(request({
    mode: "read", deal_id: dealId,
  }), {
    authenticate: async () => sellerId,
    saveManifest: async () => ({}),
    readManifest: async () => { throw new Error("private participant lookup detail"); },
    acceptDelivery: async () => ({ accepted: true }),
  });
  assertEquals(response.status, 404);
  assertEquals(await response.json(), { ok: false, error: "W3M_ASSET_MANIFEST_READ_BLOCKED" });
});
