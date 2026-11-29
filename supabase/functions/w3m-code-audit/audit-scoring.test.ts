import { assertEquals } from "jsr:@std/assert@1";
import { applyFindingPenalty, auditFindingKey, deduplicateAuditFindings, normalizeConfirmedFindingEvidence, planAuditFindingPersistence, validateConfirmedFindingSourceLocations } from "./audit-scoring.ts";

Deno.test("approved severity weights are applied to confirmed findings", () => {
  const result = applyFindingPenalty(100, [
    { severity: "critical", status: "confirmed", file_path: "src/A.sol", line_start: 10, title: "Critical issue" },
    { severity: "high", status: "confirmed", file_path: "src/B.sol", line_start: 20, title: "High issue" },
    { severity: "medium", status: "confirmed", file_path: "src/C.sol", line_start: 30, title: "Medium issue" },
    { severity: "low", status: "confirmed", file_path: "src/D.sol", line_start: 40, title: "Low issue" },
    { severity: "info", status: "confirmed", file_path: "src/E.sol", line_start: 50, title: "Info issue" },
  ]);
  assertEquals(result.points, 51);
  assertEquals(result.adjustedScore, 49);
  assertEquals(result.confirmedCount, 5);
});

Deno.test("likely findings receive half weight and needs-verification findings receive zero", () => {
  const result = applyFindingPenalty(80, [
    { severity: "high", status: "likely", file_path: "src/A.sol", line_start: 10, title: "Possible issue" },
    { severity: "medium", status: "needs_verification", file_path: "src/B.sol", line_start: 20, title: "Candidate issue" },
  ]);
  assertEquals(result.points, 7.5);
  assertEquals(result.adjustedScore, 72.5);
  assertEquals(result.likelyCount, 1);
  assertEquals(result.unverifiedCount, 1);
});

Deno.test("duplicate file-line-vulnerability records are charged only once", () => {
  const findings = [
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 42, title: "Unchecked transfer" },
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 42, title: "Unchecked transfer!" },
  ];
  assertEquals(auditFindingKey(findings[0]), auditFindingKey(findings[1]));
  assertEquals(deduplicateAuditFindings(findings).length, 1);
  assertEquals(applyFindingPenalty(90, findings).points, 15);
});

Deno.test("overlapping Slither and Wake reentrancy ranges are counted once", () => {
  const findings = [
    { severity: "high", status: "needs_verification", file_path: "contracts/Vault.sol", line_start: 13, line_end: 19, title: "[Slither candidate] Reentrancy in withdraw" },
    { severity: "high", status: "needs_verification", file_path: "contracts/Vault.sol", line_start: 15, line_end: 15, title: "[Wake candidate] Reentrancy" },
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 15, line_end: 16, title: "Reentrancy vulnerability in withdraw" },
  ];
  const unique = deduplicateAuditFindings(findings);
  assertEquals(unique.length, 1);
  assertEquals(unique[0].line_start, 13);
  assertEquals(unique[0].line_end, 19);
  assertEquals(unique[0].status, "confirmed");
  assertEquals(applyFindingPenalty(90, findings).points, 15);
});

Deno.test("vulnerability family matching uses explicit category when title is generic", () => {
  const findings = [
    { severity: "high", status: "needs_verification", file_path: "contracts/Vault.sol", line_start: 13, line_end: 19, title: "Potential external call issue", category: "reentrancy" },
    { severity: "high", status: "needs_verification", file_path: "contracts/Vault.sol", line_start: 15, line_end: 16, title: "[Wake candidate] Reentrancy detector", category: "security" },
  ];
  assertEquals(deduplicateAuditFindings(findings).length, 1);
});

Deno.test("overlapping ranges do not merge different vulnerability families", () => {
  const findings = [
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 13, line_end: 19, title: "Reentrancy" },
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 15, line_end: 16, title: "Unchecked call return value" },
  ];
  assertEquals(deduplicateAuditFindings(findings).length, 2);
});

Deno.test("disjoint ranges of the same vulnerability family remain separate", () => {
  const findings = [
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 13, line_end: 14, title: "Reentrancy" },
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 30, line_end: 35, title: "[Wake candidate] Reentrancy detector" },
  ];
  assertEquals(deduplicateAuditFindings(findings).length, 2);
});

