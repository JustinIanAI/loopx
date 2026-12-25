#!/usr/bin/env bash
set -euo pipefail

# Bash 3.2 spools here-documents in /tmp even when TMPDIR points elsewhere.
repo_explicit="${LOOPX_REPO:+1}"
repo="${LOOPX_REPO:-loopx-project/loopx}"
ref_explicit="${LOOPX_REF:+1}"
ref="${LOOPX_REF:-stable}"
archive_url_override="${LOOPX_ARCHIVE_URL:-}"
archive_url="$archive_url_override"
python_bin="${LOOPX_PYTHON:-python3}"
installer_timeout_seconds="${LOOPX_INSTALLER_TIMEOUT_SECONDS:-}"
export LOOPX_REPO="$repo"
export LOOPX_REF="$ref"

need() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "loopx installer error: missing required command: $1" >&2
    exit 1
  fi
}

need curl
need "$python_bin"

if [[ -n "${LOOPX_RESOLVED_SOURCE_GIT_COMMIT:-}" \
  && ! "$LOOPX_RESOLVED_SOURCE_GIT_COMMIT" =~ ^[0-9a-fA-F]{40}$ ]]; then
  echo "loopx installer error: LOOPX_RESOLVED_SOURCE_GIT_COMMIT must be a full Git commit SHA" >&2
  exit 2
fi
if [[ -n "$installer_timeout_seconds" \
  && ! "$installer_timeout_seconds" =~ ^[1-9][0-9]*$ ]]; then
  echo "loopx installer error: LOOPX_INSTALLER_TIMEOUT_SECONDS must be a positive integer" >&2
  exit 2
