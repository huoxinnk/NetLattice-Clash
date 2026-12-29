# Mihomo v1.19.36 资源、API 与 TUN 配置核验结论

> 面向 lead 与 QA 的摘要。详细实测记录、原始响应索引与源码依据见
> [`research/mihomo-api-notes.md`](../research/mihomo-api-notes.md)；原始 JSON 在
> `research/api-samples/`；测试 fixture 在 `research/yaml/`；复现脚本在 `research/*.py`。
> 验证环境：Windows 11 x64 + Mihomo v1.19.36 windows/amd64（研究用，不进模块）。
> **未在 Android 真机运行**；**未真正启动 TUN**（只做 `-t` 解析校验与 REST API 实测）。

## 0. Lead 集成更新（已落地的修复）

> 本文件是研究过程记录；以下各项在集成后已经修复，验收时以源码与 README 为准：
>
> - `/proxies` 的 `{"proxies": {...}}` 包装结构已兼容（`AllProxies`）。
> - provider 节点已从 `/providers/proxies` 合并；`ui proxies`/`ui select` 可选择
>   provider 内节点；测速按节点类型走 `/providers/proxies/{provider}/{name}/healthcheck`。
> - 显式 GLOBAL 已生成；全新运行初始出口为保存节点/首项，不再是 DIRECT。
> - `placeholderPackage` 已移除：选中应用为空时运行时直接 `tun.enable: false`，
>   `Engine.Start` 也拒绝空应用列表，避免 include-package 为空导致捕获全部应用。
> - 测速改为逐节点并发；`ui-api.md` 与 README 已同步。
> - 真实订阅导入 + host Mihomo 连通性也已验证：Clash YAML 解析成功、`-t` 通过、
>   `GLOBAL` 初始为保存节点、经生成本地 HTTP 入口访问 HTTPS 返回 204（未使用真机 TUN）。
> - **v0.1.1 真机反馈修复**：URL 导入在 Android 上失败的两个根因是静态
>   `GOOS=linux` Go 二进制不加载 Android CA、纯 Go DNS 不读 netd 配置；已改为
>   内置 certifi CA bundle + 读取 Android CA 目录 + 公共 DNS 解析（`netresolve.go`）。
>   默认出口改为优先自动选择/URLTest 组；`iproute2-table-index/rule-index` 从
>   自定义 `2023/12000` 回退为 Mihomo Android 默认 `2022/9000`，避免与 Android
>   既有策略路由优先级冲突；`Engine.Start` 会在服务日志记录实际 GLOBAL 出口链。
> - **v0.1.2 真机反馈修复**：v0.1.1 重启后的真机日志显示 `GLOBAL` 出口是真实节点，
>   但 `ip stack: Mixed` 下仍只有 `[UDP]`、没有 `[TCP]`。源码核对确认 `mixed` 的
>   TCP 走 sing-tun 内核 listener，listener 回包以 UID 0 发出，而 `include-package`
>   白名单会排除 root，导致回包绕过 TUN。v0.1.2 起固定 `stack: gvisor`，并在
>   `service.log` 的 `engine starting` 行记录 `tun_stack`。同时新增日志设备时区、
>   UI/`ui logs` 新→旧排序、激活清空、自动刷新与 Downloads `.log` 导出（文件按
>   标准时间顺序旧→新）。
> - **v0.1.3 真机验证**：目标设备上 `stack: gVisor` 正常产出 `[TCP]` 并可打开
>   google.com；设备的极速软重启只重跑 `ksud services`，不退出旧 daemon，v0.1.3
>   通过 `service.sh` 主动 `shutdown` 旧进程后启动新版，日志清空、内核继续用
>   gVisor。另新增 `ui force-stop`（选中应用 `am force-stop`）与 GMS 退后台约 30s
>   解除保活（不杀 GMS、不改 TUN 名单）。真实 WebUI 的返回键（子页→概览→退出）、
>   tracked chip 紧凑“× 强行停止”菜单（靠边对齐、点击外部关闭）及从菜单强停后
>   停内核已在目标机验证；GMS 规则目前为 Go 状态机测试覆盖，真实场景待确认。
> - **v0.1.4 真机验证**：冰蓝主题 + 晶格图标；20 秒关核宽限到期/宽限内重开取消；
>   应用页已选列表、未安装警告/一键清理与保存；gVisor/TCP 正常（16 条 `[TCP]`、
>   5 条 `[UDP]`）。离线节点测速探针：未运行状态点击“启动并测速”后由租约启动内核，
>   测速结果正常显示，租约到期→20 秒宽限→停核，租约内打开 Via 后清除探针并由正常
>   会话接管（内核未重启），均已真机验证。GMS 真实场景仍待确认。
>
> 仍然开放：R2（Android 14+ auto-detect-interface 真机表现）、R3 启动窗口、
> R4 索引/启动时序、以及所有真机 TUN/WebUI 验收项。R1 的“选中应用被卸载/全部
> 包名失效”场景仍建议在真机按 `device-testing.md` 复核。

