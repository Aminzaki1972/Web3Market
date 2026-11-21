import { assertEquals } from "jsr:@std/assert@1.0.14";
import { createW3MAdminDisputeEvidenceHandler } from "../w3m-protocol-v1-admin-dispute-evidence/index.ts";

const ADMIN = "10000000-0000-4000-8000-000000000001";
const DISPUTE = "50000000-0000-4000-8000-000000000005";
const DEAL = "40000000-0000-4000-8000-000000000004";
const PROJECT = "a0000000-0000-4000-8000-000000000001";
const ORIGIN = "https://web3market.xyz";

type MockOptions = {
  aal?: string | null;
  role?: string;
  userId?: string | null;
  rows?: Record<string, Record<string, unknown>[]>;
  errors?: Record<string, unknown>;
};

function makeHandler(options: MockOptions = {}) {
  const traces: Array<{ table: string; filters: Array<[string, unknown]>; inFilters: Array<[string, unknown[]]>; limit?: number }> = [];
  let clientCreated = false;
  const rows = options.rows ?? {};
  const errors = options.errors ?? {};

  const client = {
    auth: {
      async getUser(_token: string) {
        return { data: { user: options.userId === null ? null : { id: options.userId ?? ADMIN } }, error: null };
      },
      mfa: {
        async getAuthenticatorAssuranceLevel(_token: string) {
          return { data: { currentLevel: options.aal ?? "aal2" }, error: null };
        },
      },
    },
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const inFilters: Array<[string, unknown[]]> = [];
      const trace: { table: string; filters: Array<[string, unknown]>; inFilters: Array<[string, unknown[]]>; limit?: number } = {
        table, filters, inFilters,
      };
      traces.push(trace);
      const matchingRows = () => (rows[table] ?? []).filter((row) =>
        filters.every(([key, value]) => row[key] === value) &&
        inFilters.every(([key, values]) => values.includes(row[key]))
      );
      const result = () => errors[table]
        ? { data: null, error: errors[table] }
        : { data: matchingRows().slice(0, trace.limit), error: null };
      const query: any = {
        select(_columns?: string) { return this; },
        eq(column: string, value: unknown) { filters.push([column, value]); return this; },
        in(column: string, values: unknown[]) { inFilters.push([column, values]); return this; },
        order(_column: string, _options?: unknown) { return this; },
        limit(value: number) { trace.limit = value; return this; },
        async maybeSingle() {
          const resolved = result();
          return { data: resolved.data?.[0] ?? null, error: resolved.error };
        },
        then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
          return Promise.resolve(result()).then(resolve, reject);
        },
      };
      return query;
    },
  };

  const handler = createW3MAdminDisputeEvidenceHandler({
    getEnv(name: string) {
      return name === "SUPABASE_URL" ? "https://supabase.test"
        : name === "SUPABASE_SERVICE_ROLE_KEY" ? "test-only-service-key"
        : undefined;
    },
    createClient(_url: string, _key: string, _config: Record<string, unknown>) {
      clientCreated = true;
      return client;
    },
  });

  return { handler, traces, get clientCreated() { return clientCreated; } };
}

function post(body: string, token = "valid-token") {
  return new Request("https://edge.test/evidence", {
    method: "POST",
    headers: { origin: ORIGIN, authorization: "Bearer " + token, "content-type": "application/json" },
    body,
  });
}

Deno.test("admin dispute evidence HTTP handler enforces origin, method, and preflight", async () => {
  const { handler } = makeHandler();
  const preflight = await handler(new Request("https://edge.test/evidence", {
    method: "OPTIONS", headers: { origin: ORIGIN },
  }));
  assertEquals(preflight.status, 204);
  assertEquals(preflight.headers.get("access-control-allow-origin"), ORIGIN);

  const wrongOrigin = await handler(new Request("https://edge.test/evidence", {
    method: "POST", headers: { origin: "https://preview.web3market.pages.dev" }, body: "{}",
  }));
  assertEquals(wrongOrigin.status, 403);

  const wrongMethod = await handler(new Request("https://edge.test/evidence", {
    method: "GET", headers: { origin: ORIGIN },
  }));
  assertEquals(wrongMethod.status, 405);
});

Deno.test("admin dispute evidence HTTP handler requires a verified AAL2 admin before querying evidence", async () => {
  const noBearer = makeHandler();
  const missingToken = await noBearer.handler(new Request("https://edge.test/evidence", {
    method: "POST", headers: { origin: ORIGIN }, body: "{}",
  }));
  assertEquals(missingToken.status, 401);
  assertEquals(noBearer.clientCreated, false);

  const aal1 = makeHandler({ aal: "aal1" });
  const aalResponse = await aal1.handler(post("{}"));
  assertEquals(aalResponse.status, 401);
  assertEquals(aal1.traces.length, 0);

  const nonAdmin = makeHandler({ role: "user", rows: { profiles: [{ id: ADMIN, role: "user" }] } });
  const nonAdminResponse = await nonAdmin.handler(post("{}"));
  assertEquals(nonAdminResponse.status, 403);
  assertEquals(nonAdmin.traces.length, 1);
  assertEquals(nonAdmin.traces[0].table, "profiles");
});

