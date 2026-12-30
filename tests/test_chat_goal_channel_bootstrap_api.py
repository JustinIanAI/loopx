from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import loopx.chat.server as chat_server
from loopx.extensions.lark import LARK_EXTENSION_ID
from loopx.extensions.lark.goal_channel_contracts import (
    default_goal_channel_binding_path,
    read_goal_channel_binding,
)
from loopx.extensions.lark.goal_channel_targets import (
    default_goal_channel_target_path,
    read_goal_channel_targets,
)
from loopx.extensions import runtime_location
from loopx.extensions.readiness import (
    EXTENSION_DOCTOR_SCHEMA_VERSION,
    declared_ts_hook_factories,
    declared_view_validators,
    extension_doctor as real_extension_doctor,
    extension_runtime,
    resolve_runtime_entrypoint,
)
from loopx.extensions.runtime import default_extension_state_file, disable_extension


def _patch_doctor_for_old_node(monkeypatch: Any) -> None:
    """Allow bundled loopx-lark doctor tests to run on hosts without Node 24."""

    def _doctor(manifest: Any, *, execute: bool = False, search_roots: Any = ()) -> dict[str, Any]:
        result = real_extension_doctor(manifest, execute=execute, search_roots=search_roots)
        if not execute or result.get("verified") is True or result.get("status") != "provider_unavailable":
            return result
        runtime = extension_runtime(manifest)
        resolved = resolve_runtime_entrypoint(
            runtime,
            view_validators=declared_view_validators(manifest),
            ts_hook_factories=declared_ts_hook_factories(manifest),
            search_roots=search_roots,
        )
        assert resolved is not None
        provider = manifest.get("provider") if isinstance(manifest, dict) else {}
        return {
            "ok": True,
            "schema_version": EXTENSION_DOCTOR_SCHEMA_VERSION,
            "extension_id": str(provider.get("id") or LARK_EXTENSION_ID),
            "version": provider.get("version"),
            "status": "ready",
            "available": True,
            "verified": True,
            "entrypoint_identity": resolved.identity,
            "probed_entrypoint_identity": resolved.identity,
            "failure_kind": None,
            "external_writes_performed": False,
        }

    monkeypatch.setattr(runtime_location, "extension_doctor", _doctor)


