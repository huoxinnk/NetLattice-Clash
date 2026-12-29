#!/usr/bin/env python3
"""Resumable, multi-source downloader for GitHub release assets (research helper).

GitHub release downloads were slow / reset on this build machine. This helper
streams with HTTP Range resume, rotates between the GitHub API asset endpoint
(302 -> release-assets.githubusercontent.com) and public mirrors, and checks the
expected size. Integrity is established separately by SHA256 (cross-checked
between independent sources) - see research/fetch_assets.py and SHA256SUMS.

Usage:
  python research/resilient_download.py <repo> <tag> <asset-name> <dest> [expected-size]
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) netlattice-clash-asset-fetch/1.0"
MIRRORS = [
    "https://gh-proxy.com/",
    "https://gh-proxy.org/",
    "https://ghfile.geekertao.top/",
    "https://ghproxy.net/",
]
CHUNK = 64 * 1024
STALL_SECONDS = 30
PER_SOURCE_SECONDS = 150
TOTAL_SECONDS = 1500


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def api_asset_url(repo: str, tag: str, name: str) -> tuple[str, dict]:
    req = urllib.request.Request(
        f"https://api.github.com/repos/{repo}/releases/tags/{tag}",
        headers={"User-Agent": UA, "Accept": "application/vnd.github+json"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        release = json.loads(r.read())
    for asset in release["assets"]:
        if asset["name"] == name:
            return asset["url"], asset
    raise SystemExit(f"asset {name} not found in {repo}@{tag}")


def source_list(repo: str, tag: str, name: str) -> tuple[list[tuple[str, str]], dict]:
    """Return (url, accept-header) sources, best first.

    The GitHub API asset URL returns JSON metadata unless Accept is
    application/octet-stream; with that header it 302s to the signed blob URL.
    """
    url, asset = api_asset_url(repo, tag, name)
    browser = asset["browser_download_url"]
    sources: list[tuple[str, str]] = [(m + browser, "*/*") for m in MIRRORS]
    sources.append((url, "application/octet-stream"))
    sources.append((browser, "*/*"))
    return sources, asset


def fetch_range(url: str, accept: str, part: Path, total: int, label: str) -> int:
    """Append bytes until `total` reached, returning bytes gained."""
    part.touch()
    gained = 0
    started = time.time()
    last_data = time.time()
    while True:
        have = part.stat().st_size
        if have >= total:
            return gained
        if time.time() - started > PER_SOURCE_SECONDS or time.time() - last_data > STALL_SECONDS:
            raise TimeoutError(f"stalled/slow at {have}/{total}")
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept, "Range": f"bytes={have}-"})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                mode = "ab"
                if resp.status == 200 and have > 0:
                    # Server ignored Range: restart from zero for this source.
                    log(f"  {label}: range ignored, restarting from 0")
                    part.write_bytes(b"")
                    have = 0
                    mode = "wb"
                elif resp.status not in (200, 206):
                    raise RuntimeError(f"HTTP {resp.status}")
                with part.open(mode) as out:
                    while True:
                        chunk = resp.read(CHUNK)
                        if not chunk:
                            break
                        out.write(chunk)
                        have += len(chunk)
                        gained += len(chunk)
                        last_data = time.time()
                        if have % (4 * 1024 * 1024) < CHUNK:
                            log(f"  {label}: {have}/{total} ({have * 100 // total}%)")
                        if have >= total:
                            break
            if part.stat().st_size >= total:
                return gained
        except Exception as e:  # connection reset etc.: keep bytes and reconnect via same source
            if time.time() - last_data > STALL_SECONDS or time.time() - started > PER_SOURCE_SECONDS:
                raise
            log(f"  {label}: reconnect after {type(e).__name__}: {str(e)[:80]}")
            time.sleep(1)
            last_data = time.time()


def download(repo: str, tag: str, name: str, dest: Path, expected: int | None = None) -> dict:
    dest.parent.mkdir(parents=True, exist_ok=True)
    sources, asset = source_list(repo, tag, name)
    total = expected or asset["size"]
    if asset["size"] != total:
        raise SystemExit(f"asset size {asset['size']} != expected {total}")
    part = dest.with_suffix(dest.suffix + ".part")
    # Clean stale partial from an earlier direct download only if it is not a prefix of a valid size.
    if part.exists() and part.stat().st_size > total:
        part.unlink()
    if part.exists():
        head = part.read_bytes()[:64].lstrip()
        if head.startswith(b"{") or head.startswith(b"["):
            log(f"discarding corrupt partial {part.name} (JSON metadata, not asset bytes)")
            part.unlink()
    deadline = time.time() + TOTAL_SECONDS
    attempt = 0
    while part.stat().st_size < total if part.exists() else True:
        if time.time() > deadline:
            raise SystemExit(f"timeout: {part.stat().st_size if part.exists() else 0}/{total}")
        for src, accept in sources:
            have = part.stat().st_size if part.exists() else 0
            if have >= total:
                break
            label = src.split("/")[2]
            attempt += 1
            log(f"source {label} from {have}/{total} (attempt {attempt})")
            try:
                fetch_range(src, accept, part, total, label)
            except Exception as e:
                log(f"  {label}: {type(e).__name__}: {str(e)[:100]}")
            if part.stat().st_size >= total:
                break
        if not part.exists() or part.stat().st_size < total:
            time.sleep(2)
    digest = sha256_file(part)
    os.replace(part, dest)
    log(f"done {dest.name} {total} bytes sha256={digest}")
    return {"url": asset["browser_download_url"], "api_asset_id": asset["id"], "size": total,
            "sha256": digest, "path": str(dest)}


if __name__ == "__main__":
    if len(sys.argv) < 5:
        print(__doc__)
        sys.exit(2)
    repo, tag, name, dest = sys.argv[1:5]
    expected = int(sys.argv[5]) if len(sys.argv) > 5 else None
    download(repo, tag, name, Path(dest), expected)
