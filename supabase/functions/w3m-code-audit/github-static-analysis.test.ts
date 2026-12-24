import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { matchStaticAnalysisRun, validateStaticAnalysisReport, validateStaticAnalysisTarget } from "./github-static-analysis.ts";

Deno.test("accepts a valid immutable target and normalizes repository suffix", () => {
  const target = validateStaticAnalysisTarget({
    owner: "Aminzaki1972",
    repo: "Web3Market.git",
    commitSha: "A".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  });
  assertEquals(target.repo, "Web3Market");
  assertEquals(target.commitSha, "a".repeat(40));
});

Deno.test("rejects branch names and abbreviated commit hashes", () => {
  assertThrows(() => validateStaticAnalysisTarget({
    owner: "owner", repo: "repo", commitSha: "main",
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

Deno.test("rejects invalid audit identifiers", () => {
  assertThrows(() => validateStaticAnalysisTarget({
    owner: "owner", repo: "repo", commitSha: "a".repeat(40), auditId: "not-a-uuid",
  }));
});

Deno.test("rejects unsafe owner and repository strings", () => {
  assertThrows(() => validateStaticAnalysisTarget({
    owner: "owner/name", repo: "repo", commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

const validReport = () => ({
  schema_version: "w3m.static-analysis.v1",
  repository: "owner/repo",
  commit_sha: "a".repeat(40),
  audit_id: "123e4567-e89b-42d3-a456-426614174000",
  analysis_scope: "solidity_static_analysis",
  engines: {
    slither: { version: "0.11.6", status: "completed", process_exit_code: 255 },
    aderyn: { version: "retired", status: "retired", process_exit_code: -1 },
    wake: { version: "4.21.0", status: "completed", process_exit_code: 3 },
  },
  findings: [{
    fingerprint: "abc123",
    confirmed: false,
    triage_status: "needs_ai_triage",
  }],
});

Deno.test("accepts a report bound to the exact audit, repository, and commit", () => {
  const report = validateStaticAnalysisReport(validReport(), {
    repository: "owner/repo",
    commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  });
  assertEquals(report.findings.length, 1);
});

Deno.test("rejects a report from a different commit", () => {
  assertThrows(() => validateStaticAnalysisReport(validReport(), {
    repository: "owner/repo",
    commitSha: "b".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

Deno.test("rejects findings marked confirmed before AI triage", () => {
  const report: any = validReport();
  report.findings[0].confirmed = true;
  assertThrows(() => validateStaticAnalysisReport(report, {
    repository: "owner/repo",
    commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

Deno.test("rejects a report with a missing engine result", () => {
  const report: any = validReport();
  delete report.engines.aderyn;
  assertThrows(() => validateStaticAnalysisReport(report, {
    repository: "owner/repo",
    commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

Deno.test("rejects a report when Slither did not complete successfully", () => {
  const report: any = validReport();
  report.engines.slither.status = "failed";
  report.engines.slither.process_exit_code = 2;
  assertThrows(() => validateStaticAnalysisReport(report, {
    repository: "owner/repo",
    commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

Deno.test("rejects a report from an unexpected Slither version", () => {
  const report: any = validReport();
  report.engines.slither.version = "0.11.5";
  assertThrows(() => validateStaticAnalysisReport(report, {
    repository: "owner/repo",
    commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

Deno.test("rejects Aderyn metadata that claims it executed", () => {
  const report: any = validReport();
  report.engines.aderyn = {
    version: "0.6.8",
    status: "completed",
    process_exit_code: 0,
  };
  assertThrows(() => validateStaticAnalysisReport(report, {
    repository: "owner/repo",
    commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

Deno.test("rejects a report when Wake did not complete", () => {
  const report: any = validReport();
  report.engines.wake.status = "failed";
  report.engines.wake.process_exit_code = 1;
  assertThrows(() => validateStaticAnalysisReport(report, {
    repository: "owner/repo",
    commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

Deno.test("rejects a report with a missing Wake engine result", () => {
  const report: any = validReport();
  delete report.engines.wake;
  assertThrows(() => validateStaticAnalysisReport(report, {
    repository: "owner/repo",
    commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

Deno.test("accepts an explicitly retired Aderyn engine without claiming it ran", () => {
  const report: any = validReport();
  report.engines.aderyn = {
    version: "retired",
    status: "retired",
    process_exit_code: -1,
  };
  const result = validateStaticAnalysisReport(report, {
    repository: "owner/repo",
    commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  });
  assertEquals(result.engines.aderyn.status, "retired");
  assertEquals(result.engines.aderyn.process_exit_code, -1);
  assertEquals(result.engines.aderyn.version, "retired");
});

const dispatchAt = "2026-11-30T15:21:58.000Z";
const run = (id: number, createdAt: string, displayTitle = "W3M Slither Contract Analysis") => ({
  id,
  created_at: createdAt,
  display_title: displayTitle,
  event: "workflow_dispatch",
  head_branch: "main",
  path: ".github/workflows/w3m-contract-analysis.yml",
});

Deno.test("matches a workflow_dispatch run by its persisted dispatch timestamp", () => {
  const match = matchStaticAnalysisRun([
    run(292, "2026-11-30T15:22:01Z"),
    run(293, "2026-11-30T15:23:06Z"),
    run(294, "2026-11-30T15:36:06Z"),
  ], { auditId: "123e4567-e89b-42d3-a456-426614174000", dispatchedAt: dispatchAt });
  assertEquals(match?.id, 292);
});

Deno.test("prefers an explicit audit run name when present", () => {
  const auditId = "123e4567-e89b-42d3-a456-426614174000";
  const match = matchStaticAnalysisRun([
    run(292, "2026-11-30T15:22:01Z"),
    run(293, "2026-11-30T15:23:06Z", "W3M Static Analysis " + auditId),
  ], { auditId, dispatchedAt: dispatchAt });
  assertEquals(match?.id, 293);
});

Deno.test("does not guess when two workflow runs are equally close", () => {
  const match = matchStaticAnalysisRun([
    run(292, "2026-11-30T15:22:00Z"),
    run(293, "2026-11-30T15:22:02Z"),
  ], { auditId: "123e4567-e89b-42d3-a456-426614174000", dispatchedAt: dispatchAt });
  assertEquals(match, null);
});