## 1. 资产清单与完整性（`assets/`）

最终 `assets/SHA256SUMS` 覆盖下列全部文件（`sha256sum -c` 兼容格式；`tools/build_release.py`
按文件名解析，`mihomo`/`mihomo-android-*.gz`/`network-policy-bridge.jar` 均有条目）。

| 文件 | 大小（字节） | SHA-256 | 说明 |
| --- | ---: | --- | --- |
| `mihomo-android-arm64-v8-v1.19.36.gz` | 24,044,862 | `940699606b2e00110db6190615cac44201b7bc58ad3dac9bf5e0466a112782e2` | 官方 release 资产原件 |
| `mihomo` | 70,420,856 | `c6ed981640f62fe43befc6c455558c1b594869ee152199764465ef9b660f0f40` | gz 解压所得，AArch64 ELF |
| `mihomo.version` | 188 | `fe16a89e65b99b14b60b852e8e98a88f4266c413144d8fb5975525d26a98ac51` | 首行 `v1.19.36` + 来源元数据 |
| `network-policy-bridge.jar` | 13,634 | `a7c8185b58069b26b0b959c59f8908fa2365f6857b5b876e3227897c3d44d0c7` | MagicNet v1.9.39 DEX jar |
| `AppCatalogBridge.java` | 3,455 | `464966a686a85871aba70e60fde536bd669ff2df01ba1151bb6ea72c363bf723` | 与 MagicNet source SHA 对应 |
| `licenses/GPL-3.0.txt` | 35,149 | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` | Mihomo tag v1.19.36 的 LICENSE（GPL-3.0） |
| `licenses/MagicNet-LICENSE.txt` | 1,070 | `99d019f5e5696f7402fde0ab4148cc94786b4cf89d414ab269baad73769a701c` | MagicNet（MIT，LIghtJUNction） |
| `licenses/yaml.v3-LICENSE.txt` | 2,151 | `d18f6323b71b0b768bb5e9616e36da390fbd39369a81807cca352de4e4e6aa0b` | lead 补齐 |
| `licenses/Go-LICENSE.txt` | 1,453 | `911f8f5782931320f5b8d1160a76365b83aea6447ee6c04fa6d5591467db9dad` | lead 补齐 |
| `licenses/Go-PATENTS.txt` | 1,303 | `96f408bfae65bf137fc2525d3ecb030271c50c1e90799f87abf8846d8dd505cc` | lead 补齐 |
| `licenses/mihomo-v1.19.36-source.zip` | 1,863,124 | `fad45cd58fb5f1633daada332d7441a2f8235f7ae0183261ca80acadd2297f1c` | lead 补齐的 GPL 对应源码 |

> 许可文件名按 `tools/build_release.py` 的硬性要求：`licenses/GPL-3.0.txt`（即 Mihomo LICENSE）与
> `licenses/MagicNet-LICENSE.txt` 必须存在。

### 1.1 Mihomo 完整性依据（无官方 checksum 资产）

- Release `v1.19.36` 的 127 个资产中**没有** `SHA256SUMS`/`checksums` 文件（已通过 GitHub API 核对清单）。
- 实际获取：本机 `github.com/.../releases/download/...` 直连被重置/极慢；改用**官方 GitHub API
  资产端点**（`https://api.github.com/repos/MetaCubeX/mihomo/releases/assets/<id>` +
  `Accept: application/octet-stream`，302 到 `release-assets.githubusercontent.com`）与
  `gh-proxy.com` 镜像续传，最终字节数等于 API 声明的 `size`（24,044,862）。
- **独立交叉验证**：通过另一个镜像 `gh-proxy.org` 重新完整下载同一资产，SHA-256 同为
  `94069960…82e2`（匹配，见 `research/download-manifest.json` 的 `mirror_crosscheck`）。
- gzip 解压无 CRC 错误；解压产物通过与官方资产一一对应的大小/哈希固定；二进制内含
  `v1.19.36`/`go1.26.12` 字符串；ELF 校验如下。
- 因此完整性链：HTTPS 官方 API/镜像传输 → 官方 size → 双独立来源 SHA-256 一致 → gzip CRC →
  ELF/版本文本核验。**没有可对照的官方哈希值**，这是本版本能提供的最强证据。

### 1.2 ELF 核验（`assets/mihomo`）

```
magic \x7fELF  class 2 (ELF64)  data 1 (little-endian)  OSABI 0 (System V)
e_type    = 3 (ET_DYN, PIE)
e_machine = 183 (AArch64)        e_entry = 0x1d8aa00   e_flags = 0
PT_INTERP = /system/bin/linker64  PT_LOAD x4  PT_DYNAMIC present
sections  = 31（含 .note.android.ident）  Go build info present
strings   = "v1.19.36", "go1.26.12", "with_gvisor"
```

