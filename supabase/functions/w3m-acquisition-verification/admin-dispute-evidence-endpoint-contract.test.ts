import { assertEquals } from "jsr:@std/assert@1.0.14";

const endpointUrl = new URL("../w3m-protocol-v1-admin-dispute-evidence/index.ts", import.meta.url);
const endpoint = await Deno.readTextFile(endpointUrl);
Deno.test("admin dispute evidence endpoint is AAL2-gated and independently checks admin role", () => {
  if (!endpoint.includes("authenticateVerifiedAdminAal2(supabase, match[1])")) throw new Error("Server-side AAL2 verification is required.");
  if (!endpoint.includes('.from("profiles").select("id, role")')) throw new Error("Admin role must be independently verified.");
  if (!endpoint.includes('String(profile?.role ?? "").toLowerCase() !== "admin"')) throw new Error("Non-admin profiles must be rejected.");
  if (!endpoint.includes('new Set(["https://web3market.xyz", "https://www.web3market.xyz"])')) throw new Error("CORS must be restricted to official origins.");
});
Deno.test("admin dispute evidence endpoint performs bounded read-only evidence queries", () => {
  for (const table of ["deal_disputes", "deals", "projects", "deal_messages", "deal_assets", "deal_audit_logs", "deal_events"]) {
    if (!endpoint.includes('.from("' + table + '")')) throw new Error("Missing evidence source: " + table);
  }
  for (const method of [".insert(", ".update(", ".upsert(", ".delete(", ".rpc("]) {
    if (endpoint.includes(method)) throw new Error("Evidence endpoint must remain read-only: " + method);
  }
  for (const limit of [".limit(100)", ".limit(200)"]) {
    if (!endpoint.includes(limit)) throw new Error("Evidence queries must be bounded: " + limit);
  }
  if (!endpoint.includes("REQUEST_TOO_LARGE") || !endpoint.includes("request.body?.getReader()") || !endpoint.includes("totalBytes > 16_384")) throw new Error("Request stream must be stopped once its UTF-8 byte limit is exceeded.");
  if (!endpoint.includes("INVALID_REQUEST_BODY")) throw new Error("Non-object JSON bodies must be rejected safely.");
});

Deno.test("admin dispute evidence endpoint parses bearer tokens without excluding valid token characters", () => {
  const matcherLine = endpoint.split("\n").find((line) => line.includes("const match ="));
  const slashS = String.fromCharCode(92) + "s";
  if (!matcherLine || !matcherLine.includes(slashS) || matcherLine.includes(slashS + slashS)) {
    throw new Error("Bearer parser must reject whitespace without excluding ordinary token characters.");
  }
  const bearerPattern = /^Bearer ([^\s]+)$/;
  assertEquals(bearerPattern.test("Bearer abcdef123456"), true);
  assertEquals(bearerPattern.test("Bearer token-with-s"), true);
  assertEquals(bearerPattern.test("Bearer token with spaces"), false);
  assertEquals(bearerPattern.test("Basic abcdef123456"), false);
});
