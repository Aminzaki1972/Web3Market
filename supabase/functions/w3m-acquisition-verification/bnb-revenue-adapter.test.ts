import { BnbRevenueAdapterError, toAcquisitionRevenueEvidence, verifyErc20Revenue, type JsonRpcClient } from "./bnb-revenue-adapter.ts";

const token = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";
const tx = "0x" + "a".repeat(64);
const blockHash = "0x" + "b".repeat(64);
const topic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const indexed = "0x" + recipient.slice(2).padStart(64, "0");
const log = {
  address: token,
  topics: [topic, "0x" + "3".repeat(64), indexed],
  data: "0x" + BigInt(2500000).toString(16).padStart(64, "0"),
  blockNumber: "0x64",
  blockHash,
  transactionHash: tx,
  logIndex: "0x0",
  removed: false,
};
const config = {
  expectedChainId: 56 as const,
  tokenAddress: token,
  revenueRecipients: [recipient],
  fromBlock: 100,
  toBlock: 110,
  minConfirmations: 5,
  maxBlockSpan: 100,
  declaredRevenueRaw: "2500000",
};

function mock(options: { head?: string; chain?: string; logs?: unknown[]; canonicalHash?: string; receiptStatus?: string } = {}): JsonRpcClient {
  return {
    async request<T>(method: string, params: unknown[]): Promise<T> {
      let value: unknown;
      if (method === "eth_chainId") value = options.chain ?? "0x38";
      else if (method === "eth_blockNumber") value = options.head ?? "0x70";
      else if (method === "eth_getLogs") value = options.logs ?? [log];
      else if (method === "eth_getTransactionReceipt") value = {
        transactionHash: tx, blockHash, blockNumber: "0x64", status: options.receiptStatus ?? "0x1",
      };
      else if (method === "eth_getBlockByNumber") value = { hash: options.canonicalHash ?? blockHash };
      else throw new Error("Unexpected RPC method");
      return value as T;
    },
  };
}

Deno.test("confirmed BNB token receipts match declared raw revenue", async () => {
  const result = await verifyErc20Revenue(mock(), config, "2026-11-05T20:00:00.000Z");
  if (result.status !== "PASS" || result.actualRevenueRaw !== "2500000" || result.receiptCount !== 1) {
    throw new Error("Expected exact confirmed revenue.");
  }
});

Deno.test("wrong chain is rejected", async () => {
  let rejected = false;
  try { await verifyErc20Revenue(mock({ chain: "0x61" }), config); }
  catch (error) { rejected = error instanceof BnbRevenueAdapterError; }
  if (!rejected) throw new Error("Wrong chain must be rejected.");
});

Deno.test("declared revenue mismatch blocks evidence", async () => {
  const result = await verifyErc20Revenue(mock(), { ...config, declaredRevenueRaw: "2500001" });
  if (result.status !== "BLOCKED") throw new Error("Revenue mismatch must block.");
});

Deno.test("unconfirmed receipt remains incomplete", async () => {
  const result = await verifyErc20Revenue(mock({ head: "0x65" }), { ...config, toBlock: 100 });
  if (result.status !== "INCOMPLETE" || result.pendingConfirmationCount !== 1) {
    throw new Error("Pending confirmations must remain incomplete.");
  }
});

Deno.test("canonical block mismatch blocks reorged evidence", async () => {
  const result = await verifyErc20Revenue(mock({ canonicalHash: "0x" + "c".repeat(64) }), config);
  if (result.status !== "BLOCKED" || !result.reasonCodes.includes("BLOCK_HASH_MISMATCH_REORG")) {
    throw new Error("Reorged evidence must be blocked.");
  }
});

Deno.test("failed receipt blocks evidence", async () => {
  const result = await verifyErc20Revenue(mock({ receiptStatus: "0x0" }), config);
  if (result.status !== "BLOCKED") throw new Error("Failed transaction must block.");
});