- 与官方 Android 产物一致：AArch64 PIE + Android linker64，含 Android note 段；带 gVisor 栈（`with_gvisor`）。
- 未在 Windows 上尝试执行 arm64 文件；Windows 版 `-v` 输出：
  `Mihomo Meta v1.19.36 windows amd64 with go1.26.12 Thu Dec 24 13:34:34 UTC 2026` / `Use tags: with_gvisor`。
- 二进制内版本字符串为 `v1.19.36`；发布页的 `version.txt` 也是 `v1.19.36`。

### 1.3 大小与打包建议

- gz 24.0 MB；解压后 **70.4 MB**。模块 ZIP 用 Deflate 压未压缩二进制大约回到 ~24 MB 量级；
  保留 gz 更小、更省构建时间，但 `tools/build_release.py` 两种都支持（`assets/mihomo` 存在时直接校验
  并使用；否则解压 gz 到 `build/mihomo`）。**当前两者都在 assets 中**，满足构建脚本对
  `mihomo` 与 gz 的校验；lead 可决定 ZIP 里存哪种（若只留 gz，构建仍可自动解压；若删 gz，需同步
  SHA256SUMS 并确认不再需要该条目）。
- Windows 研究资源不在 `assets/`，不进模块 ZIP：`research/mihomo-windows-amd64-v1.19.36.zip`
  （24,829,029，sha256 `be7d4d65…cde7`）与 `research/windows/mihomo-windows-amd64.exe`
  （67,503,104）。

### 1.4 MagicNet 应用目录桥 JAR

- 来源：MagicNet **v1.9.39** 官方 release 资产 `MagicNet-core.zip`
  （3,488,720 字节，SHA-256 `5aecff13b2457f60901f8f484efb2b3e5cf9ab1b23ac6cffc495b6102987126a`），
  与官方 release `SHA256SUMS` 中的条目**一致**；`MagicNet-full.zip`（53,157,154，
  `1ef076f4…2b32`）同为官方资产，本次用更小的 core 包（含同一 `libexec/network-policy-bridge.jar`）。
- 包内路径 `libexec/network-policy-bridge.jar`（13,634 字节，sha256 `a7c8185b…d0c7`）。
- **重要**：该 JAR 里没有 `io/github/magicnet/AppCatalogBridge.class` 条目。`unzip -l` 只有
  `classes.dex`（26,408 字节，DEX 038）。MagicNet 的构建脚本
  `reference/magicnet-android-main/scripts/build-network-policy-bridge.sh` 用 `javac --release 8` +
  `d8 --min-api 26` 生成 `classes.dex` 再打成 zip，这是 Android `app_process` classpath 的
  **DEX jar**，属正确形态。解析 DEX 的 `class_defs` 确认包含：
  `Lio/github/magicnet/AppCatalogBridge;`（source: `AppCatalogBridge.java`）、`CertificatePolicy`、
  `NetworkPolicyBridge` 及内部类，共 10 个类。`tools/build_release.py` 的 `prepare_jar()` 已兼容
  DEX 分支（校验 `classes.dex` 含 `io/github/magicnet/AppCatalogBridge` 字节串）。
- 源码：`reference/magicnet-android-main/crates/magicnet-cli/android/AppCatalogBridge.java`
  → `assets/AppCatalogBridge.java`（sha256 `464966a6…f723`）。MagicNet release `build-source.json`：
  `source_repository: LIghtJUNction/magicnet-android`, `source_sha:
  528c369a5ef600392bf738616f2bc86087af8e1e`, `version: v1.9.39`, `version_code: 10657`。
- 许可：MagicNet 与 magicnet-android 两个参考仓库的 `LICENSE` 字节相同（MIT，
  `99d019f5…701c`），已复制为 `assets/licenses/MagicNet-LICENSE.txt`。
- 未运行任何 Android 依赖类（环境无 Android）；只做了 zip 条目、DEX class_defs、字符串与版本元数据检查。

### 1.5 下载过程说明

- 本机 `github.com/.../releases/download/...` 会 `RemoteDisconnected` 或极慢；`raw.githubusercontent.com`、
  `codeload.github.com`、`api.github.com` 可用。因此用 GitHub API 资产端点 + `gh-proxy.com` 镜像
  续传下载大文件；`api.github.com` 匿名限流 60 次/小时，批量下载中途触发了 403，故小文件（MagicNet
  SHA256SUMS 等）改从镜像获取并核对了官方 `SHA256SUMS`。
