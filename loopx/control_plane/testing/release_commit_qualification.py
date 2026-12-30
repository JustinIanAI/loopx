"""Source-checkout compatibility shim; canonical module lives in loopx.canary.release_commit_qualification."""

from __future__ import annotations

from ...canary import release_commit_qualification as _canonical
from ...canary.release_commit_qualification import *  # noqa: F403
from ...canary.release_commit_qualification import __all__ as __all__


def __getattr__(name: str) -> object:
    return getattr(_canonical, name)
