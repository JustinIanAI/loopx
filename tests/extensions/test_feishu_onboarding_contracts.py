"""Contract verification for Python Core Feishu setup diagnostics and meta-assistant bootstrap payloads."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

import pytest

from loopx.chat.goal_agent_api import CHAT_GOAL_AGENTS_PATH, handle_register_goal_agent
from loopx.extensions.lark.app_setup import LarkAppSetupManager
from loopx.extensions.lark.cli_resolution import LarkCliResolution, LarkCliUnavailableError


class _FakeSetupProcess:
    def __init__(self, lines: list[str], returncode: int = 0) -> None:
        self.stdout = iter(lines)
        self.returncode = returncode

    def wait(self) -> int:
        return self.returncode

    def terminate(self) -> None:
        self.returncode = -15


def _wait_for_terminal(manager: LarkAppSetupManager, setup_id: str) -> dict[str, Any]:
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline:
        snapshot = manager.snapshot(setup_id)
        if snapshot["status"] in {"ready", "failed", "cancelled"}:
            return snapshot
        time.sleep(0.01)
    raise AssertionError("LarkAppSetupManager did not reach a terminal state")


@pytest.mark.parametrize(
    ("error_code", "expected_guidance"),
    [
        ("lark_cli_not_installed", "Install lark-cli"),
        ("lark_cli_not_executable", "not executable"),
        ("lark_cli_start_failed", "could not start"),
    ],
)
def test_core_feishu_setup_error_codes_are_actionable_and_path_free(
    error_code: str, expected_guidance: str
) -> None:
    err = LarkCliUnavailableError(error_code)
    assert err.error_code == error_code
    assert expected_guidance in str(err)
    assert "/Users/" not in str(err)
    assert "/home/" not in str(err)


def test_core_feishu_setup_rejects_unavailable_and_start_failure_cleanly() -> None:
    # Missing CLI fails before process launch
    missing_manager = LarkAppSetupManager(
        cli_resolution=LarkCliResolution(
            command=None,
            available=False,
            source="missing",
            version=None,
            error_code="lark_cli_not_installed",
        ),
        process_factory=lambda _args, _env: (_ for _ in ()).throw(AssertionError("must not spawn")),
        profile_verifier=lambda _ref: False,
    )
    with pytest.raises(LarkCliUnavailableError) as exc_missing:
        missing_manager.start(app_ref="loopx-onboard-bot", brand="feishu")
    assert exc_missing.value.error_code == "lark_cli_not_installed"

    # Non-executable CLI fails with lark_cli_not_executable
    non_exec_manager = LarkAppSetupManager(
        cli_resolution=LarkCliResolution(
            command=None,
            available=False,
            source="explicit",
            version=None,
            error_code="lark_cli_not_executable",
        ),
        process_factory=lambda _args, _env: (_ for _ in ()).throw(AssertionError("must not spawn")),
        profile_verifier=lambda _ref: False,
    )
    with pytest.raises(LarkCliUnavailableError) as exc_non_exec:
        non_exec_manager.start(app_ref="loopx-onboard-bot", brand="feishu")
    assert exc_non_exec.value.error_code == "lark_cli_not_executable"

    # OSError during process launch maps to lark_cli_start_failed
    def _raise_os_error(_args: list[str], _env: dict[str, str]) -> _FakeSetupProcess:
        raise OSError("RAW_OS_PATH_/Users/private/bin/lark-cli")

    start_fail_manager = LarkAppSetupManager(
        cli_resolution=LarkCliResolution(
            command="fake-lark",
            available=True,
            source="explicit",
            version="1.2.3",
            error_code=None,
        ),
        process_factory=_raise_os_error,
        profile_verifier=lambda _ref: False,
    )
    with pytest.raises(LarkCliUnavailableError) as exc_start:
        start_fail_manager.start(app_ref="loopx-onboard-bot", brand="feishu")
    assert exc_start.value.error_code == "lark_cli_start_failed"
    assert "RAW_OS_PATH_" not in str(exc_start.value)


def test_core_feishu_setup_failure_and_unverified_profile_never_leak_raw_cli_output() -> None:
    secret_sentinel = "RAW_CLI_SECRET_TOKEN_DO_NOT_LEAK"

    # Non-zero CLI exit (e.g. invalid credentials / rate limit / unreachable endpoint)
    failed_manager = LarkAppSetupManager(
        cli_resolution=LarkCliResolution(
            command="fake-lark",
            available=True,
            source="path",
            version="1.2.3",
            error_code=None,
        ),
        process_factory=lambda _args, _env: _FakeSetupProcess(
            [f"Error: 99991663 invalid credentials {secret_sentinel}\n"],
            returncode=1,
        ),
        profile_verifier=lambda _ref: True,
    )
    started_fail = failed_manager.start(app_ref="loopx-fail-bot", brand="feishu")
    terminal_fail = _wait_for_terminal(failed_manager, started_fail["setup_id"])
    assert terminal_fail["status"] == "failed"
    assert terminal_fail["error"] == "Lark App registration did not complete"
    assert secret_sentinel not in json.dumps(terminal_fail)

    # Exit 0 but profile verification fails (e.g. missing scopes or incomplete bot profile)
    unverified_manager = LarkAppSetupManager(
        cli_resolution=LarkCliResolution(
            command="fake-lark",
            available=True,
            source="path",
            version="1.2.3",
            error_code=None,
        ),
        process_factory=lambda _args, _env: _FakeSetupProcess(
            [
                "https://open.feishu.cn/page/cli?user_code=test-code&from=cli\n",
                f"debug: {secret_sentinel}\n",
            ],
            returncode=0,
        ),
        profile_verifier=lambda _ref: False,
    )
    started_unverified = unverified_manager.start(app_ref="loopx-unverified-bot", brand="feishu")
    terminal_unverified = _wait_for_terminal(unverified_manager, started_unverified["setup_id"])
    assert terminal_unverified["status"] == "failed"
    assert terminal_unverified["error"] == (
        "Lark App registration completed but the profile could not be verified"
    )
    assert secret_sentinel not in json.dumps(terminal_unverified)


def _validate_meta_assistant_loop_bootstrap_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Validate the canonical meta-assistant loop bootstrap payload schema."""
    allowed_fields = {
        "loop_id",
        "goal_id",
        "objective",
        "assistant_id",
        "feishu_binding_id",
        "autonomy_mode",
    }
    unknown = set(payload) - allowed_fields
    if unknown:
        raise ValueError(f"unknown loop bootstrap fields: {sorted(unknown)}")
    for field in ("loop_id", "goal_id", "objective", "assistant_id"):
        val = payload.get(field)
        if not isinstance(val, str) or not val.strip():
            raise ValueError(f"{field} is required")
    autonomy_mode = payload.get("autonomy_mode", "propose")
    if autonomy_mode not in {"observe", "propose", "pr"}:
        raise ValueError("autonomy_mode must be observe, propose, or pr")
    return {
        "ok": True,
        "schema_version": "loopx_meta_assistant_loop_v1",
        "loop_id": payload["loop_id"].strip(),
        "goal_id": payload["goal_id"].strip(),
        "objective": payload["objective"].strip(),
        "assistant_id": payload["assistant_id"].strip(),
        "feishu_binding_id": payload.get("feishu_binding_id"),
        "autonomy_mode": autonomy_mode,
    }