Deno.test("admin dispute evidence HTTP handler returns a bounded open-dispute queue", async () => {
  const db = makeHandler({
    rows: {
      profiles: [{ id: ADMIN, role: "admin" }],
      deal_disputes: [
        { id: DISPUTE, deal_id: DEAL, status: "open", reason: "Delivery issue" },
      ],
    },
  });
  const response = await db.handler(post("{}"));
  const body = await response.json();
  assertEquals(response.status, 200);
  assertEquals(body.ok, true);
  assertEquals(body.disputes.length, 1);
  assertEquals(body.disputes[0].id, DISPUTE);
  const queue = db.traces.find((trace) => trace.table === "deal_disputes");
  assertEquals(queue?.limit, 100);
  assertEquals(queue?.inFilters, [["status", ["open", "under_review"]]]);
});

Deno.test("admin dispute evidence HTTP handler returns case evidence through bounded SELECT queries", async () => {
  const db = makeHandler({
    rows: {
      profiles: [{ id: ADMIN, role: "admin" }],
      deal_disputes: [{ id: DISPUTE, deal_id: DEAL, status: "under_review" }],
      deals: [{ id: DEAL, project_id: PROJECT, buyer_id: "buyer", seller_id: "seller" }],
      projects: [{ id: PROJECT, title: "Example project" }],
      deal_messages: [{ id: "message-1", deal_id: DEAL, message: "Evidence discussion" }],
      deal_assets: [{ id: "asset-1", deal_id: DEAL, asset_name: "Repository" }],
      deal_audit_logs: [{ id: "audit-1", deal_id: DEAL, action: "dispute_opened" }],
      deal_events: [{ id: "event-1", deal_id: DEAL, event_type: "delivery_submitted" }],
    },
  });
  const response = await db.handler(post(JSON.stringify({ disputeId: DISPUTE })));
  const body = await response.json();
  assertEquals(response.status, 200);
  assertEquals(body.ok, true);
  assertEquals(body.dispute.id, DISPUTE);
  assertEquals(body.deal.id, DEAL);
  assertEquals(body.project.title, "Example project");
  assertEquals(body.messages.length, 1);
  assertEquals(body.assets.length, 1);
  assertEquals(body.auditLogs.length, 1);
  assertEquals(body.events.length, 1);
  for (const trace of db.traces.filter((item) => item.table !== "profiles")) {
    if (trace.table === "deal_disputes" || trace.table === "deals" || trace.table === "projects") continue;
    assertEquals(trace.limit, trace.table === "deal_assets" ? 100 : 200);
  }
});

Deno.test("admin dispute evidence HTTP handler rejects oversized evidence responses without truncation", async () => {
  const db = makeHandler({
    rows: {
      profiles: [{ id: ADMIN, role: "admin" }],
      deal_disputes: [{ id: DISPUTE, deal_id: DEAL, status: "under_review" }],
      deals: [{ id: DEAL, project_id: PROJECT }],
      projects: [{ id: PROJECT, title: "Example project" }],
      deal_messages: [{ id: "message-large", deal_id: DEAL, message: "x".repeat(512 * 1024) }],
    },
  });
  const response = await db.handler(post(JSON.stringify({ disputeId: DISPUTE })));
  const body = await response.json();
  assertEquals(response.status, 413);
  assertEquals(body, { ok: false, error: "EVIDENCE_RESPONSE_TOO_LARGE" });
  assertEquals(JSON.stringify(body).includes("message-large"), false);
});

Deno.test("admin dispute evidence HTTP handler rejects malformed bodies and dispute identifiers", async () => {
  const db = makeHandler({ rows: { profiles: [{ id: ADMIN, role: "admin" }] } });
  const nullBody = await db.handler(post("null"));
  assertEquals(nullBody.status, 400);
  assertEquals((await nullBody.json()).error, "INVALID_REQUEST_BODY");

  const invalidId = await db.handler(post(JSON.stringify({ disputeId: "not-a-uuid" })));
  assertEquals(invalidId.status, 400);
  assertEquals((await invalidId.json()).error, "INVALID_DISPUTE_ID");
});

Deno.test("admin dispute evidence HTTP handler reports partial evidence source failures without hiding available evidence", async () => {
  const db = makeHandler({
    rows: {
      profiles: [{ id: ADMIN, role: "admin" }],
      deal_disputes: [{ id: DISPUTE, deal_id: DEAL, status: "open" }],
      deals: [{ id: DEAL, project_id: PROJECT }],
      projects: [{ id: PROJECT, title: "Example project" }],
      deal_messages: [{ id: "message-1", deal_id: DEAL, message: "Still available" }],
      deal_assets: [],
      deal_audit_logs: [],
      deal_events: [],
    },
    errors: { deal_events: new Error("private database detail") },
  });
  const response = await db.handler(post(JSON.stringify({ disputeId: DISPUTE })));
  const body = await response.json();
  assertEquals(response.status, 200);
  assertEquals(body.messages.length, 1);
  assertEquals(body.events.length, 0);
  assertEquals(body.evidenceWarnings, ["EVIDENCE_SOURCE_UNAVAILABLE"]);
  assertEquals(JSON.stringify(body).includes("private database detail"), false);
});
