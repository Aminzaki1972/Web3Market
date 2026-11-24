import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPair, sign, verify } from "@stablelib/ed25519";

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
const keyPair = generateKeyPair();
const message = new TextEncoder().encode("Web3Market OKX SDK Ed25519 dependency smoke test");
const signature = sign(keyPair.secretKey, message);
assert.equal(verify(keyPair.publicKey, message, signature), true, "Patched Ed25519 must verify a valid signature");
const altered = new Uint8Array(message);
altered[0] ^= 1;
assert.equal(verify(keyPair.publicKey, altered, signature), false, "Patched Ed25519 must reject a modified message");
console.log("OKX adapter policy and patched Ed25519 smoke checks passed.");