- `research/fetch_assets.py` 是整理后的可复现下载/校验脚本；`research/resilient_download.py`、
  `research/crosscheck_mirror.py` 是本次实际使用的断点续传/交叉校验辅助脚本；
  `research/download-manifest.json` 记录实际 URL、大小、哈希与来源。`research/*-release.json`
  为官方 release API 元数据（含 127 个 mihomo 资产清单）。
- 没有读取或使用 `.env`/真实订阅；没有把任何测试代理或密钥写入模块资产（测试 fixture 中的
  `research-secret` 仅用于 127.0.0.1 的临时实例）。

---

## 2. API 关键结论（实测，v1.19.36）

原始响应在 `research/api-samples/`；详细见 `research/mihomo-api-notes.md`。

1. **`GET /proxies` 是包装结构** `{"proxies": {name: {...}}}`（旧版/其他版本可能是裸 map）。
   `src/mihomo.go` 已兼容两种。顶层 key 为字典序，不要依赖其顺序。
2. **自动 GLOBAL**（未在 `proxy-groups` 中定义 `GLOBAL`）：
   - 全新 home 初始 `now = "DIRECT"`，`all = ["DIRECT","REJECT", <proxies 声明序>, <groups 声明序>]`。
   - `COMPATIBLE`/`PASS`/`PASS-RULE`/`REJECT-DROP` 不出现在 `all`；`COMPATIBLE` 仅作为 `emptyFallback`。
   - 这意味着 **TUN 启动后、daemon 首次 PUT 之前流量走 DIRECT**。显式 GLOBAL 可消除该窗口。
   - 若 `cache.db` 已存在且 `profile.store-selected`（默认 true），`now` 会恢复上次选择；测试初始值需用全新 home。
3. **显式 GLOBAL**（`proxy-groups` 中 `name: GLOBAL` 的 select）：Mihomo 不再自动生成。
   `all` 只含配置内容，初始 `now` = 第一项；`DIRECT/REJECT/COMPATIBLE` 不会出现（除非显式列入或
   provider 自带）。lead 的新方案实测可行（`-t` exit 0；hybrid 初始 `now=节点选择`）。
4. **PUT `/proxies/GLOBAL`**：body `{"name":"<name>"}`；成功 **204 空 body**；未知/不可选 → 400
   `{"message":"Selector update error: proxy not exist"}`。**API 允许 `DIRECT`（204）**，CLI/UI 必须
   自己拒绝内置项。`GET /proxies/GLOBAL` 的 `now` 在 PUT 后立即变化。
5. **`GET /group/GLOBAL/delay`**：成功 200，body 只含**成功**条目（失败/超时节点**缺席**，不是 0）。
   自动 GLOBAL 下实测 `200 {"DIRECT":193}` / `{"DIRECT":224}`，不能代表节点速度；全部失败 504
   `{"message":"get delay: all proxies timeout"}`；缺 `timeout` 400 `{"message":"Body invalid"}`；
   非组名字 404 `{"message":"Resource not found"}`；`timeout` 是硬上限（挂起 URL 1500ms → 1502ms 504）。
   url-test 组被 `GLOBAL` 包含时用自己的 `testUrl` 而非查询 URL；对非 Selector 组调用还会清掉其
   fixed 选择（除非 `keep-fixed=true`）。
6. **逐节点 `/proxies/{name}/delay`**：成功 `200 {"delay":N}`；节点失败 `503
   {"message":"An error occurred in the delay test"}`；ctx 超时 504；未知 404。会更新 `alive`、
   `history`（失败追加 `delay:0`）与 `extra[testUrl]`。**测速应使用这个接口**（lead 已改）。
7. **history/alive**：`history` 为 `[{time, delay}]`，time 是带时区偏移的 RFC3339Nano；
   失败 `delay:0`；`alive` 为布尔；`extra` 是 `{testUrl:{alive,history}}`。**启动时 url-test 组的
   健康检查会立刻写入失败记录**（本次启动后即见 `节点A/节点B` `alive:false, delay:0`）。
   UI 取最后一条时，`delay==0`/`alive==false` 应显示不可用或未测，而不是 0ms。
8. **鉴权**：`Authorization: Bearer <secret>`；缺失 → `401 {"message":"Unauthorized"}`。
9. **`/configs`**：有 `mode`、`tun`、`mixed-port`、`allow-lan`、`bind-address`、`ipv6`、`log-level` 等；
   **没有 `dns`、`external-controller`、`secret`**。`tun.enable:false` 时仍返回默认 tun 对象
   （如 `stack:"Mips"`、`dns-hijack:["0.0.0.0:53"]`）。`find-process-mode` 默认 `"strict"`（运行时应为 `off`）。

### 与 `docs/ui-api.md` 的偏差（未修改契约文件）

