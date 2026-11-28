#!/usr/bin/env python3
"""Normalize Slither, Wake, and retired Aderyn reports as unconfirmed candidates."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path
from typing import Any


def read_json(path: str) -> Any:
    with Path(path).open("r", encoding="utf-8") as handle:
        return json.load(handle)


def severity(value: Any) -> str:
    text = str(value or "").strip().lower()
    if text in {"critical", "high", "medium", "low", "info", "informational"}:
        return "info" if text == "informational" else text
    # Wake defines an intermediate warning tier between info and low.
    # W3M has no warning tier, so map it to low rather than silently dropping it to info.
    if text == "warning":
        return "low"
    if text in {"very high", "severe"}:
        return "critical"
    if text in {"moderate"}:
        return "medium"
    return "info"


def confidence(value: Any) -> str:
    text = str(value or "").strip().lower()
    if text in {"high", "medium", "low"}:
        return text
    return "unknown"


def prioritize_findings(findings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    severity_rank = {"critical": 0, "high": 1, "medium": 2, "low": 3, "info": 4}
    confidence_rank = {"high": 0, "medium": 1, "low": 2, "unknown": 3}
    return sorted(findings, key=lambda item: (
        severity_rank.get(item["severity"], 9),
        confidence_rank.get(item["confidence"], 9),
        item["file_path"] or "",
        item["line_start"] or 0,
        item["engine"],
        item["detector"],
    ))


def first_text(obj: dict[str, Any], keys: tuple[str, ...]) -> str:
    for key in keys:
        value = obj.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def make_finding(engine: str, detector: str, title: str, description: str,
                 level: Any, certainty: Any, file_path: str,
                 start: Any, end: Any) -> dict[str, Any]:
    try:
        line_start = max(1, int(start)) if start is not None else None
    except (TypeError, ValueError):
        line_start = None
    try:
        line_end = max(line_start or 1, int(end)) if end is not None else line_start
    except (TypeError, ValueError):
        line_end = line_start
    clean_path = file_path.replace("\\", "/").lstrip("./") if file_path else ""
    identity = "|".join((engine, detector, clean_path, str(line_start or ""), title.lower()))
    fingerprint = hashlib.sha256(identity.encode("utf-8")).hexdigest()[:24]
    return {
        "engine": engine,
        "detector": detector or "unspecified",
        "title": title or detector or "Static-analysis finding",
        "severity": severity(level),
        "confidence": confidence(certainty),
        "file_path": clean_path or None,
        "line_start": line_start,
        "line_end": line_end,
        "description": description,
        "fingerprint": fingerprint,
        "triage_status": "needs_ai_triage",
        "confirmed": False,
    }


def coalesce_slither_duplicates(findings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Coalesce connected, overlapping Slither ranges with identical explanations.

    A new range can bridge two previously separate overlapping groups. Merge every
    group it overlaps so the final result is independent of detector row ordering.
    Disjoint locations remain separate candidates.
    """
    groups: dict[tuple[str, str, str, str, str], list[dict[str, Any]]] = {}
    severity_rank = {"info": 0, "low": 1, "medium": 2, "high": 3, "critical": 4}
    confidence_rank = {"unknown": 0, "low": 1, "medium": 2, "high": 3}
    for item in findings:
        key = (
            item["engine"],
            item["detector"],
            item["file_path"] or "",
            item["title"].strip().lower(),
            re.sub(r"\\s+", " ", item["description"].strip()).lower(),
        )
        start = item.get("line_start")
        end = item.get("line_end") if item.get("line_end") is not None else start
        matching: list[dict[str, Any]] = []
        if start is not None and end is not None:
            for candidate in groups.get(key, []):
                candidate_start = candidate.get("line_start")
                candidate_end = candidate.get("line_end") if candidate.get("line_end") is not None else candidate_start
                if candidate_start is not None and candidate_end is not None and max(start, candidate_start) <= min(end, candidate_end):
                    matching.append(candidate)
        if not matching:
            groups.setdefault(key, []).append(dict(item))
            continue

        merged = dict(matching[0])
        starts = [line for line in (merged.get("line_start"), start) if line is not None]
        ends = [line for line in (merged.get("line_end"), end) if line is not None]
        for candidate in matching[1:]:
            starts.extend(line for line in (candidate.get("line_start"),) if line is not None)
            candidate_end = candidate.get("line_end") if candidate.get("line_end") is not None else candidate.get("line_start")
            if candidate_end is not None:
                ends.append(candidate_end)
            if severity_rank.get(candidate["severity"], 0) > severity_rank.get(merged["severity"], 0):
                merged["severity"] = candidate["severity"]
            if confidence_rank.get(candidate["confidence"], 0) > confidence_rank.get(merged["confidence"], 0):
                merged["confidence"] = candidate["confidence"]
        merged["line_start"] = min(starts) if starts else None
        merged["line_end"] = max(ends) if ends else merged["line_start"]
        if severity_rank.get(item["severity"], 0) > severity_rank.get(merged["severity"], 0):
            merged["severity"] = item["severity"]
        if confidence_rank.get(item["confidence"], 0) > confidence_rank.get(merged["confidence"], 0):
            merged["confidence"] = item["confidence"]
        bucket = groups[key]
        groups[key] = [candidate for candidate in bucket if all(candidate is not match for match in matching)]
        groups[key].append(merged)

        identity = "|".join((
            merged["engine"], merged["detector"], merged["file_path"] or "",
            str(merged["line_start"] or ""), merged["title"].lower(),
        ))
        merged["fingerprint"] = hashlib.sha256(identity.encode("utf-8")).hexdigest()[:24]
    return [item for bucket in groups.values() for item in bucket]


