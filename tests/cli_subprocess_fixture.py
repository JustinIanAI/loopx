"""Shared subprocess CLI execution and environment isolation helpers for tests."""
from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]

_VERIFY_TREE_DEFAULT_UNSET = (
    "LOOPX_REGISTRY",
    "LOOPX_RUNTIME_ROOT",
    "CODEX_THREAD_ID",
    "CODEX_ROLLOUT_TRACE_ROOT",
    "ANTIGRAVITY_CONVERSATION_ID",
    "TRAECLI_THREAD_ID",
)


def cli_executable(
    *,
    default_module: str = "loopx.entrypoint",
    honor_verify_bin: bool = True,
) -> list[str]:
    """Resolve the LoopX CLI executable command, honoring LOOPX_VERIFY_BIN when enabled."""
    if honor_verify_bin:
        override = os.environ.get("LOOPX_VERIFY_BIN", "").strip()
        if override:
            parts = shlex.split(override)
            if parts:
                return parts
    return [sys.executable, "-m", default_module]


def isolated_cli_env(
    home_dir: Path,
    *,
    extra: Mapping[str, str] | None = None,
    unset: Iterable[str] = (),
    set_git_ceiling: bool = False,
    git_ceiling_dir: Path | None = None,
    set_pythonpath: bool = False,
    clear_verify_tree_vars: bool = False,
) -> dict[str, str]:
    """Build an isolated subprocess environment anchored at home_dir."""
    env = dict(os.environ)
    env["HOME"] = str(home_dir)
    env["USERPROFILE"] = str(home_dir)
    env.pop("HOMEDRIVE", None)
    env.pop("HOMEPATH", None)
    env["LOOPX_USAGE_PING"] = "0"
    if set_git_ceiling:
        ceiling = git_ceiling_dir if git_ceiling_dir is not None else home_dir.parent
        env["GIT_CEILING_DIRECTORIES"] = str(ceiling.resolve())
    if set_pythonpath:
        env["PYTHONPATH"] = str(REPO_ROOT)
    if clear_verify_tree_vars:
        for key in _VERIFY_TREE_DEFAULT_UNSET:
            env.pop(key, None)
    for key in unset:
        env.pop(key, None)
    if extra:
        env.update(extra)
    return env


def run_cli_subprocess(
    args: Sequence[str],
    *,
    cwd: Path | None = None,
    env: Mapping[str, str] | None = None,
    module: str = "loopx.cli",
    honor_verify_bin: bool = False,
    input_text: str | None = None,
    timeout: float | None = 120,
    check: bool = False,
) -> subprocess.CompletedProcess[str]:
    """Execute the LoopX CLI in a real subprocess with UTF-8 output capture."""
    command = [
        *cli_executable(default_module=module, honor_verify_bin=honor_verify_bin),
        *(str(arg) for arg in args),
    ]
    return subprocess.run(
        command,
        cwd=REPO_ROOT if cwd is None else cwd,
        env=dict(env) if env is not None else None,
        input=input_text,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=check,
    )


def run_json_cli_subprocess(
    args: Sequence[str],
    *,
    cwd: Path | None = None,
    env: Mapping[str, str] | None = None,
    module: str = "loopx.cli",
    honor_verify_bin: bool = False,
    timeout: float | None = 120,
) -> tuple[int, dict[str, Any]]:
    """Execute the LoopX CLI in a subprocess and parse its JSON stdout object."""
    proc = run_cli_subprocess(
        args,
        cwd=cwd,
        env=env,
        module=module,
        honor_verify_bin=honor_verify_bin,
        timeout=timeout,
    )
    assert proc.stdout.strip(), (
        f"expected JSON stdout, got rc={proc.returncode} "
        f"stdout={proc.stdout!r} stderr={proc.stderr!r}"
    )
    payload = json.loads(proc.stdout)
    assert isinstance(payload, dict)
    return proc.returncode, payload


def run_verify_tree_cli(
    *args: str,
    cwd: Path,
    home_dir: Path,
    extra_env: Mapping[str, str] | None = None,
    unset: Iterable[str] = (),
    set_git_ceiling: bool = False,
    default_module: str = "loopx.entrypoint",
    stdin_text: str | None = None,
    timeout: float = 30,
) -> subprocess.CompletedProcess[str]:
    """Run a black-box VerifyTree CLI subprocess with isolated home/env and LOOPX_VERIFY_BIN."""
    return run_cli_subprocess(
        args,
        cwd=cwd,
        env=isolated_cli_env(
            home_dir,
            extra=extra_env,
            unset=unset,
            set_git_ceiling=set_git_ceiling,
            clear_verify_tree_vars=True,
        ),
        module=default_module,
        honor_verify_bin=True,
        input_text=stdin_text,
        timeout=timeout,
    )