fi

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/loopx-install.XXXXXX")"
cleanup() {
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

# Default snapshots use a verified, prebuilt runtime. Developer source builds
# remain explicit; a missing release never silently starts npm or a whole-repo
# download. The bootstrap is published beside this script over the same TLS
# origin. Its stdlib transport preserves the operator's proxy environment.
if [[ "${LOOPX_BUILD_FROM_SOURCE:-0}" != "1" && -z "$archive_url_override" ]]; then
  export LOOPX_UPDATE_REF_EXPLICIT="${ref_explicit:-0}"
  export LOOPX_UPDATE_REPO_EXPLICIT="${repo_explicit:-0}"
  expected_update_artifact_sha256="${LOOPX_EXPECTED_UPDATE_ARTIFACT_SHA256:-}"
  if [[ -z "$expected_update_artifact_sha256" || ! "$expected_update_artifact_sha256" =~ ^[0-9a-fA-F]{64}$ ]]; then
    echo "loopx installer error: missing or malformed LOOPX_EXPECTED_UPDATE_ARTIFACT_SHA256; refusing to execute unverified update-artifact.py" >&2
    exit 2
  fi
  update_artifact_url="https://loopx-project.github.io/loopx/update-artifact.py"
  curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 \
    --connect-timeout 10 --max-time 45 --retry 2 --retry-max-time 60 \
    -o "$tmp_dir/update-artifact.py" -- "$update_artifact_url"
  "$python_bin" -c '
from pathlib import Path
import hashlib
import hmac
import sys

expected = sys.argv[2].strip().lower()
digest = hashlib.sha256()
with Path(sys.argv[1]).open("rb") as handle:
    for chunk in iter(lambda: handle.read(1024 * 1024), b""):
        digest.update(chunk)
actual = digest.hexdigest()
if not hmac.compare_digest(actual, expected):
    raise SystemExit("loopx installer error: SHA-256 mismatch for update-artifact.py")
' "$tmp_dir/update-artifact.py" "$expected_update_artifact_sha256" </dev/null
  "$python_bin" "$tmp_dir/update-artifact.py"
  exit $?
fi

if [[ -z "$archive_url" ]]; then
  if [[ ! "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
    echo "loopx installer error: LOOPX_REPO must use GitHub owner/name syntax" >&2
    exit 2
  fi
  if [[ "$ref" =~ ^[0-9a-fA-F]{40}$ ]]; then
    # Immutable inputs need no branch-resolution service (or GitHub API quota).
    resolved_commit="$(printf '%s' "$ref" | tr '[:upper:]' '[:lower:]')"
    if [[ -n "${LOOPX_RESOLVED_SOURCE_GIT_COMMIT:-}" \
      && "$(printf '%s' "$LOOPX_RESOLVED_SOURCE_GIT_COMMIT" | tr '[:upper:]' '[:lower:]')" != "$resolved_commit" ]]; then
      echo "loopx installer error: resolved commit disagrees with the requested full SHA" >&2
      exit 2
    fi
  else
    commit_api_url="$("$python_bin" -c '
from urllib.parse import quote
import sys

repo, ref = sys.argv[1:]
owner, name = repo.split("/", 1)
owner, name, ref = (quote(part, safe="") for part in (owner, name, ref))
print(f"https://api.github.com/repos/{owner}/{name}/commits/{ref}")
' "$repo" "$ref" </dev/null
)"
    if ! curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 \
      --connect-timeout 10 --max-time 30 --retry 2 --retry-max-time 45 \
      -H 'Accept: application/vnd.github+json' \
      -H 'User-Agent: LoopX-installer' \
      -o "$tmp_dir/commit.json" -- "$commit_api_url"; then
      # Reuse an existing login when available; never request credentials or
      # fall back to a different branch. Keep both transport and capture bounded.
      echo "loopx installer: public commit lookup failed; trying existing GitHub CLI authentication" >&2
      "$python_bin" -c '
from pathlib import Path
import shutil
import subprocess
import sys
from urllib.parse import urlsplit

gh = shutil.which("gh")
if gh:
    try:
        with Path(sys.argv[2]).open("wb") as output:
            result = subprocess.run(
                [gh, "api", "--hostname", "github.com", urlsplit(sys.argv[1]).path],
                stdout=output, stderr=subprocess.DEVNULL, timeout=30, check=False,
            )
        if result.returncode == 0:
            raise SystemExit(0)
    except (OSError, subprocess.TimeoutExpired):
        pass
raise SystemExit("Commit lookup failed. Retry with LOOPX_REF=<verified full commit SHA>; "
                 "no runtime was installed and no alternate ref was selected.")
' "$commit_api_url" "$tmp_dir/commit.json" </dev/null
    fi
    resolved_commit="$("$python_bin" -c '
import json
import re
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    payload = json.load(handle)
sha = payload.get("sha")
if not isinstance(sha, str) or re.fullmatch(r"[0-9a-fA-F]{40}", sha) is None:
    raise SystemExit("GitHub commit response did not include a full SHA")
print(sha.lower())
' "$tmp_dir/commit.json" </dev/null
)"
  fi
  export LOOPX_RESOLVED_SOURCE_GIT_COMMIT="$resolved_commit"
  archive_url="https://codeload.github.com/$repo/tar.gz/$resolved_commit"
fi

archive_url_mode="$("$python_bin" -c '
import os
import sys
from urllib.parse import urlsplit

url = sys.argv[1]
allow_loopback = os.environ.get("LOOPX_ALLOW_INSECURE_LOOPBACK_TEST") == "1"
trusted_hosts = {
    "github.com",
    "api.github.com",
    "codeload.github.com",
    "raw.githubusercontent.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "loopx-project.github.io",
}
loopback_hosts = {"127.0.0.1", "::1", "localhost"}
if not url or any(ch.isspace() or ord(ch) < 0x20 for ch in url):
    raise SystemExit("loopx installer error: LOOPX_ARCHIVE_URL must be a valid HTTPS URL")
parsed = urlsplit(url)
host = (parsed.hostname or "").lower().rstrip(".")
if not host or parsed.username or parsed.password or parsed.fragment:
    raise SystemExit("loopx installer error: LOOPX_ARCHIVE_URL must not contain credentials or fragments")
if parsed.scheme == "https":
    if host not in trusted_hosts:
        raise SystemExit("loopx installer error: LOOPX_ARCHIVE_URL host is not in the trusted HTTPS allowlist")
    print("https")
elif parsed.scheme == "http" and allow_loopback and host in loopback_hosts:
    print("loopback_http")
else:
    raise SystemExit("loopx installer error: LOOPX_ARCHIVE_URL must use HTTPS on a trusted host")
' "$archive_url" </dev/null
)" || exit 2

