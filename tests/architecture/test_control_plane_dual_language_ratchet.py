"""Control-plane modules do not grow new same-stem Python/TypeScript pairs.

Anchored on `AGENTS.md` Invariant 6 (TypeScript-first single authority & clean
cutover) and `docs/architecture/typescript-migration-compatibility-notes.md`.
Every same-directory same-stem `.py`/`.ts` pair in `loopx/control_plane/` is
pinned here so:
- Adding a new same-stem pair fails immediately before merge.
- Retiring a `.py` file requires lowering `same_stem_pairs` in the same PR.
- Cutting over a Python module's decision logic to TypeScript via
  `effect_runtime_result` records it under `cutover_delegated_facades` with its
  required handler names and forbidden legacy symbols, preventing silent
  re-introduction of duplicated Python rules.
"""

from __future__ import annotations

import ast
import json
from pathlib import Path
import re
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
CONTROL_PLANE_ROOT = REPO_ROOT / "loopx" / "control_plane"
PINS_FIXTURE = Path(__file__).with_name("control_plane_dual_language_pins.json")
PINS_SCHEMA = "loopx_control_plane_dual_language_pins_v0"
_COMMIT_SHA = re.compile(r"^[0-9a-f]{40}$")


def _observed_same_stem_pairs(control_plane_root: Path | None = None) -> list[str]:
    root = control_plane_root or CONTROL_PLANE_ROOT
    py_stems = {
        path.relative_to(root).with_suffix("").as_posix()
        for path in root.rglob("*.py")
    }
    ts_stems = {
        path.relative_to(root).with_suffix("").as_posix()
        for path in root.rglob("*.ts")
    }
    return sorted(py_stems & ts_stems)


def _pins(fixture_path: Path | None = None) -> dict[str, Any]:
    path = fixture_path or PINS_FIXTURE
    payload = json.loads(path.read_text(encoding="utf-8"))
    assert isinstance(payload, dict), f"{path.name} must be a JSON object"
    assert payload["schema"] == PINS_SCHEMA, (
        f"{path.name} schema is {payload['schema']!r}, expected {PINS_SCHEMA!r}"
    )
    assert _COMMIT_SHA.match(str(payload["baseline_commit"])), (
        "baseline_commit must be the full 40-character commit SHA"
    )
    pairs = payload["same_stem_pairs"]
    assert isinstance(pairs, list) and pairs == sorted(set(pairs)), (
        "same_stem_pairs must be a sorted, duplicate-free list of relative stems"
    )
    facades = payload["cutover_delegated_facades"]
    assert isinstance(facades, dict), "cutover_delegated_facades must be a mapping"
    assert sorted(facades) == list(facades), (
        "cutover_delegated_facades keys must be sorted"
    )
    for stem, rule in facades.items():
        assert stem in pairs, (
            f"cutover_delegated_facades entry {stem!r} is not in same_stem_pairs; "
            "remove it when the Python file is deleted"
        )
        assert isinstance(rule, dict), f"facade rule for {stem!r} must be a dict"
        handlers = rule.get("required_handlers", [])
        forbidden = rule.get("forbidden_symbols", [])
        assert isinstance(handlers, list) and handlers and all(
            isinstance(item, str) and item for item in handlers
        ), f"facade rule for {stem!r} must declare non-empty required_handlers"
        assert isinstance(forbidden, list) and all(
            isinstance(item, str) and item for item in forbidden
        ), f"facade rule for {stem!r} must declare string forbidden_symbols"
    return payload


def _effect_runtime_handlers_called(source: str) -> set[str]:
    handlers: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        func_name = (
            func.id
            if isinstance(func, ast.Name)
            else func.attr
            if isinstance(func, ast.Attribute)
            else None
        )
        if func_name != "effect_runtime_result":
            continue
        if (
            node.args
            and isinstance(node.args[0], ast.Constant)
            and isinstance(node.args[0].value, str)
        ):
            handlers.add(node.args[0].value)
    return handlers


def _top_level_defined_symbols(source: str) -> set[str]:
    defined: set[str] = set()
    tree = ast.parse(source)
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            defined.add(node.name)
        elif isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name):
                    defined.add(target.id)
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            defined.add(node.target.id)
    return defined


def test_control_plane_same_stem_pairs_match_pinned_ratchet() -> None:
    pinned = set(_pins()["same_stem_pairs"])
    observed = set(_observed_same_stem_pairs())

    added = sorted(observed - pinned)
    assert not added, (
        f"loopx/control_plane/ gained new same-stem Python/TypeScript pairs: {added}. "
        "AGENTS.md invariant 6 forbids parallel Python and TypeScript decision owners; "
        "implement new control-plane logic in TypeScript alone instead of updating this pin."
    )

    removed = sorted(pinned - observed)
    assert not removed, (
        f"pinned same-stem pairs were retired: {removed}. Lower same_stem_pairs in "
        f"{PINS_FIXTURE.name} in the same PR so the ratchet records the retirement."
    )


def test_cutover_delegated_facades_enforce_typescript_delegation() -> None:
    facades = _pins()["cutover_delegated_facades"]
    for stem, rule in facades.items():
        py_path = CONTROL_PLANE_ROOT / f"{stem}.py"
        ts_path = CONTROL_PLANE_ROOT / f"{stem}.ts"
        assert py_path.is_file(), f"missing facade file {py_path}"
        assert ts_path.is_file(), f"missing TypeScript owner {ts_path}"
        source = py_path.read_text(encoding="utf-8")

        called_handlers = _effect_runtime_handlers_called(source)
        missing_handlers = sorted(set(rule["required_handlers"]) - called_handlers)
        assert not missing_handlers, (
            f"{stem}.py must delegate via effect_runtime_result to {missing_handlers}; "
            f"found {sorted(called_handlers)}"
        )

        defined_symbols = _top_level_defined_symbols(source)
        reintroduced = sorted(set(rule["forbidden_symbols"]) & defined_symbols)
        assert not reintroduced, (
            f"{stem}.py re-introduced deleted Python decision symbols: {reintroduced}"
        )


def test_same_stem_scanner_and_facade_checks_catch_regressions(tmp_path: Path) -> None:
    (tmp_path / "work_items").mkdir(parents=True)
    (tmp_path / "work_items" / "alpha.py").write_text(
        'from ..effect_runtime import effect_runtime_result\n'
        'def run():\n'
        '    return effect_runtime_result("work_item.alpha.eval", {})\n',
        encoding="utf-8",
    )
    (tmp_path / "work_items" / "alpha.ts").write_text("export const x = 1;\n", encoding="utf-8")
    (tmp_path / "work_items" / "ts_only.ts").write_text("export const y = 2;\n", encoding="utf-8")
    (tmp_path / "work_items" / "py_only.py").write_text("z = 3\n", encoding="utf-8")

    assert _observed_same_stem_pairs(tmp_path) == ["work_items/alpha"]
    alpha_source = (tmp_path / "work_items" / "alpha.py").read_text(encoding="utf-8")
    assert _effect_runtime_handlers_called(alpha_source) == {"work_item.alpha.eval"}
    assert _top_level_defined_symbols(alpha_source) == {"run"}
