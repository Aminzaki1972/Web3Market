import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { githubApiGet } from "./github-api.ts";
import { isTransientAuditError } from "./audit-selection.ts";

Deno.test("GitHub API 403 rate limit pauses as a resumable transient error", async () => {
  let calls = 0;
  const error = await assertRejects(
    () => githubApiGet("/repos/example/project", {
      fetcher: async () => {
        calls++;
        return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
          status: 403,
          headers: { "X-RateLimit-Remaining": "0", "Retry-After": "120" },
        });
      },
    }),
    Error,
    "GitHub API rate limit exceeded (403).",
  );
  assertEquals(calls, 1);
  assertEquals(isTransientAuditError(error.message), true);
  assertEquals(error.message.includes("Retry in 120s"), true);
});

Deno.test("GitHub API 429 pauses as a resumable transient error", async () => {
  let calls = 0;
  const error = await assertRejects(
    () => githubApiGet("/repos/example/project", {
      fetcher: async () => {
        calls++;
        return new Response(JSON.stringify({ message: "secondary rate limit" }), {
          status: 429,
          headers: { "Retry-After": "90" },
        });
      },
    }),
    Error,
    "GitHub API rate limit exceeded (429).",
  );
  assertEquals(calls, 1);
  assertEquals(isTransientAuditError(error.message), true);
  assertEquals(error.message.includes("Retry in 90s"), true);
});

Deno.test("GitHub API retries a short rate-limit window and succeeds", async () => {
  let calls = 0;
  const delays: number[] = [];
  const result = await githubApiGet("/repos/example/project", {
    fetcher: async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify({ message: "secondary rate limit" }), {
          status: 429,
          headers: { "Retry-After": "2" },
        });
      }
      return new Response(JSON.stringify({ full_name: "example/project" }), { status: 200 });
    },
    sleep: async (milliseconds) => { delays.push(milliseconds); },
  });
  assertEquals(calls, 2);
  assertEquals(delays, [2000]);
  assertEquals(result.full_name, "example/project");
});

Deno.test("GitHub API 403 access denial remains permanent, not a rate limit", async () => {
  let calls = 0;
  const error = await assertRejects(
    () => githubApiGet("/repos/example/private", {
      fetcher: async () => {
        calls++;
        return new Response(JSON.stringify({ message: "Resource not accessible by integration" }), {
          status: 403,
          headers: { "X-RateLimit-Remaining": "42" },
        });
      },
    }),
    Error,
    "GitHub API access denied (403)",
  );
  assertEquals(calls, 1);
  assertEquals(isTransientAuditError(error.message), false);
});


Deno.test("GitHub API diagnostics report auth metadata without exposing the token", async () => {
  const token = "test-secret-value";
  let captured: Record<string, unknown> | null = null;
  let authorization = "";
  await githubApiGet("/repos/example/project", {
    token,
    fetcher: async (_input, init) => {
      authorization = new Headers(init?.headers).get("Authorization") || "";
      return new Response(JSON.stringify({ full_name: "example/project" }), {
        status: 200,
        headers: {
          "X-RateLimit-Remaining": "4999",
          "X-RateLimit-Limit": "5000",
          "X-GitHub-Request-Id": "TEST-REQUEST-ID",
        },
      });
    },
    onResponse: (details) => { captured = details; },
  });
  assertEquals(authorization, "Bearer " + token);
  assertEquals(captured, {
    host: "api.github.com",
    status: 200,
    authHeaderSent: true,
    rateLimitRemaining: "4999",
    rateLimitLimit: "5000",
    requestId: "TEST-REQUEST-ID",
  });
  assertEquals(JSON.stringify(captured).includes(token), false);
});
