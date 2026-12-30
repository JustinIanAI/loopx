"""Unit tests for legacy dashboard scan targets in examples smokes."""
from __future__ import annotations

import importlib.util
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]


def test_peer_hard_cut_boundary_smoke_resolves_legacy_dashboard_targets(tmp_path: Path) -> None:
    smoke_path = REPO_ROOT / "examples/control_plane/peer-agent-hard-cut-boundary-smoke.py"
    spec = importlib.util.spec_from_file_location("peer_agent_hard_cut_boundary_smoke", smoke_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    # Current checkout resolves the relocated deprecated/dashboard targets.
    current_dashboard = REPO_ROOT / "deprecated/dashboard"
    assert current_dashboard / "src" in module.SCAN_ROOTS
    assert current_dashboard / "smoke" in module.SCAN_ROOTS
    assert current_dashboard / "README.md" in module.SCAN_FILES

    # Absent retired dashboard directory omits only legacy dashboard targets.
    assert module.legacy_dashboard_scan_targets(tmp_path) == ((), ())

    # Relocated deprecated/dashboard is scanned when present.
    deprecated = tmp_path / "deprecated/dashboard"
    deprecated.mkdir(parents=True)
    (deprecated / "package.json").write_text("{}", encoding="utf-8")
    assert module.legacy_dashboard_scan_targets(tmp_path) == (
        (deprecated / "src", deprecated / "smoke"),
        (deprecated / "README.md",),
    )
