#!/usr/bin/env python3
"""Verify that all external GitHub Actions references are pinned to 40-char SHAs.

Scans ``.github/workflows/*.{yml,yaml}`` and composite actions under
``.github/actions/**/action.{yml,yaml}``. Local relative references
(``./...``) and digest-pinned Docker references
(``docker://...@sha256:<64-hex>``) are permitted. All external action and
reusable workflow references must pin to a full 40-character hexadecimal
commit SHA: ``<owner>/<repo>[/<path>]@<40-hex-sha> # <version>``.
"""

from __future__ import annotations

import argparse
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import yaml

HEX_SHA_RE = re.compile(r"^[0-9a-f]{40}$")
DOCKER_DIGEST_RE = re.compile(r"^docker://.+@sha256:[0-9a-f]{64}$")
EXTERNAL_ACTION_RE = re.compile(r"^[^/\s]+/[^/\s@]+(?:/[^@\s]+)*@(.+)$")


@dataclass(frozen=True)
class PinViolation:
    path: Path
    location: str
    reference: str
    reason: str

    def format(self, root: Path) -> str:
        try:
            display_path = self.path.relative_to(root).as_posix()
        except ValueError:
            display_path = self.path.as_posix()
        return (
            f"{display_path} ({self.location}): unpinned uses reference {self.reference!r} "
            f"({self.reason}). Pin to `<owner>/<repo>@<40-hex-sha> # <version>`."
        )


def is_valid_uses_reference(reference: str) -> tuple[bool, str]:
    ref = reference.strip()
    if not ref:
        return False, "empty uses reference"
    if ref.startswith("./"):
        return True, ""
    if ref.startswith("docker://"):
        if DOCKER_DIGEST_RE.match(ref):
            return True, ""
        return False, "docker reference must pin an immutable `@sha256:<64-hex>` digest"
    match = EXTERNAL_ACTION_RE.match(ref)
    if not match:
        return False, "expected `<owner>/<repo>[/<path>]@<40-hex-sha>`"
    target = match.group(1)
    if HEX_SHA_RE.match(target):
        return True, ""
    return False, f"ref {target!r} is not a 40-character lowercase hexadecimal commit SHA"


def _iter_uses_entries(document: object) -> Iterable[tuple[str, str]]:
    if not isinstance(document, dict):
        return

    jobs = document.get("jobs")
    if isinstance(jobs, dict):
        for job_id, job in jobs.items():
            if not isinstance(job, dict):
                continue
            job_uses = job.get("uses")
            if isinstance(job_uses, str):
                yield f"job:{job_id}", job_uses
            steps = job.get("steps")
            if isinstance(steps, list):
                for idx, step in enumerate(steps, start=1):
                    if not isinstance(step, dict):
                        continue
                    step_uses = step.get("uses")
                    if isinstance(step_uses, str):
                        step_name = step.get("name") or f"step #{idx}"
                        yield f"job:{job_id} / {step_name}", step_uses

    runs = document.get("runs")
    if isinstance(runs, dict):
        steps = runs.get("steps")
        if isinstance(steps, list):
            for idx, step in enumerate(steps, start=1):
                if not isinstance(step, dict):
                    continue
                step_uses = step.get("uses")
                if isinstance(step_uses, str):
                    step_name = step.get("name") or f"step #{idx}"
                    yield f"composite / {step_name}", step_uses


def discover_action_files(root: Path) -> list[Path]:
    files: list[Path] = []
    workflows_dir = root / ".github" / "workflows"
    if workflows_dir.is_dir():
        for pattern in ("*.yml", "*.yaml"):
            files.extend(workflows_dir.glob(pattern))

    actions_dir = root / ".github" / "actions"
    if actions_dir.is_dir():
        for pattern in ("action.yml", "action.yaml"):
            files.extend(actions_dir.rglob(pattern))

    return sorted(set(files))


def audit_file(path: Path) -> tuple[int, list[PinViolation]]:
    document = yaml.load(path.read_text(encoding="utf-8"), Loader=yaml.BaseLoader)
    checked = 0
    violations: list[PinViolation] = []
    for location, reference in _iter_uses_entries(document):
        checked += 1
        ok, reason = is_valid_uses_reference(reference)
        if not ok:
            violations.append(
                PinViolation(
                    path=path,
                    location=location,
                    reference=reference,
                    reason=reason,
                )
            )
    return checked, violations


def audit_repository(root: Path) -> tuple[int, int, list[PinViolation]]:
    files = discover_action_files(root)
    total_refs = 0
    violations: list[PinViolation] = []
    for path in files:
        checked, file_violations = audit_file(path)
        total_refs += checked
        violations.extend(file_violations)
    return len(files), total_refs, violations


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify all external GitHub Actions uses: references are pinned to 40-char SHAs."
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parents[2],
        help="Repository root containing .github/workflows and optional .github/actions.",
    )
    args = parser.parse_args(argv)
    root = args.root.resolve()

    file_count, total_refs, violations = audit_repository(root)
    if violations:
        print(
            f"ERROR: Found {len(violations)} unpinned GitHub Actions reference(s) "
            f"across {file_count} file(s):",
            file=sys.stderr,
        )
        for violation in violations:
            print(f"  - {violation.format(root)}", file=sys.stderr)
        return 1

    print(
        f"OK: Verified {total_refs} uses: reference(s) across {file_count} "
        f"workflow/action file(s); 0 unpinned external references."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
