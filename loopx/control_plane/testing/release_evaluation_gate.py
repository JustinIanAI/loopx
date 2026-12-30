"""Source-checkout compatibility shim; canonical module lives in loopx.canary.release_evaluation_gate."""

from __future__ import annotations

from ...canary import release_evaluation_gate as _canonical
from ...canary.release_evaluation_gate import *  # noqa: F403


def __getattr__(name: str) -> object:
    return getattr(_canonical, name)