| 契约条目 | 偏差/补充 | 影响/建议 |
| --- | --- | --- |
| §7 `ui proxies` 在线数据 | `/proxies` 为 `{"proxies":{...}}` 包装 | 当前 src 已兼容；其他客户端需按此解析 |
| §7 options 过滤 | 名单足够，但自动 GLOBAL 必须过滤 `DIRECT`/`REJECT`；`COMPATIBLE` 仅 fallback | 保持现有过滤即可；显式 GLOBAL 下更干净 |
| §7 options 来源 | **provider 节点不在 `/proxies`**，只在 `GLOBAL.all`（显式 `use` 时）/`/providers/proxies`/组的 `all` | `liveOptions` 当前 `proxies[name]` 查表会丢弃 provider 节点；需补全或只列组（见 §3） |
| §8 `ui select` | API 接受 `DIRECT`（204）；成功是 204 无 body；未知/COMPATIBLE 是 400 | 客户端必须拒绝内置项；把 204/200 当成功，不要解析 body |
| §9 `ui delay` | group delay 失败项**缺席**（非 0）；自动 GLOBAL 只返回 `DIRECT`；全部失败 504；timeout 缺失 400 | 已改逐节点：503=该节点失败，504=超时，不要整体报错；不要用 group delay 做节点测速 |
| §9 `ui delay` URL/timeout | 源码常量 `timeout=5000`；请求 `timeout` 为硬上限 | 实测 1500ms 生效；节点多时并发或分批，整体超时需在 CLI 侧兜底 |
| §7 `history` | 数组 `{time,delay}`；失败 `delay:0`；启动时可能已有失败记录 | 取最后一项；0/false 不显示为 0ms |
| §7 初始 `GLOBAL.now` | 自动 GLOBAL 全新 = `DIRECT`；缓存可能恢复旧选择 | 显式 GLOBAL（第一项=保存出口）避免直连窗口；全新 home 才有确定初始值 |
| §7 错误 | 无 | 404 `{"message":"Resource not found"}`（未知/非组）、401 Unauthorized、400 Body invalid 等可用于日志，但 UI 文案应映射为自身错误码 |

---

## 3. Provider-only 与显式 GLOBAL 的最终结论

**Mihomo 接受 provider-only + 显式 GLOBAL（含 `use: [provider]`）**：`-t` exit 0。实测
（`research/yaml/explicit-global-provider.yaml`，provider `local`，节点 `本地节点1/2`）：

```
GET /proxies/GLOBAL -> 200
{"name":"GLOBAL","type":"Selector","now":"本地节点1",
 "all":["本地节点1","本地节点2"],"emptyFallback":"COMPATIBLE", ...}
PUT /proxies/GLOBAL {"name":"本地节点2"} -> 204;  随后 now="本地节点2"
```

- `all` = provider 节点顺序，初始 `now` = 第一个 provider 节点，**不含 DIRECT/REJECT**。
- `/proxies` 仍**不含** provider 节点（只有 GLOBAL、组、内置项）；`/proxies/本地节点1` → 404；
  provider 节点在 `/providers/proxies` 的 `providers.local.proxies` 以及组的 `all` 中。
- 混合写法 `GLOBAL: proxies:[节点选择,节点A] + use:[local]` → `all=["节点选择","节点A","本地节点1","本地节点2"]`，
  初始 `now="节点选择"`：**`proxies` 列出项总在 provider 节点之前**。
- `proxies: [本地节点1]` 直接引用 provider 节点 → `-t` 失败：`proxy group[0]: 错误引用: '本地节点1' not found`；
  必须 `use:`。provider-only 配置如果没有任何组且 GLOBAL 不 `use` provider，则 GLOBAL 无法选到 provider 节点。
- 自动 GLOBAL（未定义 GLOBAL）+ provider-only：`all=["DIRECT","REJECT","提供商选择","提供商自动"]`，
  `now="DIRECT"`；`PUT GLOBAL 本地节点1` → 400。

**对实现/QA 的行动项**：

1. 若保留显式 GLOBAL 且允许 provider 订阅：`liveOptions` 需对 `GLOBAL.all` 中不在 `/proxies` 的名字，
   从 `/providers/proxies` 补全（或合成 `kind:"node", type:"Provider"`、alive/delay 未知），
   `ui select` 必须允许这类名字（PUT 实测 204）。否则用户会看到空 options 或无法选节点。
2. 显式 GLOBAL 的“第一项=保存/默认出口”约束：
   - 若保存出口是普通节点/组（在 `proxies` 中），把它放 `GLOBAL.proxies` 第一项即可，初始即生效。
   - 若是 provider 节点：不能写进 `proxies`（会 -t 失败），只能 `use`；而 `proxies` 列出项总排在
     provider 节点之前，纯 `use` 时初始 = provider 第一个节点。要让该节点成为初始选择：把它放进一个
     select 组作为 GLOBAL 第一项（组内 `now` 选它；可用组的 `default-selected` 或配置顺序），或调整
     provider 顺序/筛选。**建议 lead 的运行时生成逻辑覆盖此 case，并用 provider-only fixture 回归。**
