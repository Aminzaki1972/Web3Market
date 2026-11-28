# W3M Solidity static-analysis layer

This is the isolated Solidity static-analysis step for W3M AI Code Audit, using Slither and Wake as independent static scanners.

## Current scope

- GitHub Actions runs Slither on a public GitHub repository at an immutable 40-character commit SHA.
- Wake 4.21.0 runs its built-in Solidity detectors against the same immutable public repository snapshot and exports structured JSON detections.
- Aderyn is retired upstream and is not installed or executed. The normalized report explicitly marks Aderyn as `retired`; it does not fabricate an empty successful result.
- The target repository is cloned without credentials. No customer secrets, Supabase keys, wallet keys, or deployment credentials are passed to the analysis job.
- Slither is pinned to version 0.11.6. Aderyn is recorded as retired and has no active version.
- Raw reports and logs are retained as a 14-day GitHub Actions artifact.
- `normalize.py` converts Slither and Wake JSON into the versioned `w3m.static-analysis.v1` envelope and records the retired Aderyn status. Wake-suppressed detections are excluded.
- Each candidate is explicitly marked `confirmed: false` and `triage_status: needs_ai_triage`. Repeated Slither rows are coalesced only when engine, detector, file, title, and full explanation match and their source ranges overlap; the combined source range is retained. Identical messages at disjoint locations remain separate candidates. Different explanations and different detectors remain separate. Cross-engine overlapping source ranges are reported as correlation hints only and are never merged or auto-confirmed.

## Run it

1. Open GitHub → Actions → **W3M Solidity Static Analysis**.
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

- The branch-only audit worker dispatches the scanner for `smart_contract` and `complete` audits when the pinned repository snapshot contains Solidity files.
- The worker persists dispatch/polling state in the existing `analysis_progress` JSON field; no database migration is required.
- The server-only dispatcher correlates the run with the W3M audit UUID and immutable repository commit, then downloads and validates the artifact outside the scanner job.
- Slither and Wake candidate findings are passed to Gemini alongside the matching source chunk and are also preserved as `needs_verification` findings. Scanner output is never automatically marked confirmed.
- Signed-in audit pages and guest report polling resume queued scanner stages. Failed, missing, or mismatched artifacts fail the audit rather than being treated as a clean scan.
- The GitHub token is read only from the Supabase Edge Function environment and is never included in workflow inputs, scanner environment variables, logs, or artifacts.
- Dispatch targets the trusted control repository `Aminzaki1972/Web3Market`; the customer repository is only the scan target.
- The workflow must be merged to the control repository default branch before API dispatch can work. The helper uses `main` as the fixed workflow ref.
- This integration remains branch-only. End-to-end dispatch, artifact retrieval, Gemini triage, and persistence still require tests after the workflow is available on `main`. Do not deploy or advertise the live integration as enabled yet.

## Limitations

- This is static analysis, not a complete security audit. Duplicate coalescing is intentionally conservative and does not prove that two candidates share one root cause.
- Missing imports, unavailable dependencies, unsupported compiler versions, or framework-specific build requirements may prevent Slither from completing.
- The workflow intentionally does not run `npm install`, `forge install`, arbitrary project scripts, tests, fuzzers, or deployment simulations.
- Wake exit code 3 means detections were found; exit code 0 means none were found. Other exit codes fail the scan. A structured JSON file is mandatory. A non-zero Slither process exit code is recorded separately from findings.
- Slither is AGPL-3.0. Review its license obligations before offering it as part of a commercial hosted service.


## Wake integration safety

- Wake is pinned to 4.21.0 for reproducibility; update only with fixture regression evidence and parser compatibility review.
- Wake detections marked `suppressed` are excluded. Every remaining Wake detection stays unconfirmed and requires the existing AI/human triage path.
- Wake has an 8-minute execution budget. A Wake timeout, non-success exit, missing/invalid JSON, or malformed detection payload is recorded as `timed_out` or `failed`; the valid Slither candidates are still published as a degraded-coverage report. Wake candidates are accepted only when Wake completed and its structured payload passed normalization.
- Wake runs on the same credential-free, immutable public source snapshot as Slither. The scanner does not execute repository scripts or install target dependencies.
