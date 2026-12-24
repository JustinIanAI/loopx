from __future__ import annotations

import argparse
import contextlib
import io
import pathlib
import re
import shlex
from dataclasses import dataclass

import pytest

from loopx.cli import build_parser
from loopx.cli_runtime import (
    LoopXArgumentParser,
    _build_selected_parser,
    output_format,
    parse_cli_args,
    resolve_global_output_format,
)

REPO_ROOT = pathlib.Path(__file__).resolve().parents[1]
DOCS_ROOT = REPO_ROOT / "docs"
EXCLUDED_DOC_PREFIXES = (
    "architecture/rfcs/",
    "product/releases/",
)

_FENCE_RE = re.compile(r"^\s*```\s*([A-Za-z0-9_-]*)\s*$")
_ENV_ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=.*$")
_SHELL_STOP_TOKENS = frozenset({"|", "&&", "||", ";", ">", ">>", "2>&1", "2>/dev/null"})
_INVALID_INT_RE = re.compile(r"invalid (?:int|float) value: '([^']+)'")
_CHOICE_PLACEHOLDER_RE = re.compile(r"^<([^<>|]+(?:\|[^<>|]+)+)>$")


@dataclass(frozen=True)
class FencedCliCommand:
    rel_path: str
    line: int
    raw_command: str
    argv: tuple[str, ...]


def _walk_subparsers(
    parser: argparse.ArgumentParser,
    path: tuple[str, ...] = (),
) -> list[tuple[tuple[str, ...], argparse.ArgumentParser]]:
    results: list[tuple[tuple[str, ...], argparse.ArgumentParser]] = []
    for action in parser._actions:
        if isinstance(action, argparse._SubParsersAction):
            for name, subparser in action.choices.items():
                subpath = (*path, name)
                results.append((subpath, subparser))
                results.extend(_walk_subparsers(subparser, subpath))
    return results


def _is_placeholder_token(token: str) -> bool:
    if token.startswith("<") and token.endswith(">"):
        return True
    if token.startswith("$"):
        return True
    return bool(re.fullmatch(r"[A-Z][A-Z0-9_]+", token))


def _is_synopsis_or_shell_template(argv: list[str]) -> bool:
    for token in argv:
        if token in {"...", "$@"}:
            return True
        if token.startswith("${") and token.endswith("[@]}"):
            return True
        if token.startswith("[") and (token.endswith("]") or token.startswith("[--")):
            return True
        if token.startswith("<") and token.endswith("...>"):
            return True
    return False


def _normalize_doc_argv(argv: list[str]) -> list[str]:
    normalized: list[str] = []
    for token in argv:
        choice_match = _CHOICE_PLACEHOLDER_RE.fullmatch(token)
        if choice_match:
            normalized.append(choice_match.group(1).split("|", 1)[0])
        else:
            normalized.append(token)
    return normalized


def _extract_active_doc_loopx_commands() -> list[FencedCliCommand]:
    commands: list[FencedCliCommand] = []
    for md_path in sorted(DOCS_ROOT.rglob("*.md")):
        rel_path = md_path.relative_to(DOCS_ROOT).as_posix()
        if rel_path.startswith(EXCLUDED_DOC_PREFIXES):
            continue
        lines = md_path.read_text(encoding="utf-8").splitlines()
        in_fence = False
        lang = ""
        buf: list[str] = []
        fence_start = 0
        for lineno, line in enumerate(lines, 1):
            match = _FENCE_RE.match(line)
            if match:
                if not in_fence:
                    in_fence = True
                    lang = match.group(1).lower()
                    buf = []
                    fence_start = lineno
                else:
                    if lang in {"bash", "sh"}:
                        joined_cmds: list[tuple[int, str]] = []
                        current = ""
                        current_line = fence_start
                        for offset, raw in enumerate(buf, 1):
                            stripped = raw.strip()
                            if not current:
                                current_line = fence_start + offset
                            if stripped.endswith("\\"):
                                current += stripped[:-1] + " "
                            else:
                                current += stripped
                                joined_cmds.append((current_line, current.strip()))
                                current = ""
                        if current.strip():
                            joined_cmds.append((current_line, current.strip()))

                        for cmd_line, cmd_text in joined_cmds:
                            if not cmd_text or cmd_text.startswith("#"):
                                continue
                            candidate = cmd_text[2:].strip() if cmd_text.startswith("$ ") else cmd_text
                            try:
                                tokens = shlex.split(candidate, comments=True)
                            except ValueError:
                                continue
                            while tokens and _ENV_ASSIGN_RE.match(tokens[0]):
                                tokens.pop(0)
                            if not tokens or tokens[0] != "loopx":
                                continue
                            argv: list[str] = []
                            for tok in tokens[1:]:
                                if tok in _SHELL_STOP_TOKENS or tok.startswith((">", "2>")):
                                    break
                                argv.append(tok)
                            if not argv or any(tok in {"-h", "--help", "--version"} for tok in argv):
                                continue
                            if _is_synopsis_or_shell_template(argv):
                                continue
                            commands.append(
                                FencedCliCommand(
                                    rel_path=f"docs/{rel_path}",
                                    line=cmd_line,
                                    raw_command=cmd_text,
                                    argv=tuple(argv),
                                )
                            )
                    in_fence = False
                    lang = ""
                    buf = []
            elif in_fence:
                buf.append(line)
    return commands


