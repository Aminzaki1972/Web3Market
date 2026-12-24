/**
 * Server-only GitHub Actions dispatcher for W3M static-analysis jobs.
 *
 * Keep the GitHub token in Supabase Edge Function secrets. Never return it,
 * log it, or pass it to the scanner workflow as an input or artifact.
 */
import JSZip from "npm:jszip@3.10.1";

export type StaticAnalysisTarget = {
  owner: string;
  repo: string;
  commitSha: string;
  auditId: string;
};

const GITHUB_API = "https://api.github.com";
const CONTROL_REPOSITORY = "Aminzaki1972/Web3Market";
const WORKFLOW_FILE = "w3m-contract-analysis.yml";
const CONTROL_WORKFLOW_REF = "main";

export function validateStaticAnalysisTarget(input: StaticAnalysisTarget): StaticAnalysisTarget {
  const owner = String(input.owner || "").trim();
  const repo = String(input.repo || "").trim().replace(/\.git$/i, "");
  const commitSha = String(input.commitSha || "").trim().toLowerCase();
  const auditId = String(input.auditId || "").trim();

  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(owner) || !/^[A-Za-z0-9_.-]{1,100}$/.test(repo)) {
    throw new Error("Invalid GitHub owner or repository name.");
  }
  if (!/^[a-f0-9]{40}$/.test(commitSha)) {
    throw new Error("Static analysis requires an immutable 40-character commit SHA.");
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(auditId)) {
    throw new Error("A valid W3M audit UUID is required.");
  }
  return { owner, repo, commitSha, auditId };
}

export function matchStaticAnalysisRun(
  runs: any[],
  target: { auditId: string; dispatchedAt?: string },
): any | null {
  const exact = runs.find((run: any) =>
    run?.display_title === "W3M Static Analysis " + target.auditId &&
    run?.event === "workflow_dispatch" &&
    run?.head_branch === CONTROL_WORKFLOW_REF &&
    String(run?.path || "").endsWith(WORKFLOW_FILE)
  );
  if (exact) return exact;
  if (!target.dispatchedAt) return null;
  const dispatchedMs = Date.parse(target.dispatchedAt);
  if (!Number.isFinite(dispatchedMs)) return null;
  const candidates = runs.filter((run: any) => {
    const createdMs = Date.parse(String(run?.created_at || ""));
    return run?.event === "workflow_dispatch" &&
      run?.head_branch === CONTROL_WORKFLOW_REF &&
      String(run?.path || "").endsWith(WORKFLOW_FILE) &&
      Number.isFinite(createdMs) &&
      createdMs >= dispatchedMs - 120_000 &&
      createdMs <= dispatchedMs + 15 * 60_000;
  }).sort((a: any, b: any) =>
    Math.abs(Date.parse(String(a.created_at)) - dispatchedMs) -
    Math.abs(Date.parse(String(b.created_at)) - dispatchedMs)
  );
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    const firstDistance = Math.abs(Date.parse(String(candidates[0].created_at)) - dispatchedMs);
    const secondDistance = Math.abs(Date.parse(String(candidates[1].created_at)) - dispatchedMs);
    if (secondDistance - firstDistance > 5_000) return candidates[0];
  }
  return null;
}

export type StaticAnalysisReport = {
  schema_version: "w3m.static-analysis.v1";
  repository: string;
  commit_sha: string;
  audit_id: string;
  analysis_scope: "solidity_static_analysis";
  engines: Record<"slither" | "aderyn" | "wake", { version: string; status: string; process_exit_code: number }>;
  findings: Array<Record<string, unknown>>;
};

