import { assertEquals } from "jsr:@std/assert@1";
import { hasSolidityFiles } from "./audit-analysis-policy.ts";

Deno.test("generic code audit repositories with Solidity files qualify for static analysis", () => {
  assertEquals(hasSolidityFiles([
    { type: "blob", path: "README.md" },
    { type: "blob", path: "contracts/Pool.sol" },
  ]), true);
});

Deno.test("repositories without Solidity do not dispatch the Solidity scanner", () => {
  assertEquals(hasSolidityFiles([
    { type: "blob", path: "src/index.ts" },
    { type: "tree", path: "contracts/NotAFile.sol" },
  ]), false);
});

Deno.test("Solidity extension matching is case-insensitive", () => {
  assertEquals(hasSolidityFiles([{ type: "blob", path: "Contracts/Vault.SOL" }]), true);
});
