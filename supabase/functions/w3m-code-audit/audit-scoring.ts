export type AuditFinding = {
  severity?: string | null;
  status?: string | null;
  file_path?: string | null;
  line_start?: number | string | null;
  title?: string | null;
  category?: string | null;
};

function normalizedFindingType(finding: AuditFinding): string {
  return String(finding.title || finding.category || "unknown")
    .replace(/^\s*\[[^\]]+candidate\]\s*/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim() || "unknown";
}

export function auditFindingKey(finding: AuditFinding): string {
  return [
    String(finding.file_path || "").trim().replace(/\\/g, "/").toLowerCase(),
    String(Number(finding.line_start || 0)),
    normalizedFindingType(finding),
  ].join("|");
}

const SEVERITY_RANK: Record<string, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

const STATUS_RANK: Record<string, number> = {
  confirmed: 3,
  likely: 2,
  needs_verification: 1,
};

export function deduplicateAuditFindings<T extends AuditFinding>(findings: T[]): T[] {
  const unique = new Map<string, T>();
  for (const finding of findings || []) {
    const key = auditFindingKey(finding);
    const existing = unique.get(key);
    if (!existing) {
      unique.set(key, finding);
      continue;
    }

    // A lower-confidence duplicate must never hide a confirmed finding merely
    // because it appeared first (AI findings, local candidates, scanner order).
    const existingSeverity = String(existing.severity || "").toLowerCase();
    const nextSeverity = String(finding.severity || "").toLowerCase();
    const existingStatus = String(existing.status || "").toLowerCase();
    const nextStatus = String(finding.status || "").toLowerCase();
    unique.set(key, {
      ...existing,
      ...finding,
      severity: (SEVERITY_RANK[nextSeverity] || 0) > (SEVERITY_RANK[existingSeverity] || 0)
        ? finding.severity
        : existing.severity,
      status: (STATUS_RANK[nextStatus] || 0) > (STATUS_RANK[existingStatus] || 0)
        ? finding.status
        : existing.status,
    } as T);
  }
  return [...unique.values()];
}

export function applyFindingPenalty(baseScore: number, findings: AuditFinding[]) {
  const unique = deduplicateAuditFindings(findings || []);
  const weights: Record<string, number> = { critical: 25, high: 15, medium: 8, low: 3, info: 0 };
  let points = 0, confirmedCount = 0, likelyCount = 0, unverifiedCount = 0;
  for (const finding of unique) {
    const severity = String(finding.severity || "").toLowerCase();
    const weight = weights[severity];
    if (weight === undefined) continue;
    const status = String(finding.status || "").toLowerCase();
    if (status === "confirmed") { points += weight; confirmedCount++; }
    else if (status === "likely") { points += weight / 2; likelyCount++; }
    else unverifiedCount++;
  }
  const boundedBase = Math.max(0, Math.min(100, Number(baseScore) || 0));
  const roundedPenalty = Number(points.toFixed(2));
  return {
    baseScore: Number(boundedBase.toFixed(2)),
    points: roundedPenalty,
    adjustedScore: Number(Math.max(0, boundedBase - roundedPenalty).toFixed(2)),
    confirmedCount, likelyCount, unverifiedCount, uniqueFindingCount: unique.length,
  };
}
