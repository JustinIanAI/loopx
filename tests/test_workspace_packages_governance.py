from __future__ import annotations

import re
import tomllib
from pathlib import Path

import yaml  # type: ignore[import-untyped]
from packaging.requirements import Requirement


ROOT = Path(__file__).resolve().parents[1]
PACKAGES_DIR = ROOT / "packages"
PACKAGES_README = PACKAGES_DIR / "README.md"
PACKAGE_SMOKE_WORKFLOW = ROOT / ".github" / "workflows" / "package-smoke.yml"

# npm-managed packages whose smoke suites run in their own dedicated CI workflow
# rather than .github/workflows/package-smoke.yml.
NPM_MANAGED_SMOKE_PACKAGES: dict[str, str] = {
    "dsh-loopx-plugin": ".github/workflows/dsh-plugin.yml",
}

_README_PACKAGE_BULLET_RE = re.compile(
    r"^- \[`(?P<name>[^`]+)`\]\((?P<target>[^)]+)\)",
    re.MULTILINE,
)


def _discover_package_dirs() -> list[str]:
    return sorted(
        entry.name
        for entry in PACKAGES_DIR.iterdir()
        if entry.is_dir() and not entry.name.startswith(".") and entry.name != "__pycache__"
    )


def _root_pinned_setuptools_version() -> str:
    data = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    requires = data.get("build-system", {}).get("requires", [])
    assert isinstance(requires, list)
    for raw_req in requires:
        req = Requirement(str(raw_req))
        if req.name.lower() == "setuptools":
            for spec in req.specifier:
                if spec.operator == "==":
                    return spec.version
    raise AssertionError("Root pyproject.toml must pin an exact setuptools==<version>")


def _workflow_run_commands(workflow_path: Path) -> str:
    workflow = yaml.safe_load(workflow_path.read_text(encoding="utf-8"))
    assert isinstance(workflow, dict), f"{workflow_path} must parse as a YAML mapping"
    jobs = workflow.get("jobs")
    assert isinstance(jobs, dict), f"{workflow_path} must define a jobs mapping"

    commands: list[str] = []
    for job in jobs.values():
        if not isinstance(job, dict):
            continue
        steps = job.get("steps", [])
        if not isinstance(steps, list):
            continue
        for step in steps:
            if isinstance(step, dict) and isinstance(step.get("run"), str):
                commands.append(step["run"])
    return "\n".join(commands)


def test_packages_readme_lists_every_package_in_directory_order() -> None:
    actual_dirs = _discover_package_dirs()
    assert actual_dirs, "expected package directories under packages/"

    readme_text = PACKAGES_README.read_text(encoding="utf-8")
    listed_dirs = [match.group("name") for match in _README_PACKAGE_BULLET_RE.finditer(readme_text)]

    missing = sorted(set(actual_dirs) - set(listed_dirs))
    extra = sorted(set(listed_dirs) - set(actual_dirs))
    assert not missing and not extra, (
        f"packages/README.md index drift: missing={missing}, extra={extra}"
    )
    assert listed_dirs == actual_dirs, (
        "packages/README.md entries must be listed once each in directory order: "
        f"expected={actual_dirs}, actual={listed_dirs}"
    )


def test_pinned_setuptools_versions_match_root_pyproject() -> None:
    root_version = _root_pinned_setuptools_version()
    expected_pin = f"setuptools=={root_version}"

    package_pyprojects = sorted(PACKAGES_DIR.glob("*/pyproject.toml"))
    assert package_pyprojects, "expected Python packages under packages/"

    pinned_packages: list[str] = []
    drifted: list[str] = []
    for pyproject_path in package_pyprojects:
        data = tomllib.loads(pyproject_path.read_text(encoding="utf-8"))
        requires = data.get("build-system", {}).get("requires", [])
        assert isinstance(requires, list)
        for raw_req in requires:
            req = Requirement(str(raw_req))
            if req.name.lower() != "setuptools":
                continue
            exact_specs = [spec for spec in req.specifier if spec.operator == "=="]
            if not exact_specs:
                # Standalone packages using lower bounds (e.g., setuptools>=68 or >=69)
                # are intentionally allowed.
                continue
            rel = pyproject_path.relative_to(ROOT).as_posix()
            pinned_packages.append(rel)
            if len(exact_specs) != 1 or exact_specs[0].version != root_version:
                drifted.append(f"{rel}: found {raw_req!r}, expected {expected_pin!r}")

    assert pinned_packages, "expected at least one package with an exact setuptools== pin"
    assert not drifted, (
        f"Exact setuptools== pins under packages/ must match root {expected_pin}: "
        + ", ".join(drifted)
    )


def test_offline_package_smokes_are_wired_in_package_smoke_workflow() -> None:
    for pkg_name, workflow_relpath in NPM_MANAGED_SMOKE_PACKAGES.items():
        assert (PACKAGES_DIR / pkg_name).is_dir(), (
            f"Allowlisted npm-managed package does not exist: packages/{pkg_name}"
        )
        assert (ROOT / workflow_relpath).is_file(), (
            f"Allowlisted workflow for packages/{pkg_name} does not exist: {workflow_relpath}"
        )

    workflow_runs = _workflow_run_commands(PACKAGE_SMOKE_WORKFLOW)

    discovered_smokes = sorted(
        {
            *PACKAGES_DIR.glob("*/smoke/*_smoke.py"),
            *PACKAGES_DIR.glob("*/smoke/*.test.mjs"),
        }
    )
    assert discovered_smokes, "expected offline smoke scripts under packages/*/smoke/"

    unwired: list[str] = []
    for smoke_path in discovered_smokes:
        pkg_name = smoke_path.relative_to(PACKAGES_DIR).parts[0]
        if pkg_name in NPM_MANAGED_SMOKE_PACKAGES:
            continue
        rel = smoke_path.relative_to(ROOT).as_posix()
        if rel not in workflow_runs:
            unwired.append(rel)

    assert not unwired, (
        "Offline package smoke suites must be wired into "
        ".github/workflows/package-smoke.yml (or documented in "
        "NPM_MANAGED_SMOKE_PACKAGES): " + ", ".join(unwired)
    )
