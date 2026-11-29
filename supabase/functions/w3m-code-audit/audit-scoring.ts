export type AuditFinding = {
  severity?: string | null;
  status?: string | null;
  file_path?: string | null;
  line_start?: number | string | null;
  line_end?: number | string | null;
  line_end?: number | string | null;
  title?: string | null;
  category?: string | null;
};

function normalizedFindingType(finding: AuditFinding): string {
  const normalizeLabel = (value: unknown): string =>
    String(value ?? "")
      .replace(/^\s*\[[^\]]+candidate\]\s*/i, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();

  const title = normalizeLabel(finding.title);
  const category = normalizeLabel(finding.category);
  const genericTitle = /^(?:potential )?(?:external call )?(?:security )?(?:issue|finding|vulnerability|bug)$/.test(title);
  const genericCategory = /^(?:security|general|unknown|other)$/.test(category);
  // Prefer the finding title when it is informative. Use category as a fallback
  // only for generic titles; appending broad categories such as "security" changes
  // the identity of an otherwise identical finding across retries.
  const raw = genericTitle && category && !genericCategory
    ? category
    : title || (genericCategory ? "" : category);

  // Conservative aliases let independent engines describe the same vulnerability
  // differently without collapsing unrelated findings into a generic "security" type.
  if (/reentranc/.test(raw)) return "reentrancy";
  if (/tx origin|transaction origin/.test(raw)) return "tx origin authorization";
  if (/delegatecall/.test(raw)) return "delegatecall";
  if (/unchecked.*(return|call)|(?:return|call).*unchecked/.test(raw)) return "unchecked call return";
  if (/arbitrary.*send|send.*arbitrary|arbitrary.*eth/.test(raw)) return "arbitrary eth transfer";
  if (/unprotected.*initializer|initializer.*unprotected|access control/.test(raw)) return "access control";
  return raw || "unknown";
}

function findingRange(finding: AuditFinding): [number, number] | null {
  const start = Number(finding.line_start);
  if (!Number.isInteger(start) || start < 1) return null;
  const rawEnd = Number(finding.line_end);
  const end = Number.isInteger(rawEnd) && rawEnd >= start ? rawEnd : start;
  return [start, end];
}

