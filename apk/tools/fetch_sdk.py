#!/usr/bin/env python3
"""Downloads the two official Android SDK archives needed by apk/build.ps1.

Only Python's standard library is used. The archives are verified against the
SHA-256 values below before they are extracted. Nothing is written inside apk/;
the destination defaults to the system temp directory.

Sources (tried in order, each through the available proxies):
  * https://dl.google.com/android/repository/<name>            (official)
  * https://mirrors.cloud.tencent.com/AndroidSDK/<name>        (fast in mainland China)
  * https://redirector.gvt1.com/edgedl/android/repository/<name> (Google CDN, slow fallback)

Usage:
  python apk/tools/fetch_sdk.py --dest %TEMP%\netlattice-android-tools [--proxy URL]
"""

import argparse
import hashlib
import os
import socket
import sys
import time
import urllib.error
import urllib.request
import zipfile

ARTIFACTS = [
    {
        "name": "platform-35_r02.zip",
        "sha256": "0988cacad01b38a18a47bac14a0695f246bc76c1b06c0eeb8eb0dc825ab0c8e0",
        "size": 64273788,
    },
    {
        "name": "build-tools_r35.0.1_windows.zip",
        "sha256": "79748cb4ab64b61fa678af21639985c7e394d874a4e31f082f4026d5c57e01a3",
        "size": 59876477,
    },
]

URL_TEMPLATES = [
    "https://dl.google.com/android/repository/{name}",
    "https://mirrors.cloud.tencent.com/AndroidSDK/{name}",
    "https://redirector.gvt1.com/edgedl/android/repository/{name}",
]

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
# Tencent's mirror answers its first request with a small EdgeOne JS challenge.
# These are the cookies that challenge computes (see repository notes); only sent
# to that mirror, where they are harmless for the other two hosts.
TENCENT_COOKIE = "__tst_status=493942494#; EO_Bot_Ssid=1505296384"


def log(message):
    print(message, flush=True)


def sha256_of(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def port_open(host, port):
    try:
        with socket.create_connection((host, port), timeout=0.6):
            return True
    except OSError:
        return False


def proxy_candidates(explicit):
    result = []
    if explicit:
        result.append(explicit)
    for env_name in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"):
        value = os.environ.get(env_name)
        if value and value not in result:
            result.append(value)
    local = "http://127.0.0.1:7897"
    if local not in result and port_open("127.0.0.1", 7897):
        result.append(local)
    if None not in result:
        result.append(None)  # direct connection, last resort
    return result


def opener_for(proxy):
    if proxy:
        return urllib.request.build_opener(
            urllib.request.ProxyHandler({"http": proxy, "https": proxy})
        )
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def download(url, destination, proxy):
    headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
    if "mirrors.cloud.tencent.com" in url:
        headers["Cookie"] = TENCENT_COOKIE
    request = urllib.request.Request(url, headers=headers)
    opener = opener_for(proxy)
    started = time.time()
    with opener.open(request, timeout=90) as response:
        total = int(response.headers.get("Content-Length") or 0)
        received = 0
        with open(destination, "wb") as handle:
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                handle.write(chunk)
                received += len(chunk)
        return received, total, time.time() - started


def extract(zip_path, destination):
    with zipfile.ZipFile(zip_path) as archive:
        archive.extractall(destination)


def locate_tools(root):
    android_jars = []
    d8_jars = []
    for base, _dirs, files in os.walk(root):
        if "android.jar" in files:
            android_jars.append(os.path.join(base, "android.jar"))
        if "d8.jar" in files:
            d8_jars.append(os.path.join(base, "d8.jar"))
    return android_jars, d8_jars


def fetch_artifact(artifact, destination, proxies):
    name = artifact["name"]
    path = os.path.join(destination, name)
    expected = artifact["sha256"]
    if os.path.exists(path):
        if sha256_of(path) == expected:
            log("[ok] %s already downloaded and verified" % name)
            return
        log("[warn] %s exists but hash differs; downloading again" % name)
        os.remove(path)

    errors = []
    for proxy in proxies:
        for template in URL_TEMPLATES:
            url = template.format(name=name)
            part = path + ".part"
            try:
                received, total, seconds = download(url, part, proxy)
                digest = sha256_of(part)
                if digest != expected:
                    raise ValueError(
                        "sha256 mismatch: got %s, expected %s" % (digest, expected)
                    )
                os.replace(part, path)
                log(
                    "[ok] %s via %s%s (%d bytes in %.1fs, sha256 verified)"
                    % (name, url, " proxy=" + proxy if proxy else " direct", received, seconds)
                )
                return
            except Exception as exc:  # noqa: BLE001 - report and try the next source
                errors.append("  %s via %s: %s" % (name, url, exc))
                try:
                    if os.path.exists(part):
                        os.remove(part)
                except OSError:
                    pass
    detail = "\n".join(errors[-6:])
    raise RuntimeError(
        "Could not download %s from any source. Tried proxies: %r\n%s"
        % (name, proxies, detail)
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dest",
        default=os.path.join(os.environ.get("TEMP", "."), "netlattice-android-tools"),
        help="tool directory (kept outside apk/)",
    )
    parser.add_argument("--proxy", default="", help="HTTP(S) proxy URL to try first")
    args = parser.parse_args()

    destination = os.path.abspath(args.dest)
    os.makedirs(destination, exist_ok=True)
    proxies = proxy_candidates(args.proxy)
    log("destination: %s" % destination)
    log("proxies tried in order: %r" % (proxies,))

    for artifact in ARTIFACTS:
        fetch_artifact(artifact, destination, proxies)

    # Extract only when the expected tools are not already present.
    android_jars, d8_jars = locate_tools(destination)
    if not android_jars or not d8_jars:
        for artifact in ARTIFACTS:
            path = os.path.join(destination, artifact["name"])
            log("[extract] %s" % artifact["name"])
            extract(path, destination)
        android_jars, d8_jars = locate_tools(destination)

    if not android_jars or not d8_jars:
        log("[error] extraction finished but android.jar / d8.jar were not found")
        return 1

    log("[ok] android.jar: %s" % android_jars[0])
    log("[ok] d8.jar:      %s" % d8_jars[0])
    log("Done. Now run: powershell -ExecutionPolicy Bypass -File apk\\build.ps1")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # noqa: BLE001 - top-level CLI error
        log("[error] %s" % error)
        sys.exit(1)
