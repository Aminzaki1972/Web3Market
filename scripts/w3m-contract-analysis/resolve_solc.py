#!/usr/bin/env python3
"""Resolve a compatible pinned solc version for one Solidity source file."""
from __future__ import annotations

import os
import re
import sys
import tomllib
from pathlib import Path

CANDIDATES = [
    (0, 4, 26),
    (0, 5, 17),
    (0, 6, 12),
    (0, 7, 6),
    (0, 8, 30),
]


def parse_version(value: str) -> tuple[int, int, int]:
    if not re.fullmatch(r"\d+\.\d+\.\d+", value):
        raise ValueError(f"Unsupported Solidity version: {value!r}")
    return tuple(int(part) for part in value.split("."))


def pragma_constraints(expression: str) -> list[tuple[str, tuple[int, int, int]]]:
    expression = expression.strip()
    if "||" in expression:
        raise ValueError(f"OR-ed Solidity pragma ranges are not supported safely: {expression}")
    tokens = re.findall(r"(\^|~|>=|<=|>|<|=)?\s*(\d+\.\d+\.\d+)", expression)
    residue = re.sub(r"(\^|~|>=|<=|>|<|=)?\s*\d+\.\d+\.\d+", "", expression)
    residue = residue.replace(" ", "")
    if not tokens or residue:
        raise ValueError(f"Cannot safely resolve Solidity pragma: {expression}")
    return [(operator or "=", parse_version(version)) for operator, version in tokens]


def satisfies(candidate: tuple[int, int, int], constraints: list[tuple[str, tuple[int, int, int]]]) -> bool:
    for operator, version in constraints:
        if operator == "=" and candidate != version:
            return False
        if operator == ">=" and candidate < version:
            return False
        if operator == ">" and candidate <= version:
            return False
        if operator == "<=" and candidate > version:
            return False
        if operator == "<" and candidate >= version:
            return False
        if operator in ("^", "~"):
            if candidate < version:
                return False
            major, minor, patch = version
            if operator == "^":
                upper = (major + 1, 0, 0) if major else ((0, minor + 1, 0) if minor else (0, 0, patch + 1))
            else:
                upper = (major, minor + 1, 0)
            if candidate >= upper:
                return False
    return True


def resolve(source_path: str, foundry_path: str | None = None) -> str:
    source = Path(source_path).read_text(encoding="utf-8", errors="replace")
    match = re.search(r"pragma\s+solidity\s+([^;]+);", source)
    constraints = pragma_constraints(match.group(1)) if match else []
    pinned = None
    if foundry_path and os.path.isfile(foundry_path):
        with open(foundry_path, "rb") as handle:
            config = tomllib.load(handle)
        pinned_value = config.get("profile", {}).get("default", {}).get("solc_version") or config.get("solc_version")
        if pinned_value:
            pinned = parse_version(str(pinned_value))
            if constraints and not satisfies(pinned, constraints):
                raise ValueError(
                    f"foundry.toml solc_version {pinned_value} does not satisfy pragma {match.group(1).strip()}"
                )
    if pinned:
        return ".".join(map(str, pinned))
    if not constraints:
        return "0.8.20"
    candidate_pool = set(CANDIDATES) | {version for operator, version in constraints if operator == "="}\n    compatible = [candidate for candidate in candidate_pool if satisfies(candidate, constraints)]
    if not compatible:
        raise ValueError(f"No pinned compiler candidate satisfies pragma {match.group(1).strip()}")
    return ".".join(map(str, max(compatible)))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: resolve_solc.py SOURCE.sol FOUNDRY_TOML")
    try:
        print(resolve(sys.argv[1], sys.argv[2]))
    except (OSError, ValueError, tomllib.TOMLDecodeError) as error:
        raise SystemExit(str(error))
