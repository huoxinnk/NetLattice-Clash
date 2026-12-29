# NetLattice Clash 架构

## 目标

面向 Android arm64 + KernelSU / APatch / Magisk 的透明代理模块：

- 代理内核从 MagicNet 的 sing-box 换成 **Mihomo (Clash Meta)**。
- 保留 MagicNet 的视觉语言与必要功能：订阅、节点、应用、运行状态、日志。
- 用户勾选应用后，**任意选中应用进入前台时启动 Mihomo 并建立 TUN**；
  所有选中应用都通过代理出口，其他应用直连。
- 选中应用退到后台时**不断开**；其他选中应用打开时**不重启内核**。
- 只有所有曾在前台出现、且进程仍存活的选中应用**全部退出进程**后，
  Mihomo 才停止并拆除 TUN。后台进程（包括缓存进程）也算“未彻底关闭”。
  Google Play 服务（`com.google.android.gms`）退到后台约 30 秒后不再保活。

## 非目标（首版）

- 不做规则分流界面、订阅节点编辑、Wi-Fi/热点策略、eBPF、Tailscale、MCP。
- 不复刻 MagicNet 的 Rust CLI 和 Vue 工程。
- 不接管未选中应用的 DNS/流量；不占用 Android `VpnService` 槽位。
- 不做手动“一直开着”的常驻模式；启动/停止由应用生命周期驱动。

## 运行模型

```text
KernelSU service.sh
        |
        v
netlattice-clash daemon (root, 常驻, Go)
  |-- 每 1~2 秒检查前台应用 / 选中应用进程
  |-- 维护 tracked 集合（曾在前台出现且进程仍存活的选中应用）
  |-- 首次需要时启动 mihomo（TUN mnclash0，仅 include selected packages）
  |-- 配置/选中应用变化时重载运行时配置
  |-- 所有 tracked 进程消失后停止 mihomo
        |
        v
mihomo -d <DATA>/runtime -f <DATA>/runtime/config.yaml
  |-- mode: global
  |-- tun: auto-route / include-package / dns-hijack
  |-- external-controller: 127.0.0.1:19090
        |
        v
被选中应用 -> TUN mnclash0 -> GLOBAL 出口 -> 远程节点
其他应用   -> 系统原生网络（不受 TUN 路由）
```

WebUI 不直接访问网络或文件。它通过 WebUI 宿主的 `window.ksu.exec`
（KernelSU / APatch 管理器或 KsuWebUIStandalone）
调用 `/data/adb/modules/netlattice_clash/bin/netlattice-clash ui ...`，
读取单行 JSON。写操作也由这个 CLI 完成；CLI 更新配置文件后向 daemon
发 `SIGHUP`，由 daemon 统一重载并管理内核进程，避免两个进程同时启停内核。

WebUI 导航历史以**概览为根**：概览→子页用 `pushState`，子页之间切换用
`replaceState`，返回概览用 `history.back()`；skip-link 不写历史。这样 Android
返回键在任一子页都回到概览，在概览再次返回即退出 WebUI，不会在多级历史里来回跳。

安装/升级：`customize.sh` 向 KernelSU 请求热安装（`MODULE_HOT_INSTALL_REQUEST=true`）。
管理器支持时，替换活动模块目录后运行 `hotinstall.sh`，由它调用 `service.sh`。
APatch 与 Magisk 不支持这套热安装流程，刷入后重启设备。Magisk 没有内置模块
WebUI，需要额外安装 KsuWebUIStandalone 作为 WebUI 宿主；APatch 若安装或打开
WebUI 失败，也建议改用 KsuWebUIStandalone。
`service.sh` 每次运行（开机、`ksud services` 软重启、热安装）都会先用新二进制的
跨版本 `shutdown` 停掉旧 daemon 并等待其退出，再清空日志、启动新版 daemon。
这一步是必需的：例如部分软重启工具只重跑 `ksud post-fs-data → ksud services`，
不会退出旧的后台 daemon；若不主动 stop，就会出现“文件已是新版、旧进程仍占锁”
导致 gVisor 等新改动没有真正生效。管理器不支持软重启/热安装时，更新在下次重启后
生效。

## 选中应用生命周期（核心语义）

`tracked` 不是“当前选中列表”，而是“本次代理会话中已经打开过、且尚未彻底关闭的选中应用”：