3. 显式 GLOBAL 的 `emptyFallback` 仍是 `COMPATIBLE`（仅 fallback，不会出现在 all）；`all` 为空时
   才会用到它。若运行时要保证“绝不直连”，在应用层保证 GLOBAL.all 非空且首项有效即可。

---

## 4. 配置校验（`-t`）结论

| 配置 | 结果 |
| --- | --- |
| 假代理 + 两组，`tun:false`，无 rules/rule-providers/geodata | **exit 0**；干净 home 无任何文件下载 |
| 完整 TUN 配置（`full-tun.yaml`：`stack:mixed`, `device:mnclash0`, `mtu:9000`, `auto-route:true`, `auto-detect-interface:true`, `strict-route:true`, `auto-redirect:false`, `include-interface:[lo]`, `include-package:[com.example.one,com.example.two]`, `dns-hijack:["any:53","tcp://any:53"]`, `iproute2-table-index:2023`, `iproute2-rule-index:12000`, `ipv6:true` + `dns.ipv6:false`, DNS fake-ip, `mode:global`） | **Windows 上 exit 0**（全部字段被接受；`-t` 不启动 TUN）；home 生成 `cache.db`（`store-fake-ip`） |
| `proxies: []` + file provider + 组 `use:[local]` | **exit 0** |
| 组 `proxies:[DIRECT]` + `use:[local]` | **exit 0** |
| 只有 provider 无组 | **exit 0**（但 GLOBAL 选不到 provider 节点，见 §3） |
| 显式 `GLOBAL`（列组+节点 / 纯 `use` / 混合） | **exit 0** |
| 组 `proxies:[本地节点1]` 直接引用 provider 节点 | **exit 1**：`'本地节点1' not found` |
| 规则含 `GEOIP,CN,DIRECT`/`GEOSITE,cn,DIRECT`，干净 home 无 geo 文件 | 90s 未完成：`Can't find MMDB, start download`，home 出现部分 `geoip.metadb` → **需要下载/内置 geo 数据**，慢网/离线会卡住或失败 |

结论：

- **去掉 `rules`、`rule-providers`、`sub-rules`、`geodata-*`、`geox-url` 后，`-t` 无需 GeoIP/GeoSite**，
  干净 home 不会产生下载。运行时 DNS 没有 `fallback`，虽 `fallback-filter.geoip` 默认 true 也不会加载
  GeoIP（只有 `fallback` 非空才加载）。**若以后加 `dns.fallback`，必须显式 `fallback-filter.geoip:false`
  或内置 `geoip.metadb`。**
- **`-t` 在非 Android（Windows）上不会拒绝 `include-package`/`include-interface`**：这些在配置阶段仅
  做 YAML 解码；Android 专属处理在真正创建 TUN 时（`listener/sing_tun/server_android.go`）才发生。
  Windows 上的 `-t` 通过**不能**证明 Android 上 UID 解析成功；这些字段的 Android 行为只能在真机验证。
- `-t` 是离线校验；它不校验 TUN 设备/路由/规则/uid 映射，也不开端口。

---

## 5. 风险与建议（按优先级）

### R1（高）include-package 解析失败会使 UID 白名单退化为“无排除”→ 可能全局接管
- 依据：`reference/sing-tun-src/tun_rules.go`：`include-package` 解析不到时调用 errorHandler，
  不加入 `IncludeUID`；Mihomo 的 errorHandler 是 `ListenerHandler.NewError`（`listener/sing/sing.go:252`），
  仅 `log.Warnln("... listener get error: ...")`，TUN 继续启动。`ExcludedRanges()` 在 `IncludeUID`
  为空时返回空集合 → 不会生成任何 UID 排除规则；在 `auto-route` + `include-interface:[lo]` 下，
  所有本机 UID 的流量都可能进入 TUN。
- 触发：选中的应用被卸载/包名失效、package manager 查询异常（共享 UID/多用户）；0 选中时
  的旧实现曾使用占位包，现已改为 `tun.enable: false`（见 §0）。
- 建议：daemon 启动前校验所有 `include-package` 仍安装且能解析；解析到 0 个 UID 时拒绝启动 TUN
  （或降级为停止）；监控 mihomo 日志 `package to include not found` 并告警/重启；QA 必测
  “选应用→卸载→打开/触发”“设置里保留已卸载包名”“清空选择”三种场景，确认其他应用不走上代理。

