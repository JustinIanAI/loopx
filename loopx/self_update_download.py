"""Bounded archive-installer download; never execute a partial response."""

from collections.abc import Callable, Mapping
import hashlib
import hmac
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time
from typing import Any
from urllib.parse import urlsplit

from .control_plane.content_digest import BARE_SHA256_PATTERN

TRUSTED_UPDATE_HOSTS: frozenset[str] = frozenset({
    "github.com",
    "api.github.com",
    "codeload.github.com",
    "raw.githubusercontent.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "loopx-project.github.io",
})
LOOPBACK_TEST_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "::1", "localhost"})
LOOPBACK_TEST_OVERRIDE_ENV = "LOOPX_ALLOW_INSECURE_LOOPBACK_TEST"


def is_loopback_http_test_enabled(env: Mapping[str, str] | None = None) -> bool:
    """Allow loopback plain-HTTP fixtures only behind an explicit opt-in flag."""
    source = os.environ if env is None else env
    return source.get(LOOPBACK_TEST_OVERRIDE_ENV) == "1"


def validate_trusted_https_url(url: str, *, allow_loopback_http: bool = False) -> str:
    """Validate that a remote installer/archive URL uses HTTPS on a trusted host."""
    if not isinstance(url, str) or not url or any(ch.isspace() or ord(ch) < 0x20 for ch in url):
        raise ValueError("Update URL must be a non-empty HTTPS URL without whitespace")
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower().rstrip(".")
    if not host or parsed.username or parsed.password or parsed.fragment:
        raise ValueError("Update URLs require HTTPS on a trusted host without embedded credentials")
    if parsed.scheme == "https":
        if host not in TRUSTED_UPDATE_HOSTS:
            raise ValueError("Update URL host is not in the trusted HTTPS allowlist")
        return url
    if parsed.scheme == "http" and allow_loopback_http and host in LOOPBACK_TEST_HOSTS:
        return url
    raise ValueError("Update URLs require HTTPS on a trusted host")


def normalize_sha256(digest: str | None, *, label: str = "SHA-256 digest") -> str:
    """Validate and normalize a 64-character hex SHA-256 digest."""
    if not isinstance(digest, str):
        raise ValueError(f"Missing expected {label}")
    normalized = digest.strip().lower()
    if not BARE_SHA256_PATTERN.fullmatch(normalized):
        raise ValueError(f"Malformed expected {label}; must be 64 hex characters")
    return normalized


def verify_sha256_bytes(
    data: bytes, expected_sha256: str | None, *, label: str = "downloaded artifact",
) -> str:
    """Verify raw bytes against an expected SHA-256 digest (fail closed)."""
    expected = normalize_sha256(expected_sha256, label=f"SHA-256 digest for {label}")
    actual = hashlib.sha256(data).hexdigest()
    if not hmac.compare_digest(actual, expected):
        raise ValueError(f"SHA-256 digest mismatch for {label}")
    return actual


def verify_sha256_file(
    path: Path, expected_sha256: str | None, *, label: str = "downloaded artifact",
) -> str:
    """Verify a file on disk against an expected SHA-256 digest (fail closed)."""
    expected = normalize_sha256(expected_sha256, label=f"SHA-256 digest for {label}")
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    actual = digest.hexdigest()
    if not hmac.compare_digest(actual, expected):
        raise ValueError(f"SHA-256 digest mismatch for {label}")
    return actual


