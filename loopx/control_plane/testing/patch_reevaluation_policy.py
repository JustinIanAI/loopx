"""Source-checkout compatibility shim; canonical module lives in loopx.canary.patch_reevaluation_policy."""

from __future__ import annotations

from ...canary import patch_reevaluation_policy as _canonical
from ...canary.patch_reevaluation_policy import *  # noqa: F403


def __getattr__(name: str) -> object:
    return getattr(_canonical, name)
