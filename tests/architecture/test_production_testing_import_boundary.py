"""Deterministic AST import boundary: production loopx/ code must not import loopx.control_plane.testing."""

from __future__ import annotations

import ast
from importlib.util import resolve_name
import json
from pathlib import Path
import subprocess
import sys

from tests.architecture._repo_ast_cache import iter_python_sources, parse_python_cached

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
PACKAGE_ROOT = REPOSITORY_ROOT / "loopx"
TESTING_ROOT = PACKAGE_ROOT / "control_plane" / "testing"
FORBIDDEN_PREFIX = "loopx.control_plane.testing"


def _module_name(path: Path, *, package_root: Path = PACKAGE_ROOT) -> str:
    relative = path.relative_to(package_root).with_suffix("")
    parts = list(relative.parts)
    if parts[-1] == "__init__":
        parts.pop()
    return ".".join(("loopx", *parts))


def _is_forbidden_target(target: str) -> bool:
    return target == FORBIDDEN_PREFIX or target.startswith(f"{FORBIDDEN_PREFIX}.")


def _find_forbidden_testing_imports_in_tree(
    tree: ast.AST,
    *,
    package_name: str,
) -> list[tuple[int, str]]:
    violations: list[tuple[int, str]] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if _is_forbidden_target(alias.name):
                    violations.append((node.lineno, alias.name))
        elif isinstance(node, ast.ImportFrom):
            module = node.module or ""
            if node.level:
                resolved_base = resolve_name("." * node.level + module, package_name)
            else:
                resolved_base = module
            if _is_forbidden_target(resolved_base):
                violations.append((node.lineno, resolved_base))
                continue
            for alias in node.names:
                if alias.name == "*":
                    continue
                candidate = f"{resolved_base}.{alias.name}" if resolved_base else alias.name
                if _is_forbidden_target(candidate):
                    violations.append((node.lineno, candidate))
    return sorted(violations)


def _scan_production_tree(package_root: Path = PACKAGE_ROOT) -> list[str]:
    testing_root = package_root / "control_plane" / "testing"
    violations: list[str] = []
    for path in iter_python_sources(package_root):
        if path.is_relative_to(testing_root):
            continue
        module_name = _module_name(path, package_root=package_root)
        package_name = (
            module_name if path.name == "__init__.py" else module_name.rpartition(".")[0]
        )
        tree = parse_python_cached(path)
        for lineno, target in _find_forbidden_testing_imports_in_tree(
            tree, package_name=package_name
        ):
            rel = path.relative_to(package_root.parent).as_posix()
            violations.append(f"{rel}:{lineno}: imports {target}")
    return violations


def test_production_loopx_code_never_imports_control_plane_testing() -> None:
    violations = _scan_production_tree(PACKAGE_ROOT)
    assert violations == [], (
        "Production modules under loopx/ must not import loopx.control_plane.testing:\n"
        + "\n".join(violations)
    )


def test_ast_boundary_detector_catches_absolute_and_relative_testing_imports() -> None:
    samples = [
        ("loopx.cli_commands", "import loopx.control_plane.testing.release_metadata"),
        ("loopx.cli_commands", "from loopx.control_plane import testing"),
        ("loopx.cli_commands", "from loopx.control_plane.testing import release_metadata"),
        ("loopx.cli_commands", "from ..control_plane.testing.release_metadata import read_release_json"),
        ("loopx.control_plane.runtime", "from ..testing import canary_harness"),
        ("loopx.control_plane.runtime", "from .. import testing"),
    ]
    for package_name, source in samples:
        tree = ast.parse(source)
        found = _find_forbidden_testing_imports_in_tree(tree, package_name=package_name)
        assert found, f"Expected violation for {source!r} in {package_name}"


def test_canary_release_qualification_imports_pull_zero_testing_modules() -> None:
    probe = (
        "import json, sys\n"
        "import loopx.cli_commands.canary\n"
        "import loopx.cli_commands.canary_release_qualification\n"
        "import loopx.canary.release_commit_qualification\n"
        "testing_mods = sorted(\n"
        "    name for name in sys.modules\n"
        "    if name == 'loopx.control_plane.testing'\n"
        "    or name.startswith('loopx.control_plane.testing.')\n"
        ")\n"
        "print(json.dumps(testing_mods))\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", probe],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    assert json.loads(result.stdout) == []


def test_release_qualification_constants_match_testing_catalog_counts() -> None:
    from loopx.canary.release_qualification_constants import (
        ACTUAL_DEFAULT_MODEL_BEHAVIOR_CONTRAST_COUNT,
        ACTUAL_DEFAULT_MODEL_BEHAVIOR_REPEAT_ATTEMPTS,
        ACTUAL_DEFAULT_MODEL_BEHAVIOR_SCENARIO_COUNT,
    )
    from loopx.control_plane.testing.actual_default_model_behavior_catalog import (
        _CONTRASTS,
        _SCENARIOS,
    )

    assert ACTUAL_DEFAULT_MODEL_BEHAVIOR_SCENARIO_COUNT == len(_SCENARIOS)
    assert ACTUAL_DEFAULT_MODEL_BEHAVIOR_CONTRAST_COUNT == len(_CONTRASTS)
    assert ACTUAL_DEFAULT_MODEL_BEHAVIOR_REPEAT_ATTEMPTS == 2