export function validateStaticAnalysisReport(
  value: unknown,
  expected: { repository: string; commitSha: string; auditId: string },
): StaticAnalysisReport {
  if (!value || typeof value !== "object") throw new Error("Static-analysis artifact is not a JSON object.");
  const report = value as Record<string, any>;
  if (report.schema_version !== "w3m.static-analysis.v1" ||
      report.analysis_scope !== "solidity_static_analysis") {
    throw new Error("Unsupported static-analysis report schema or scope.");
  }
  if (String(report.repository || "").toLowerCase() !== expected.repository.toLowerCase() ||
      String(report.commit_sha || "").toLowerCase() !== expected.commitSha.toLowerCase() ||
      String(report.audit_id || "") !== expected.auditId) {
    throw new Error("Static-analysis report does not match the requested repository, commit, and audit.");
  }
  const slither = report.engines?.slither;
  if (!slither ||
      slither.version !== "0.11.6" ||
      slither.status !== "completed" ||
      ![0, 255].includes(slither.process_exit_code) ||
      !Number.isInteger(slither.process_exit_code)) {
    throw new Error("Static-analysis report does not prove a completed Slither 0.11.6 run.");
  }

  const aderyn = report.engines?.aderyn;
  if (!aderyn ||
      aderyn.version !== "retired" ||
      aderyn.status !== "retired" ||
      aderyn.process_exit_code !== -1) {
    throw new Error("Static-analysis report must identify Aderyn as retired and not executed.");
  }

  const wake = report.engines?.wake;
  if (!wake ||
      wake.version !== "4.21.0" ||
      wake.status !== "completed" ||
      ![0, 3].includes(wake.process_exit_code) ||
      !Number.isInteger(wake.process_exit_code)) {
    throw new Error("Static-analysis report does not prove a completed Wake 4.21.0 run.");
  }
  if (!Array.isArray(report.findings) ||
      report.findings.some((item: any) => !item || typeof item !== "object" ||
        item.confirmed !== false || item.triage_status !== "needs_ai_triage" ||
        typeof item.fingerprint !== "string" || !item.fingerprint)) {
    throw new Error("Static-analysis report contains invalid or pre-confirmed findings.");
  }
  return report as StaticAnalysisReport;
}

export async function retrieveStaticAnalysisReport(
  targetInput: StaticAnalysisTarget,
  options: { token: string; maxRunPages?: number; dispatchedAt?: string; runId?: number },
): Promise<{ state: "pending" | "completed"; runId?: number; report?: StaticAnalysisReport }> {
  const target = validateStaticAnalysisTarget(targetInput);
  const token = String(options.token || "").trim();
  if (!token) throw new Error("W3M_GITHUB_ACTIONS_TOKEN is not configured.");
  const [controlOwner, controlRepo] = CONTROL_REPOSITORY.split("/");
  const headers = {
    "Accept": "application/vnd.github+json",
    "Authorization": "Bearer " + token,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "Web3Market-W3M-Code-Audit",
  };
  const base = GITHUB_API + "/repos/" + encodeURIComponent(controlOwner) + "/" + encodeURIComponent(controlRepo);
  let matched: any = null;

  // Prefer a run ID already persisted by an earlier polling attempt.
  if (Number.isSafeInteger(options.runId) && Number(options.runId) > 0) {
    const response = await fetch(base + "/actions/runs/" + Number(options.runId), { headers });
    if (response.ok) matched = await response.json();
    else if (response.status !== 404) {
      throw new Error("Unable to inspect static-analysis workflow run (HTTP " + response.status + ").");
    }
  }

  if (!matched) {
    const pages = Math.min(5, Math.max(1, options.maxRunPages ?? 3));
    const allRuns: any[] = [];
    for (let page = 1; page <= pages; page++) {
      const url = base + "/actions/workflows/" + WORKFLOW_FILE + "/runs?event=workflow_dispatch&per_page=100&page=" + page;
      const response = await fetch(url, { headers });
      if (!response.ok) throw new Error("Unable to inspect static-analysis workflow runs (HTTP " + response.status + ").");
      const payload = await response.json();
      const runs = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
      allRuns.push(...runs);
      if (runs.length < 100) break;
    }

    // GitHub's Actions API may expose the workflow name instead of run-name.
    // The matcher uses the persisted dispatch timestamp and refuses ambiguous matches.
    matched = matchStaticAnalysisRun(allRuns, {
      auditId: target.auditId,
      dispatchedAt: options.dispatchedAt,
    });
    if (!matched && options.dispatchedAt) {
      const dispatchedMs = Date.parse(options.dispatchedAt);
      if (Number.isFinite(dispatchedMs) && Date.now() - dispatchedMs > 10 * 60_000) {
        throw new Error("GitHub accepted the static-analysis dispatch but no uniquely matching workflow run appeared within 10 minutes. Check GitHub Actions availability and repository usage limits.");
      }
    }
  }

  if (!matched) return { state: "pending" };
  const runId = Number(matched.id);
  if (!Number.isSafeInteger(runId) || runId <= 0) {
    throw new Error("GitHub returned a static-analysis workflow run without a valid run ID.");
  }
  if (matched.status !== "completed") return { state: "pending", runId };
  if (matched.conclusion !== "success") {
    if (matched.conclusion === "startup_failure") {
      throw new Error(
        "GitHub Actions could not start the static-analysis runner (startup_failure, run #" + runId +
        "). No scanner job ran. Check repository Actions availability, account billing/usage limits, and hosted-runner availability before retrying. " +
        "https://github.com/" + controlOwner + "/" + controlRepo + "/actions/runs/" + runId
      );
    }
    throw new Error("Static-analysis workflow run #" + runId + " ended with conclusion: " + String(matched.conclusion || "unknown") + ".");
  }

  const artifactsResponse = await fetch(base + "/actions/runs/" + runId + "/artifacts?per_page=100", { headers });
  if (!artifactsResponse.ok) throw new Error("Unable to list static-analysis artifacts (HTTP " + artifactsResponse.status + ").");
  const artifactPayload = await artifactsResponse.json();
  const artifact = (Array.isArray(artifactPayload?.artifacts) ? artifactPayload.artifacts : [])
    .find((item: any) => item?.name?.startsWith("w3m-contract-analysis-") && !item?.expired);
  if (!artifact) throw new Error("Workflow completed without a Solidity static-analysis artifact; this is not a clean scan.");
  const downloadResponse = await fetch(base + "/actions/artifacts/" + Number(artifact.id) + "/zip", { headers });
  if (!downloadResponse.ok) throw new Error("Unable to download static-analysis artifact (HTTP " + downloadResponse.status + ").");
  const zip = await JSZip.loadAsync(await downloadResponse.arrayBuffer());
  const reportFile = Object.values(zip.files).find((entry: any) =>
    !entry.dir && entry.name.split("/").pop() === "w3m-contract-analysis.json"
  ) as any;
  if (!reportFile) throw new Error("Normalized static-analysis JSON is missing from the artifact.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(await reportFile.async("string"));
  } catch (_) {
    throw new Error("Normalized static-analysis report is not valid JSON.");
  }
  const report = validateStaticAnalysisReport(parsed, {
    repository: target.owner + "/" + target.repo,
    commitSha: target.commitSha,
    auditId: target.auditId,
  });
  return { state: "completed", runId, report };
}