def normalize_slither(data: Any) -> list[dict[str, Any]]:
    if not isinstance(data, dict):
        return []
    results = data.get("results") if isinstance(data.get("results"), dict) else {}
    detectors = results.get("detectors", [])
    findings: list[dict[str, Any]] = []
    if not isinstance(detectors, list):
        return findings
    for detector in detectors:
        if not isinstance(detector, dict):
            continue
        check = first_text(detector, ("check", "id", "detector"))
        title = first_text(detector, ("title", "check")) or check
        desc = first_text(detector, ("description", "message"))
        impact = detector.get("impact")
        certainty = detector.get("confidence")
        elements = detector.get("elements")
        elements = elements if isinstance(elements, list) else []
        locations = []
        for element in elements:
            if not isinstance(element, dict):
                continue
            mapping = element.get("source_mapping")
            mapping = mapping if isinstance(mapping, dict) else {}
            lines = mapping.get("lines") if isinstance(mapping.get("lines"), list) else []
            locations.append((
                first_text(mapping, ("filename_relative", "filename_short", "filename_used")),
                lines[0] if lines else None,
                lines[-1] if lines else None,
            ))
        if not locations:
            locations = [("", None, None)]
        for path, start, end in locations:
            item = make_finding("slither", check, title, desc, impact,
                                certainty, path, start, end)
            # Coalescing below handles exact duplicates and overlapping ranges together.
            findings.append(item)
    return coalesce_slither_duplicates(findings)



def normalize_wake(data: Any) -> list[dict[str, Any]]:
    """Normalize Wake 4.x JSON detections; suppressed findings are never candidates."""
    if not isinstance(data, list):
        raise ValueError("Wake detections JSON must be an array.")
    findings: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in data:
        if not isinstance(row, dict):
            raise ValueError("Wake detections JSON contains a non-object entry.")
        if row.get("suppressed") is True:
            continue
        detection = row.get("detection")
        if not isinstance(detection, dict):
            raise ValueError("Wake detection is missing its structured detection object.")
        location = detection.get("location")
        if not isinstance(location, dict):
            raise ValueError("Wake detection is missing its structured source location.")
        file_path = first_text(location, ("relative_path", "path"))
        title = first_text(row, ("detector_name",)) or "Wake detector"
        message = first_text(detection, ("message",)) or title
        item = make_finding("wake", title, title, message, row.get("impact"),
                            row.get("confidence"), file_path,
                            location.get("start_line"),
                            location.get("end_line", location.get("start_line")))
        if item["fingerprint"] not in seen:
            seen.add(item["fingerprint"])
            findings.append(item)
    return findings

