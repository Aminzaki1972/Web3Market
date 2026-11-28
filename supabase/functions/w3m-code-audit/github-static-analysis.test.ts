import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { validateStaticAnalysisReport, validateStaticAnalysisTarget } from "./github-static-analysis.ts";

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
    wake: { version: "4.21.0", status: "completed", process_exit_code: 3 },
    aderyn: { version: "retired", status: "retired", process_exit_code: -1 },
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

Deno.test("rejects a report with missing Wake engine evidence", () => {
  const report: any = validReport();
  delete report.engines.wake;
  assertThrows(() => validateStaticAnalysisReport(report, {
    repository: "owner/repo", commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

Deno.test("accepts a Slither report when Wake failed and keeps Wake failure explicit", () => {
  const report: any = validReport();
  report.engines.wake.status = "failed";
  report.engines.wake.process_exit_code = 2;
  const result = validateStaticAnalysisReport(report, {
    repository: "owner/repo", commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  });
  assertEquals(result.engines.wake.status, "failed");
  assertEquals(result.engines.wake.process_exit_code, 2);
});

Deno.test("accepts skipped and timed-out Wake states without Wake candidates", () => {
  for (const [status, exitCode] of [["skipped", -1], ["timed_out", 124]] as const) {
    const report: any = validReport();
    report.engines.wake.status = status;
    report.engines.wake.process_exit_code = exitCode;
    report.findings = report.findings.filter((item: any) => item.engine !== "wake");
    const result = validateStaticAnalysisReport(report, {
      repository: "owner/repo", commitSha: "a".repeat(40),
      auditId: "123e4567-e89b-42d3-a456-426614174000",
    });
    assertEquals(result.engines.wake.status, status);
  }
});

Deno.test("rejects Wake candidates when Wake did not complete", () => {
  const report: any = validReport();
  report.engines.wake.status = "failed";
  report.engines.wake.process_exit_code = 2;
  report.findings[0].engine = "wake";
  assertThrows(() => validateStaticAnalysisReport(report, {
    repository: "owner/repo", commitSha: "a".repeat(40),
    auditId: "123e4567-e89b-42d3-a456-426614174000",
  }));
});

Deno.test("rejects a report from an unexpected Wake version", () => {
  const report: any = validReport();
  report.engines.wake.version = "4.22.0";
  assertThrows(() => validateStaticAnalysisReport(report, {
    repository: "owner/repo", commitSha: "a".repeat(40),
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
