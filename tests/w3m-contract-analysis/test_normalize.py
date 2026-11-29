import importlib.util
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

    def test_report_orders_high_severity_before_informational(self):
        high = NORMALIZER.make_finding("slither", "reentrancy-eth", "Reentrancy", "x",
                                       "High", "High", "src/Vault.sol", 10, 10)
        info = NORMALIZER.make_finding("slither", "naming-convention", "Naming", "x",
                                       "Informational", "High", "src/Vault.sol", 1, 1)
        findings = NORMALIZER.prioritize_findings([info, high])
        self.assertEqual([row["severity"] for row in findings], ["high", "info"])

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

    def test_wake_maps_detector_and_source_location(self):
        data = [{
            "detector_name": "reentrancy",
            "impact": "high",
            "confidence": "medium",
            "uri": "https://example.com/reentrancy",
            "detection": {
                "message": "Reentrancy in withdraw().",
                "location": {
                    "path": "/abs/src/Vault.sol",
                    "relative_path": "src/Vault.sol",
                    "contract": "Vault",
                    "start_line": 15,
                    "end_line": 18,
                    "start_col": 8,
                    "end_col": 50,
                    "source_unit_name": "src/Vault.sol",
                }
            },
            "suppressed": False,
        }]
        rows = NORMALIZER.normalize_wake(data)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["engine"], "wake")
        self.assertEqual(rows[0]["detector"], "reentrancy")
        self.assertEqual(rows[0]["severity"], "high")
        self.assertEqual(rows[0]["confidence"], "medium")
        self.assertEqual(rows[0]["file_path"], "src/Vault.sol")
        self.assertEqual(rows[0]["line_start"], 15)
        self.assertFalse(rows[0]["confirmed"])
        self.assertEqual(rows[0]["triage_status"], "needs_ai_triage")

    def test_wake_skips_suppressed_detections(self):
        data = [{
            "detector_name": "reentrancy",
            "impact": "high",
            "confidence": "medium",
            "detection": {
                "message": "x",
                "location": {"start_line": 1, "end_line": 1, "relative_path": "src/A.sol"}
            },
            "suppressed": True,
        }]
        rows = NORMALIZER.normalize_wake(data)
        self.assertEqual(len(rows), 0)

    def test_wake_falls_back_to_source_unit_name_when_no_relative_path(self):
        data = [{
            "detector_name": "tx-origin",
            "impact": "medium",
            "confidence": "high",
            "detection": {
                "message": "tx.origin used for authorization.",
                "location": {
                    "path": "/abs/src/Contract.sol",
                    "relative_path": None,
                    "source_unit_name": "src/Contract.sol",
                    "start_line": 20,
                    "end_line": 20,
                }
            },
            "suppressed": False,
        }]
        rows = NORMALIZER.normalize_wake(data)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["file_path"], "src/Contract.sol")
        self.assertEqual(rows[0]["detector"], "tx-origin")


if __name__ == "__main__":
    unittest.main()
