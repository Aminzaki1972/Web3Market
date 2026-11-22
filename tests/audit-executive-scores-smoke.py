# Free local smoke tests for W3M executive audit score display.
# Run with: python3 tests/audit-executive-scores-smoke.py
# Uses only Python's standard library; no API calls, secrets, database, or paid services.
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI_PATH = ROOT / "js" / "code-audit.js"
ENGINE_PATH = ROOT / "supabase" / "functions" / "w3m-code-audit" / "index.ts"
MIGRATION_PATH = ROOT / "supabase" / "migrations" / "20261023000100_add_audit_executive_scores.sql"


def validate_executive_scores(response, ai_fit_applicable=True):
    """Validate model output while allowing W3M to persist N/A for non-AI projects."""
    try:
        payload = json.loads(response) if isinstance(response, str) else response
    except (TypeError, json.JSONDecodeError):
        return False
    scores = payload.get("category_scores") if isinstance(payload, dict) else None
    if not isinstance(scores, dict):
        return False
    scalability = scores.get("scalability")
    if isinstance(scalability, bool) or not isinstance(scalability, (int, float)):
        return False
    if not 0 <= scalability <= 100:
        return False
    ai_fit = scores.get("ai_fit")
    if ai_fit_applicable:
        if isinstance(ai_fit, bool) or not isinstance(ai_fit, (int, float)):
            return False
        if not 0 <= ai_fit <= 100:
            return False
    return True


def display_score(value, metric_name=""):
    """Mirror the UI metric's missing-value and score formatting contract."""
    if value is None:
        return "N/A" if str(metric_name).startswith("AI Fit") else "—"
    return f"{round(float(value))}/100"


class ExecutiveAuditScoreSmokeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ui = UI_PATH.read_text(encoding="utf-8")
        cls.engine = ENGINE_PATH.read_text(encoding="utf-8")
        cls.migration = MIGRATION_PATH.read_text(encoding="utf-8")

    def test_both_scores_are_rendered_by_ui(self):
        self.assertIn('metric("Scalability (static estimate)",a.scalability_score)', self.ui)
        self.assertIn('metric("AI Fit (evidence-based)",a.ai_fit_score)', self.ui)

    def test_missing_ai_fit_is_not_applicable_not_zero_or_a_failure(self):
        self.assertEqual(display_score(None, "AI Fit (evidence-based)"), "N/A")
        self.assertIn('String(name).startsWith("AI Fit")?"N/A":"—"', self.ui)
        self.assertIn("AI Fit is shown only when repository content contains explicit evidence of AI use", self.ui)

    def test_other_historical_missing_scores_keep_neutral_dash(self):
        self.assertEqual(display_score(None, "Security"), "—")
        self.assertEqual(display_score(None, "Scalability"), "—")

    def test_sample_ai_response_contract_without_network(self):
        fixture = {
            "summary": "Sample only; not an actual AI audit.",
            "category_scores": {"scalability": 74, "ai_fit": 88},
            "findings": [],
        }
        self.assertTrue(validate_executive_scores(fixture))
        self.assertTrue(validate_executive_scores(json.dumps(fixture)))

    def test_non_ai_repository_can_persist_ai_fit_as_null(self):
        fixture = {"category_scores": {"scalability": 74, "ai_fit": 0}, "findings": []}
        self.assertTrue(validate_executive_scores(fixture, ai_fit_applicable=False))
        self.assertEqual(display_score(None, "AI Fit (evidence-based)"), "N/A")

    def test_sample_ai_response_rejects_missing_or_invalid_required_scores(self):
        self.assertFalse(validate_executive_scores({"category_scores": {"scalability": 74}}))
        self.assertFalse(validate_executive_scores({"category_scores": {"scalability": 74, "ai_fit": None}}))
        self.assertFalse(validate_executive_scores({"category_scores": {"scalability": 101, "ai_fit": 80}}))
        self.assertFalse(validate_executive_scores({"category_scores": {"scalability": True, "ai_fit": 80}}))
        self.assertFalse(validate_executive_scores("not-json"))

    def test_valid_score_formatting(self):
        self.assertEqual(display_score(87), "87/100")
        self.assertEqual(display_score(72.6), "73/100")
        self.assertEqual(display_score(0), "0/100")

    def test_engine_requires_model_score_but_applies_ai_fit_only_when_relevant(self):
        self.assertIn('"scalability","ai_fit"', self.engine)
        self.assertIn("scalability_score:sc.scalability", self.engine)
        self.assertIn("ai_fit_score:sc.ai_fit", self.engine)
        self.assertIn("accumulateAiEvidence(Boolean(progressState.ai_evidence_detected),files,m.description||\"\")", self.engine)
        self.assertIn("const aiFitApplicable=Boolean(progressState.ai_evidence_detected)", self.engine)
        self.assertIn("ai_fit:aiFitApplicable?s.ai_fit:null", self.engine)
        self.assertIn("validExecutiveScore=(v:any)=>typeof v===\"number\"", self.engine)

    def test_persisted_overall_score_and_risk_use_severity_adjusted_score(self):
        self.assertIn("overall_score:Number(penalty.adjustedScore.toFixed(2))", self.engine)
        self.assertIn("risk_level:risk(penalty.adjustedScore)", self.engine)
        self.assertIn("finding_penalty:{points:penalty.points", self.engine)

    def test_migration_is_additive_and_keeps_historical_nulls(self):
        self.assertIn("ADD COLUMN IF NOT EXISTS scalability_score integer", self.migration)
        self.assertIn("ADD COLUMN IF NOT EXISTS ai_fit_score integer", self.migration)
        self.assertIn("scalability_score IS NULL OR", self.migration)
        self.assertIn("ai_fit_score IS NULL OR", self.migration)
        self.assertNotRegex(self.migration, r"\bDROP\s+(TABLE|COLUMN)\b")

    def test_scores_are_bounded(self):
        for score in (-1, 101):
            self.assertFalse(0 <= score <= 100)
        for score in (0, 1, 50, 100):
            self.assertTrue(0 <= score <= 100)
        self.assertIn("scalability_score BETWEEN 0 AND 100", self.migration)
        self.assertIn("ai_fit_score BETWEEN 0 AND 100", self.migration)

    def test_score_limitations_are_disclosed(self):
        self.assertIn("not a load or production performance test", self.ui)
        self.assertIn("does not prove that an AI feature works", self.ui)


if __name__ == "__main__":
    unittest.main(verbosity=2)