def build_cross_engine_correlations(findings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Report cross-engine source-range overlaps without merging or confirming findings."""
    groups: dict[str, set[str]] = {}
    for index, left in enumerate(findings):
        if not left.get("file_path") or left.get("line_start") is None:
            continue
        left_start = left["line_start"]
        left_end = left.get("line_end") if left.get("line_end") is not None else left_start
        for right in findings[index + 1:]:
            if (not right.get("file_path") or right.get("line_start") is None or
                    left["engine"] == right["engine"] or
                    left["file_path"] != right["file_path"]):
                continue
            right_start = right["line_start"]
            right_end = right.get("line_end") if right.get("line_end") is not None else right_start
            overlap_start = max(left_start, right_start)
            overlap_end = min(left_end, right_end)
            if overlap_start <= overlap_end:
                key = f'{left["file_path"]}:{overlap_start}'
                groups.setdefault(key, set()).update((left["engine"], right["engine"]))
    return [
        {"location": location, "engines": sorted(engines)}
        for location, engines in sorted(groups.items())
        if len(engines) > 1
    ]


def walk_objects(value: Any):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from walk_objects(child)
    elif isinstance(value, list):
        for child in value:
            yield from walk_objects(child)


def normalize_aderyn(data: Any) -> list[dict[str, Any]]:
    """Normalize current Aderyn issue buckets and tolerate older nested schemas."""
    findings: list[dict[str, Any]] = []
    seen: set[str] = set()

    # Aderyn 0.6.x emits high_issues/low_issues as objects containing
    # an "issues" array. Each issue then contains one or more source instances.
    if isinstance(data, dict):
        bucket_levels = (
            ("critical_issues", "critical"),
            ("high_issues", "high"),
            ("medium_issues", "medium"),
            ("low_issues", "low"),
            ("info_issues", "info"),
            ("informational_issues", "info"),
        )
        for bucket, level in bucket_levels:
            container = data.get(bucket)
            issues = container.get("issues") if isinstance(container, dict) else container
            if not isinstance(issues, list):
                continue
            for issue in issues:
                if not isinstance(issue, dict):
                    continue
                title = first_text(issue, ("title", "name", "issue", "detector_name"))
                detector = first_text(issue, ("detector_name", "detector", "detector_id", "id", "code", "name"))
                desc = first_text(issue, ("description", "message", "recommendation"))
                instances = issue.get("instances")
                if not isinstance(instances, list) or not instances:
                    instances = [issue]
                for instance in instances:
                    if not isinstance(instance, dict):
                        continue
                    file_path = first_text(instance, ("contract_path", "file_path", "filename", "file", "path"))
                    location = instance.get("location")
                    location = location if isinstance(location, dict) else {}
                    if not file_path:
                        file_path = first_text(location, ("contract_path", "file_path", "filename", "file", "path"))
                    start = instance.get("line_no", instance.get("line_start", instance.get("line", instance.get("start_line"))))
                    if start is None:
                        start = location.get("line_no", location.get("line_start", location.get("line")))
                    end = instance.get("line_end", instance.get("end_line", start))
                    item = make_finding("aderyn", detector, title, desc, level,
                                        issue.get("confidence", "unknown"), file_path, start, end)
                    if item["fingerprint"] not in seen:
                        seen.add(item["fingerprint"])
                        findings.append(item)

    # Compatibility path for older or alternate Aderyn JSON layouts.
    if findings:
        return findings
    for obj in walk_objects(data):
        title = first_text(obj, ("title", "name", "issue", "detector_name"))
        detector = first_text(obj, ("detector", "detector_id", "id", "code", "name"))
        desc = first_text(obj, ("description", "message", "recommendation"))
        level = first_text(obj, ("severity", "impact", "level", "risk"))
        if not title or not (desc or detector) or not level:
            continue
        location = obj.get("location")
        location = location if isinstance(location, dict) else {}
        source = obj.get("source_location")
        source = source if isinstance(source, dict) else {}
        file_path = first_text(obj, ("file_path", "filename", "file", "path"))
        if not file_path:
            file_path = first_text(location, ("file_path", "filename", "file", "path"))
        if not file_path:
            file_path = first_text(source, ("file_path", "filename", "file", "path"))
        start = obj.get("line_start", obj.get("line", obj.get("start_line")))
        end = obj.get("line_end", obj.get("end_line", start))
        if start is None:
            start = location.get("line_start", location.get("line", source.get("line_start", source.get("line"))))
        if end is None:
            end = location.get("line_end", source.get("line_end", start))
        certainty = obj.get("confidence", obj.get("certainty", "unknown"))
        item = make_finding("aderyn", detector, title, desc, level,
                            certainty, file_path, start, end)
        if item["fingerprint"] not in seen:
            seen.add(item["fingerprint"])
            findings.append(item)
    return findings


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--slither", required=True)
    parser.add_argument("--aderyn", default=None)
    parser.add_argument("--wake", default=None)
    parser.add_argument("--wake-exit", type=int, default=0)
    parser.add_argument("--wake-status", choices=("completed", "failed", "skipped", "timed_out"), default="completed")
    parser.add_argument("--repository", required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--audit-id", default=None)
    parser.add_argument("--slither-exit", type=int, default=0)
    parser.add_argument("--aderyn-exit", type=int, default=0)
    parser.add_argument("--aderyn-status", choices=("completed", "unsupported_evm_target", "failed", "retired"), default="completed")
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    if args.wake is None and args.wake_status == "completed":
        parser.error("--wake is required when --wake-status is completed")
    if args.aderyn is None and args.aderyn_status != "retired":
        parser.error("--aderyn is required unless --aderyn-status is retired")
    slither_data = read_json(args.slither)
    aderyn_data = read_json(args.aderyn) if args.aderyn else {}
    wake_findings: list[dict[str, Any]] = []
    if args.wake_status == "completed" and args.wake:
        try:
            wake_data = read_json(args.wake)
            wake_findings = normalize_wake(wake_data)
        except (OSError, json.JSONDecodeError, ValueError, TypeError) as exc:
            # Reject the entire optional Wake payload, but preserve valid Slither output.
            args.wake_status = "failed"
            if args.wake_exit in (0, 3):
                args.wake_exit = 1
            import sys
            print(f"Wake report rejected; continuing with Slither-only candidates: {exc}", file=sys.stderr)
    findings = normalize_slither(slither_data) + wake_findings + normalize_aderyn(aderyn_data)
    # Put the most actionable candidates first so downstream AI prompts and
    # bounded database persistence do not get crowded out by informational noise.
    findings = prioritize_findings(findings)
    by_engine = {
        "slither": sum(1 for item in findings if item["engine"] == "slither"),
        "aderyn": sum(1 for item in findings if item["engine"] == "aderyn"),
        "wake": sum(1 for item in findings if item["engine"] == "wake"),
    }
    # Overlapping file/line ranges are review hints only, never automatic deduplication.
    correlations = build_cross_engine_correlations(findings)
    report = {
        "schema_version": "w3m.static-analysis.v1",
        "repository": args.repository,
        "commit_sha": args.commit,
        "audit_id": args.audit_id,
        "analysis_scope": "solidity_static_analysis",
        "engines": {
            "slither": {"version": "0.11.6", "status": "completed", "process_exit_code": args.slither_exit},
            "aderyn": {"version": "retired" if args.aderyn_status == "retired" else "0.6.8", "status": args.aderyn_status, "process_exit_code": -1 if args.aderyn_status == "retired" else args.aderyn_exit},
            "wake": {"version": "4.21.0", "status": args.wake_status, "process_exit_code": args.wake_exit},
        },
        "summary": {
            "finding_candidates": len(findings),
            "by_engine": by_engine,
            "cross_engine_location_correlations": len(correlations),
            "confirmed_vulnerabilities": 0,
            "requires_ai_or_human_triage": True,
        },
        "cross_engine_correlations": correlations,
        "findings": findings,
        "limitations": [
            "Static-analysis output is a set of candidates, not proof of exploitability.",
            "Overlapping cross-engine source ranges are correlation hints only; findings are not automatically merged.",
            "Wake detections marked suppressed by Wake are excluded; remaining detections are unconfirmed candidates requiring AI or human triage.",
            "Compilation failures, missing dependencies, unsupported compiler versions, and skipped paths must be reviewed in raw logs.",
            "This workflow does not perform fuzzing, symbolic execution, deployment simulation, or formal verification.",
        ],
    }
    Path(args.output).write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
