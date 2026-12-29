#!/usr/bin/env python3
"""Independent-mirror SHA256 cross-check for a downloaded release asset.

The mihomo v1.19.36 release publishes no checksum file. To strengthen the
integrity claim we fetch the same asset through a *different* mirror and
compare its SHA256 with the copy already pinned in assets/ (and with the size
reported by the GitHub release API).

Usage:
  python research/crosscheck_mirror.py <mirror-base> <browser-url> <expected-sha256> <expected-size> [dest-part]
"""

from __future__ import annotations

import hashlib
import os
import sys
import time
import urllib.request
from pathlib import Path

CHUNK = 256 * 1024


def main() -> int:
    base, browser_url, expected_sha, expected_size = sys.argv[1:5]
    expected_size = int(expected_size)
    dest = Path(sys.argv[5]) if len(sys.argv) > 5 else Path(__file__).resolve().parent / "tmp" / "mirror-crosscheck.bin"
    dest.parent.mkdir(parents=True, exist_ok=True)
    url = base + browser_url
    have = dest.stat().st_size if dest.exists() else 0
    if have > expected_size:
        dest.unlink()
        have = 0
    started = time.time()
    while have < expected_size:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 netlattice-clash-crosscheck/1.0",
                                                   "Range": f"bytes={have}-"})
        try:
            with urllib.request.urlopen(req, timeout=45) as resp:
                mode = "ab"
                if resp.status == 200 and have > 0:
                    dest.write_bytes(b"")
                    have = 0
                    mode = "wb"
                with dest.open(mode) as out:
                    while True:
                        chunk = resp.read(CHUNK)
                        if not chunk:
                            break
                        out.write(chunk)
                        have += len(chunk)
                        if have % (4 * 1024 * 1024) < CHUNK:
                            print(f"{have}/{expected_size} ({have * 100 // expected_size}%) "
                                  f"{have / max(time.time() - started, 0.1) / 1024:.0f} KB/s", flush=True)
        except Exception as e:
            print(f"reconnect after {type(e).__name__}: {str(e)[:100]}", flush=True)
            time.sleep(2)
            if time.time() - started > 900:
                return 1
    h = hashlib.sha256()
    with dest.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    digest = h.hexdigest()
    print(f"mirror={base}\nurl={url}\nsize={dest.stat().st_size}\nsha256={digest}")
    print("MATCH" if digest == expected_sha else f"MISMATCH expected={expected_sha}")
    return 0 if digest == expected_sha else 1


if __name__ == "__main__":
    sys.exit(main())