def _validate_doc_command(parser: LoopXArgumentParser, entry: FencedCliCommand) -> str | None:
    argv = _normalize_doc_argv(list(entry.argv))
    for _ in range(5):
        stderr = io.StringIO()
        try:
            with contextlib.redirect_stderr(stderr):
                parse_cli_args(parser, argv)
            return None
        except SystemExit:
            err_lines = [line for line in stderr.getvalue().splitlines() if line.strip()]
            message = err_lines[-1] if err_lines else "argparse exited with non-zero status"
            int_match = _INVALID_INT_RE.search(message)
            if int_match and _is_placeholder_token(int_match.group(1)):
                bad_token = int_match.group(1)
                replaced = False
                for idx, token in enumerate(argv):
                    if token == bad_token:
                        argv[idx] = "1"
                        replaced = True
                        break
                if replaced:
                    continue
            if (
                "the following arguments are required:" in message
                and all(not token.startswith("-") for token in argv)
            ):
                # Bare subcommand synopsis (e.g. `loopx machine-config preview`) without any flags.
                return None
            return f"{entry.rel_path}:{entry.line}: {message} | {entry.raw_command}"
    return f"{entry.rel_path}:{entry.line}: exceeded placeholder normalization retries | {entry.raw_command}"


def test_all_subcommands_and_nested_subcommands_accept_trailing_format() -> None:
    parser = build_parser()
    all_subparsers = _walk_subparsers(parser)
    top_level = [path for path, _ in all_subparsers if len(path) == 1]
    assert len(top_level) >= 137

    missing = [
        " ".join(path)
        for path, subparser in all_subparsers
        if "--format" not in subparser._option_string_actions
    ]
    assert missing == [], f"Subcommands missing trailing --format: {missing}"


def test_custom_format_subcommands_preserve_exact_choices_and_dests() -> None:
    parser = build_parser()
    by_path = dict(_walk_subparsers(parser))

    handoff_fmt = by_path[("handoff",)]._option_string_actions["--format"]
    assert handoff_fmt.dest == "handoff_format"
    assert list(handoff_fmt.choices or []) == ["markdown", "json", "digest"]

    review_packet_fmt = by_path[("review-packet",)]._option_string_actions["--format"]
    assert review_packet_fmt.dest == "review_packet_format"
    assert list(review_packet_fmt.choices or []) == ["markdown", "json"]

    remote_inspect_fmt = by_path[("remote-authority", "inspect")]._option_string_actions["--format"]
    assert remote_inspect_fmt.dest == "inspection_format"
    assert list(remote_inspect_fmt.choices or []) == ["markdown", "json"]


@pytest.mark.parametrize(
    ("argv", "selected_command", "expected_format"),
    [
        (["quota", "should-run", "--format", "json"], "quota", "json"),
        (["quota", "should-run", "--format", "markdown"], "quota", "markdown"),
        (["--format", "markdown", "quota", "should-run", "--format", "json"], "quota", "json"),
        (["history", "--format", "json"], "history", "json"),
        (["configure-goal", "--goal-id", "example", "--format", "json"], "configure-goal", "json"),
        (["check", "--format", "json"], "check", "json"),
        (["capability", "--format", "json", "list"], "capability", "json"),
        (["capability", "list", "--format", "json"], "capability", "json"),
    ],
)
def test_trailing_format_parity_between_full_and_selected_parsers(
    argv: list[str],
    selected_command: str,
    expected_format: str,
) -> None:
    full_args = parse_cli_args(build_parser(), argv)
    selected_args = parse_cli_args(_build_selected_parser(selected_command), argv)

    assert resolve_global_output_format(full_args) == expected_format
    assert resolve_global_output_format(selected_args) == expected_format
    assert output_format(full_args) == expected_format
    assert output_format(selected_args) == expected_format

    if selected_command == "history":
        assert full_args.history_action is None
        assert selected_args.history_action is None


def test_handoff_digest_format_works_in_full_and_selected_parsers() -> None:
    argv = ["handoff", "inspect", "--format", "digest"]
    full_args = parse_cli_args(build_parser(), argv)
    selected_args = parse_cli_args(_build_selected_parser("handoff"), argv)

    assert full_args.handoff_format == "digest"
    assert selected_args.handoff_format == "digest"
    assert output_format(full_args, "handoff_format") == "digest"
    assert output_format(selected_args, "handoff_format") == "digest"


def test_active_docs_fenced_loopx_commands_parse_cleanly() -> None:
    parser = build_parser()
    entries = _extract_active_doc_loopx_commands()
    assert len(entries) > 500

    failures = [
        failure
        for entry in entries
        if (failure := _validate_doc_command(parser, entry)) is not None
    ]
    assert failures == [], "Failing fenced loopx commands in active docs:\n" + "\n".join(failures)