function sameFindingFamily(left: AuditFinding, right: AuditFinding): boolean {
  const leftPath = String(left.file_path || "").trim().replace(/\\/g, "/").toLowerCase();
  const rightPath = String(right.file_path || "").trim().replace(/\\/g, "/").toLowerCase();
  if (!leftPath || leftPath !== rightPath || normalizedFindingType(left) !== normalizedFindingType(right)) return false;
  const a = findingRange(left), b = findingRange(right);
  return !!a && !!b && Math.max(a[0], b[0]) <= Math.min(a[1], b[1]);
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
  const unique: T[] = [];
  for (const finding of findings || []) {
    // Merge only same-family findings whose source ranges actually overlap.
    // Disjoint instances and unrelated vulnerability classes remain separate.
    const matching = unique.filter((candidate) => sameFindingFamily(candidate, finding));
    if (!matching.length) {
      unique.push(finding);
      continue;
    }
    const merged = { ...matching[0] } as T;
    const ranges = [finding, ...matching].map(findingRange).filter((range): range is [number, number] => !!range);
    merged.line_start = Math.min(...ranges.map((range) => range[0]));
    merged.line_end = Math.max(...ranges.map((range) => range[1]));
    for (const candidate of [finding, ...matching]) {
      if ((SEVERITY_RANK[String(candidate.severity || "").toLowerCase()] || 0) >
          (SEVERITY_RANK[String(merged.severity || "").toLowerCase()] || 0)) merged.severity = candidate.severity;
      if ((STATUS_RANK[String(candidate.status || "").toLowerCase()] || 0) >
          (STATUS_RANK[String(merged.status || "").toLowerCase()] || 0)) merged.status = candidate.status;
      // Prefer the AI explanation over a scanner-prefixed title when available.
      if (String(merged.title || "").startsWith("[") && candidate.title && !String(candidate.title).startsWith("[")) {
        merged.title = candidate.title;
        merged.category = candidate.category || merged.category;
      }
    }
    for (let index = unique.length - 1; index >= 0; index--) {
      if (matching.includes(unique[index])) unique.splice(index, 1);
    }
    unique.push(merged);
  }
  return unique;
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


export type PersistedAuditFinding = AuditFinding & { id?: string | null };
export type AuditFindingPersistencePlan<T extends AuditFinding> = {
  inserts: T[];
  updates: Array<{ id: string; finding: T }>;
};

export function planAuditFindingPersistence<T extends AuditFinding>(
  existing: PersistedAuditFinding[],
  candidates: T[],
): AuditFindingPersistencePlan<T> {
  const severityRank: Record<string, number> = { critical: 5, high: 4, medium: 3, low: 2, info: 1 };
  const statusRank: Record<string, number> = { confirmed: 3, likely: 2, needs_verification: 1 };
  const priorRows = [...(existing || [])];
  const winners = deduplicateAuditFindings(candidates || []);
  const inserts: T[] = [];
  const updates: Array<{ id: string; finding: T }> = [];
  for (const finding of winners) {
    const prior = priorRows.find((row) => auditFindingKey(row) === auditFindingKey(finding) || sameFindingFamily(row, finding));
    if (!prior) {
      inserts.push(finding);
      continue;
    }
    const statusImproved = (statusRank[String(finding.status || "").toLowerCase()] || 0) >
      (statusRank[String(prior.status || "").toLowerCase()] || 0);
    const severityImproved = (severityRank[String(finding.severity || "").toLowerCase()] || 0) >
      (severityRank[String(prior.severity || "").toLowerCase()] || 0);
    const priorRange = findingRange(prior);
    const nextRange = findingRange(finding);
    const rangeExpanded = !!(priorRange && nextRange &&
      (nextRange[0] < priorRange[0] || nextRange[1] > priorRange[1]));
    if (prior.id && (statusImproved || severityImproved || rangeExpanded)) {
      // Preserve the strongest value independently for status and severity;
      // improving one dimension must never downgrade the other on retry.
      const priorRange = findingRange(prior);
      const nextRange = findingRange(finding);
      const merged = {
        ...prior,
        ...finding,
        line_start: priorRange && nextRange ? Math.min(priorRange[0], nextRange[0]) : finding.line_start ?? prior.line_start,
        line_end: priorRange && nextRange ? Math.max(priorRange[1], nextRange[1]) : finding.line_end ?? prior.line_end,
        status: statusImproved ? finding.status : prior.status,
        severity: severityImproved ? finding.severity : prior.severity,
      } as T;
      updates.push({ id: prior.id, finding: merged });
    }
  }
  return { inserts, updates };
}


/**
 * A model-supplied "confirmed" label is not sufficient on its own.
 * This validates required evidence metadata, not exploitability; source-level
 * proof still requires independent review.
 */
export function normalizeConfirmedFindingEvidence<T extends AuditFinding & { evidence?: string | null }>(
  findings: T[],
): T[] {
  return (findings || []).map((finding) => {
    if (String(finding.status || "").toLowerCase() !== "confirmed") return finding;
    const evidence = String(finding.evidence || "").trim();
    const filePath = String(finding.file_path || "").trim().replace(/\\/g, "/");
    const start = Number(finding.line_start);
    const end = Number(finding.line_end);
    const hasRepoRelativePath = Boolean(filePath) && !filePath.startsWith("/") &&
      !/^[a-z][a-z0-9+.-]*:\/\//i.test(filePath) &&
      !filePath.split("/").some((part) => part === ".." || part === ".");
    const hasValidLocation = hasRepoRelativePath && Number.isInteger(start) && start >= 1 &&
      Number.isInteger(end) && end >= start;
    const isPlaceholder = !evidence ||
      /^(?:n\/?a|none|unknown|not provided|not available|insufficient evidence|static-analysis candidate|tbd|todo)\.?$/i.test(evidence);
    return hasValidLocation && !isPlaceholder
      ? finding
      : { ...finding, status: "needs_verification" } as T;
  });
}

/**
 * Verify that a confirmed finding points to a file and line range present in
 * the exact source snapshot supplied to the AI. This is location validation,
 * not proof that the described behavior is exploitable.
 */
export function validateConfirmedFindingSourceLocations<
  T extends AuditFinding & { evidence?: string | null },
>(
  findings: T[],
  sourceFiles: Array<{ path: string; content?: string; line_count?: number }>,
): T[] {
  const normalizePath = (value: unknown) =>
    String(value || "").replaceAll("\\", "/").replace(/^\.\/+/, "").toLowerCase();
  const sourceByPath = new Map(
    (sourceFiles || []).map((file) => [
      normalizePath(file.path),
      typeof file.line_count === "number" && Number.isInteger(file.line_count)
        ? file.line_count
        : String(file.content || "").split(/\r?\n/).length,
    ]),
  );
  return (findings || []).map((finding) => {
    if (String(finding.status || "").toLowerCase() !== "confirmed") return finding;
    const path = normalizePath(finding.file_path);
    const lineCount = sourceByPath.get(path);
    const start = Number(finding.line_start);
    const end = Number(finding.line_end);
    const sourceRangeExists = lineCount !== undefined &&
      Number.isInteger(start) && start >= 1 &&
      Number.isInteger(end) && end >= start && end <= lineCount;
    return sourceRangeExists
      ? finding
      : { ...finding, status: "needs_verification" } as T;
  });
}
