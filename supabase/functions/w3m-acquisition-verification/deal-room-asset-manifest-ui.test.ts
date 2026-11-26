import { assert, assertStringIncludes } from "jsr:@std/assert@1.0.14";

Deno.test("Deal Room loads the server-held signed asset manifest panel", async () => {
  const ui = await Deno.readTextFile("js/w3m-deal-asset-manifest-ui.js");
  const html = await Deno.readTextFile("deal-room.html");
  const issuer = await Deno.readTextFile("supabase/functions/w3m-acquisition-verification/verified-report-issuance.ts");
  assertStringIncludes(html, "js/w3m-deal-asset-manifest-ui.js");
  assertStringIncludes(ui, 'mode: "read"');
  assertStringIncludes(ui, 'mode: "save"');
  assertStringIncludes(ui, 'w3m-protocol-v1-asset-manifest');
  assertStringIncludes(ui, "W3M Asset Manifest");
  assertStringIncludes(ui, "sellerIdentity: deal.seller_id");
  assertStringIncludes(ui, "readResult.actorRole");
  assert(!ui.includes('.from("deals")'));
  assert(!ui.includes('.from("profiles")'));
  assertStringIncludes(ui, "buyerIdentity: deal.buyer_id");
  assertStringIncludes(ui, "asset.mandatory");
  assertStringIncludes(ui, "OWNERSHIP_CONTROL");
  assertStringIncludes(ui, "ASSET_TRANSFER");
  assertStringIncludes(ui, "evidenceHash");
  assertStringIncludes(issuer, "sellerIdentity: state.definition.sellerIdentity");
  assertStringIncludes(issuer, "buyerIdentity: state.definition.buyerIdentity");
  assertStringIncludes(issuer, "transferSequenceHash: sequenceHash");
  assertStringIncludes(ui, "The settlement gate rechecks report freshness");
  assert(!ui.includes(".from('w3m_acquisition_evidence').insert"));
  assert(!ui.includes(".from('w3m_deal_asset_manifest_drafts').upsert"));
  assert(!ui.includes(".from('projects').update"));
});

Deno.test("Deal Room never labels an asset verified from a browser-supplied flag", async () => {
  const ui = await Deno.readTextFile("js/w3m-deal-asset-manifest-ui.js");
  const start = ui.indexOf("function assetVerification(asset)");
  const end = ui.indexOf("function evidenceLine", start);
  assert(start >= 0 && end > start);
  const verification = ui.slice(start, end);
  assertStringIncludes(verification, "evidenceFor(asset.assetId, \"OWNERSHIP_CONTROL\")");
  assertStringIncludes(verification, "evidenceFor(asset.assetId, \"ASSET_TRANSFER\")");
  assertStringIncludes(verification, "ownership?.result === \"PASS\"");
  assertStringIncludes(verification, "transfer?.result === \"PASS\"");
  assertStringIncludes(verification, "sellerControlVerified === true");
  assertStringIncludes(verification, "buyerControlVerified === true");
  assertStringIncludes(verification, "evidenceCurrent(ownership)");
  assertStringIncludes(verification, "evidenceCurrent(transfer)");
  assertStringIncludes(verification, "ownership.provider === asset.provider");
  assertStringIncludes(verification, "ownership.sellerIdentity === asset.sellerIdentity");
  assertStringIncludes(verification, "transfer.buyerIdentity === asset.buyerIdentity");
  assertStringIncludes(verification, "transfer.transferSequenceHash === transfer.evidenceHash");
  assertStringIncludes(verification, "isLatestUnexpiredPassReport()");
});
