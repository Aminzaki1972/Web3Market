import { assertEquals } from "jsr:@std/assert@1";
import { accumulateAiEvidence, hasAiEvidence, synthesizeChunkSummaries } from "./audit-summary.ts";

Deno.test("chunk summaries remove repeated sentences but preserve distinct evidence", () => {
  const summary = synthesizeChunkSummaries([
    { summary: "No AI components are present in the source. AMM storage uses guarded upgradeable contracts." },
    { summary: "AI fit is rated 0 due to the absence of AI components. Swap closing validates balances and PnL." },
    { summary: "AI Fit is set to 0 because there is no evidence of AI integration. The AMM storage uses guarded upgradeable contracts." },
  ], 3);

  assertEquals(summary.includes("No AI components are present in the source."), true);
  assertEquals(summary.split("No AI components are present in the source.").length - 1, 1);
  assertEquals(summary.includes("AI fit is rated 0 due to the absence of AI components."), false);
  assertEquals(summary.includes("AI Fit is set to 0 because there is no evidence of AI integration."), false);
  assertEquals(summary.includes("Swap closing validates balances and PnL."), true);
  assertEquals(summary.includes("Multi-pass analysis across 3 evidence chunks."), true);
});

Deno.test("empty chunk summaries still return an explicit synthesis header", () => {
  assertEquals(
    synthesizeChunkSummaries([], 0),
    "Multi-pass analysis across 0 evidence chunks.",
  );
});

Deno.test("AI Fit is not applicable without explicit AI evidence", () => {
  assertEquals(hasAiEvidence([{ path: "contracts/Pool.sol", content: "contract Pool {}" }]), false);
});

Deno.test("AI Fit applies when repository code explicitly integrates an AI provider", () => {
  assertEquals(hasAiEvidence([
    { path: "src/assistant.ts", content: 'import OpenAI from "openai";' },
  ]), true);
});

Deno.test("AI Fit applies when repository description explicitly identifies an AI product", () => {
  assertEquals(hasAiEvidence([], "AI-powered portfolio assistant"), true);
});

Deno.test("AI evidence discovered in an earlier file batch remains applicable", () => {
  const firstBatch = accumulateAiEvidence(false, [
    { path: "src/assistant.ts", content: 'import OpenAI from "openai";' },
  ]);
  const finalBatch = accumulateAiEvidence(firstBatch, [
    { path: "contracts/Pool.sol", content: "contract Pool {}" },
  ]);
  assertEquals(firstBatch, true);
  assertEquals(finalBatch, true);
});

Deno.test("AI evidence remains not applicable across batches with no evidence", () => {
  const firstBatch = accumulateAiEvidence(false, [
    { path: "contracts/Pool.sol", content: "contract Pool {}" },
  ]);
  const finalBatch = accumulateAiEvidence(firstBatch, [
    { path: "src/index.ts", content: "export const ready = true;" },
  ]);
  assertEquals(finalBatch, false);
});