export async function dispatchStaticAnalysis(
  targetInput: StaticAnalysisTarget,
  options: { token: string },
): Promise<{ accepted: true; repository: string; commitSha: string; auditId: string }> {
  const target = validateStaticAnalysisTarget(targetInput);
  const token = String(options.token || "").trim();
  if (!token) throw new Error("W3M_GITHUB_ACTIONS_TOKEN is not configured.");
  const [controlOwner, controlRepo] = CONTROL_REPOSITORY.split("/");
  const endpoint = `${GITHUB_API}/repos/${encodeURIComponent(controlOwner)}/${encodeURIComponent(controlRepo)}/actions/workflows/${WORKFLOW_FILE}/dispatches`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "Web3Market-W3M-Code-Audit",
    },
    body: JSON.stringify({
      ref: CONTROL_WORKFLOW_REF,
      inputs: {
        repository_url: `https://github.com/${target.owner}/${target.repo}`,
        commit_sha: target.commitSha,
        audit_id: target.auditId,
      },
    }),
  });

  if (response.status !== 204) {
    let detail = "";
    try {
      const payload = await response.json();
      detail = typeof payload?.message === "string" ? payload.message : "";
    } catch (_) {
      // Do not include response bodies or request headers in logs.
    }
    if (response.status === 404) {
      throw new Error("GitHub workflow dispatch is unavailable. Confirm the workflow exists on the repository default branch and the token has Actions read/write access.");
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error("GitHub rejected the workflow dispatch credential or permission (401/403). Check the repository-scoped Actions permission and token expiry.");
    }
    throw new Error(`GitHub workflow dispatch failed (HTTP ${response.status})${detail ? `: ${detail.slice(0, 180)}` : ""}.`);
  }

  return {
    accepted: true,
    repository: `${target.owner}/${target.repo}`,
    commitSha: target.commitSha,
    auditId: target.auditId,
  };
}