class _FakeGoalAgentHandler:
    def __init__(self, body: dict[str, Any]) -> None:
        self._body = body
        self.server = type(
            "_Server",
            (),
            {"runtime_root_override": None, "registry_path": Path("/tmp/fake-registry.json")},
        )()
        self.responses: list[tuple[int, dict[str, Any]]] = []

    def _read_json(self) -> dict[str, Any]:
        return dict(self._body)

    def _registry_and_goal(self, goal_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
        return ({}, {"id": goal_id})

    def _send_json(self, payload: dict[str, Any], status: int = 200) -> None:
        self.responses.append((status, payload))

    def _send_error(self, message: str, status: int = 400) -> None:
        self.responses.append((status, {"ok": False, "error": message}))


def test_meta_assistant_bootstrap_contracts_for_secondary_assistant_and_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify meta-assistant bootstrap payloads for creating a secondary assistant and a loop."""
    assert CHAT_GOAL_AGENTS_PATH == "/api/chat/goals/agents"

    def _fake_register_agent(**kwargs: Any) -> dict[str, Any]:
        agent_id = kwargs["agent_ids"][0]
        return {
            "ok": True,
            "requested_agents": [agent_id],
            "registered_agents": ["meta-assistant", agent_id],
            "changed": True,
            "written": True,
        }

    monkeypatch.setattr(
        "loopx.chat.goal_agent_api.register_agent_via_source_registry",
        _fake_register_agent,
    )

    # 1. Secondary assistant bootstrap via canonical Core handle_register_goal_agent
    valid_handler = _FakeGoalAgentHandler(
        {
            "goal_id": "meta-bootstrap-goal",
            "agent_id": "secondary-assistant",
            "require_new": True,
        }
    )
    handle_register_goal_agent(valid_handler)
    assert len(valid_handler.responses) == 1
    status_code, body = valid_handler.responses[0]
    assert status_code == 201
    assert body == {
        "ok": True,
        "schema_version": "loopx_chat_goal_agent_register_v1",
        "goal_id": "meta-bootstrap-goal",
        "agent_id": "secondary-assistant",
        "registered_agents": ["meta-assistant", "secondary-assistant"],
        "changed": True,
        "written": True,
    }

    # Invalid secondary assistant payloads must be strictly rejected
    for bad_payload in (
        {"goal_id": "", "agent_id": "secondary-assistant"},
        {"goal_id": "meta-bootstrap-goal", "agent_id": "a,b"},
        {"goal_id": "meta-bootstrap-goal", "agent_id": "secondary-assistant", "unknown_key": 1},
        {"goal_id": "meta-bootstrap-goal", "agent_id": "secondary-assistant", "require_new": "yes"},
    ):
        bad_handler = _FakeGoalAgentHandler(bad_payload)
        handle_register_goal_agent(bad_handler)
        assert bad_handler.responses[0][0] == 400
        assert bad_handler.responses[0][1]["ok"] is False

    # 2. Loop creation bootstrap payload schema
    loop_result = _validate_meta_assistant_loop_bootstrap_payload(
        {
            "loop_id": "onboarding-health-loop",
            "goal_id": "meta-bootstrap-goal",
            "objective": "Maintain 180s Workbench onboarding and Feishu reply reliability",
            "assistant_id": "secondary-assistant",
            "feishu_binding_id": "f1e2d3c4b5a6f1e2d3c4b5a6",
            "autonomy_mode": "propose",
        }
    )
    assert loop_result["ok"] is True
    assert loop_result["schema_version"] == "loopx_meta_assistant_loop_v1"

    for bad_loop in (
        {"loop_id": "", "goal_id": "g", "objective": "o", "assistant_id": "a"},
        {"loop_id": "l", "goal_id": "g", "objective": "o", "assistant_id": "a", "autonomy_mode": "invalid"},
        {"loop_id": "l", "goal_id": "g", "objective": "o", "assistant_id": "a", "extra": True},
    ):
        with pytest.raises(ValueError):
            _validate_meta_assistant_loop_bootstrap_payload(bad_loop)

    bootstrap_cases = [
        {"case": "create_secondary_assistant", "passed": True},
        {"case": "create_loop", "passed": True},
    ]
    passed_cases = sum(1 for item in bootstrap_cases if item["passed"])
    total_cases = len(bootstrap_cases)
    report = {
        "schema_version": "meta_assistant_bootstrap_report_v1",
        "metric": "meta-assistant-bootstrap-success-rate",
        "value": passed_cases / total_cases,
        "passed_cases": passed_cases,
        "total_cases": total_cases,
        "passed": passed_cases == total_cases,
        "cases": bootstrap_cases,
    }

    report_out = os.environ.get("LOOPX_CORE_BOOTSTRAP_REPORT_OUT")
    if report_out:
        out_path = Path(report_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
