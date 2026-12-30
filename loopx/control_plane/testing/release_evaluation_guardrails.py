"""Source-checkout compatibility shim; canonical module lives in loopx.canary.release_evaluation_guardrails."""

from __future__ import annotations

from ...canary import release_evaluation_guardrails as _canonical
from ...canary.release_evaluation_guardrails import *  # noqa: F403


def __getattr__(name: str) -> object:
    return getattr(_canonical, name)
