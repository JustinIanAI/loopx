"""Tests for deterministic GitHub Actions 40-char SHA pinning enforcement."""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/ci/check_workflow_action_pins.py"

sys.path.insert(0, str(ROOT / "scripts/ci"))
import check_workflow_action_pins as checker  # noqa: E402


class WorkflowActionPinningTests(unittest.TestCase):
    def test_repository_workflows_have_zero_unpinned_external_actions(self) -> None:
        file_count, total_refs, violations = checker.audit_repository(ROOT)
        self.assertGreater(file_count, 0)
        self.assertGreater(total_refs, 0)
        self.assertEqual(
            violations,
            [],
            "Unpinned GitHub Actions found:\n"
            + "\n".join(v.format(ROOT) for v in violations),
        )

    def test_unpinned_tag_fails_with_actionable_diagnostic(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            workflow = root / ".github/workflows/sample.yml"
            workflow.parent.mkdir(parents=True)
            workflow.write_text(
                "name: Sample\n"
                "on: pull_request\n"
                "jobs:\n"
                "  build:\n"
                "    runs-on: ubuntu-latest\n"
                "    steps:\n"
                "      - name: Checkout\n"
                "        uses: actions/checkout@v4\n",
                encoding="utf-8",
            )
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--root", str(root)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("actions/checkout@v4", result.stderr)
            self.assertIn("<owner>/<repo>@<40-hex-sha> # <version>", result.stderr)

    def test_rejects_mutable_branches_short_shas_and_unpinned_docker(self) -> None:
        for bad_ref in (
            "dtolnay/rust-toolchain@stable",
            "actions/checkout@main",
            "actions/checkout@3d3c42e",
            "docker://alpine:3.20",
            "org/repo/.github/workflows/reusable.yml@v1",
        ):
            with self.subTest(ref=bad_ref):
                ok, reason = checker.is_valid_uses_reference(bad_ref)
                self.assertFalse(ok)
                self.assertTrue(reason)

    def test_allows_pinned_shas_local_actions_and_pinned_docker_digests(self) -> None:
        sha = "3d3c42e5aac5ba805825da76410c181273ba90b1"
        digest = "a" * 64
        for good_ref in (
            f"actions/checkout@{sha}",
            f"actions/cache/restore@{sha}",
            f"org/repo/.github/workflows/reusable.yml@{sha}",
            "./.github/actions/local-helper",
            "./.github/workflows/sonarcloud.yml",
            f"docker://ghcr.io/example/tool@sha256:{digest}",
        ):
            with self.subTest(ref=good_ref):
                ok, reason = checker.is_valid_uses_reference(good_ref)
                self.assertTrue(ok, reason)

    def test_composite_actions_are_also_audited(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            action = root / ".github/actions/custom/action.yml"
            action.parent.mkdir(parents=True)
            action.write_text(
                "name: Custom\n"
                "runs:\n"
                "  using: composite\n"
                "  steps:\n"
                "    - uses: actions/setup-node@v6\n",
                encoding="utf-8",
            )
            _, _, violations = checker.audit_repository(root)
            self.assertEqual(len(violations), 1)
            self.assertEqual(violations[0].reference, "actions/setup-node@v6")

    def test_dependabot_enables_github_actions_version_updates(self) -> None:
        config = yaml.safe_load((ROOT / ".github/dependabot.yml").read_text(encoding="utf-8"))
        updates = config.get("updates") or []
        gha_entries = [u for u in updates if u.get("package-ecosystem") == "github-actions"]
        self.assertEqual(len(gha_entries), 1)
        self.assertGreater(gha_entries[0].get("open-pull-requests-limit", 0), 0)


if __name__ == "__main__":
    unittest.main()
