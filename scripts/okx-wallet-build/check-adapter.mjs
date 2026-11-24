import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./okx-connect-entry.js", import.meta.url), "utf8");
const match = source.match(/const ALLOWED_METHODS = new Set\(\[([\s\S]*?)\]\);/);
assert.ok(match, "OKX RPC allowlist must be declared");

const methods = [...match[1].matchAll(/"([^"]+)"/g)].map((item) => item[1]);
assert.deepEqual(methods, [
  "eth_requestAccounts",
  "eth_accounts",
  "eth_chainId",
  "wallet_switchEthereumChain",
  "wallet_addEthereumChain",
  "personal_sign"
], "Only approved wallet-verification RPC methods may be exposed");

assert.match(source, /dappMetaData:/, "Pinned SDK 1.9.1 requires dappMetaData");
assert.match(source, /eip155:56/, "SDK connection must be restricted to BNB Smart Chain");
assert.match(source, /Object\.freeze\(\{\s*request:/, "SDK must be wrapped in a frozen adapter");
assert.doesNotMatch(match[1], /eth_sendTransaction|eth_signTransaction|eth_signTypedData|wallet_watchAsset/);
console.log("OKX adapter policy checks passed.");