Deno.test("deduplication preserves distinct lines and vulnerability types", () => {
  const findings = [
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 42, title: "Unchecked transfer" },
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 43, title: "Unchecked transfer" },
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 42, title: "Reentrancy" },
  ];
  assertEquals(deduplicateAuditFindings(findings).length, 3);
});

Deno.test("a confirmed duplicate is not hidden by an earlier unverified candidate", () => {
  const findings = [
    { severity: "high", status: "needs_verification", file_path: "contracts/Vault.sol", line_start: 42, title: "Unchecked transfer" },
    { severity: "critical", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 42, title: "Unchecked transfer!" },
  ];
  const unique = deduplicateAuditFindings(findings);
  assertEquals(unique.length, 1);
  assertEquals(unique[0].severity, "critical");
  assertEquals(unique[0].status, "confirmed");
  assertEquals(applyFindingPenalty(90, findings).points, 25);
});

Deno.test("a confirmed duplicate takes precedence over a likely duplicate", () => {
  const findings = [
    { severity: "medium", status: "likely", file_path: "contracts/Vault.sol", line_start: 42, title: "Reentrancy" },
    { severity: "medium", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 42, title: "Reentrancy" },
  ];
  const result = applyFindingPenalty(90, findings);
  assertEquals(result.points, 8);
  assertEquals(result.confirmedCount, 1);
  assertEquals(result.likelyCount, 0);
});

Deno.test("score is clamped at zero and informational findings do not reduce it", () => {
  const result = applyFindingPenalty(10, [
    { severity: "critical", status: "confirmed", file_path: "a.sol", line_start: 1, title: "A" },
    { severity: "critical", status: "confirmed", file_path: "b.sol", line_start: 2, title: "B" },
    { severity: "info", status: "confirmed", file_path: "c.sol", line_start: 3, title: "C" },
  ]);
  assertEquals(result.adjustedScore, 0);
  assertEquals(result.points, 50);
});


Deno.test("retry persistence upgrades a stored needs-verification finding to confirmed", () => {
  const existing = [{
    id: "finding-1", severity: "high", status: "needs_verification",
    file_path: "contracts/Vault.sol", line_start: 42, title: "Unchecked transfer",
  }];
  const candidate = {
    severity: "high", status: "confirmed", category: "security",
    file_path: "contracts/Vault.sol", line_start: 42, title: "Unchecked transfer",
    evidence: "Confirmed unsafe transfer", description: "Confirmed by source evidence",
    recommendation: "Check the return value", confidence: 95,
  };
  const plan = planAuditFindingPersistence(existing, [candidate]);
  assertEquals(plan.inserts.length, 0);
  assertEquals(plan.updates.length, 1);
  assertEquals(plan.updates[0].id, "finding-1");
  assertEquals(plan.updates[0].finding.status, "confirmed");
});


Deno.test("retry persistence reconciles overlapping scanner ranges and preserves confirmed status", () => {
  const existing = [{
    id: "finding-overlap", severity: "high", status: "confirmed",
    file_path: "contracts/Vault.sol", line_start: 15, line_end: 15,
    title: "[Wake candidate] Reentrancy",
  }];
  const candidate = {
    severity: "high", status: "needs_verification",
    file_path: "contracts/Vault.sol", line_start: 13, line_end: 19,
    title: "[Slither candidate] Reentrancy in withdraw",
  };
  const plan = planAuditFindingPersistence(existing, [candidate]);
  assertEquals(plan.inserts.length, 0);
  assertEquals(plan.updates.length, 1);
  assertEquals(plan.updates[0].id, "finding-overlap");
  assertEquals(plan.updates[0].finding.line_start, 13);
  assertEquals(plan.updates[0].finding.line_end, 19);
  assertEquals(plan.updates[0].finding.status, "confirmed");
});

Deno.test("retry persistence never downgrades a stronger stored status or severity", () => {
  const existing = [{
    id: "finding-2", severity: "medium", status: "confirmed",
    file_path: "contracts/Vault.sol", line_start: 42, title: "Unchecked transfer",
  }];
  const candidate = {
    severity: "high", status: "likely", category: "security",
    file_path: "contracts/Vault.sol", line_start: 42, title: "Unchecked transfer",
  };
  const plan = planAuditFindingPersistence(existing, [candidate]);
  assertEquals(plan.updates.length, 1);
  assertEquals(plan.updates[0].finding.severity, "high");
  assertEquals(plan.updates[0].finding.status, "confirmed");
});