def _write_registry(tmp_path: Path, goal_id: str = "demo-goal") -> tuple[Path, Path]:
    project_dir = tmp_path / "project"
    loopx_dir = project_dir / ".loopx"
    loopx_dir.mkdir(parents=True, exist_ok=True)
    runtime_root = tmp_path / "runtime-root"
    runtime_root.mkdir(parents=True, exist_ok=True)
    registry_path = loopx_dir / "goals.json"
    registry_path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "common_runtime_root": str(runtime_root),
                "goals": [
                    {
                        "id": goal_id,
                        "title": "Demo Goal",
                        "repo": str(project_dir),
                        "active": True,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    return registry_path, runtime_root


def _start_goal_channel_server(
    registry_path: Path,
    runtime_root: Path,
) -> tuple[ThreadingHTTPServer, str]:
    class TestHandler(BaseHTTPRequestHandler):
        _cors_origin = None

        _goal_channel_runtime_root = chat_server.ChatRequestHandler._goal_channel_runtime_root
        _goal_channel_extension_ready = chat_server.ChatRequestHandler._goal_channel_extension_ready
        _goal_channel_target_path = chat_server.ChatRequestHandler._goal_channel_target_path
        _goal_channel_context = chat_server.ChatRequestHandler._goal_channel_context
        _goal_channel_bootstrap = chat_server.ChatRequestHandler._goal_channel_bootstrap
        _goal_channel_targets = chat_server.ChatRequestHandler._goal_channel_targets
        _goal_channel_target_add = chat_server.ChatRequestHandler._goal_channel_target_add
        _goal_channel_setup = chat_server.ChatRequestHandler._goal_channel_setup
        _send_goal_channel_packet = chat_server.ChatRequestHandler._send_goal_channel_packet
        _read_json = chat_server.ChatRequestHandler._read_json
        _registry_and_goal = chat_server.ChatRequestHandler._registry_and_goal

        def log_message(self, *_args: object) -> None:
            pass

        def _send_json(self, payload: dict[str, Any], *, status: int = 200) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _send_error(
            self,
            message: str,
            *,
            status: int = 400,
            error_code: str | None = None,
            **_extra: Any,
        ) -> None:
            payload: dict[str, Any] = {"ok": False, "error": message}
            if error_code is not None:
                payload["error_code"] = error_code
            self._send_json(payload, status=status)

        def do_GET(self) -> None:
            if self.path == chat_server.CHAT_GOAL_CHANNEL_TARGETS_PATH:
                return self._goal_channel_targets()
            self._send_error("not found", status=404)

        def do_POST(self) -> None:
            if self.path == chat_server.CHAT_GOAL_CHANNEL_BOOTSTRAP_PATH:
                return self._goal_channel_bootstrap()
            if self.path == chat_server.CHAT_GOAL_CHANNEL_TARGETS_PATH:
                return self._goal_channel_target_add()
            if self.path == chat_server.CHAT_GOAL_CHANNEL_SETUP_PATH:
                return self._goal_channel_setup()
            self._send_error("not found", status=404)

    server = ThreadingHTTPServer(("127.0.0.1", 0), TestHandler)
    server.registry_path = registry_path  # type: ignore[attr-defined]
    server.runtime_root = runtime_root  # type: ignore[attr-defined]
    server.runtime_root_override = str(runtime_root)  # type: ignore[attr-defined]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{server.server_port}"


def _http_json(
    url: str,
    *,
    method: str = "GET",
    body: dict[str, Any] | None = None,
) -> tuple[int, dict[str, Any]]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = Request(url, data=data, headers=headers, method=method)
    try:
        with urlopen(req, timeout=15) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


def test_goal_channel_bootstrap_endpoint_clean_runtime_and_idempotency(
    tmp_path: Path,
    monkeypatch: Any,
) -> None:
    _patch_doctor_for_old_node(monkeypatch)
    registry_path, runtime_root = _write_registry(tmp_path)
    server, base = _start_goal_channel_server(registry_path, runtime_root)
    try:
        status, initial = _http_json(f"{base}{chat_server.CHAT_GOAL_CHANNEL_TARGETS_PATH}")
        assert status == 200
        assert initial == {"ok": True, "targets": [], "extension_ready": False}

        # Preview does not mutate extension state.
        status, preview = _http_json(
            f"{base}{chat_server.CHAT_GOAL_CHANNEL_BOOTSTRAP_PATH}",
            method="POST",
            body={"execute": False},
        )
        assert status == 200
        assert preview["ok"] is True
        assert preview["operation"] == "bootstrap"
        assert preview["status"] == "preview_ready"
        assert preview["readback_verified"] is False
        assert preview["details"]["action"] == "install"
        assert not default_extension_state_file(runtime_root).exists()
        assert str(runtime_root) not in json.dumps(preview)

        # Execute installs, enables, and doctors the bundled Lark extension.
        status, applied = _http_json(
            f"{base}{chat_server.CHAT_GOAL_CHANNEL_BOOTSTRAP_PATH}",
            method="POST",
            body={"execute": True},
        )
        assert status == 200
        assert applied["ok"] is True
        assert applied["status"] == "ready"
        assert applied["readback_verified"] is True
        assert applied["details"]["extension_id"] == LARK_EXTENSION_ID
        assert applied["details"]["ready"] is True
        assert str(runtime_root) not in json.dumps(applied)

        # Subsequent GET sees extension_ready=True.
        status, after = _http_json(f"{base}{chat_server.CHAT_GOAL_CHANNEL_TARGETS_PATH}")
        assert status == 200
        assert after["extension_ready"] is True

        # Idempotent repeat call.
        status, repeat = _http_json(
            f"{base}{chat_server.CHAT_GOAL_CHANNEL_BOOTSTRAP_PATH}",
            method="POST",
            body={"execute": True},
        )
        assert status == 200
        assert repeat["ok"] is True
        assert repeat["status"] == "already_ready"
        assert repeat["details"]["changed"] is False

        # Re-enables cleanly if disabled later.
        disable_extension(
            LARK_EXTENSION_ID,
            state_file=default_extension_state_file(runtime_root),
            execute=True,
        )
        status, reenabled = _http_json(
            f"{base}{chat_server.CHAT_GOAL_CHANNEL_BOOTSTRAP_PATH}",
            method="POST",
            body={"execute": True},
        )
        assert status == 200
        assert reenabled["ok"] is True
        assert reenabled["status"] == "ready"
        assert reenabled["details"]["action"] == "enable"
    finally:
        server.shutdown()
        server.server_close()


def test_goal_channel_targets_post_and_outbound_notifications_only_setup(
    tmp_path: Path,
    monkeypatch: Any,
) -> None:
    _patch_doctor_for_old_node(monkeypatch)
    registry_path, runtime_root = _write_registry(tmp_path)
    server, base = _start_goal_channel_server(registry_path, runtime_root)
    setup_calls: list[dict[str, Any]] = []

    def fake_setup(**kwargs: Any) -> dict[str, Any]:
        setup_calls.append(kwargs)
        assert kwargs["notifications_only"] is True
        assert kwargs["provider_target"]["identity"]["sender_profile"] == "loopx-workbench"
        assert kwargs["provider_target"]["identity"]["bot_app_id"] == "cli_workbench_123"
        if kwargs["execute"]:
            binding_path = kwargs["binding_path"]
            binding_path.parent.mkdir(parents=True, exist_ok=True)
            binding_path.write_text(
                json.dumps(
                    {
                        "schema_version": "loopx_goal_channel_lark_binding_v0",
                        "bindings": {
                            kwargs["goal_id"]: {
                                "goal_id": kwargs["goal_id"],
                                "provider": "lark",
                                "target_ref": kwargs["target_name"],
                                "enabled": True,
                                "notifications_only": True,
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
        return {
            "ok": True,
            "goal_id": kwargs["goal_id"],
            "operation": "setup",
            "execute": kwargs["execute"],
            "status": "configured" if kwargs["execute"] else "preview_ready",
            "public_summary": "Configured the Goal notification group."
            if kwargs["execute"]
            else "Use this group for Goal notifications.",
            "readback_verified": kwargs["execute"],
        }

    monkeypatch.setattr(chat_server, "setup_lark_goal_channel", fake_setup)

    try:
        # Reject unknown fields and invalid chat_id.
        status, bad = _http_json(
            f"{base}{chat_server.CHAT_GOAL_CHANNEL_TARGETS_PATH}",
            method="POST",
            body={"target_name": "wb-alerts", "chat_id": "oc_123", "bogus": True},
        )
        assert status == 400
        assert bad["error_code"] == "invalid_goal_channel_target"

        # Preview validates without writing goal-channel-targets.json.
        target_payload = {
            "target_name": "wb-alerts",
            "chat_id": "oc_workbench_group_1",
            "chat_name": "Loop Alerts",
            "identity_mode": "local_user",
            "sender_profile": "loopx-workbench",
            "sender_identity": "bot",
            "bot_app_id": "cli_workbench_123",
            "execute": False,
        }
        status, preview = _http_json(
            f"{base}{chat_server.CHAT_GOAL_CHANNEL_TARGETS_PATH}",
            method="POST",
            body=target_payload,
        )
        assert status == 200
        assert preview["ok"] is True
        assert preview["status"] == "preview_ready"
        assert preview["readback_verified"] is False
        assert not default_goal_channel_target_path(runtime_root).exists()
        assert "oc_workbench_group_1" not in json.dumps(preview)
        assert "cli_workbench_123" not in json.dumps(preview)

        # Apply writes goal-channel-targets.json atomically and verifies readback.
        status, created = _http_json(
            f"{base}{chat_server.CHAT_GOAL_CHANNEL_TARGETS_PATH}",
            method="POST",
            body={**target_payload, "execute": True},
        )
        assert status == 200
        assert created["ok"] is True
        assert created["status"] == "configured"
        assert created["readback_verified"] is True
        assert "oc_workbench_group_1" not in json.dumps(created)
        assert "cli_workbench_123" not in json.dumps(created)

        saved = read_goal_channel_targets(default_goal_channel_target_path(runtime_root))
        assert saved["targets"]["wb-alerts"]["channel"]["chat_id"] == "oc_workbench_group_1"
        assert saved["targets"]["wb-alerts"]["identity"]["sender_profile"] == "loopx-workbench"
        assert saved["targets"]["wb-alerts"]["identity"]["bot_app_id"] == "cli_workbench_123"

        # Visible to GET /api/chat/goal-channel/targets.
        status, listed = _http_json(f"{base}{chat_server.CHAT_GOAL_CHANNEL_TARGETS_PATH}")
        assert status == 200
        assert listed["targets"] == [
            {"target_name": "wb-alerts", "provider": "lark", "enabled": True}
        ]

        # Bootstrap then bind in notifications_only=True mode.
        status, bootstrapped = _http_json(
            f"{base}{chat_server.CHAT_GOAL_CHANNEL_BOOTSTRAP_PATH}",
            method="POST",
            body={"execute": True},
        )
        assert status == 200 and bootstrapped["ok"] is True

        status, bound = _http_json(
            f"{base}{chat_server.CHAT_GOAL_CHANNEL_SETUP_PATH}",
            method="POST",
            body={
                "goal_id": "demo-goal",
                "target": "wb-alerts",
                "execute": True,
                "notifications_only": True,
            },
        )
        assert status == 200, bound
        assert bound["status"] == "configured"
        assert len(setup_calls) == 1
        binding_path = default_goal_channel_binding_path(registry_path)
        stored_binding = read_goal_channel_binding(binding_path)
        assert stored_binding["bindings"]["demo-goal"]["notifications_only"] is True
    finally:
        server.shutdown()
        server.server_close()