Deno.test("duplicate logs are counted once", async () => {
  const result = await verifyErc20Revenue(mock({ logs: [log, log] }), config);
  if (result.receiptCount !== 1 || result.actualRevenueRaw !== "2500000") {
    throw new Error("Duplicate logs must not double count.");
  }
});


Deno.test("excluded sender is not counted as project revenue", async () => {
  const result = await verifyErc20Revenue(
    mock(),
    { ...config, excludedSenders: ["0x3333333333333333333333333333333333333333"], declaredRevenueRaw: "0" },
  );
  if (result.status !== "PASS" || result.receiptCount !== 0 || result.actualRevenueRaw !== "0") {
    throw new Error("Excluded internal sender must not be counted.");
  }
});

Deno.test("removed logs block revenue evidence", async () => {
  const result = await verifyErc20Revenue(mock({ logs: [{ ...log, removed: true }] }), {
    ...config,
    declaredRevenueRaw: "0",
  });
  if (result.status !== "BLOCKED" || !result.reasonCodes.includes("REMOVED_LOG_REQUIRES_REVIEW")) {
    throw new Error("Removed logs must block evidence.");
  }
});

Deno.test("oversized block ranges are rejected", async () => {
  let rejected = false;
  try {
    await verifyErc20Revenue(mock(), { ...config, toBlock: 20000, maxBlockSpan: 20000 });
  } catch (error) {
    rejected = error instanceof BnbRevenueAdapterError;
  }
  if (!rejected) throw new Error("Oversized scans must be rejected.");
});

Deno.test("malformed transfer logs are rejected", async () => {
  let rejected = false;
  try {
    await verifyErc20Revenue(mock({ logs: [{ ...log, topics: [] }] }), config);
  } catch (error) {
    rejected = error instanceof BnbRevenueAdapterError;
  }
  if (!rejected) throw new Error("Malformed logs must be rejected.");
});


Deno.test("maps verified BNB receipts into deal-bound conditional W3M evidence", async () => {
  const decision = await verifyErc20Revenue(mock(), config, "2026-11-05T20:00:00.000Z");
  const evidence = toAcquisitionRevenueEvidence({
    evidenceId: "revenue-evidence-1",
    dealId: "deal-1",
    projectId: "project-1",
    mandatory: true,
    scopeConfirmed: true,
    decision,
  });
  if (evidence.type !== "REVENUE_VERIFICATION" || evidence.result !== "PASS" ||
      evidence.contentHash !== decision.proofHash ||
      evidence.metadata?.revenueScopeConfirmed !== true) {
    throw new Error("Revenue verifier result was not mapped into W3M evidence correctly.");
  }
});

Deno.test("revenue evidence cannot claim a client-unconfirmed scope", async () => {
  const decision = await verifyErc20Revenue(mock(), config, "2026-11-05T20:00:00.000Z");
  const evidence = toAcquisitionRevenueEvidence({
    evidenceId: "revenue-evidence-2",
    dealId: "deal-1",
    projectId: "project-1",
    mandatory: true,
    scopeConfirmed: false,
    decision,
  });
  if (evidence.metadata?.revenueScopeConfirmed !== false) {
    throw new Error("Revenue scope acceptance must be explicit and supplied by a trusted agreement adapter.");
  }
});


Deno.test("allowlisted BNB RPC client disables redirects to prevent hostname allowlist bypass", async () => {
  let redirectMode: RequestRedirect | undefined;
  const rpc = (await import("./bnb-revenue-adapter.ts")).createAllowlistedBnbRpcClient({
    rpcUrl: "https://bsc-rpc.publicnode.com",
    allowedHosts: ["bsc-rpc.publicnode.com"],
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      redirectMode = init?.redirect;
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x38" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch,
  });
  const result = await rpc.request<string>("eth_chainId", []);
  if (result !== "0x38" || redirectMode !== "error") {
    throw new Error("Allowlisted RPC requests must reject HTTP redirects.");
  }
});