Deno.test("confirmed AI findings without concrete evidence are downgraded for review", () => {
  const findings = normalizeConfirmedFindingEvidence([
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 12, line_end: 14, title: "Reentrancy", evidence: "" },
    { severity: "high", status: "confirmed", file_path: "", line_start: 12, line_end: 14, title: "Reentrancy", evidence: "External call before state update" },
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 0, line_end: 0, title: "Reentrancy", evidence: "External call before state update" },
  ]);
  assertEquals(findings.map((finding) => finding.status), [
    "needs_verification", "needs_verification", "needs_verification",
  ]);
});

Deno.test("confirmed AI findings with evidence and a valid source location remain confirmed", () => {
  const findings = normalizeConfirmedFindingEvidence([
    { severity: "high", status: "confirmed", file_path: "contracts/Vault.sol", line_start: 12, line_end: 14, title: "Reentrancy", evidence: "The external call occurs before the balance is reduced." },
  ]);
  assertEquals(findings[0].status, "confirmed");
});

Deno.test("unverified scanner candidates are never upgraded by the evidence guard", () => {
  const findings = normalizeConfirmedFindingEvidence([
    { severity: "high", status: "needs_verification", file_path: "contracts/Vault.sol", line_start: 12, line_end: 14, title: "Wake candidate", evidence: "Possible external call risk" },
  ]);
  assertEquals(findings[0].status, "needs_verification");
});


Deno.test("confirmed AI findings require an explicit valid end line", () => {
  const findings = normalizeConfirmedFindingEvidence([
    { status: "confirmed", file_path: "contracts/Vault.sol", line_start: 12, evidence: "External call before state update" },
    { status: "confirmed", file_path: "contracts/Vault.sol", line_start: 12, line_end: 0, evidence: "External call before state update" },
    { status: "confirmed", file_path: "contracts/Vault.sol", line_start: 12, line_end: 11, evidence: "External call before state update" },
  ]);
  assertEquals(findings.map((finding) => finding.status), [
    "needs_verification", "needs_verification", "needs_verification",
  ]);
});

Deno.test("confirmed AI findings reject non-repository and traversal file paths", () => {
  const findings = normalizeConfirmedFindingEvidence([
    { status: "confirmed", file_path: "/etc/passwd", line_start: 1, line_end: 1, evidence: "Evidence text" },
    { status: "confirmed", file_path: "contracts/../secrets.txt", line_start: 1, line_end: 1, evidence: "Evidence text" },
    { status: "confirmed", file_path: "https://example.com/Vault.sol", line_start: 1, line_end: 1, evidence: "Evidence text" },
  ]);
  assertEquals(findings.map((finding) => finding.status), [
    "needs_verification", "needs_verification", "needs_verification",
  ]);
});

Deno.test("confirmed AI findings reject placeholder evidence", () => {
  const findings = normalizeConfirmedFindingEvidence([
    { status: "confirmed", file_path: "contracts/Vault.sol", line_start: 1, line_end: 1, evidence: "TBD" },
    { status: "confirmed", file_path: "contracts/Vault.sol", line_start: 1, line_end: 1, evidence: "Static-analysis candidate" },
  ]);
  assertEquals(findings.map((finding) => finding.status), [
    "needs_verification", "needs_verification",
  ]);
});


Deno.test("confirmed findings must reference a file and line range in the analyzed source snapshot", () => {
  const sourceFiles = [{
    path: "contracts/Vault.sol",
    content: "pragma solidity ^0.8.20;\\ncontract Vault {\\n  function withdraw() external {}\\n}",
  }];
  const findings = validateConfirmedFindingSourceLocations([
    { status: "confirmed", file_path: "contracts/Vault.sol", line_start: 2, line_end: 3, evidence: "Source evidence" },
    { status: "confirmed", file_path: "contracts/Missing.sol", line_start: 1, line_end: 1, evidence: "Source evidence" },
    { status: "confirmed", file_path: "contracts/Vault.sol", line_start: 2, line_end: 9, evidence: "Source evidence" },
  ], sourceFiles);
  assertEquals(findings.map((finding) => finding.status), [
    "confirmed", "needs_verification", "needs_verification",
  ]);
});
