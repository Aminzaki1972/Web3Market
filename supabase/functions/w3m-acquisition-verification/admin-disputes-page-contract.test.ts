const pageUrl = new URL("../../../admin-disputes.html", import.meta.url);
const page = await Deno.readTextFile(pageUrl);
Deno.test("admin dispute review page is AAL2-gated and read-only until secure endpoint deployment", () => {
  for (const marker of ["getAuthenticatorAssuranceLevel", "auth.mfa.challenge", "auth.mfa.verify", "profiles"]) {
    if (!page.includes(marker)) throw new Error("Admin dispute page missing security marker: " + marker);
  }
  if (!page.includes("Decision submission is deliberately disabled in this preview")) throw new Error("Admin dispute page must clearly identify its read-only preview state.");
  if (!page.includes("disabled>Submit decision")) throw new Error("Decision submission must remain disabled in preview.");
  if (!page.includes('functions.invoke("w3m-protocol-v1-admin-dispute-evidence"')) throw new Error("Admin evidence must load through the protected server endpoint.");
  if (!page.includes("function showCaseError(error)")) throw new Error("Evidence loading failures must be rendered in the admin case panel.");
  if (!page.includes('openCase(b.getAttribute("data-case")).catch(showCaseError)')) throw new Error("Selecting a dispute must handle evidence endpoint failures.");
  if (page.includes('.from("deal_events").select(') || page.includes('.from("deal_messages").select(') || page.includes('.from("deal_assets").select(') || page.includes('.from("deal_audit_logs").select(')) throw new Error("Admin evidence must not bypass the server endpoint with browser-side table reads.");
  if (page.includes('functions.invoke("w3m-protocol-v1-dispute-decision"') || page.includes('functions.invoke("w3m-protocol-v1-buyer-refund-request"') || page.includes('functions.invoke("w3m-protocol-v1-buyer-refund-finalize"')) throw new Error("Read-only preview must not call production dispute decision or refund endpoints.");
  for (const table of ["deal_disputes", "deals", "projects", "deal_messages", "deal_assets", "deal_audit_logs"]) {
    for (const operation of ["insert", "update", "upsert", "delete"]) {
      if (page.includes('.from("' + table + '").' + operation + "(")) throw new Error("Admin dispute page must not mutate " + table + ".");
    }
  }
  const scriptStart = page.indexOf("<script>");
  const scriptEnd = page.indexOf("</script>", scriptStart);
  if (scriptStart < 0 || scriptEnd <= scriptStart) throw new Error("Admin dispute page inline script is missing.");
  new Function(page.slice(scriptStart + "<script>".length, scriptEnd));
});
