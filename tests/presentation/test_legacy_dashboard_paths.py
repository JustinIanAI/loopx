"""Verify legacy dashboard layout and script references under deprecated/dashboard."""
from __future__ import annotations

import json
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
LEGACY_DASHBOARD_DIR = REPO_ROOT / "deprecated/dashboard"
_SMOKE_SOURCE_RE = re.compile(
    r"(?<![A-Za-z0-9_./-])(smoke/[A-Za-z0-9_./-]+\.(?:[mc]?js|tsx?|py|html))"
)
_EXAMPLE_SOURCE_RE = re.compile(
    r"(?<![A-Za-z0-9_./-])(\.\./\.\./examples/[A-Za-z0-9_./-]+\.(?:[mc]?js|py))"
)


def test_legacy_dashboard_manifest_exists_in_deprecated_location() -> None:
    assert (LEGACY_DASHBOARD_DIR / "package.json").is_file()


def test_legacy_dashboard_package_scripts_target_existing_files() -> None:
    dashboard_dir = LEGACY_DASHBOARD_DIR
    package_json = json.loads((dashboard_dir / "package.json").read_text(encoding="utf-8"))
    scripts = package_json.get("scripts", {})
    assert isinstance(scripts, dict) and scripts

    missing: list[str] = []
    for name, command in sorted(scripts.items()):
        assert isinstance(command, str)
        for rel in _SMOKE_SOURCE_RE.findall(command):
            if not (dashboard_dir / rel).is_file():
                missing.append(f"{name}: {rel}")
        for rel in _EXAMPLE_SOURCE_RE.findall(command):
            if not (dashboard_dir / rel).resolve().is_file():
                missing.append(f"{name}: {rel}")

    assert not missing, f"dangling legacy dashboard package scripts: {missing}"


def test_legacy_dashboard_doc_referenced_smoke_assets_exist() -> None:
    dashboard_dir = LEGACY_DASHBOARD_DIR
    guide = (REPO_ROOT / "docs/reference/canonical-lease-renew.md").read_text(encoding="utf-8")
    for rel in (
        "smoke/assets/todo-lifecycle/before-deferred.png",
        "smoke/assets/todo-lifecycle/after-deferred.png",
    ):
        assert rel in guide
        assert (dashboard_dir / rel).is_file(), f"missing doc-referenced asset: {rel}"


def test_legacy_dashboard_recovery_commands_retained() -> None:
    dashboard_dir = LEGACY_DASHBOARD_DIR
    scripts = json.loads((dashboard_dir / "package.json").read_text(encoding="utf-8"))["scripts"]
    # Keep the behavior checks reachable even if both a script and its file disappear.
    for name, source in (
        ("goal-created-session", "goal-created-session-smoke.ts"),
        ("queue-input-recovery", "queue-input-recovery-smoke.mjs"),
        ("conversation-input", "conversation-input-smoke.ts"),
        ("chat-route", "chat-route-smoke.ts"),
        ("chat-stream-stall", "chat-stream-stall-smoke.ts"),
    ):
        assert f"smoke/{source}" in _SMOKE_SOURCE_RE.findall(scripts[f"smoke:{name}"])