expected_archive_sha256="${LOOPX_EXPECTED_ARCHIVE_SHA256:-}"
if [[ -z "$expected_archive_sha256" && -n "${LOOPX_RELEASE_MANIFEST:-}" ]]; then
  expected_archive_sha256="$("$python_bin" -c '
import json
from pathlib import Path
import sys

manifest = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
digest = manifest.get("sha256") or manifest.get("archive_sha256") or ""
if not isinstance(digest, str):
    digest = ""
print(digest.strip())
' "$LOOPX_RELEASE_MANIFEST" </dev/null
)" || exit 2
fi
if [[ -z "$expected_archive_sha256" || ! "$expected_archive_sha256" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "loopx installer error: missing or malformed LOOPX_EXPECTED_ARCHIVE_SHA256 (or release manifest sha256); refusing to install unverified archive" >&2
  exit 2
fi
expected_archive_sha256="$(printf '%s' "$expected_archive_sha256" | tr '[:upper:]' '[:lower:]')"
export LOOPX_ARCHIVE_URL="$archive_url"

archive_path="$tmp_dir/loopx.tar.gz"
extract_dir="$tmp_dir/extract"
mkdir -p "$extract_dir"

echo "loopx installer: downloading $archive_url" >&2
archive_deadline=$((SECONDS + ${installer_timeout_seconds:-150}))
archive_attempt=1
archive_max_attempts=3
archive_attempts_completed=0
archive_downloaded=0
last_curl_code=28
last_http_status=0
download_source_archive() {
  local curl_pid curl_result
  local -a proto_args=(--proto '=https' --proto-redir '=https' --tlsv1.2)
  if [[ "$archive_url_mode" == "loopback_http" ]]; then
    proto_args=(--proto '=http,https' --proto-redir '=http,https')
  fi
  local -a arguments=(--silent --show-error --fail --location
    "${proto_args[@]}"
    --connect-timeout 10 --max-time "$attempt_timeout"
    --continue-at - --write-out '%{http_code}' -o "$archive_path" -- "$archive_url")
  if [[ "${LOOPX_UPDATE_EVENTS:-0}" != "1" ]]; then
    curl "${arguments[@]}"
    return $?
  fi
  curl "${arguments[@]}" >"$tmp_dir/http-status" &
  curl_pid=$!
  while kill -0 "$curl_pid" 2>/dev/null; do
    if [[ -f "$archive_path" ]]; then
      local received
      received="$(wc -c <"$archive_path" | tr -d ' ')"
      printf 'LOOPX_UPDATE_EVENT {"stage":"download","received":%s,"total":null}\n' "$received" >&2
    fi
    sleep 2
  done
  if wait "$curl_pid"; then curl_result=0; else curl_result=$?; fi
  cat "$tmp_dir/http-status"
  return "$curl_result"
}
while [[ "$archive_attempt" -le "$archive_max_attempts" ]]; do
  remaining=$((archive_deadline - SECONDS))
  if [[ "$remaining" -le 0 ]]; then
    break
  fi
  attempt_timeout="$remaining"
  if [[ "$archive_attempt" -lt "$archive_max_attempts" ]]; then
    reserved_attempts=$((archive_max_attempts - archive_attempt))
    attempt_timeout=$((remaining - reserved_attempts))
    if [[ "$attempt_timeout" -gt 120 ]]; then
      attempt_timeout=120
    elif [[ "$attempt_timeout" -lt 1 ]]; then
      attempt_timeout=1
    fi
  fi
  archive_attempts_completed="$archive_attempt"
  resuming_archive=0
  if [[ -s "$archive_path" ]]; then
    resuming_archive=1
  fi
  if http_status="$(download_source_archive)"; then
    # curl can treat 416 as an already-complete resumed transfer. The local
    # partial file is not proof of that; recover by downloading it afresh.
    if [[ "$resuming_archive" -eq 1 && "$http_status" == 416 ]]; then
      last_curl_code=0
    else
      archive_downloaded=1
      break
    fi
  else
    last_curl_code=$?
  fi
  if [[ "$http_status" =~ ^[0-9]{3}$ ]]; then
    last_http_status="$http_status"
  else
    last_http_status=0
  fi
  retryable=0
  # Some servers/proxies ignore Range (200) or reject its offset (416).
  # curl reports these as 33, or 56 with HTTP 200, depending on its version.
  # Restart only a rejected resume; ordinary transfer failures keep partial
  # bytes. The restart uses the next attempt and the original deadline.
  if [[ "$resuming_archive" -eq 1 ]]; then
    case "$last_curl_code:$last_http_status" in
      33:*|56:200|22:416|0:416)
        rm -f "$archive_path"
        retryable=1
        echo "loopx installer: archive resume rejected; retrying a complete download within the remaining budget" >&2
        ;;
    esac
  fi
  case "$last_curl_code" in
    5|6|7|18|28|35|52|55|56)
      retryable=1
      ;;
    22)
      case "$last_http_status" in
        403|408|429|500|502|503|504)
          retryable=1
          ;;
      esac
      ;;
  esac
  if [[ "$retryable" -ne 1 ]]; then
    break
  fi
  archive_attempt=$((archive_attempt + 1))
