"""Read-only primary guard facade for the TypeScript-owned shadow management journal.

Call under the writer's primary lock. This module never creates a binding,
repairs a journal, or consults the candidate provider during a primary write.
All journal, digest, binding, and manifest validation is delegated to
`shadow_management.ts` via `effect_runtime_result`.
"""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

from ..effect_runtime import effect_runtime_result

SHADOW_CAPTURE_PROFILE = "file_outbox_v1"


class ShadowManagementError(RuntimeError):
    """A typed management hold; callers must not swallow it as capture failure."""

    def __init__(self, code: str, message: str | None = None) -> None:
        super().__init__(message or code)
        self.code = code
        self.reason_code = code
        self.payload: dict[str, Any] = {"status": "blocked", "reason_code": code}


def shadow_management_directory(runtime_root: Path, goal_id: str) -> Path:
    digest = hashlib.sha256(goal_id.encode("utf-8")).hexdigest()[:16]
    return runtime_root / "authority-transition" / "file-v0" / f"shadow-management-{digest}"


def runtime_artifact_lock_target(runtime_root: Path, goal_id: str) -> Path:
    return shadow_management_directory(runtime_root, goal_id) / "runtime-artifacts"


def shadow_maintenance_lock_target(runtime_root: Path, goal_id: str) -> Path:
    return shadow_management_directory(runtime_root, goal_id) / "maintenance"


def shadow_management_state_path(runtime_root: Path, goal_id: str) -> Path:
    return shadow_management_directory(runtime_root, goal_id) / "state.json"


def _shadow_management_guard(
    action: str,
    runtime_root: Path,
    goal_id: str,
    *,
    binding: dict[str, Any] | None = None,
) -> dict[str, Any]:
    params: dict[str, Any] = {
        "action": action,
        "runtime_root": str(runtime_root),
        "goal_id": goal_id,
    }
    if binding is not None:
        params["binding"] = dict(binding)
    result = effect_runtime_result("coordination.shadow_management.guard", params)
    if not isinstance(result, dict):
        raise ShadowManagementError("shadow_management_state_invalid")
    if result.get("ok") is not True:
        code = str(result.get("code") or "shadow_management_state_invalid")
        message = str(result.get("message") or code)
        raise ShadowManagementError(code, message)
    return result


def read_shadow_management_state(runtime_root: Path, goal_id: str) -> dict[str, Any] | None:
    """Validate the closed local journal shape without performing any writes."""
    state = _shadow_management_guard("read_state", runtime_root, goal_id).get("state")
    return dict(state) if isinstance(state, dict) else None


def require_shadow_primary_write_allowed(runtime_root: Path, goal_id: str) -> dict[str, Any] | None:
    binding = _shadow_management_guard(
        "require_primary_write_allowed", runtime_root, goal_id
    ).get("binding")
    return dict(binding) if isinstance(binding, dict) else None


def read_shadow_bootstrap_source_path(
    runtime_root: Path, goal_id: str, binding: dict[str, Any],
) -> Path:
    """Read this lineage's immutable source path under the caller's source lock.

    This does not acquire maintenance, consult the provider, or repair files.
    Source contents can evolve; the bootstrap path remains the writer boundary.
    """
    source_path = _shadow_management_guard(
        "read_bootstrap_source_path",
        runtime_root,
        goal_id,
        binding=binding,
    ).get("source_path")
    if not isinstance(source_path, str) or not source_path:
        raise ShadowManagementError("shadow_management_manifest_invalid")
    return Path(source_path)


def read_shadow_capture_binding(runtime_root: Path, goal_id: str) -> dict[str, Any]:
    """Observational capture status; primary guards use the throwing API above."""
    capture = _shadow_management_guard(
        "read_capture_binding", runtime_root, goal_id
    ).get("capture")
    return dict(capture) if isinstance(capture, dict) else {
        "status": "hold",
        "reason_code": "shadow_management_state_invalid",
    }