1. 正在前台的是选中应用 A，且列表中没有 A：启动内核（若未运行），把 A 加入 tracked。
2. A 回到桌面/切到别的应用：A 仍在 tracked；只要 A 的进程还在，内核保持运行。
3. A 后台运行期间打开另一个选中应用 B：内核已在运行，不重启；把 B 加入 tracked。
4. B 退出（进程消失）：仅移除 B；A 仍在，内核保持。
5. A 也退出（进程消失）：tracked 为空，进入约 20 秒关核宽限；期间重开任一选中应用
   则取消宽限并继续使用原内核；宽限结束仍为空才停止内核。
6. 一个从未打开过的选中应用 C 即使有后台进程，也不触发启动，也不延长会话。
7. 用户取消勾选某个应用：从 tracked 移除；若内核正在运行且有效选中集合变化，
   重启内核以更新 `include-package`；tracked 为空则停止。配置或选中列表变化不会
   继续沿用旧 TUN 的宽限，而是立即停核。

“彻底关闭”以进程为准：扫描 `/proc/*/cmdline`，进程名等于包名或以 `包名:` 开头
（如 `com.foo:remote`）都算该应用仍在运行。Android 的缓存进程同样算“未彻底关闭”。
用户可通过系统的“强行停止”确保进程退出。

## 为什么 `include-package` 用全部选中应用

Mihomo 的 `tun.include-package` 在启动时解析为 UID 路由规则。为了让“B 打开时
不重启内核”，运行时配置在启动时写入**当前全部选中应用**。因此：

- B 启动时天然已在捕获名单中，无需重启内核或改 TUN 配置。
- 未打开过的选中应用如果有后台网络，也会在会话期间走代理；这符合
  “选中应用走代理、其他应用直连”，但“启动触发”仍只由前台打开事件决定。

如果用户在会话中修改选中列表，daemon 会重写配置并重启 Mihomo，因为
`include-package` 变化无法无损热更新。首版接受这一短暂中断。

### 20 秒关核宽限

- tracked 清空且 engine 仍匹配当前配置/选中列表时，Supervisor 设置 `ShutdownAt =
  now + 20s` 并保持 Mihomo/TUN；`AutoStatus` 暴露 `shutdown_pending` /
  `shutdown_at`，概览显示“等待断开代理”与倒计时。
- 宽限内任一选中应用重新进入 tracked，清除期限并记日志；因为 include-package 未变，
  不会重启内核，也不增加 restart_count。
- 期限到达后停止 Mihomo 并拆除 TUN；Stop 失败时保留期限和错误，下一 tick 重试。
- 配置缺失、配置/选中列表与运行中内核不一致、清空选中应用时立即停核，不等待宽限。
- 手动 `ui force-stop` 或系统杀进程导致 tracked 清空，同样走 20 秒宽限；`shutdown`
  命令/卸载/重启仍立即停止。
- GMS 30 秒宽限把最后一个保活应用移出 tracked 后，也会再进入这 20 秒宽限。

### 节点页离线测速（探针租约）

- 节点页“测速”在 engine 未运行、但 daemon 正在运行、配置存在且已选应用非空时，
  由 `ui delay` 写入约 120 秒的租约请求（`state/probe.request`，UTC RFC3339），
  给 daemon 发 SIGHUP，并等待 engine 启动/就绪后再进行现有延迟测试；测速结束后续写
  约 120 秒租约，留出查看结果与选择节点的时间。
- daemon 在 tick 前读取请求：有效截止时间会写入 `Supervisor.ProbeUntil`（与现有值
  取较晚者，并 clamp 到约 10 分钟），然后删除请求文件；过期/非法文件直接丢弃。
- tracked 为空且 `ProbeUntil` 在未来时，Supervisor 允许 engine 无 tracked 启动/保持，
  不进入 20 秒关核宽限；如果此前已在关核宽限中，则取消 `ShutdownAt`。租约到期后
  清除 `ProbeUntil`，按正常逻辑进入 20 秒宽限。
- 任一选中应用重新进入 tracked 时清除租约，由正常应用会话接管；配置/选中列表变化
  时按现有重载/停止逻辑处理；配置缺失、已选应用为空则停核并报错，不能无限重试。
