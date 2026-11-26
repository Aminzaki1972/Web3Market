import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { readCanonicalSafeDeploymentBlock } from "./safe-deployment-receipt.ts";

const TX = "0x" + "1".repeat(64);
const BLOCK_HASH = "0x" + "2".repeat(64);

function rpc(receipt: unknown, block: unknown) {
  const calls: Array<{ method: string; params: unknown[] }> = [];
  return {
    calls,
    client: {
      async request<T>(method: string, params: unknown[] = []): Promise<T> {
        calls.push({ method, params });
        return (method === "eth_getTransactionReceipt" ? receipt : block) as T;
      },
    },
  };
}

Deno.test("uses the exact successful deployment receipt block after canonical hash check", async () => {
  const fake = rpc({
    transactionHash: TX,
    status: "0x1",
    blockNumber: "0x64",
    blockHash: BLOCK_HASH,
  }, { hash: BLOCK_HASH });
  const result = await readCanonicalSafeDeploymentBlock(fake.client, TX, 200);
  assertEquals(result, 100);
  assertEquals(fake.calls, [
    { method: "eth_getTransactionReceipt", params: [TX] },
    { method: "eth_getBlockByNumber", params: ["0x64", false] },
  ]);
});

Deno.test("fails closed when the Safe deployment receipt is unavailable", async () => {
  const fake = rpc(null, null);
  await assertRejects(
    () => readCanonicalSafeDeploymentBlock(fake.client, TX, 200),
    Error,
    "SAFE_DEPLOYMENT_RECEIPT_MISSING_OR_INVALID",
  );
});

Deno.test("rejects unsuccessful or mismatched deployment receipts", async () => {
  const failed = rpc({
    transactionHash: TX, status: "0x0", blockNumber: "0x64", blockHash: BLOCK_HASH,
  }, { hash: BLOCK_HASH });
  await assertRejects(
    () => readCanonicalSafeDeploymentBlock(failed.client, TX, 200),
    Error,
    "SAFE_DEPLOYMENT_RECEIPT_MISSING_OR_INVALID",
  );

  const mismatched = rpc({
    transactionHash: "0x" + "3".repeat(64), status: "0x1",
    blockNumber: "0x64", blockHash: BLOCK_HASH,
  }, { hash: BLOCK_HASH });
  await assertRejects(
    () => readCanonicalSafeDeploymentBlock(mismatched.client, TX, 200),
    Error,
    "SAFE_DEPLOYMENT_RECEIPT_MISSING_OR_INVALID",
  );
});

Deno.test("rejects a deployment receipt whose block hash is no longer canonical", async () => {
  const fake = rpc({
    transactionHash: TX, status: "0x1", blockNumber: "0x64", blockHash: BLOCK_HASH,
  }, { hash: "0x" + "4".repeat(64) });
  await assertRejects(
    () => readCanonicalSafeDeploymentBlock(fake.client, TX, 200),
    Error,
    "SAFE_DEPLOYMENT_RECEIPT_NOT_CANONICAL",
  );
});

Deno.test("rejects missing deployment hashes and impossible block heights", async () => {
  const fake = rpc({
    transactionHash: TX, status: "0x1", blockNumber: "0x64", blockHash: BLOCK_HASH,
  }, { hash: BLOCK_HASH });
  await assertRejects(
    () => readCanonicalSafeDeploymentBlock(fake.client, "missing", 200),
    Error,
    "SAFE_DEPLOYMENT_REFERENCE_INVALID",
  );
  await assertRejects(
    () => readCanonicalSafeDeploymentBlock(fake.client, TX, 99),
    Error,
    "SAFE_DEPLOYMENT_BLOCK_OUT_OF_RANGE",
  );
});
