# Third-party notices / 第三方组件声明

NetLattice Clash is an independent project. It is not affiliated with or endorsed
by the MagicNet upstream maintainers, MetaCubeX, or the KernelSU project.

## MagicNet

- Project: **MagicNet** — https://github.com/LIghtJUNction/MagicNet
- Android implementation: https://github.com/LIghtJUNction/magicnet-android
- License: MIT — Copyright (c) 2025 LIghtJUNction
- License text: [LICENSES/MagicNet-LICENSE.txt](LICENSES/MagicNet-LICENSE.txt)
- What we reuse:
  - Initial visual design inspiration (warm ivory paper, ink, console layout).
    The WebUI is a new, dependency-free implementation, not a copy of the
    upstream Vue application; the current ice-blue accent, lattice icon and
    all later UI work are original to NetLattice Clash.
  - `AppCatalogBridge.java` and its compiled form inside
    `network-policy-bridge.jar` (release `v1.9.39`). The jar is a DEX jar
    containing `classes.dex`; the class `io.github.magicnet.AppCatalogBridge`
    is executed through `/system/bin/app_process` to read installed-app labels.
- Source snapshot of the reused Java bridge is included at
  `LICENSES/AppCatalogBridge.java`; the jar and its checksum are recorded in
  `assets/SHA256SUMS`.

## Mihomo (Clash Meta)

- Project: **MetaCubeX/mihomo** — https://github.com/MetaCubeX/mihomo
- Version: **v1.19.36**
- Release: https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.36
- License: **GNU General Public License v3.0**
- License text: [LICENSES/GPL-3.0.txt](LICENSES/GPL-3.0.txt)
- Bundled binary: `bin/mihomo` (Android arm64-v8a; built upstream from tag
  `v1.19.36`). Upstream release asset:
  `mihomo-android-arm64-v8-v1.19.36.gz`.
- Corresponding source: the upstream source archive for tag `v1.19.36` is
  included at `LICENSES/mihomo-v1.19.36-source.zip`; it can also be obtained
  from the release tag above. Build instructions are in the upstream repository
  (`go build` with the release's Go version). Mihomo remains under GPL-3.0;
  this project's own code and MIT-licensed components are separate works.

## Go runtime

- Project: https://go.dev/
- License: BSD-3-Clause. Copyright The Go Authors.
- License text: `LICENSES/Go-LICENSE.txt`; patents grant:
  `LICENSES/Go-PATENTS.txt`.
- The Go runtime is statically linked into `bin/netlattice-clash`.

## gopkg.in/yaml.v3

- Project: https://github.com/go-yaml/yaml
- Version: v3.0.1
- License: MIT / Apache-2.0 (see the vendored `LICENSE`).
- License text: `LICENSES/yaml.v3-LICENSE.txt`.
- Statically linked into `bin/netlattice-clash`; source is vendored under
  `src/vendor/gopkg.in/yaml.v3/`.

## certifi CA bundle

- Project: **certifi** — https://github.com/certifi/python-certifi
- Version: 2026.6.17 (CA bundle: 118 certificates, SHA-256
  `bbc7e9c01d7551bb8a159b5dedd989b8ee3ce105aff522b68eb1b01bf854cab0`)
- License: **Mozilla Public License 2.0 (MPL-2.0)**.
- License text: `LICENSES/MPL-2.0.txt`.
- `src/cacert.pem` (compiled into `bin/netlattice-clash` via `//go:embed`) is the
  CA root bundle from certifi; the module also reads Android's system/user CA
  directories at runtime. This is needed because a `GOOS=linux` static Go binary
  running on Android does not automatically load the Android CA store.
- The same bundle is included at `LICENSES/cacert.pem` for inspection.

## KernelSU

- Project: https://github.com/tiann/KernelSU
- KernelSU is not bundled. The module uses the documented module format and
  the WebUI `window.ksu.exec` JavaScript bridge. WebUI styling is self-contained
  and does not load remote code or fonts.

## Other referenced projects

The following projects were consulted as design/configuration references, but
no code or binaries from them are bundled:

- `waittide/Mihomo-Module` (MIT) — Android root TUN lifecycle observations.
- `pvxacct/box-for-root-mihomo-guide` — Android root TUN configuration notes.
- `taamarin/box_for_magisk` — module lifecycle conventions.

## Checksums and provenance

- `LICENSES/SHA256SUMS` (copied from `assets/SHA256SUMS`) records SHA-256 for the
  downloaded Mihomo release archive,
  the decompressed arm64 binary, and the MagicNet app-catalog DEX jar.
- Mihomo release assets are downloaded over HTTPS from the official
  `github.com/MetaCubeX/mihomo` release. The upstream release does not publish
  a separate checksum file for this asset; the recorded hash is the SHA-256 of
  the downloaded asset. Rebuilders can compare against the same release URL.
- `research/mihomo-release.json` and `research/MagicNet-release.json` are
  metadata snapshots used while fetching assets (research only, not shipped).