### R2（高，需真机）Android 14+ 的 `auto-detect-interface`/netlink
- 依据：`listener/sing_tun/server.go:344` 在 `AutoRoute || AutoDetectInterface` 时创建并启动
  `NetworkUpdateMonitor`/`DefaultInterfaceMonitor`；注释提到 Android 14+ netlink 被 Google 限制。
  社区报告 root TUN + mihomo 在 Android 14+ 上 `auto-detect-interface` 可能拿到空/无效默认网卡，
  导致出站（含 DNS）全部失败；有项目改用 `auto-detect-interface:false` + 显式 `interface-name` 规避
  （[tunclash PR #16](https://github.com/De4869/tunclash/pull/16#1)、
  [Clashedge PR #119](https://github.com/akaspyrean/clashedge/pull/119#1)）。
- 当前运行时固定 `auto-detect-interface:true` 且会剥离订阅的 `interface-name`。建议真机矩阵
  （Android 14/15/16 + 不同 ROM/KernelSU）优先验证；若出现默认接口为空/dial `no such device`，
  daemon 增加兜底配置：探测默认网络接口（如读 `/proc/net/route`/`ip route`）后写
  `interface-name` + `auto-detect-interface:false` 重启内核（或启动失败时自动降级）。
- 另：`include-interface:[lo]` 只捕获本机流量，热点/转发不接管；若真机上应用流量未被识别为 `iif lo`，
  会表现为“选中应用不代理”，可用日志/`ip rule` 验证。

### R3（中）启动瞬间直连窗口
- 自动 GLOBAL 初始 `now=DIRECT`（实测）。显式 GLOBAL 第一项有效出口可消除该窗口（lead 已改）。
- 但 TUN 创建/路由生效前，应用流量仍可能按系统默认路由直连；daemon 的 `engine.ready` 应等 API + TUN
  接口存在，而不是进程启动即算成功。可在 UI/日志中体现启动阶段。

### R4（中）TUN 启动失败/延迟与索引冲突
- `iproute2-table-index:2023`、`iproute2-rule-index:12000`：sing-tun 的规则 priority 从 12000 起，
  nop=12010；若与其他模块/系统冲突，规则/路由添加失败会令 TUN 启动失败。真机先检查
  `ip rule`、`ip route show table 2023`；按需调整常量。
- 首次创建 TUN 需解析包列表、UID、路由/规则、启动 gVisor/mixed 栈，可能数百 ms~秒级；建议真机记录
  `start→/sys/class/net/mnclash0→API ready` 时间；保留现有 3s→…→30s 退避。
- 单实例：`auto-detect-interface` 全局只允许一个 TUN listener（源码错误 `not allowed two tun listener
  using auto-detect-interface`）；确保不会与 Clash Verge/其他 mihomo 同时存在（真机验证）。

### R5（中）IPv6 / strict-route / fake-ip
- `ipv6:true` + `dns.ipv6:false` 是本方案合理的防泄漏组合：TUN 接管 IPv6（避免字面量 IPv6 绕过），
  DNS 不返回 AAAA。节点无 IPv6 出口时，字面量 IPv6 连接可能失败（预期取舍）。
- `strict-route` 对未捕获地址族加 unreachable 规则；若系统 IPv6 不可用（`verifyIP6()` false），
  mihomo 会清空 inet6 地址，此时 strict-route 会阻止 IPv6 泄漏（预期）。真机验证 IPv6-only 应用/
  双栈 Wi-Fi。
- fake-ip 模式要求 `profile.store-fake-ip` 的 `cache.db` 可写（本次 `-t` 已生成 cache.db）；Android 上
  runtime 目录权限需保证。清除缓存会改变 fake-ip/selected 初始状态。

### R6（低-中）GeoIP/GeoSite 离线依赖
- 当前运行时无 rules/fallback → 不需要 geo 数据。若未来引入 `dns.fallback`、`nameserver-policy`
  的 `geosite:`、`fake-ip-filter` 规则等，会触发 geo 加载；必须内置对应文件或关闭。实测评测
  `GEOIP/GEOSITE` 规则时 `-t` 会尝试下载并可能长时间卡住（Android 上可能被视为启动失败）。

### R7（低）延迟测试与 UI 语义
- 自动 GLOBAL 的 group delay 只返回 `DIRECT`；lead 已改逐节点 `/proxies/{name}/delay`。注意：
  503 是单节点失败，504 是超时；节点多时并发请求数要限流（避免大量并发连接/日志）；CLI 整体
  超时应覆盖（当前源码 ctx 12s 已设，但若并发逐节点需重新计算预算）；对组选项不要调用
  `/proxies/{组}/delay` 当作节点延迟（URLTest 组用自己的 testUrl，Selector 组会测所有成员且可能
  清掉 fixed 状态）。
- `ui delay` 建议只对 `kind:"node"` 且非内置项调用；结果 map 不包含失败项，UI 应把缺失/失败显示为
  “超时/不可用”。

### R8（低）GLOBAL 与缓存
- `profile.store-selected`（默认 true）会在 `-d` 目录的 `cache.db` 记住 GLOBAL/组的上次选择。
  全新安装初始 `now=DIRECT`；升级/重启后可能恢复旧值。daemon 启动后仍应显式 PUT 保存出口
  （已做），不要依赖缓存。清理 runtime 目录可用于获得确定初始状态。

---

## 6. QA 检查清单（建议）

**离线/构建**
- [ ] `python tools/build_release.py` 校验 assets：`mihomo` ELF e_machine=183、SHA256SUMS 匹配、
      jar 通过 DEX 分支、`licenses/GPL-3.0.txt` + `MagicNet-LICENSE.txt` 存在。
- [ ] 模块 ZIP 中 `bin/mihomo` 可执行位 0755（build 已按 EXECUTABLE_FILES 设置）；`libexec/network-policy-bridge.jar`
      在模块内路径正确；`LICENSES/` 包含 GPL-3.0、MagicNet 等文本。

**Android 真机**
- [ ] Android 14/15/16、KernelSU 环境启动：`/sys/class/net/mnclash0` 出现，API `/version` 返回
      `v1.19.36`；`engine.ready` 在 TUN 接口存在后才为 true。
- [ ] GLOBAL 初始即保存出口（非 DIRECT）：`GET /proxies/GLOBAL` 的 `now` 在启动后即为有效节点/组；
      抓包/日志确认无“启动窗口直连”泄漏。
- [ ] include-package：选 A、B 后仅 A/B 走代理；C 直连；热点/转发流量不接管；`ip rule`/`ip route`
      中 2023 表与 12000+ 规则符合预期；`package to include not found` 不出现（或被视为失败）。
- [ ] R1 用例：选中的应用卸载后/占位包/清空选择，确认不会出现“全机流量进 TUN”。
- [ ] R2 用例：`auto-detect-interface` 在 Android 14+ 目标机型上出站正常（改 Wi-Fi/5G、飞行模式切换）；
      否则按兜底方案改显式 `interface-name`。
- [ ] IPv6：双栈 Wi-Fi 下 IPv6-only 站点/字面量 IPv6 不绕过；节点无 IPv6 时失败行为可接受。
- [ ] 应用生命周期：A 前台启动→后台保持；B 打开不重启；B 退出不影响；A、B 全退→内核停止、TUN 拆除；
      取消选中重启/停止；强制停止应用触发 tracked 清理。
- [ ] 导入校验：带 `rules`/`rule-providers`/`geodata-*`/`geox-url`/`tun`/`dns`/端口的订阅经运行时
      生成后被剥离，`-t` 离线成功；GEOIP/GEOSITE 规则不再导致下载。
- [ ] provider-only 订阅：节点可选（`ui proxies` 非空）、可选单个 provider 节点并生效；GLOBAL 的
      all 与保存出口一致（覆盖 §3 的 liveOptions 补全修复）。
- [ ] 测速：逐节点 `/proxies/{name}/delay`；失败显示不可用；组节点不误测；整体请求不超出 UI 等待。
- [ ] 日志/敏感信息：`ui logs` 不输出 secret/订阅 URL；`/configs` 不回显 secret（实测无该字段）。

**回归用 fixture**
- `research/yaml/api-test.yaml`（自动 GLOBAL 对照）
- `research/yaml/full-tun.yaml`（运行时 TUN 字段回归；Windows `-t`）
- `research/yaml/explicit-global.yaml` / `explicit-global-provider.yaml` / `explicit-global-hybrid.yaml`
- `research/yaml/provider-only.yaml`、`provider-wrong-ref.yaml`
- `research/yaml/geo-rule.yaml`（负向：触发 geo 下载；仅用于证明需要 geo）

---

## 7. 未验证/限制

- 未在 Android 上运行 arm64 `mihomo`（按约定不在 Windows 上执行）；ELF 静态信息已核验。
- 未实际创建 TUN（Windows 研究环境）；`-t` 只证明配置解析；`auto-route`/`strict-route`/`include-package`/
  `auto-detect-interface` 的运行时行为来自源码分析与社区报告，**需真机确认**。
- 未使用真实代理/订阅；延迟成功值仅来自 `DIRECT`（`{"DIRECT":193/224}`），节点成功延迟结构来自源码
  （`{"delay":N}`），本次只实测了节点失败 503 与 `history` 的 `delay:0`。
- 未测试 mihomo 的 Android 构建是否与 Windows 版在 `-t` 错误信息上完全一致（同版本同源码，预期一致）。
- 未验证 Clash Verge/其他 mihomo 与模块同时运行的影响（单实例/端口 19090 冲突需真机确认）。
- 原始 `research/*` 内容（Windows 二进制、MagicNet release zip、API 样例）不进入模块 ZIP；
  lead 可在发布前裁剪 `research/` 以减小仓库体积（保留 notes/fixture 即可复现）。