done
if [[ "$archive_downloaded" -ne 1 ]]; then
  echo "loopx installer error: archive download failed after $archive_attempts_completed attempt(s) (curl $last_curl_code, HTTP $last_http_status)" >&2
  if [[ "$last_curl_code" -eq 0 ]]; then
    exit 1
  fi
  exit "$last_curl_code"
fi
archive_sha256="$("$python_bin" -c '
from pathlib import Path
import hashlib
import hmac
import sys

expected = sys.argv[2].strip().lower()
digest = hashlib.sha256()
with Path(sys.argv[1]).open("rb") as handle:
    for chunk in iter(lambda: handle.read(1024 * 1024), b""):
        digest.update(chunk)
actual = digest.hexdigest()
if not hmac.compare_digest(actual, expected):
    raise SystemExit("loopx installer error: downloaded archive SHA-256 mismatch")
print(actual)
' "$archive_path" "$expected_archive_sha256" </dev/null
)"
export LOOPX_ARCHIVE_SHA256="$archive_sha256"
# Safely validate and extract the compressed archive without links, traversal,
# absolute paths, or special file types.
"$python_bin" -c '
from pathlib import Path, PurePosixPath
import sys
import tarfile

archive = Path(sys.argv[1])
destination = Path(sys.argv[2]).resolve()
max_expanded = 1024 * 1024 * 1024
max_members = 100_000

try:
    with tarfile.open(archive, "r:gz") as source:
        members = source.getmembers()
        if len(members) > max_members or sum(member.size for member in members) > max_expanded:
            raise SystemExit("loopx installer error: archive exceeds safe extraction limits")
        for member in members:
            path = PurePosixPath(member.name)
            if (
                path.is_absolute()
                or ".." in path.parts
                or "\\" in member.name
                or ":" in member.name
                or not (member.isfile() or member.isdir())
            ):
                raise SystemExit(f"loopx installer error: archive contains unsafe entry: {member.name}")
            target = (destination / Path(*path.parts)).resolve()
            if target != destination and destination not in target.parents:
                raise SystemExit(f"loopx installer error: archive entry escapes destination: {member.name}")
        options = {"filter": "data"} if hasattr(tarfile, "data_filter") else {}
        source.extractall(destination, members=members, **options)
except (tarfile.TarError, EOFError, OSError) as exc:
    raise SystemExit(f"loopx installer error: archive extraction failed: {exc}")
' "$archive_path" "$extract_dir" </dev/null

repo_root="$(find "$extract_dir" -mindepth 1 -maxdepth 1 -type d -print -quit)"
if [[ -z "$repo_root" || ! -x "$repo_root/scripts/install-local.sh" ]]; then
  echo "loopx installer error: downloaded archive does not contain scripts/install-local.sh" >&2
  exit 1
fi

# The downloaded checkout is temporary. Install a stable release snapshot and
# skip the live canary symlink unless the caller explicitly overrides it.
export LOOPX_INSTALL_CANARY="${LOOPX_INSTALL_CANARY:-0}"
export LOOPX_PROMOTE_DEFAULT="${LOOPX_PROMOTE_DEFAULT:-1}"
export LOOPX_PROMOTION_MODE="${LOOPX_PROMOTION_MODE:-trusted_github_archive}"

"$repo_root/scripts/install-local.sh"
