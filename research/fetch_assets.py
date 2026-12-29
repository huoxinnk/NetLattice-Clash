#!/usr/bin/env python3
"""Download the pinned NetLattice Clash release assets and record SHA256/sizes.

Pinned versions:
  * MetaCubeX/mihomo v1.19.36
      - mihomo-android-arm64-v8-v1.19.36.gz  -> assets/mihomo-android-arm64-v8-v1.19.36.gz (-> assets/mihomo)
      - mihomo-windows-amd64-v1.19.36.zip    -> research/ (research-only, never packaged)
      - version.txt                          -> research/mihomo-version.txt
  * LIghtJUNction/MagicNet v1.9.39
      - SHA256SUMS, build-source.json, components.json, package-sizes.json -> research/magicnet-release/
      - MagicNet-core.zip (fallback MagicNet-full.zip) -> extract libexec/network-policy-bridge.jar

Why the GitHub API asset endpoint: on the build machine plain
`https://github.com/<owner>/<repo>/releases/download/...` connections were reset
before a response (TLS/edge issue), while `api.github.com` + `Accept:
application/octet-stream` works (302 -> release-assets.githubusercontent.com).
The asset URL, id, size and release metadata are official GitHub API data; the
downloaded bytes are checked against the API-reported size and recorded SHA256.
The same asset was also fetched through an independent mirror to cross-check the
SHA256 (see research/download-manifest.json, field `mirror_crosscheck`).

Run:  python research/fetch_assets.py
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
ASSETS = PROJECT / "assets"
RESEARCH = PROJECT / "research"
UA = "netlattice-clash-asset-fetch/1.0"

MIHOMO_REPO = "MetaCubeX/mihomo"
MIHOMO_TAG = "v1.19.36"
MAGICNET_REPO = "LIghtJUNction/MagicNet"
MAGICNET_TAG = "v1.9.39"

# (repo, tag, asset name, destination, mirror base or None)
DOWNLOADS = [
    (MIHOMO_REPO, MIHOMO_TAG, "mihomo-android-arm64-v8-v1.19.36.gz", ASSETS / "mihomo-android-arm64-v8-v1.19.36.gz", "https://ghproxy.net/"),
    (MIHOMO_REPO, MIHOMO_TAG, "mihomo-windows-amd64-v1.19.36.zip", RESEARCH / "mihomo-windows-amd64-v1.19.36.zip", "https://ghproxy.net/"),
    (MIHOMO_REPO, MIHOMO_TAG, "version.txt", RESEARCH / "mihomo-version.txt", None),
    (MAGICNET_REPO, MAGICNET_TAG, "SHA256SUMS", RESEARCH / "magicnet-release" / "SHA256SUMS", None),
    (MAGICNET_REPO, MAGICNET_TAG, "build-source.json", RESEARCH / "magicnet-release" / "build-source.json", None),
    (MAGICNET_REPO, MAGICNET_TAG, "components.json", RESEARCH / "magicnet-release" / "components.json", None),
    (MAGICNET_REPO, MAGICNET_TAG, "package-sizes.json", RESEARCH / "magicnet-release" / "package-sizes.json", None),
    (MAGICNET_REPO, MAGICNET_TAG, "MagicNet-core.zip", RESEARCH / "magicnet-release" / "MagicNet-core.zip", "https://ghproxy.net/"),
]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def get_release(repo: str, tag: str) -> dict:
    release = fetch_json(f"https://api.github.com/repos/{repo}/releases/tags/{tag}")
    out = RESEARCH / f"{repo.split('/')[1]}-release.json"
    out.write_text(json.dumps(release, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return release


def stream_to(url: str, dest: Path, headers: dict, expected_size: int | None) -> tuple[str, int, int]:
    req = urllib.request.Request(url, headers=headers)
    tmp = dest.with_suffix(dest.suffix + ".part")
    h = hashlib.sha256()
    total = 0
    with urllib.request.urlopen(req, timeout=180) as resp, tmp.open("wb") as out:
        status = resp.status
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            out.write(chunk)
            h.update(chunk)
            total += len(chunk)
    if expected_size is not None and total != expected_size:
        tmp.unlink(missing_ok=True)
        raise SystemExit(f"size mismatch for {url}: got {total}, expected {expected_size}")
    os.replace(tmp, dest)
    return h.hexdigest(), total, status


def download_asset(repo: str, tag: str, asset: dict, dest: Path, mirror: str | None) -> dict:
    dest.parent.mkdir(parents=True, exist_ok=True)
    expected = asset["size"]
    if dest.exists() and dest.stat().st_size == expected:
        digest = sha256_file(dest)
        if dest.parent == ASSETS and (ASSETS / "SHA256SUMS").exists():
            # assets/SHA256SUMS is the final integrity pin; only reuse if it matches.
            sums = {}
            for line in (ASSETS / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
                parts = line.split(None, 1)
                if len(parts) == 2:
                    sums[parts[1].lstrip("*").strip()] = parts[0]
            if sums.get(dest.name) == digest:
                print(f"[reuse] {dest.relative_to(PROJECT)} ({expected} bytes, sha256 matches SHA256SUMS)")
                return {"url": asset["browser_download_url"], "path": str(dest.relative_to(PROJECT)),
                        "size": expected, "sha256": digest, "reused": True}
        else:
            print(f"[reuse] {dest.relative_to(PROJECT)} ({expected} bytes)")
            return {"url": asset["browser_download_url"], "path": str(dest.relative_to(PROJECT)),
                    "size": expected, "sha256": digest, "reused": True}

    print(f"[get]   {repo}@{tag} {asset['name']} ({expected} bytes) via GitHub API asset endpoint")
    started = time.time()
    direct_sha, total, status = stream_to(asset["url"], dest,
                                          {"User-Agent": UA, "Accept": "application/octet-stream"}, expected)
    print(f"[ok]    {dest.relative_to(PROJECT)} {total} bytes sha256={direct_sha} ({time.time()-started:.1f}s, HTTP {status})")
    record = {"url": asset["browser_download_url"], "api_asset_id": asset["id"],
              "api_asset_size": expected, "path": str(dest.relative_to(PROJECT)), "size": total,
              "sha256": direct_sha, "http_status": status}
    if mirror:
        print(f"[check] mirror {mirror} (independent copy, compare SHA256)")
        t2 = time.time()
        tmp = dest.with_suffix(dest.suffix + ".mirror.part")
        try:
            msha, mtotal, mstatus = stream_to(mirror + asset["browser_download_url"], tmp, {"User-Agent": UA}, expected)
            tmp.unlink(missing_ok=True)
            match = msha == direct_sha
            print(f"[{'match' if match else 'MISMATCH'}] mirror sha256={msha} ({time.time()-t2:.1f}s, HTTP {mstatus})")
            record["mirror_crosscheck"] = {"mirror": mirror, "sha256": msha, "size": mtotal, "match": match}
            if not match:
                raise SystemExit(f"mirror cross-check mismatch for {asset['name']}")
        except SystemExit:
            raise
        except Exception as e:  # mirror is only a bonus cross-check
            tmp.unlink(missing_ok=True)
            print(f"[warn] mirror cross-check failed: {e!r}")
            record["mirror_crosscheck"] = {"mirror": mirror, "error": repr(e)}
    return record


def main() -> int:
    releases = {
        (MIHOMO_REPO, MIHOMO_TAG): get_release(MIHOMO_REPO, MIHOMO_TAG),
        (MAGICNET_REPO, MAGICNET_TAG): get_release(MAGICNET_REPO, MAGICNET_TAG),
    }
    results = []
    for repo, tag, name, dest, mirror in DOWNLOADS:
        rel = releases[(repo, tag)]
        assets = {a["name"]: a for a in rel["assets"]}
        if name not in assets:
            raise SystemExit(f"asset {name} not found in {repo}@{tag}")
        results.append(download_asset(repo, tag, assets[name], dest, mirror))

    # Verify MagicNet assets against the release SHA256SUMS (official integrity evidence).
    sums_file = RESEARCH / "magicnet-release" / "SHA256SUMS"
    official = {}
    for line in sums_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split(None, 1)
        if len(parts) == 2:
            official[parts[1].lstrip("*").strip()] = parts[0]
    for item in results:
        name = Path(item["path"]).name
        if name in official:
            ok = official[name] == item["sha256"]
            print(f"[magicnet-sums] {name}: {'MATCH' if ok else 'MISMATCH'} ({item['sha256']})")
            if not ok:
                return 1

    manifest = RESEARCH / "download-manifest.json"
    manifest.write_text(json.dumps({
        "mihomo_repo": MIHOMO_REPO, "mihomo_tag": MIHOMO_TAG,
        "magicnet_repo": MAGICNET_REPO, "magicnet_tag": MAGICNET_TAG,
        "mihomo_release_has_checksum_asset": any(
            "sum" in a["name"].lower() or "sha" in a["name"].lower()
            for a in releases[(MIHOMO_REPO, MIHOMO_TAG)]["assets"]),
        "downloads": results,
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("manifest:", manifest)
    return 0


if __name__ == "__main__":
    sys.exit(main())