- 该模式仍使用正常运行时配置与 TUN 白名单（已选应用）；只是没有“保活应用”。
  状态通过 `auto.probe_active` / `auto.probe_until` 暴露给 WebUI。daemon 重启不保留
  租约（需要时重新点击测速）。

### Google Play 服务（GMS）的 30 秒保活宽限

- 仅针对 `com.google.android.gms`。GMS 被其他应用拉起做登录后常驻后台，若不处理，
  它会一直占据 tracked，使内核无法停止。
- 当 GMS 已进入 tracked、连续退到后台且前台探测正常时开始计时；约 30 秒后将其从
  tracked 移除并记日志（`google play services background grace expired`）。GMS
  重新回到前台会再次加入 tracked；前台探测失败时不推进/重置计时，避免误释放。
- 这只是解除“保活”，**不杀 GMS，也不修改 TUN 的 include-package 静态名单**。
  如果 GMS 是唯一保活应用，下一步 daemon 会进入 20 秒关核宽限，随后停止 Mihomo 并
  拆除 TUN；如果其他选中应用仍保活，内核继续运行，GMS 只是不再阻止会话结束。

### 手动强行停止

- 概览“保持连接的应用”中每个 chip 都是按钮；点击弹出紧凑上下文菜单（类似微信
  长按菜单），菜单项前是叉号图标、文字为“强行停止”，靠屏幕边缘时自动贴边；选择后
  WebUI 调用 `ui force-stop <base64(pkg)>`。
- 控制器校验包名且要求该包在 `selected_packages` 中，再执行
  `/system/bin/am force-stop <pkg>`；成功后唤醒 daemon 重新检查 tracked。
- 强行停止只作用于所选应用；其进程退出后 daemon 会移除 tracked，最后一个保活
  应用被停止时进入 20 秒关核宽限，宽限结束才停止内核并拆除 TUN。

## 为什么 TUN 栈固定为 gVisor

- `stack: mixed` 的 TCP 使用 sing-tun 的 `System` 栈：它会在 TUN 地址上创建一个
  内核 TCP listener，把应用连接重定向过去，并以内核回包完成握手。
- 本模块使用 `include-package` 白名单，只允许选中应用 UID 进入 TUN；root（UID 0）
  不在名单中，因此被排除。listener 的回包以 root 发出，会先命中 UID 排除规则而
  绕过 TUN 表，SYN-ACK 从物理网卡离开，应用 TCP 握手无法完成。
- v0.1.1 的真机日志正对应这一现象：TUN 已建立、GLOBAL 出口是真实节点，但只有
  `[UDP] ... using GLOBAL`，完全没有 `[TCP]`；UDP 由 gVisor 用户态处理所以不受影响。
- v0.1.2 起固定 `stack: gvisor`，TCP 与 UDP 都在用户态实现。代价是 CPU/吞吐可能
  低于 system/mixed；如后续在真机验证 priority 1017 的 listener 回程规则，可再评估
  是否切回 mixed。当前以“可用”优先。

## 配置处理

- 订阅/本地导入只支持 **Clash YAML**（`proxies` 或 `proxy-providers`）。
- 基础配置原样保存在 `<DATA>/base.yaml`；运行时配置由代码生成到
  `<DATA>/runtime/config.yaml`，不修改用户原始文件。
- 导入时先以 Mihomo `-t` 校验候选运行时配置；失败不改写当前配置。
- 运行时配置会覆盖/移除以下键，避免订阅配置破坏自动模式：
  - 移除：`tun`、`dns`、`rules`、`rule-providers`、`sub-rules`、`port`、
    `socks-port`、`mixed-port`、`redir-port`、`tproxy-port`、`listeners`、
    `external-controller*`、`external-ui*`、`secret`、`profile`、`mode`、
    `log-level`、`allow-lan`、`bind-address`、`ipv6`、`geodata-*`、`geox-url`、
    `interface-name`、`routing-mark`、`find-process-mode`。
  - 写入受控值：`mode: global`、`log-level: info`、`allow-lan: false`、
    `bind-address: 127.0.0.1`、`external-controller: 127.0.0.1:19090`、
    随机 `secret`、`profile`、DNS、TUN。
- 规则在 global 模式下不参与选路，因此首版运行时配置不保留订阅规则，
  这同时避免 GeoIP/GeoSite 文件缺失导致的启动失败。