Deno.test("allowlisted BNB RPC client rejects non-HTTPS and non-allowlisted hosts", async () => {
  const { createAllowlistedBnbRpcClient } = await import("./bnb-revenue-adapter.ts");
  for (const rpcUrl of ["http://bsc-rpc.publicnode.com", "https://evil.example"]) {
    let rejected = false;
    try {
      createAllowlistedBnbRpcClient({
        rpcUrl,
        allowedHosts: ["bsc-rpc.publicnode.com"],
      });
    } catch (error) {
      rejected = error instanceof BnbRevenueAdapterError;
    }
    if (!rejected) throw new Error("Untrusted RPC endpoint must be rejected.");
  }
});


Deno.test("allowlisted BNB RPC client aborts requests that exceed the configured timeout", async () => {
  const { createAllowlistedBnbRpcClient } = await import("./bnb-revenue-adapter.ts");
  const rpc = createAllowlistedBnbRpcClient({
    rpcUrl: "https://bsc-rpc.publicnode.com",
    allowedHosts: ["bsc-rpc.publicnode.com"],
    timeoutMs: 5,
    fetchImpl: ((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) {
        reject(new Error("Expected an abort signal."));
        return;
      }
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    })) as typeof fetch,
  });
  let timedOut = false;
  try {
    await rpc.request("eth_chainId", []);
  } catch (error) {
    timedOut = error instanceof BnbRevenueAdapterError && error.message === "RPC request timed out.";
  }
  if (!timedOut) throw new Error("A stalled RPC request must fail with a bounded timeout.");
});

Deno.test("allowlisted BNB RPC client rejects unsafe timeout configuration", async () => {
  const { createAllowlistedBnbRpcClient } = await import("./bnb-revenue-adapter.ts");
  for (const timeoutMs of [0, -1, 60001, 1.5, Number.NaN]) {
    let rejected = false;
    try {
      createAllowlistedBnbRpcClient({
        rpcUrl: "https://bsc-rpc.publicnode.com",
        allowedHosts: ["bsc-rpc.publicnode.com"],
        timeoutMs,
      });
    } catch (error) {
      rejected = error instanceof BnbRevenueAdapterError;
    }
    if (!rejected) throw new Error("Invalid RPC timeout must be rejected.");
  }
});

Deno.test("allowlisted BNB RPC client converts transport failures into fail-closed errors", async () => {
  const { createAllowlistedBnbRpcClient } = await import("./bnb-revenue-adapter.ts");
  const rpc = createAllowlistedBnbRpcClient({
    rpcUrl: "https://bsc-rpc.publicnode.com",
    allowedHosts: ["bsc-rpc.publicnode.com"],
    fetchImpl: (async () => { throw new Error("private transport detail"); }) as typeof fetch,
  });
  let safelyFailed = false;
  try {
    await rpc.request("eth_chainId", []);
  } catch (error) {
    safelyFailed = error instanceof BnbRevenueAdapterError &&
      error.message === "RPC network request failed." &&
      !error.message.includes("private transport detail");
  }
  if (!safelyFailed) throw new Error("Transport failure must fail closed without leaking internal details.");
});


Deno.test("allowlisted BNB RPC client reports timeout while reading a stalled response body", async () => {
  const { createAllowlistedBnbRpcClient } = await import("./bnb-revenue-adapter.ts");
  const rpc = createAllowlistedBnbRpcClient({
    rpcUrl: "https://bsc-rpc.publicnode.com",
    allowedHosts: ["bsc-rpc.publicnode.com"],
    timeoutMs: 5,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: () => new Promise<unknown>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(new Error("Expected an abort signal."));
          return;
        }
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }),
    } as Response)) as typeof fetch,
  });
  let timedOut = false;
  try {
    await rpc.request("eth_chainId", []);
  } catch (error) {
    timedOut = error instanceof BnbRevenueAdapterError && error.message === "RPC request timed out.";
  }
  if (!timedOut) throw new Error("A stalled response body must retain the bounded timeout error.");
});
