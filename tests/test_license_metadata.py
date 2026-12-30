from __future__ import annotations

import hashlib
import json
import tomllib
from pathlib import Path

from tests.legacy_dashboard_paths import legacy_dashboard_relpath


ROOT = Path(__file__).resolve().parents[1]
APACHE_2_LICENSE_SHA256 = (
    "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
)


def _project_metadata(path: str | Path) -> dict[str, object]:
    resolved = path if isinstance(path, Path) else ROOT / path
    data = tomllib.loads(resolved.read_text(encoding="utf-8"))
    project = data.get("project")
    assert isinstance(project, dict)
    return project


def _is_apache_2_spdx(license_value: object) -> bool:
    if not isinstance(license_value, str):
        return False
    normalized = license_value.strip()
    if normalized == "Apache-2.0":
        return True
    if " OR " in normalized:
        return False
    parts = [part.strip() for part in normalized.split(" AND ")]
    return len(parts) > 1 and all(parts) and "Apache-2.0" in parts


def test_root_license_is_canonical_apache_2_with_historical_notices() -> None:
    license_bytes = (ROOT / "LICENSE").read_bytes()
    assert hashlib.sha256(license_bytes).hexdigest() == APACHE_2_LICENSE_SHA256

    historical_mit = (ROOT / "LICENSE-MIT").read_text(encoding="utf-8")
    notice = (ROOT / "NOTICE").read_text(encoding="utf-8")
    assert historical_mit.startswith(
        "MIT License\n\nCopyright (c) 2026 LoopX contributors"
    )
    assert "releases through v0.4.7 were distributed under the MIT License" in notice


def test_python_distributions_declare_apache_2() -> None:
    root_project = _project_metadata("pyproject.toml")
    assert root_project["license"] == "Apache-2.0"
    license_files = root_project["license-files"]
    assert isinstance(license_files, list)
    assert set(license_files) == {"LICENSE", "NOTICE", "LICENSE-MIT"}

    package_pyprojects = sorted((ROOT / "packages").glob("*/pyproject.toml"))
    assert package_pyprojects, "expected at least one Python package under packages/"

    missing_or_invalid: list[str] = []
    for project_file in package_pyprojects:
        extension_project = _project_metadata(project_file)
        license_value = extension_project.get("license")
        if not _is_apache_2_spdx(license_value):
            rel = project_file.relative_to(ROOT).as_posix()
            missing_or_invalid.append(f"{rel}: license={license_value!r}")

    assert not missing_or_invalid, (
        "Python packages under packages/ must declare Apache-2.0 "
        "(or an approved compound SPDX AND expression containing Apache-2.0): "
        + ", ".join(missing_or_invalid)
    )


def test_npm_workspace_metadata_declares_apache_2() -> None:
    package_dirs = ["apps/presentation/site"]
    legacy_dashboard = legacy_dashboard_relpath(ROOT)
    if (ROOT / legacy_dashboard / "package.json").is_file():
        package_dirs.append(legacy_dashboard)
    for package_dir in package_dirs:
        manifest = json.loads(
            (ROOT / package_dir / "package.json").read_text(encoding="utf-8")
        )
        lock = json.loads(
            (ROOT / package_dir / "package-lock.json").read_text(encoding="utf-8")
        )
        assert manifest["license"] == "Apache-2.0"
        assert lock["packages"][""]["license"] == "Apache-2.0"

    npm_package_manifests = sorted((ROOT / "packages").glob("*/package.json"))
    assert npm_package_manifests, "expected at least one npm package under packages/"

    missing_or_invalid: list[str] = []
    for manifest_path in npm_package_manifests:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        license_value = manifest.get("license")
        rel = manifest_path.relative_to(ROOT).as_posix()
        if not _is_apache_2_spdx(license_value):
            missing_or_invalid.append(f"{rel}: license={license_value!r}")
        lock_path = manifest_path.with_name("package-lock.json")
        if lock_path.is_file():
            lock = json.loads(lock_path.read_text(encoding="utf-8"))
            lock_license = lock.get("packages", {}).get("", {}).get("license")
            if not _is_apache_2_spdx(lock_license):
                lock_rel = lock_path.relative_to(ROOT).as_posix()
                missing_or_invalid.append(f"{lock_rel}: license={lock_license!r}")

    assert not missing_or_invalid, (
        "npm packages under packages/ must declare Apache-2.0 license metadata: "
        + ", ".join(missing_or_invalid)
    )


def test_public_docs_state_the_versioned_transition() -> None:
    licensing = (ROOT / "docs/project/licensing.md").read_text(encoding="utf-8")
    contributing = (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8")
    assert "beginning with `v0.4.8`" in licensing
    assert "through `v0.4.7`" in licensing
    assert "git commit -s" in contributing
    assert (
        (ROOT / "DCO")
        .read_text(encoding="utf-8")
        .startswith("Developer Certificate of Origin\nVersion 1.1")
    )