- 未选择任何应用时，运行时 TUN 置为 `enable: false`；绝不发送空的
  `include-package`（Mihomo 会将其理解为捕获全部应用）。`Engine.Start` 也拒绝
  空应用列表，作为第二道保护。
- 出口由 Mihomo 的 `GLOBAL` 选择组决定。运行时**显式生成**一个 `GLOBAL`
  select 组，成员第一项是用户保存的出口；新导入默认优先“自动选择/URLTest”组，
  其次是主选择组，最后才回退单节点/首项；
  后面是订阅中的全部策略组与节点；只有 `proxy-providers` 时通过 `use` 引入。
  这样全新启动时 `GLOBAL.now` 就是代理，而不是 Mihomo 自动 GLOBAL 的默认值
  `DIRECT`，避免启动瞬间直连。启动后 daemon 仍通过 REST API 校正选择。
  保存的出口若是 provider 内节点，则初始 `now` 可能是 GLOBAL 的第一个策略组
  （不会是 DIRECT），随后由 API 立即切到该节点。
- Mihomo v1.19.36 的 `GET /proxies` 返回 `{"proxies": {...}}` 包装结构
  （旧版是顶层 map）。控制器兼容两种结构；`GET /proxies/GLOBAL` 仍直接返回组对象。
- provider 节点不在 `/proxies` 中（`GET /proxies/<provider节点>` 为 404），只出现在
  `GLOBAL.all` 与 `GET /providers/proxies` 中；控制器会合并两处结果，因此
  “仅 `proxy-providers`”的配置也可以在 WebUI 选择 provider 内节点。
- `/group/GLOBAL/delay` 在 v1.19.36 实测可能只返回 `DIRECT` 的结果，不能代表
  全部节点；WebUI 的测速改为并发调用 `/proxies/{name}/delay` 测试普通节点，
  provider 节点使用 `/providers/proxies/{provider}/{name}/healthcheck`。
- 订阅下载（仅此路径）由控制器使用独立 DNS 解析和根证书池：静态 Go 控制器以
  `GOOS=linux` 运行在 Android 上，默认不会加载 Android 系统 CA，纯 Go DNS 也
  无法读取 netd 配置。`netresolve.go` 通过公共 DNS（可用
  `NETLATTICE_CLASH_DNS_SERVERS` 覆盖）解析订阅域名，`subscription_tls.go`
  合并 Android 系统/用户 CA 与内置 certifi CA bundle。Mihomo 内核的 DNS 与
  代理流量不经过这套解析器。

### 运行时 TUN / DNS 约定

```yaml
mode: global
ipv6: true              # 让 TUN 接管 IPv6，避免选中应用 IPv6 绕过代理
dns:
  enable: true
  ipv6: false           # 默认不向应用返回 AAAA，减少节点无 IPv6 出口时的失败
  enhanced-mode: fake-ip
  ...
tun:
  enable: true
  stack: gvisor
  device: mnclash0
  auto-route: true
  auto-detect-interface: true
  strict-route: true
  auto-redirect: false
  include-interface: [lo]
  include-package: [全部选中应用]
  dns-hijack: ["any:53", "tcp://any:53"]
  iproute2-table-index: 2022
  iproute2-rule-index: 9000
```

说明：

- `include-package` 最终被 sing-tun 转成 `include-uid` 规则；只有这些 UID 的流量
  进入 TUN，其他应用不经过 Mihomo。
- `include-interface: [lo]` 限制只接管本机应用产生的流量，避免把热点/转发流量
  一起接管。
- 所有应用在全局模式下都走 `GLOBAL`；为了让“选中应用走代理”成立，
  `GLOBAL` 只允许选择代理或策略组，不允许选择 `DIRECT`/`REJECT` 等内置项。
- 首版没有 IPv6/栈的可视化开关；常量集中在 Go 代码的 runtime 配置生成处。

## 日志与导出

- 日志文件：`<DATA>/logs/service.log`、`<DATA>/logs/mihomo.log`。
- 每次 `service.sh` 运行（开机、软重启、热安装）时，先停止旧 daemon，再清空两份
  日志及 `.1` 轮转文件，然后启动新 daemon；因此日志页只显示当前会话，旧版本/旧时区
  的日志不会混入。`hotinstall.sh` 本身只负责触发 `service.sh`。
