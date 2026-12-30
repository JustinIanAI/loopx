"""Guard doc-code lockstep for local coordination and manager inbox wire schemas.

Live wire-schema constants in TypeScript and Python are parsed directly from
source files (without launching Node) and asserted against the contract and
reference documents that describe them:

- ``docs/project-agent-todo-contract.md`` (Canonical registry source witnesses)
- ``docs/reference/canonical-terminal-review.md`` and ``.zh-CN.md``
- ``docs/architecture/rfcs/capable-manager-semantic-handoff-v0.zh-CN.md`` and ``.md``

When a runtime schema constant advances, this test fails with the exact doc
file and missing wire version that must be updated in lockstep.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

from tests.architecture._repo_ast_cache import (
    parse_python_cached,
    read_text_cached,
)

REPO_ROOT = Path(__file__).resolve().parents[2]

TS_LOCAL_AUTHORITY_RUNTIME = (
    REPO_ROOT / "loopx/control_plane/coordination/local_authority_runtime.ts"
)
TS_TODO_MONITOR_POLL = (
    REPO_ROOT / "loopx/control_plane/coordination/todo_monitor_poll.ts"
)
TS_TODO_UPDATE = REPO_ROOT / "loopx/control_plane/coordination/todo_update.ts"
PY_PROVIDER_TERMINAL_LIFECYCLE = (
    REPO_ROOT / "loopx/control_plane/todos/provider_terminal_lifecycle.py"
)
PY_INBOX = REPO_ROOT / "loopx/control_plane/collaboration/inbox.py"

DOC_TODO_CONTRACT = REPO_ROOT / "docs/project-agent-todo-contract.md"
DOC_TERMINAL_REVIEW_EN = REPO_ROOT / "docs/reference/canonical-terminal-review.md"
DOC_TERMINAL_REVIEW_ZH = (
    REPO_ROOT / "docs/reference/canonical-terminal-review.zh-CN.md"
)
DOC_HANDOFF_RFC_ZH = (
    REPO_ROOT
    / "docs/architecture/rfcs/capable-manager-semantic-handoff-v0.zh-CN.md"
)
DOC_HANDOFF_RFC_EN = (
    REPO_ROOT / "docs/architecture/rfcs/capable-manager-semantic-handoff-v0.md"
)

LOCAL_COORDINATION_PREFIXES: tuple[str, ...] = (
    "loopx_local_coordination_todo_create_request",
    "loopx_local_coordination_todo_claim_request",
    "loopx_local_coordination_todo_update_request",
    "loopx_coordination_monitor_poll_request",
    "loopx_local_coordination_todo_terminal_lifecycle_request",
)
TERMINAL_LIFECYCLE_PREFIX = (
    "loopx_local_coordination_todo_terminal_lifecycle_request"
)
MANAGER_CONTEXT_ENTRY_PREFIX = "loopx_manager_context_entry"

_TS_STRING_CONST_RE = re.compile(
    r"""(?:^|\n)\s*(?:export\s+)?const\s+[A-Z0-9_]+\s*=\s*["']([^"']+)["']\s*;""",
)
_VERSION_TOKEN_RE = re.compile(r"\bv\d+\b")
_PAREN_RETIRED_RE = re.compile(r"\([^)]*retired[^)]*\)", re.IGNORECASE)


def _extract_ts_schema_versions(paths: tuple[Path, ...], prefix: str) -> set[str]:
    """Parse live wire-schema string constants matching ``<prefix>_vN`` from TS."""
    pattern = re.compile(rf"^{re.escape(prefix)}_(v\d+)$")
    versions: set[str] = set()
    for path in paths:
        source = read_text_cached(path)
        for value in _TS_STRING_CONST_RE.findall(source):
            match = pattern.match(value)
            if match:
                versions.add(match.group(1))
    return versions


def _extract_python_schema_literals(path: Path, prefix: str) -> set[str]:
    """Parse wire-schema string literals matching ``<prefix>_vN`` from Python AST."""
    pattern = re.compile(rf"^{re.escape(prefix)}_(v\d+)$")
    tree = parse_python_cached(path)
    versions: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            match = pattern.match(node.value)
            if match:
                versions.add(match.group(1))
    return versions


def _extract_python_module_constants(
    path: Path, names: tuple[str, ...]
) -> dict[str, str]:
    """Read top-level string constant assignments from a Python module AST."""
    tree = parse_python_cached(path)
    wanted = set(names)
    found: dict[str, str] = {}
    for node in tree.body:
        if (
            isinstance(node, ast.Assign)
            and isinstance(node.value, ast.Constant)
            and isinstance(node.value.value, str)
        ):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id in wanted:
                    found[target.id] = node.value.value
        elif (
            isinstance(node, ast.AnnAssign)
            and isinstance(node.target, ast.Name)
            and node.target.id in wanted
            and isinstance(node.value, ast.Constant)
            and isinstance(node.value.value, str)
        ):
            found[node.target.id] = node.value.value
    return found


def _parse_witness_table_versions(doc_text: str) -> dict[str, set[str]]:
    """Extract documented live wire versions per request prefix from the witness table.

    Retired versions inside parenthetical notes (e.g. ``(v0, v1, v2 retired)``)
    are excluded so only active and retained legacy wire versions are counted.
    """
    heading = "### Canonical registry source witnesses"
    start = doc_text.find(heading)
    if start == -1:
        raise AssertionError(
            f"Missing section {heading!r} in {DOC_TODO_CONTRACT.relative_to(REPO_ROOT)}"
        )
    section = doc_text[start:]
    next_heading = section.find("\n### ", len(heading))
    if next_heading != -1:
        section = section[:next_heading]

    documented: dict[str, set[str]] = {}
    for line in section.splitlines():
        stripped = line.strip()
        if not stripped.startswith("|"):
            continue
        cells = [cell.strip() for cell in stripped.strip("|").split("|")]
        if len(cells) < 3:
            continue
        request_name = cells[0].strip("`")
        if request_name not in LOCAL_COORDINATION_PREFIXES:
            continue
        versions: set[str] = set()
        for cell in cells[1:]:
            cleaned = _PAREN_RETIRED_RE.sub("", cell)
            versions.update(_VERSION_TOKEN_RE.findall(cleaned))
        documented[request_name] = versions
    return documented


def _missing_witness_table_versions(
    doc_text: str,
    runtime_versions: dict[str, set[str]],
    doc_label: str,
) -> list[str]:
    documented = _parse_witness_table_versions(doc_text)
    errors: list[str] = []
    for prefix, expected in runtime_versions.items():
        actual = documented.get(prefix, set())
        missing = sorted(expected - actual)
        if missing:
            errors.append(
                f"{doc_label}: row `{prefix}` is missing live runtime wire version(s) "
                f"{missing} (documented={sorted(actual)}, runtime={sorted(expected)})"
            )
    return errors


def _missing_full_schema_mentions(
    doc_text: str,
    required_schemas: set[str],
    doc_label: str,
) -> list[str]:
    missing = sorted(schema for schema in required_schemas if schema not in doc_text)
    if not missing:
        return []
    return [
        f"{doc_label}: missing live runtime schema version(s): {missing}"
    ]


def _live_local_coordination_versions() -> dict[str, set[str]]:
    ts_sources = (
        TS_LOCAL_AUTHORITY_RUNTIME,
        TS_TODO_MONITOR_POLL,
        TS_TODO_UPDATE,
    )
    versions = {
        prefix: _extract_ts_schema_versions(ts_sources, prefix)
        for prefix in LOCAL_COORDINATION_PREFIXES
    }
    versions[TERMINAL_LIFECYCLE_PREFIX] |= _extract_python_schema_literals(
        PY_PROVIDER_TERMINAL_LIFECYCLE,
        TERMINAL_LIFECYCLE_PREFIX,
    )
    return versions


def test_todo_contract_witness_table_matches_live_runtime_wire_versions() -> None:
    runtime_versions = _live_local_coordination_versions()
    for prefix, versions in runtime_versions.items():
        assert versions, f"No runtime wire versions discovered for {prefix}"

    doc_text = read_text_cached(DOC_TODO_CONTRACT)
    errors = _missing_witness_table_versions(
        doc_text,
        runtime_versions,
        DOC_TODO_CONTRACT.relative_to(REPO_ROOT).as_posix(),
    )
    assert not errors, "\n".join(errors)


@pytest.mark.parametrize(
    "doc_path",
    [DOC_TERMINAL_REVIEW_EN, DOC_TERMINAL_REVIEW_ZH],
    ids=["en", "zh-CN"],
)
def test_canonical_terminal_review_docs_list_all_live_terminal_schemas(
    doc_path: Path,
) -> None:
    ts_versions = _extract_ts_schema_versions(
        (TS_LOCAL_AUTHORITY_RUNTIME,),
        TERMINAL_LIFECYCLE_PREFIX,
    )
    py_versions = _extract_python_schema_literals(
        PY_PROVIDER_TERMINAL_LIFECYCLE,
        TERMINAL_LIFECYCLE_PREFIX,
    )
    assert ts_versions and py_versions
    assert py_versions <= ts_versions, (
        f"Python emits terminal schema(s) not accepted by TS runtime: "
        f"{sorted(py_versions - ts_versions)}"
    )
    required_schemas = {
        f"{TERMINAL_LIFECYCLE_PREFIX}_{ver}" for ver in (ts_versions | py_versions)
    }
    errors = _missing_full_schema_mentions(
        read_text_cached(doc_path),
        required_schemas,
        doc_path.relative_to(REPO_ROOT).as_posix(),
    )
    assert not errors, "\n".join(errors)


@pytest.mark.parametrize(
    "doc_path",
    [DOC_HANDOFF_RFC_ZH, DOC_HANDOFF_RFC_EN],
    ids=["zh-CN", "en"],
)
def test_capable_manager_handoff_rfcs_list_live_inbox_entry_schemas(
    doc_path: Path,
) -> None:
    constants = _extract_python_module_constants(
        PY_INBOX,
        ("ENTRY_SCHEMA", "EXACT_ENTRY_SCHEMA"),
    )
    assert set(constants) == {"ENTRY_SCHEMA", "EXACT_ENTRY_SCHEMA"}
    for name, value in constants.items():
        assert value.startswith(f"{MANAGER_CONTEXT_ENTRY_PREFIX}_v"), (
            f"Unexpected {name} value in inbox.py: {value!r}"
        )
    errors = _missing_full_schema_mentions(
        read_text_cached(doc_path),
        set(constants.values()),
        doc_path.relative_to(REPO_ROOT).as_posix(),
    )
    assert not errors, "\n".join(errors)


def test_lockstep_helpers_detect_stale_contract_docs() -> None:
    """Negative check: stale doc strings missing active versions must fail."""
    stale_witness_doc = (
        "### Canonical registry source witnesses\n\n"
        "| Local request | Witnessed wire | Retained legacy wires |\n"
        "| --- | --- | --- |\n"
        "| `loopx_local_coordination_todo_create_request` | v1 | v0 |\n"
        "| `loopx_local_coordination_todo_claim_request` | v1 | v0 |\n"
        "| `loopx_local_coordination_todo_update_request` | v2 | v0, v1 |\n"
        "| `loopx_coordination_monitor_poll_request` | v2 | v0, v1 |\n"
        "| `loopx_local_coordination_todo_terminal_lifecycle_request` | v1 | v0 |\n"
    )
    runtime_versions = _live_local_coordination_versions()
    witness_errors = _missing_witness_table_versions(
        stale_witness_doc,
        runtime_versions,
        "docs/project-agent-todo-contract.md",
    )
    assert len(witness_errors) == len(LOCAL_COORDINATION_PREFIXES)

    stale_terminal_doc = (
        "uses `loopx_local_coordination_todo_terminal_lifecycle_request_v3` only."
    )
    terminal_errors = _missing_full_schema_mentions(
        stale_terminal_doc,
        {
            f"{TERMINAL_LIFECYCLE_PREFIX}_{ver}"
            for ver in runtime_versions[TERMINAL_LIFECYCLE_PREFIX]
        },
        "docs/reference/canonical-terminal-review.md",
    )
    assert terminal_errors
    assert "loopx_local_coordination_todo_terminal_lifecycle_request_v4" in terminal_errors[0]

    stale_rfc_doc = "current record is `loopx_manager_context_entry_v1`."
    inbox_constants = _extract_python_module_constants(
        PY_INBOX,
        ("ENTRY_SCHEMA", "EXACT_ENTRY_SCHEMA"),
    )
    rfc_errors = _missing_full_schema_mentions(
        stale_rfc_doc,
        set(inbox_constants.values()),
        "docs/architecture/rfcs/capable-manager-semantic-handoff-v0.zh-CN.md",
    )
    assert rfc_errors
    assert "loopx_manager_context_entry_v2" in rfc_errors[0]
