# W3M Slither contract analysis layer

This is the isolated Solidity static-analysis step for W3M AI Code Audit. Slither 0.11.6 and Wake 4.21.0 are active independent scanners; Aderyn is retired.

## Current scope

- GitHub Actions runs Slither on a public GitHub repository at an immutable 40-character commit SHA.
- Aderyn is retired upstream and is not installed or executed. The normalized report explicitly marks Aderyn as `retired`; it does not fabricate an empty successful result.
- The target repository is cloned without credentials. No customer secrets, Supabase keys, wallet keys, or deployment credentials are passed to the analysis job.
- Slither is pinned to version 0.11.6 and Wake to version 4.21.0. Both must complete for a Solidity scan artifact to be accepted. Aderyn is recorded as retired and has no active version.
- Raw reports and logs are retained as a 14-day GitHub Actions artifact.
- `normalize.py` converts Slither JSON and Wake detections JSON into the versioned `w3m.static-analysis.v1` envelope and records the retired Aderyn status. Wake candidates retain detector IDs, source locations, and descriptions.
- Each candidate is explicitly marked `confirmed: false` and `triage_status: needs_ai_triage`. Shared file/line locations are correlation hints only; they are not automatically merged.

## Run it

1. Open GitHub → Actions → **W3M Slither Contract Analysis**.
2. Choose **Run workflow**.
3. Enter a public GitHub repository URL.
4. Optionally provide an exact 40-character commit SHA. Leave blank to resolve the repository's current default-branch HEAD at run start.
5. Download the artifact named `w3m-contract-analysis-<repo>-<commit>`.

Pushes to the implementation branch and relevant pull requests also run the workflow against the Web3Market repository snapshot.

## Local normalizer tests

```bash
python3 -m unittest discover -s tests/w3m-contract-analysis -p 'test_*.py' -v
```

## Server-side integration (feature branch; not live)

- The audit worker dispatches the scanner for `smart_contract` and `complete` audits when the pinned repository snapshot contains Solidity files.
- The worker persists dispatch/polling state in the existing `analysis_progress` JSON field; no database migration is required.
- The server-only dispatcher correlates the run with the W3M audit UUID and immutable repository commit, then downloads and validates the artifact outside the scanner job.
- Candidate findings are passed to Gemini alongside the matching source chunk and are also preserved as `needs_verification` findings. Scanner output is never automatically marked confirmed.
- Signed-in audit pages and guest report polling resume queued scanner stages. Failed, missing, or mismatched artifacts fail the audit rather than being treated as a clean scan.
- The GitHub token is read only from the Supabase Edge Function environment and is never included in workflow inputs, scanner environment variables, logs, or artifacts.
- Dispatch targets the trusted control repository `Aminzaki1972/Web3Market`; the customer repository is only the scan target.
- The workflow must be merged to the control repository default branch before API dispatch can work. The helper uses `main` as the fixed workflow ref.
- The workflow now runs both Slither and Wake against the same immutable customer-repository commit. Missing Wake output, unsupported Wake exit codes, or failed Wake execution fail the scanner job; they cannot be reported as a clean scan.
- The server-side artifact validator requires Wake 4.21.0 to report `completed` with exit code 0 (no findings) or 3 (findings emitted), in addition to successful Slither metadata. The normalizer keeps all scanner findings unconfirmed for AI/human triage.
- The integration is not live until this branch is merged to `main`, the workflow dispatch succeeds, and a real external Solidity audit proves Wake findings are present in the retrieved report.

## Limitations

- This is static analysis, not a complete security audit.
- Missing imports, unavailable dependencies, unsupported compiler versions, or framework-specific build requirements may prevent Slither from completing.
- The workflow intentionally does not run `npm install`, `forge install`, arbitrary project scripts, tests, fuzzers, or deployment simulations.
- A non-zero scanner process exit code is recorded separately from findings. A valid JSON report is required for a scanner to be considered completed.
- Slither is AGPL-3.0. Review its license obligations before offering it as part of a commercial hosted service.
