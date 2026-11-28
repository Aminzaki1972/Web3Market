import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

MODULE = Path(__file__).resolve().parents[2] / "scripts" / "w3m-contract-analysis" / "normalize.py"
SPEC = importlib.util.spec_from_file_location("w3m_normalize", MODULE)
NORMALIZER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(NORMALIZER)


class NormalizeTests(unittest.TestCase):
    def test_slither_maps_detector_and_source_location(self):
        data = {
            "success": True,
            "results": {
                "detectors": [{
                    "check": "reentrancy-eth",
                    "impact": "High",
                    "confidence": "Medium",
                    "description": "External call before state update.",
                    "elements": [{
                        "source_mapping": {
                            "filename_relative": "src/Vault.sol",
                            "lines": [41, 42]
                        }
                    }]
                }]
            }
        }
        rows = NORMALIZER.normalize_slither(data)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["engine"], "slither")
        self.assertEqual(rows[0]["severity"], "high")
        self.assertEqual(rows[0]["file_path"], "src/Vault.sol")
        self.assertEqual(rows[0]["line_start"], 41)
        self.assertFalse(rows[0]["confirmed"])

    def test_slither_deduplicates_repeated_detector_locations(self):
        finding = {
            "check": "reentrancy-eth",
            "impact": "High",
            "confidence": "High",
            "description": "External call before state update.",
            "elements": [
                {"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [41, 42]}},
                {"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [41, 42]}},
            ],
        }
        rows = NORMALIZER.normalize_slither({"results": {"detectors": [finding]}})
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["severity"], "high")

    def test_slither_coalesces_same_detector_explanation_across_source_ranges(self):
        description = "Reentrancy in Vault.withdraw(): external call before state update."
        data = {"results": {"detectors": [{
            "check": "reentrancy-eth",
            "impact": "High",
            "confidence": "Medium",
            "description": description,
            "elements": [
                {"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [13, 19]}},
                {"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [13, 15]}},
                {"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [15]}},
                {"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [18]}},
            ],
        }]}}
        rows = NORMALIZER.normalize_slither(data)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["line_start"], 13)
        self.assertEqual(rows[0]["line_end"], 19)
        self.assertEqual(rows[0]["severity"], "high")
        self.assertFalse(rows[0]["confirmed"])

    def test_slither_keeps_same_explanation_at_disjoint_locations_separate(self):
        description = "Reentrancy in Vault.withdraw(): external call before state update."
        data = {"results": {"detectors": [{
            "check": "reentrancy-eth",
            "impact": "High",
            "confidence": "Medium",
            "description": description,
            "elements": [
                {"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [13, 19]}},
                {"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [31, 37]}},
            ],
        }]}}
        rows = NORMALIZER.normalize_slither(data)
        self.assertEqual(len(rows), 2)
        self.assertEqual(
            {(row["line_start"], row["line_end"]) for row in rows},
            {(13, 19), (31, 37)},
        )

    def test_slither_merges_transitive_overlaps_across_existing_groups(self):
        description = "Reentrancy in Vault.withdraw(): external call before state update."
        data = {"results": {"detectors": [{
            "check": "reentrancy-eth",
            "impact": "High",
            "confidence": "Medium",
            "description": description,
            "elements": [
                {"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [10, 12]}},
                {"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [16, 18]}},
                # This range bridges the two earlier groups and must merge both.
                {"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [12, 16]}},
            ],
        }]}}
        rows = NORMALIZER.normalize_slither(data)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["line_start"], 10)
        self.assertEqual(rows[0]["line_end"], 18)

    def test_slither_keeps_distinct_explanations_separate(self):
        data = {"results": {"detectors": [
            {
                "check": "reentrancy-eth", "impact": "High", "confidence": "Medium",
                "description": "Reentrancy in Vault.withdraw().",
                "elements": [{"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [13, 19]}}],
            },
            {
                "check": "reentrancy-eth", "impact": "High", "confidence": "Medium",
                "description": "Reentrancy in Vault.claim().",
                "elements": [{"source_mapping": {"filename_relative": "src/Vault.sol", "lines": [31, 37]}}],
            },
        ]}}
        rows = NORMALIZER.normalize_slither(data)
        self.assertEqual(len(rows), 2)
        self.assertEqual({row["line_start"] for row in rows}, {13, 31})

    def test_report_orders_high_severity_before_informational(self):
        high = NORMALIZER.make_finding("slither", "reentrancy-eth", "Reentrancy", "x",
                                       "High", "High", "src/Vault.sol", 10, 10)
        info = NORMALIZER.make_finding("slither", "naming-convention", "Naming", "x",
                                       "Informational", "High", "src/Vault.sol", 1, 1)
        findings = NORMALIZER.prioritize_findings([info, high])
        self.assertEqual([row["severity"] for row in findings], ["high", "info"])

    def test_wake_maps_structured_detection_and_ignores_suppressed(self):
        data = [
            {
                "detector_name": "reentrancy",
                "impact": "high",
                "confidence": "medium",
                "suppressed": False,
                "detection": {"message": "External call before state update.",
                              "location": {"relative_path": "src/Vault.sol",
                                           "start_line": 41, "end_line": 43}}
            },
            {
                "detector_name": "suppressed-detector",
                "impact": "high", "confidence": "high", "suppressed": True,
                "detection": {"message": "Suppressed finding",
                              "location": {"relative_path": "src/Vault.sol", "start_line": 8}}
            }
        ]
        rows = NORMALIZER.normalize_wake(data)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["engine"], "wake")
        self.assertEqual(rows[0]["severity"], "high")
        self.assertEqual(rows[0]["file_path"], "src/Vault.sol")
        self.assertEqual(rows[0]["line_start"], 41)
        self.assertEqual(rows[0]["line_end"], 43)
        self.assertFalse(rows[0]["confirmed"])
        self.assertEqual(rows[0]["triage_status"], "needs_ai_triage")

    def test_wake_warning_impact_maps_to_low(self):
        rows = NORMALIZER.normalize_wake([{
            "detector_name": "example-warning",
            "impact": "warning",
            "confidence": "medium",
            "suppressed": False,
            "detection": {
                "message": "Warning-tier detector output.",
                "location": {"relative_path": "src/Vault.sol", "start_line": 12},
            },
        }])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["severity"], "low")
        self.assertFalse(rows[0]["confirmed"])

    def test_wake_rejects_non_array_json(self):
        with self.assertRaises(ValueError):
            NORMALIZER.normalize_wake({"detections": []})

    def test_cross_engine_correlation_uses_overlapping_ranges(self):
        slither = NORMALIZER.make_finding(
            "slither", "reentrancy-eth", "reentrancy-eth", "same function",
            "High", "Medium", "src/Vault.sol", 13, 19,
        )
        wake = NORMALIZER.make_finding(
            "wake", "reentrancy", "reentrancy", "possible reentrancy",
            "High", "Medium", "src/Vault.sol", 15, 15,
        )
        rows = NORMALIZER.build_cross_engine_correlations([slither, wake])
        self.assertEqual(rows, [{
            "location": "src/Vault.sol:15",
            "engines": ["slither", "wake"],
        }])
        self.assertFalse(slither["confirmed"])
        self.assertFalse(wake["confirmed"])

    def test_cross_engine_correlation_does_not_join_adjacent_lines(self):
        slither = NORMALIZER.make_finding(
            "slither", "detector-a", "A", "first", "High", "Medium",
            "src/Vault.sol", 10, 12,
        )
        wake = NORMALIZER.make_finding(
            "wake", "detector-b", "B", "second", "High", "Medium",
            "src/Vault.sol", 13, 13,
        )
        self.assertEqual(NORMALIZER.build_cross_engine_correlations([slither, wake]), [])

    def test_aderyn_tolerates_nested_issue_shape(self):
        data = {
            "high_issues": [{
                "title": "Unprotected initializer",
                "detector": "unprotected-initializer",
                "severity": "High",
                "description": "Initializer can be called by an arbitrary account.",
                "location": {"file": "src/Proxy.sol", "line": 17}
            }]
        }
        rows = NORMALIZER.normalize_aderyn(data)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["engine"], "aderyn")
        self.assertEqual(rows[0]["file_path"], "src/Proxy.sol")
        self.assertEqual(rows[0]["line_start"], 17)
        self.assertEqual(rows[0]["triage_status"], "needs_ai_triage")

    def test_aderyn_06_issue_bucket_and_instances_shape(self):
        data = {
            "issue_count": {"high": 1, "low": 1},
            "high_issues": {"issues": [{
                "title": "Reentrancy: State change after external call",
                "description": "State changes after an external call.",
                "detector_name": "reentrancy-state-change",
                "instances": [
                    {"contract_path": "contracts/Vault.sol", "line_no": 15},
                    {"contract_path": "contracts/Vault.sol", "line_no": 28},
                ],
            }]},
            "low_issues": {"issues": [{
                "title": "State Change Without Event",
                "description": "Emit an event after changing state.",
                "detector_name": "state-change-without-event",
                "instances": [{"contract_path": "contracts/Vault.sol", "line_no": 9}],
            }]},
        }
        rows = NORMALIZER.normalize_aderyn(data)
        self.assertEqual(len(rows), 3)
        self.assertEqual([row["severity"] for row in rows], ["high", "high", "low"])
        self.assertEqual(rows[0]["file_path"], "contracts/Vault.sol")
        self.assertEqual(rows[0]["line_start"], 15)
        self.assertTrue(all(row["triage_status"] == "needs_ai_triage" for row in rows))
        self.assertTrue(all(row["confirmed"] is False for row in rows))

    def test_no_automatic_cross_engine_confirmation(self):
        a = NORMALIZER.make_finding("slither", "detector-a", "Same area", "x",
                                    "High", "High", "src/A.sol", 9, 9)
        b = NORMALIZER.make_finding("aderyn", "detector-b", "Same area", "x",
                                    "High", "High", "src/A.sol", 9, 9)
        self.assertNotEqual(a["fingerprint"], b["fingerprint"])
        self.assertFalse(a["confirmed"])
        self.assertFalse(b["confirmed"])


    def test_cli_degrades_malformed_wake_report_without_losing_slither(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            slither = root / "slither.json"
            wake = root / "wake.json"
            output = root / "report.json"
            slither.write_text(json.dumps({
                "success": True,
                "results": {"detectors": [{
                    "check": "reentrancy-eth",
                    "impact": "High",
                    "confidence": "Medium",
                    "description": "External call before state update.",
                    "elements": [{"source_mapping": {
                        "filename_relative": "src/Vault.sol", "lines": [41, 42]
                    }}],
                }]},
            }), encoding="utf-8")
            wake.write_text("{ malformed json", encoding="utf-8")
            subprocess.run([
                sys.executable, str(MODULE),
                "--slither", str(slither),
                "--wake", str(wake),
                "--wake-status", "completed",
                "--wake-exit", "0",
                "--repository", "owner/repo",
                "--commit", "a" * 40,
                "--aderyn-status", "retired",
                "--output", str(output),
            ], check=True, capture_output=True, text=True)
            report = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(report["engines"]["wake"]["status"], "failed")
            self.assertEqual(report["engines"]["wake"]["process_exit_code"], 1)
            self.assertEqual([row["engine"] for row in report["findings"]], ["slither"])


    def test_failed_wake_without_report_preserves_slither_candidates(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            slither = root / "slither.json"
            output = root / "report.json"
            slither.write_text(json.dumps({
                "success": True,
                "results": {"detectors": [{
                    "check": "reentrancy-eth",
                    "impact": "High",
                    "confidence": "Medium",
                    "description": "External call before state update.",
                    "elements": [{"source_mapping": {
                        "filename_relative": "src/Vault.sol", "lines": [41, 42]
                    }}],
                }]},
            }), encoding="utf-8")
            subprocess.run([
                sys.executable, str(MODULE),
                "--slither", str(slither),
                "--wake-status", "failed",
                "--wake-exit", "1",
                "--repository", "owner/repo",
                "--commit", "a" * 40,
                "--aderyn-status", "retired",
                "--output", str(output),
            ], check=True, capture_output=True, text=True)
            report = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(report["engines"]["wake"]["status"], "failed")
            self.assertEqual(report["engines"]["wake"]["process_exit_code"], 1)
            self.assertEqual([row["engine"] for row in report["findings"]], ["slither"])
            self.assertEqual(report["summary"]["confirmed_vulnerabilities"], 0)



if __name__ == "__main__":
    unittest.main()
