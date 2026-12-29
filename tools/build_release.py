#!/usr/bin/env python3
"""Build and verify the NetLattice Clash KernelSU module ZIP.

Requires Python 3.9+ and a Go toolchain (set GO or put go on PATH), plus the
vendored assets in netlattice-clash/assets. Everything in the final module is
bundled offline; installation never downloads components.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
DIST = ROOT / "dist"
STAGE = DIST / "stage"  # replaced by a unique build directory in main()
BUILD = ROOT / "build"
ZIP_DATE = (2026, 1, 1, 0, 0, 0)

EXECUTABLE_FILES = {
    "customize.sh",
    "service.sh",
    "hotinstall.sh",
    "uninstall.sh",
    "bin/netlattice-clash",
    "bin/mihomo",
}

REQUIRED_ROOT_FILES = [
    "README.md",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
]


def fail(message: str) -> None:
    print(f"ERROR: {message}", file=sys.stderr)
    raise SystemExit(1)


def info(message: str) -> None:
    print(message, flush=True)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def read_module_version() -> tuple[str, int]:
    props = {}
    for line in (ROOT / "module" / "module.prop").read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            key, value = line.split("=", 1)
            props[key.strip()] = value.strip()
    version = props.get("version", "")
    if not version:
        fail("module/module.prop has no version")
    try:
        code = int(props.get("versionCode", ""))
    except ValueError:
        fail("module/module.prop has no numeric versionCode")
    paths_go = (ROOT / "src" / "paths.go").read_text(encoding="utf-8")
    match = re.search(r'Version\s*=\s*"([^"]+)"', paths_go)
    if not match:
        fail("cannot find Version constant in src/paths.go")
    if match.group(1) != version:
        fail(f"version mismatch: module.prop={version!r}, Go={match.group(1)!r}")
    return version, code


def find_go() -> Path:
    env_go = os.environ.get("GO")
    candidates = []
    if env_go:
        candidates.append(Path(env_go))
    candidates += [
        ROOT.parent / "tools" / "go" / "bin" / "go.exe",
        ROOT.parent / "tools" / "go" / "bin" / "go",
        Path("/usr/local/go/bin/go"),
        Path("/usr/bin/go"),
    ]
    which = shutil.which("go")
    if which:
        candidates.append(Path(which))
    for candidate in candidates:
        if candidate.exists() and candidate.is_file():
            return candidate.resolve()
    fail("Go toolchain not found. Set GO or install Go, or use the prebuilt dist ZIP.")
    raise AssertionError


def go_env(go_bin: Path) -> dict[str, str]:
    env = os.environ.copy()
    goroot = go_bin.parent.parent
    env["GOROOT"] = str(goroot)
    env["GOPATH"] = str(BUILD / "gopath")
    env["GOMODCACHE"] = str(BUILD / "gopath" / "pkg" / "mod")
    env["GOCACHE"] = str(BUILD / "gocache")
    env["GOFLAGS"] = "-mod=vendor"
    env["GOTOOLCHAIN"] = "local"
    env["CGO_ENABLED"] = "0"
    env["PATH"] = str(go_bin.parent) + os.pathsep + env.get("PATH", "")
    return env


def run_go(go_bin: Path, args: list[str], cwd: Path, env: dict[str, str]) -> None:
    cmd = [str(go_bin)] + args
    info("+ " + " ".join(cmd))
    result = subprocess.run(cmd, cwd=str(cwd), env=env)
    if result.returncode != 0:
        fail("command failed: " + " ".join(cmd))


def parse_sha256sums(path: Path) -> dict[str, str]:
    mapping: dict[str, str] = {}
    if not path.exists():
        return mapping
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) >= 2 and re.fullmatch(r"[0-9a-fA-F]{64}", parts[0]):
            name = parts[-1].lstrip("*")
            mapping[Path(name).name] = parts[0].lower()
    return mapping


def verify_checksum(path: Path, sums: dict[str, str]) -> None:
    expected = sums.get(path.name)
    if expected is None:
        info(f"  checksum: no entry for {path.name} in assets/SHA256SUMS (hash below)")
    else:
        actual = sha256_file(path)
        if actual != expected:
            fail(f"checksum mismatch for {path.name}: {actual} != {expected}")
        info(f"  checksum OK: {path.name} {actual}")
    info(f"  size: {path.name} {path.stat().st_size} bytes")


def elf_machine(path: Path) -> int:
    with path.open("rb") as f:
        header = f.read(20)
    if len(header) < 20 or header[:4] != b"\x7fELF":
        fail(f"not an ELF file: {path}")
    return struct.unpack("<H", header[18:20])[0]


def prepare_mihomo(sums: dict[str, str]) -> Path:
    binary = ASSETS / "mihomo"
    gz_candidates = sorted(ASSETS.glob("mihomo-android-arm64-v8-*.gz"))
    if not binary.exists():
        if len(gz_candidates) != 1:
            fail("assets/mihomo is missing and no unique Android arm64 .gz asset was found")
        gz = gz_candidates[0]
        verify_checksum(gz, sums)
        binary = BUILD / "mihomo"
        binary.parent.mkdir(parents=True, exist_ok=True)
        info(f"  decompressing {gz.name} -> {binary}")
        with gzip.open(gz, "rb") as src, binary.open("wb") as dst:
            shutil.copyfileobj(src, dst)
        os.chmod(binary, 0o755)
    verify_checksum(binary, sums)
    if elf_machine(binary) != 183:
        fail("assets/mihomo is not AArch64 (ELF e_machine != 183)")
    info("  ELF: AArch64")
    return binary


def prepare_jar() -> Path:
    jar = ASSETS / "network-policy-bridge.jar"
    if not jar.exists():
        fail("assets/network-policy-bridge.jar is missing")
    with zipfile.ZipFile(jar) as zf:
        names = set(zf.namelist())
        has_bridge = "io/github/magicnet/AppCatalogBridge.class" in names
        dex = zf.read("classes.dex") if "classes.dex" in names else b""
    if not has_bridge:
        if not dex:
            fail("network-policy-bridge.jar has neither AppCatalogBridge.class nor classes.dex")
        if b"io/github/magicnet/AppCatalogBridge" not in dex:
            fail("network-policy-bridge.jar classes.dex does not contain io/github/magicnet/AppCatalogBridge")
    info(f"  app catalog bridge OK: {jar.name} ({jar.stat().st_size} bytes, sha256 {sha256_file(jar)})")
    return jar


def copy_tree(src: Path, dst: Path, skip: set[str] | None = None) -> None:
    skip = skip or set()
    for item in src.rglob("*"):
        rel = item.relative_to(src)
        if any(part in skip for part in rel.parts):
            continue
        if item.is_dir():
            (dst / rel).mkdir(parents=True, exist_ok=True)
        else:
            (dst / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(item, dst / rel)


def build_zip(zip_path: Path, files: list[tuple[Path, str]]) -> None:
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for source, arcname in sorted(files, key=lambda item: item[1]):
            arcname = arcname.replace("\\", "/")
            if arcname.startswith("/") or ".." in Path(arcname).parts:
                fail(f"unsafe archive path: {arcname}")
            mode = 0o755 if arcname in EXECUTABLE_FILES or arcname.endswith("/") else 0o644
            zi = zipfile.ZipInfo(arcname, date_time=ZIP_DATE)
            zi.create_system = 3  # Unix
            zi.external_attr = (mode & 0xFFFF) << 16
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.flag_bits |= 0x800  # UTF-8 names
            with source.open("rb") as src, zf.open(zi, "w") as dst:
                shutil.copyfileobj(src, dst)


def main() -> int:
    global STAGE
    parser = argparse.ArgumentParser()
    parser.add_argument("--skip-tests", action="store_true", help="skip go test")
    args = parser.parse_args()

    version, version_code = read_module_version()
    info(f"Building NetLattice Clash {version} (versionCode {version_code})")
    BUILD.mkdir(parents=True, exist_ok=True)
    DIST.mkdir(parents=True, exist_ok=True)
    # OneDrive/cloud-backed directories on Windows can carry reparse-point
    # attributes that make shutil.rmtree fail. Use a fresh, unique staging
    # directory for every build instead of deleting a well-known one.
    # (Do not use tempfile.mkdtemp: on Windows Python it may create an ACL
    # that denies the current process access.)
    STAGE = BUILD / f"stage-{os.getpid()}-{int(time.time())}"
    STAGE.mkdir(parents=True, exist_ok=False)

    required_web = ["index.html", "app.js", "styles.css", "icon.png"]
    for name in required_web:
        if not (ROOT / "webui" / name).exists():
            fail(f"webui/{name} is missing")
    required_docs = REQUIRED_ROOT_FILES
    for name in required_docs:
        if not (ROOT / name).exists():
            fail(f"{name} is missing")
    for name in ["GPL-3.0.txt", "MagicNet-LICENSE.txt", "MPL-2.0.txt"]:
        if not (ASSETS / "licenses" / name).exists():
            fail(f"assets/licenses/{name} is missing")

    go_bin = find_go()
    env = go_env(go_bin)
    info(f"Go: {go_bin}")
    if not args.skip_tests:
        run_go(go_bin, ["test", "./..."], ROOT / "src", env)

    sums = parse_sha256sums(ASSETS / "SHA256SUMS")
    info("Checking assets:")
    mihomo = prepare_mihomo(sums)
    jar = prepare_jar()

    built_binary = BUILD / "netlattice-clash-linux-arm64"
    arm_env = env.copy()
    arm_env["GOOS"] = "linux"
    arm_env["GOARCH"] = "arm64"
    arm_env["CGO_ENABLED"] = "0"
    run_go(go_bin, ["build", "-trimpath", "-ldflags=-s -w", "-o", str(built_binary), "."], ROOT / "src", arm_env)
    if elf_machine(built_binary) != 183:
        fail("built controller is not AArch64")
    info(f"  controller ELF AArch64 OK, sha256 {sha256_file(built_binary)}")

    # Stage module root.
    for name in ["customize.sh", "service.sh", "hotinstall.sh", "uninstall.sh", "module.prop"]:
        shutil.copyfile(ROOT / "module" / name, STAGE / name)
    for name in REQUIRED_ROOT_FILES:
        shutil.copyfile(ROOT / name, STAGE / name)
    launcher_apk = ROOT / "apk" / "NetLatticeClashWebUI.apk"
    if not launcher_apk.is_file():
        fail("missing APK launcher: apk/NetLatticeClashWebUI.apk")
    shutil.copyfile(launcher_apk, STAGE / launcher_apk.name)
    (STAGE / "bin").mkdir()
    shutil.copyfile(built_binary, STAGE / "bin" / "netlattice-clash")
    shutil.copyfile(mihomo, STAGE / "bin" / "mihomo")
    version_file = ASSETS / "mihomo.version"
    if version_file.exists():
        shutil.copyfile(version_file, STAGE / "bin" / "mihomo.version")
    (STAGE / "libexec").mkdir()
    shutil.copyfile(jar, STAGE / "libexec" / "network-policy-bridge.jar")
    shutil.copytree(ROOT / "webui", STAGE / "webroot", ignore=shutil.ignore_patterns("*.md", ".DS_Store"))
    shutil.copytree(ASSETS / "licenses", STAGE / "LICENSES")
    if (ASSETS / "AppCatalogBridge.java").exists():
        shutil.copyfile(ASSETS / "AppCatalogBridge.java", STAGE / "LICENSES" / "AppCatalogBridge.java")
    if (ASSETS / "SHA256SUMS").exists():
        shutil.copyfile(ASSETS / "SHA256SUMS", STAGE / "LICENSES" / "SHA256SUMS")
    if (ROOT / "src" / "cacert.pem").exists():
        shutil.copyfile(ROOT / "src" / "cacert.pem", STAGE / "LICENSES" / "cacert.pem")

    # Ensure no prohibited/private files slipped into the stage.
    for private in ["settings.json", "base.yaml", ".env"]:
        if any(p.name == private for p in STAGE.rglob("*")):
            fail(f"private file leaked into stage: {private}")

    files = [(p, p.relative_to(STAGE).as_posix()) for p in STAGE.rglob("*") if p.is_file()]
    zip_path = DIST / f"NetLattice-Clash-{version}.zip"
    build_zip(zip_path, files)
    info(f"Created {zip_path} ({zip_path.stat().st_size} bytes)")
    zip_hash = sha256_file(zip_path)
    (DIST / f"{zip_path.name}.sha256").write_text(f"{zip_hash}  {zip_path.name}\n", encoding="utf-8")

    # Basic archive verification.
    with zipfile.ZipFile(zip_path) as zf:
        names = set(zf.namelist())
        expected = {
            "module.prop", "customize.sh", "service.sh", "hotinstall.sh", "uninstall.sh",
            "bin/netlattice-clash", "bin/mihomo", "libexec/network-policy-bridge.jar",
            "webroot/index.html", "webroot/app.js", "webroot/styles.css",
            "NetLatticeClashWebUI.apk",
            "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md",
        }
        missing = expected - names
        if missing:
            fail("ZIP missing required entries: " + ", ".join(sorted(missing)))
        for name in ["bin/netlattice-clash", "bin/mihomo", "customize.sh", "service.sh", "hotinstall.sh", "uninstall.sh"]:
            mode = (zf.getinfo(name).external_attr >> 16) & 0o777
            if not mode & stat.S_IXUSR:
                fail(f"ZIP entry is not executable: {name} ({oct(mode)})")
        if any(name.startswith("/") or ".." in Path(name).parts for name in names):
            fail("ZIP contains unsafe paths")

    report = {
        "product": "NetLattice Clash",
        "version": version,
        "versionCode": version_code,
        "built_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "zip": zip_path.name,
        "zip_bytes": zip_path.stat().st_size,
        "zip_sha256": zip_hash,
        "controller_sha256": sha256_file(STAGE / "bin" / "netlattice-clash"),
        "mihomo_sha256": sha256_file(STAGE / "bin" / "mihomo"),
        "jar_sha256": sha256_file(STAGE / "libexec" / "network-policy-bridge.jar"),
        "launcher_apk": "NetLatticeClashWebUI.apk",
        "launcher_apk_sha256": sha256_file(STAGE / "NetLatticeClashWebUI.apk"),
        "entries": len(files),
        "uncompressed_bytes": sum(p.stat().st_size for p in STAGE.rglob("*") if p.is_file()),
    }
    (DIST / "build-report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    info("Build report:")
    info(json.dumps(report, indent=2, ensure_ascii=False))
    # Best-effort cleanup; a cloud-sync placeholder may keep a lock on Windows.
    shutil.rmtree(STAGE, ignore_errors=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(130)
