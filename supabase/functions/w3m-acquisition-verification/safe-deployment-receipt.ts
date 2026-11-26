// Fail-closed Safe deployment receipt resolver for the payment monitor.
// Never guess a historical scan start when the canonical deployment block is unknown.
export interface SafeDeploymentReceiptRpc {
  request<T>(method: string, params?: unknown[]): Promise<T>;
}

type RpcObject = Record<string, unknown>;
const HASH = /^0x[0-9a-f]{64}$/i;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i;

function object(value: unknown): value is RpcObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function readCanonicalSafeDeploymentBlock(
  rpc: SafeDeploymentReceiptRpc,
  deploymentTransactionHash: string,
  latestBlock: number,
): Promise<number> {
  if (!HASH.test(deploymentTransactionHash) ||
      !Number.isSafeInteger(latestBlock) || latestBlock < 0) {
    throw new Error("SAFE_DEPLOYMENT_REFERENCE_INVALID");
  }

  const receipt = await rpc.request<unknown>(
    "eth_getTransactionReceipt",
    [deploymentTransactionHash],
  );
  if (!object(receipt) ||
      typeof receipt.transactionHash !== "string" ||
      receipt.transactionHash.toLowerCase() !== deploymentTransactionHash.toLowerCase() ||
      receipt.status !== "0x1" ||
      typeof receipt.blockHash !== "string" || !HASH.test(receipt.blockHash) ||
      typeof receipt.blockNumber !== "string" || !QUANTITY.test(receipt.blockNumber)) {
    throw new Error("SAFE_DEPLOYMENT_RECEIPT_MISSING_OR_INVALID");
  }

  const deploymentBlock = BigInt(receipt.blockNumber);
  if (deploymentBlock > BigInt(latestBlock) || deploymentBlock > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("SAFE_DEPLOYMENT_BLOCK_OUT_OF_RANGE");
  }

  const canonicalBlock = await rpc.request<unknown>(
    "eth_getBlockByNumber",
    [receipt.blockNumber, false],
  );
  if (!object(canonicalBlock) ||
      typeof canonicalBlock.hash !== "string" ||
      canonicalBlock.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) {
    throw new Error("SAFE_DEPLOYMENT_RECEIPT_NOT_CANONICAL");
  }

  return Number(deploymentBlock);
}
