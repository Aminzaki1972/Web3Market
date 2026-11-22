import importlib.util
import tempfile
import unittest
from pathlib import Path

MODULE = Path(__file__).resolve().parents[2] / "scripts" / "w3m-contract-analysis" / "resolve_solc.py"
SPEC = importlib.util.spec_from_file_location("w3m_resolve_solc", MODULE)
RESOLVER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RESOLVER)


class ResolveSolcTests(unittest.TestCase):
    def resolve_source(self, pragma, foundry=""):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "Example.sol"
            config = Path(folder) / "foundry.toml"
            source.write_text(f"pragma solidity {pragma};\\ncontract Example {{}}\\n", encoding="utf-8")
            config.write_text(foundry, encoding="utf-8")
            return RESOLVER.resolve(str(source), str(config))

    def test_caret_06_selects_latest_compatible_patch(self):
        self.assertEqual(self.resolve_source("^0.6.0"), "0.6.12")

    def test_caret_08_selects_latest_compatible_patch(self):
        self.assertEqual(self.resolve_source("^0.8.19"), "0.8.30")

    def test_range_selects_highest_compatible_minor(self):
        self.assertEqual(self.resolve_source(">=0.6.0 <0.8.0"), "0.7.6")

    def test_exact_pragma_is_preserved(self):
        self.assertEqual(self.resolve_source("0.8.20"), "0.8.20")

    def test_foundry_pin_must_satisfy_pragma(self):
        with self.assertRaisesRegex(ValueError, "does not satisfy pragma"):
            self.resolve_source("^0.6.0", '[profile.default]\\nsolc_version = "0.8.20"\\n')

    def test_foundry_pin_is_used_when_compatible(self):
        self.assertEqual(
            self.resolve_source("^0.8.0", '[profile.default]\\nsolc_version = "0.8.20"\\n'),
            "0.8.20",
        )

    def test_unsupported_or_range_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "OR-ed"):
            self.resolve_source("^0.6.0 || ^0.8.0")


if __name__ == "__main__":
    unittest.main()