- Go 控制器在 `main()` 中读取 `persist.sys.timezone`（内嵌 `time/tzdata`），
  `service.sh` 同时把该时区导出为 `TZ`；daemon、Mihomo 和 CLI 导出的日志时间均
  对齐设备时区。`service.log` 的启动行会记录 `timezone=` 与 UTC 偏移。
- `ui logs` 返回每个文件最近 200 行/64 KiB，**按新到旧排列**；WebUI 每次进入
  日志页自动拉取一次（不随 2 s 状态轮询），也可手动刷新、复制当前 tab。
- `ui export-logs` 将两份日志合并为一个 `.log` 文件，保存到
  `/sdcard/Download/NetLattice-Clash/`，文件名带设备本地时间；文件内按标准时间顺序
  （旧→新，最新在下），WebUI/`ui logs` 保持新→旧便于从最新记录开始看。URL/常见
  凭据脱敏，返回 `path/filename/bytes/exported_at/timezone/...`。
- 下载文件仍可能含节点名称、主机地址与错误堆栈；页面会提示用户自行检查。

## 文件与目录

模块文件（KernelSU / APatch / Magisk 安装目录）：`/data/adb/modules/netlattice_clash/`

```text
module.prop
customize.sh
service.sh
hotinstall.sh
uninstall.sh
bin/netlattice-clash           # Go 控制器（arm64）
bin/mihomo                   # Mihomo v1.19.36 arm64-v8a
libexec/network-policy-bridge.jar  # 应用列表桥（DEX jar，来自 MagicNet，MIT）
webroot/index.html           # 模块 WebUI（KernelSU / APatch / Magisk 宿主）
webroot/app.js
webroot/styles.css
webroot/icon.png
README.md
LICENSE
THIRD_PARTY_NOTICES.md
```

持久数据（不在 ZIP 中，升级保留）：`/data/adb/netlattice-clash/`，权限 0700。

```text
settings.json                # 选中应用、选中出口、订阅来源（含 URL/UA，0600）
base.yaml                    # 当前导入的 Clash YAML（0600）
runtime/config.yaml          # 生成的运行时配置（0600）
runtime/secret               # REST API secret（0600）
state/status.json            # daemon 发布的状态快照
run/daemon.lock              # daemon 单实例锁
run/daemon.pid
run/engine.pid
logs/service.log             # daemon 日志
logs/mihomo.log              # Mihomo 日志
cache/apps.json              # 应用目录缓存
tmp/uploads/                 # WebUI 分块上传临时目录
```

（最终构建时以本文件为准；若实现调整路径，会同步更新本文件与 API 文档。）

## 故障与回退

- 导入失败：保留旧 `base.yaml`、旧 `settings.json`，不重启内核。
- 内核启动失败：记录错误，按 3s → 6s → 12s → 24s → 30s 退避重试；
  配置/选中集合变化时清空退避。WebUI 显示最近错误。
- 内核被外部杀死：若仍有 tracked 应用，daemon 自动重启。
- daemon 启动时若发现已存在的自有 Mihomo 进程：校验其命令行归属后接管；
  否则清理陈旧 PID 文件。
- daemon 收到 SIGTERM/SIGINT：停止内核并退出；`shutdown` 命令走同一路径。
- 卸载：只停止进程；保留数据目录，方便重装恢复，也避免误删用户订阅。
- 失败时不执行任何全局 iptables/ip rule 清理，避免误伤其他模块或系统网络；
  Mihomo 正常情况下在退出时自行撤销 TUN 路由与规则。

## 首次使用流程

1. KernelSU / APatch / Magisk 安装 ZIP；KernelSU 支持热安装时自动切换并启动后台
   控制器，否则重启设备（APatch、Magisk 固定走重启路径）。Magisk 需先安装
   KsuWebUIStandalone；APatch 打开失败时也可改用 KsuWebUIStandalone。
2. 打开模块 WebUI，在“订阅”导入 Clash YAML（URL 或本地文件）。
3. 在“应用”选择触发应用并保存。
4. 在“节点”确认出口。
5. 打开任一选中应用；概览应显示“代理已连接”。切到后台仍保持，打开另一个
   选中应用不重启内核；全部选中应用彻底退出后内核停止。

详细测试步骤见 `docs/device-testing.md`。
