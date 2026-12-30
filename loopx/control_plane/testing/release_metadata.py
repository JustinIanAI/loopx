"""Source-checkout compatibility shim; canonical module lives in loopx.canary.release_metadata."""

from __future__ import annotations

from pathlib import Path
import runpy

if __package__:
    from ...canary.release_metadata import (
        checkout_release_metadata as checkout_release_metadata,
        read_release_json as read_release_json,
        release_payload_digest as release_payload_digest,
    )
else:
    _CANONICAL = runpy.run_path(
        str(Path(__file__).resolve().parents[2] / "canary" / "release_metadata.py")
    )
    checkout_release_metadata = _CANONICAL["checkout_release_metadata"]
    read_release_json = _CANONICAL["read_release_json"]
    release_payload_digest = _CANONICAL["release_payload_digest"]

__all__ = [
    "checkout_release_metadata",
    "read_release_json",
    "release_payload_digest",
]