def run_archive_installer(
    url: str, *, env: dict[str, str], timeout_seconds: int,
    progress: Callable[[str], None] = lambda _stage: None,
    expected_sha256: str | None = None,
) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
    deadline = time.monotonic() + timeout_seconds
    download_deadline = min(deadline, time.monotonic() + 60)
    observation: dict[str, Any] = {"stage": "installer_download", "attempts": []}
    allow_loopback_http = is_loopback_http_test_enabled(env)
    try:
        validated_url = validate_trusted_https_url(url, allow_loopback_http=allow_loopback_http)
        raw_expected = expected_sha256 if expected_sha256 is not None else env.get("LOOPX_EXPECTED_INSTALLER_SHA256")
        expected_digest = normalize_sha256(raw_expected, label="installer script SHA-256")
    except ValueError as exc:
        observation["validation_error"] = str(exc)
        return subprocess.CompletedProcess([], 2, "", str(exc)), observation
    is_loopback_http = allow_loopback_http and urlsplit(validated_url).scheme == "http"
    proto_args = (
        ["--proto", "=http,https", "--proto-redir", "=http,https"]
        if is_loopback_http
        else ["--proto", "=https", "--proto-redir", "=https", "--tlsv1.2"]
    )
    # Deliberately omit URLs, headers, bodies and raw curl errors: any of these
    # can carry proxy credentials or signed URL parameters.
    with TemporaryDirectory(prefix="loopx-update-") as raw:
        script = Path(raw) / "install.sh"
        script.touch(mode=0o600)
        code = 28
        for attempt in range(1, 4):
            progress(f"Downloading installer (attempt {attempt}/3)")
            remaining = download_deadline - time.monotonic()
            if remaining <= 0:
                break
            # Remove bytes from a failed transfer before the next attempt.
            script.write_bytes(b"")
            args = [
                "curl",
                "--silent",
                "--show-error",
                "--fail",
                "--location",
                *proto_args,
                "--connect-timeout",
                "10",
                "--max-time",
                str(min(20, remaining)),
                "--output",
                str(script),
                "--write-out",
                "%{http_code}",
                "--",
                validated_url,
            ]
            try:
                result = subprocess.run(
                    args,
                    text=True, encoding="utf-8", errors="replace",
                    capture_output=True,
                    env=env,
                    timeout=remaining,
                    check=False,
                )
                code = result.returncode
                status = (
                    int(result.stdout.strip()) if result.stdout.strip().isdigit() else 0
                )
            except subprocess.TimeoutExpired:
                code, status = 28, 0
            except OSError:
                code, status = 127, 0
            observation["attempts"].append(
                {"attempt": attempt, "curl_returncode": code, "http_status": status}
            )
            if code == 0 and 200 <= status < 300 and script.stat().st_size:
                try:
                    verify_sha256_file(script, expected_digest, label="installer script")
                except ValueError as exc:
                    script.write_bytes(b"")
                    observation["integrity_error"] = "sha256_mismatch"
                    return subprocess.CompletedProcess([], 1, "", str(exc)), observation
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    code = 28
                    break
                observation["stage"] = "installer_execution"
                progress("Waiting for source download, CLI install and workspace build")
                installer_env = dict(env)
                installer_env["LOOPX_INSTALLER_TIMEOUT_SECONDS"] = str(
                    max(1, int(remaining))
                )
                try:
                    if installer_env.get("LOOPX_UPDATE_EVENTS") == "1":
                        from .cli_commands.update_artifact import run_installer
                        return run_installer(["bash", str(script)], env=installer_env,
                            timeout=remaining, progress=progress), observation
                    return subprocess.run(["bash", str(script)], check=False, text=True,
                        encoding="utf-8", errors="replace", capture_output=True,
                        env=installer_env, timeout=remaining), observation
                except subprocess.TimeoutExpired:
                    return subprocess.CompletedProcess(
                        [],
                        124,
                        "",
                        "Installer execution timed out; it was not retried.",
                    ), observation
            # 403 can be transient at an edge/proxy; retry only within this
            # budget. Never change credentials, endpoint, or TLS verification.
            retryable = status in {403, 408, 429, 500, 502, 503, 504} or code in {
                5,
                6,
                7,
                18,
                28,
                35,
                52,
                55,
                56,
            }
            code = code or 22
            if not retryable or attempt == 3:
                break
            remaining = download_deadline - time.monotonic()
            if remaining <= 0:
                break
            time.sleep(min(attempt, remaining))
    return subprocess.CompletedProcess(
        [], code, "", "Installer download failed; see installer_download diagnostics."
    ), observation
