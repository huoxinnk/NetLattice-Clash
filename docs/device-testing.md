# 真机验收清单（KernelSU / APatch / Magisk + Android arm64）

目的：在真实设备上验证主机端测试无法覆盖的部分（TUN、include-package 路由、
`dumpsys` 前台格式、KernelSU/APatch/Magisk WebUI 宿主、真实订阅）。

> 2026-12-29 已在目标机（iQOO 15 Ultra，V2546A / Android 17 / SukiSU Ultra
> v4.3.0-r2 / 临时 root）验证：v0.1.2→v0.1.3→v0.1.4 软重启升级；
> gVisor/TCP、URL 更新、日志导出、真实 WebUI 的返回键（子页→概览→退出）、紧凑
> “× 强行停止”菜单（叉号、靠边对齐、点击外部关闭）；概览/应用/日志页、已选应用
> 列表与已卸载清理、20 秒宽限到期与重开取消、新晶格图标与冰蓝主题、模块列表新介绍。
> 节点页离线测速自动启核也已验证：探针到期→20 秒宽限→停核、租约内打开已选应用
> 接管且内核不重启、概览“测速模式运行中”倒计时。GMS 30 秒真实场景尚待验证。
> 应用页已选 chips 滚动链也已验证：列表收紧到约 4 行，滚到底后继续上滑可滚动整页
> 到达筛选与应用列表。
> 左右滑动切页与顶部指示条、从已选 chips 和日志文本区横滑切页也已验证；内层滚动
> 容器不再带动整页横向漂移。
> WebUI 启动器 APK 已随模块安装并通过整包重刷验证：点桌面图标由 root 守护进程
> 直接打开模块 WebUI；键盘避让、搜索框与日志标题横滑也已真机验证。

## 支持范围与已测试设备

- 支持 Android 7.1–17（arm64-v8a）；当前真机验证 Android 11、Android 13 与
  Android 17；Android 7.1–10、12、14–16 未逐一真机验证。
- KernelSU 系、APatch 10568+ 使用管理器内置模块 WebUI；Magisk 没有内置模块
  WebUI，需要额外安装 KsuWebUIStandalone 并授予 root。
- APatch 若安装失败或 WebUI 无法打开，建议安装 KsuWebUIStandalone，再从宿主
  应用打开模块。

| 设备 | Android | Root / WebUI 宿主 | 结果 |
| --- | --- | --- | --- |
| iQOO 15 Ultra（V2546A） | 17 | SukiSU Ultra v4.3.0-r2（内置 WebUI） | 模块刷入、启动器直开、WebUI 与页面切换通过；自动化测试通过 |
| OPPO Reno3 5G | 11 | Magisk 30.7 + KsuWebUIStandalone；系统 WebView 83.0.4103.106 | Magisk 刷入、KsuWebUI 直开、桌面启动器、URL 订阅导入、Via 经 TUN/GLOBAL 联网、20 秒宽限停核通过 |
| Xiaomi 12 | 13 | Magisk Alpha + KsuWebUIStandalone | Magisk Alpha 刷入、KsuWebUI 直开、桌面启动器直开、订阅页切换通过；代理/TUN 未完整验证 |

APatch 的启动入口尚未做对应真机验收。KsuWebUIStandalone 已在 Android 11 +
Magisk 与 Android 13 + Magisk Alpha 上验证。

准备：

- 已 root 的 arm64 设备，KernelSU / APatch 10568+ 管理器，或 Magisk +
  KsuWebUIStandalone；管理器或宿主可安装模块并打开 WebUI。
- 至少一个可用的 Clash YAML 订阅（含 `proxies` 或 `proxy-providers`），或自备
  本地 Clash YAML。**不要把真实订阅、节点密码或截图发到公开渠道。**
- 建议先备份当前网络/代理配置；关闭其他 VPN、Clash/sing-box 模块。
- 关闭 Android 私人 DNS（设置 → 网络 → 私人 DNS → 关闭），避免 DoT 绕过
  模块 DNS 路径。验证完可按需恢复。
- 选 2 个行为明显不同的已选应用测试，例如浏览器 A 与一个能“强行停止”的测试
  应用 B；避免一开始选常驻后台的 IM/推送应用。

## 1. 安装与启动

1. 在 KernelSU、APatch（10568+）或 Magisk 管理器中刷入
   `dist/NetLattice-Clash-v0.1.4.zip`。Magisk 用户请先安装 KsuWebUIStandalone 并
   授予 root；APatch 用户若安装失败或随后 WebUI 打不开，也尝试安装
   KsuWebUIStandalone。
2. 安装完成后按管理器的实际行为操作：
   - 若安装输出显示热切换，`service.sh` 会先停旧 daemon 并启动新版，无需立即重启；
   - 若使用会保留后台进程的软重启（仅重跑 `ksud post-fs-data → ksud services`），
     执行软重启即可；v0.1.4 的 `service.sh`
     会在 `ksud services` 阶段先停旧 daemon、清空日志并启动新版；
   - APatch 不支持本模块的 KernelSU 热安装，安装完成后重启设备；若 APatch
     中安装失败或 WebUI 打不开，尝试安装 KsuWebUIStandalone，再从宿主应用打开
     本模块；
   - Magisk 同样不支持 KernelSU 热安装，刷入后重启设备；WebUI 需要
     KsuWebUIStandalone 作为宿主；
   - 若管理器不支持热安装/软重启、提示需要重启，或升级后仍看到旧 daemon，重启设备。
3. KernelSU / APatch 打开当前管理器的模块页；Magisk 管理器没有模块 WebUI，打开
   已安装的 KsuWebUIStandalone。确认 NetLattice Clash 有 WebUI 入口，
   模块已启用。
   模块卡片应显示 `NetLattice Clash`、`v0.1.4` 与介绍，且
   介绍中包含“刷入时自动安装快捷方式（桌面图标）”的说明。
4. 模块安装时还会安装「NetLattice Clash」启动器（无权限、无边框白底完整图标）。
   点桌面/应用列表里的该图标应直接进入当前管理器的模块 WebUI（Magisk 下则进入
   已安装的 WebUI 宿主）；若模块服务未运行，约 4 秒后提示模块服务未就绪。
   启动器版本应与模块一致（v0.1.4 / versionCode 5）。
5. 打开 WebUI：应显示概览，后台服务状态正常；未配置时提示导入 Clash 配置；
   页头应为新晶格立方图标与 NetLattice Clash 字标，强调色为冰蓝。

   返回键验收：在概览按 Android 返回键应退出 WebUI；在任一子页（应用/订阅/节点/
   日志）按返回应只回到概览；在多个子页间来回切换后，返回仍先回概览，再返回退出
   WebUI，不应逐个回退历史子页。

安装/升级后先确认运行版本、设备时间和 TUN 栈：

```sh
su -c 'grep "daemon starting" /data/adb/netlattice-clash/logs/service.log | tail -n 1'
su -c 'grep "engine starting" /data/adb/netlattice-clash/logs/service.log | tail -n 1'
su -c 'date; getprop persist.sys.timezone'
```

最后一条 `daemon starting` 应为 `version=v0.1.4` 且带 `timezone=`；日志前缀时间
应与设备当前时间（本地时区）一致。打开已选应用后，`engine starting` 应显示
`tun_stack=gvisor`。

若提示“后台服务未运行”，先查日志：

```sh
su -c 'logcat -d | grep -i netlattice-clash | tail -50'
su -c 'cat /data/adb/netlattice-clash/logs/service.log'
su -c '/data/adb/modules/netlattice_clash/bin/netlattice-clash version'
su -c 'getprop ro.product.cpu.abi'
su -c 'ls -l /dev/tun /dev/net/tun 2>/dev/null'
```

记录：KernelSU 版本、Android/ROM 版本、机型、ABI、WebUI 是否正常打开。

### 1.1 升级/软重启路径（v0.1.4 重点）

1. 记录升级前的 daemon PID 与 `service.log` 最后一条 `daemon starting`。
2. 安装新 ZIP；若管理器支持热安装，等待它完成；否则用设备上的软重启模块执行
   “极速软重启”（该机路径为 `ksud post-fs-data → ksud services`，不杀后台进程）。
3. 等待约 3–5 秒后检查：
   - `ps -A | grep netlattice-clash`：旧 PID 应已消失，只剩一个新 PID；
   - `netlattice-clash ui status`：`daemon.started_at` 更新，日志首行为新版本号；
   - `service.log` 旧内容已清空；`mihomo.log` 的 `ip stack` 为 `GVisor`；
   - 打开已选应用后访问 HTTPS，应出现新的 `[TCP]` 行。
4. 若旧 PID 仍在或新实例报 `daemon already running`，记录 `service.sh` 是否执行、
   `netlattice-clash shutdown` 是否可用，并反馈。

## 2. 订阅导入

分别测试（至少用你信任的一种）：

- **URL 订阅**：在 WebUI → 订阅粘贴 Clash YAML 订阅链接 → 导入并启用。
  - 预期：显示当前来源（主机名）和更新时间；不显示完整 URL。
  - 若提示“不是 Clash YAML”/校验失败，确认 URL 返回的是 Clash YAML 而不是
    base64/分享链接/HTML 错误页。可先选填正确 User-Agent 重试。
- **本地 YAML**：选择 `.yaml/.yml` 文件或粘贴内容 → 导入并启用。
  - 预期：显示本地文件名；上传有进度；成功后更新来源。
- **更新订阅**（URL 来源）：
  - 预期：重新下载并用 `mihomo -t` 校验；成功更新，失败保留旧配置与旧节点选择。
- 无效配置测试：粘贴 `hello` 或只有分享链接的文本。
  - 预期：报错，旧配置不变（可查看来源/概览仍为原配置）。

记录：导入结果、错误信息（脱敏）、耗时。

若 URL 导入失败：`v0.1.1` 起的错误信息会包含脱敏后的底层原因（DNS / TLS / HTTP
状态 / 校验错误）。请先确认手机浏览器能打开该订阅地址（不要公开链接）；如果
浏览器也无法打开，属于当前网络到订阅站的连通性问题；可尝试切换 Wi-Fi/移动网络
或先用“本地 YAML”导入。若报证书错误，请反馈 Android/ROM 版本。

## 3. 应用选择

1. WebUI → 应用：确认列表出现应用名称；搜索/筛选正常。
2. 勾选 A、B → “保存并应用”。
   - 预期：提示已保存；返回概览显示已选 2 个、尚未启动（无选中应用在前台）。
   - 若状态显示 daemon 错误或退出码异常，请记录并检查 `service.log`。
3. 可选：勾选/取消系统应用、搜索长名称应用、刷新应用列表。

4. **已选应用列表**：页面顶部应显示当前草稿的已选应用数与应用 chip；点 chip 上的 ×
   只从草稿移除，目录对应行同步取消勾选；点“撤销”或切换标签后草稿保留；不保存前
   后端选择不变。搜索/筛选不会改变已选应用列表。
5. **已卸载的已选应用**：可临时通过 CLI 把一个不存在的包加入选择（或用测试包），
   点“刷新目录”：
   - 已选列表出现“移除已卸载的 N 个”按钮和警告，不存在的包不会注入安装目录列表；
   - 一键清理后已选数下降、底栏显示“有未保存修改”；点“保存并应用”后后端
     `selected_packages` 移除该项，原有效选择不变；
   - DOM 测试覆盖“已卸载”标签本身；真机至少确认警告、计数、清理、保存链路。

记录：应用列表是否有名称、是否出现系统应用筛选、保存后状态、已选列表与未安装项
处理是否正常。

## 4. 自动会话核心流程

建议同时开两个终端观察（root）：

```sh
su -c '/data/adb/modules/netlattice_clash/bin/netlattice-clash ui status'
su -c 'tail -f /data/adb/netlattice-clash/logs/service.log'
su -c 'tail -f /data/adb/netlattice-clash/logs/mihomo.log'
```

也可以重复执行：

```sh
su -c 'ps -A | grep -E "netlattice-clash|mihomo"; ip link show mnclash0'
```

### 4.1 打开 A

- 从桌面打开 A。
- 预期（通常 1–4 秒内）：
  - `ui status`：`engine.running=true`、`engine.ready=true`、`tun_present=true`。
  - `auto.tracked` 包含 A，`auto.foreground_package` 为 A。
  - `ip link show mnclash0` 出现 TUN；`mihomo` 进程存在。
  - WebUI 概览：代理已连接，显示当前出口；应用可正常联网。
  - `service.log` 新行包含 `engine starting ... tun_stack=gvisor`；Mihomo 的
    `[TUN] Tun adapter listening ...` 行应显示 `ip stack: GVisor`（不再是 `Mixed`）。
- 同时验证网络：在 A 中访问一个你常用的 HTTPS 页面。
  - 关键验收：访问 HTTPS 后，`mihomo.log` 应出现 `[TCP] ... using GLOBAL` 行，而不是
    只有 `[UDP]`。如果仍只有 UDP、没有任何 TCP，说明 TCP 仍未进入转发层，请记录
    `service.log` 与 `mihomo.log` 后反馈。
  - 若 A 无法联网而其他应用正常，先记录 `mihomo.log` 和 `ip rule`，不要反复重启。

### 4.2 A 退到后台

- 按 Home 或切到桌面/其他未选应用。
- 预期：`engine.running` 仍为 true，`tracked` 仍包含 A；TUN 仍在；A 的进程仍在。
- 观察一段时间（如 30 秒），不应断开。

### 4.3 打开 B

- 此时 A 在后台仍存活；打开 B。
- 预期：
  - 内核**不重启**：`engine.pid`、`engine.started_at`、`engine.restart_count` 不变。
  - `tracked` 包含 A、B。
  - TUN 仍是同一个 `mnclash0`。
- 验证 B 也走代理（B 内访问 HTTPS 页面）。

### 4.4 B 退出，A 保持后台

- 用系统“强行停止”或从最近任务划掉 B，并确认 B 的进程消失（可用 `ps -A | grep B包名`）。
- 预期：B 从 tracked 移除；A 仍在 → 内核保持运行、TUN 保持。

### 4.5 A 也退出

- 强行停止/彻底关闭 A，确认 `ps -A | grep A包名` 无结果。
- 预期：`tracked` 为空后，`engine.running` 仍为 true、`auto.shutdown_pending=true`，
  `auto.shutdown_at` 约在 20 秒后；概览显示“等待断开代理”和倒计时。
- 约 20 秒后：`engine.running=false`；`mihomo` 进程消失；`ip link show mnclash0`
  失败（接口消失）；`shutdown_pending=false`；`service.log` 出现
  `engine shutdown grace expired; engine stopped`。
- 检查系统网络：其他未选应用应恢复直连（原本可用的话）。

### 4.5.1 宽限内重新打开

- 在 4.5 的“等待断开代理”倒计时内重新打开 A（或其他选中应用）。
- 预期：`tracked` 重新包含该应用，`auto.shutdown_pending=false`；`engine.pid` 与
  `restart_count` 不变（未重启内核）；`service.log` 出现
  `keep-alive app returned during shutdown grace; shutdown cancelled, engine stays running`。
- 再关闭该应用，应重新获得新的 20 秒宽限。

### 4.6 从未打开过的选中应用

- 启用一个后台常驻但没有前台的选中应用 C（或者让 B 在后台运行但从未打开）。
- 只打开 A 再关闭 A：
  - 预期：C/B 的后台进程不会触发启动，也不会延长会话；A 退出后内核约 20 秒后停止。

### 4.7 缓存/常驻进程

- 打开 A，然后按 Home（不强行停止），等 1–2 分钟再关闭最近任务。
  - Android 可能仍保留 A 的缓存进程；此时内核保持是**预期**行为（尚未彻底关闭）。
  - 用 `ps -A | grep A包名` 查看；只有进程完全消失才应停止。
- 若系统保留进程很久，这是 Android 行为；可在设置中强行停止测试应用。

### 4.8 强制停止/异常恢复

- 在会话运行中手动 `kill` mihomo 进程（仅测试环境）：
  - 预期：下次轮询后 daemon 尝试重启（`restart_count` 增加），tracked 仍保留。
  - `engine.last_error` 可能短暂出现启动错误；若持续失败，记录日志。
- 注意：不要 `kill -9` daemon 来做日常测试；这可能导致没有后台控制器，需要重启设备。

### 4.9 Google Play 服务 30 秒保活宽限

1. 用会拉起 Google 登录的已选应用触发 GMS 前台，确认 `ui status` 的
   `auto.tracked` 中出现 `com.google.android.gms`。
2. 切回桌面或另一个应用，保持 GMS 进程存活；观察约 30 秒：
   - `service.log` 应出现 `google play services moved to background; keep-alive grace 30s`
     和约 30 秒后的 `background grace expired; untracking com.google.android.gms`；
   - `auto.tracked` 不再包含 GMS，但 `ps -A` 中 GMS 进程仍在（本规则不杀 GMS）；
   - 若 GMS 是唯一保活应用，会先进入 20 秒关核宽限，随后内核停止、TUN 消失；若其他
     选中应用仍保活，内核保持运行。
3. 重新让 GMS 回到前台，应再次进入 tracked；若内核已停止，则重新启动。

### 4.10 概览里强行停止保持连接的应用

1. 打开两个已选应用（A、B），让 `auto.tracked` 同时包含两者，回到 WebUI 概览。
2. 点击“保持连接的应用”中的 B 应用 chip：
   - 应在 chip 附近弹出一个紧凑的小菜单（类似微信长按消息的菜单），里面只有
     “× 强行停止”；菜单靠近屏幕左右边缘时应自动贴边而不被裁切；再次点击或点击
     外部、按 Escape 应关闭。
   - 点击“强行停止”后，`ps -A` 中 B 进程应消失，`auto.tracked` 移除 B；A 仍保活时
     内核不停止。
3. 再对 A 执行“强行停止”：最后一个保活应用消失后进入 20 秒关核宽限，随后停止内核
   并拆除 TUN；宽限内重开任一选中应用可取消关核。
4. 若强制停止失败，页面应显示错误 toast，且应用仍留在 tracked；日志/命令可用
   `ui force-stop` 单独复测。

### 4.11 节点页离线测速自动启核（探针租约）

1. 确保所有已选应用都已关闭且 20 秒关核宽限已结束（engine 未运行）；daemon 仍在
   运行，已有配置和至少一个已选应用。打开节点页。
2. 页面应提示“内核未运行”，测速按钮可用且文字为“启动并测速”（若 daemon 离线、
   无配置或无已选应用则按钮禁用）。
3. 点击“启动并测速”：
   - `ui status` 应显示 `engine.running=true`、`tracked=[]`、
     `auto.probe_active=true`，`probe_until` 约为 2 分钟后；
   - 节点页出现“测速临时内核运行中（当前没有应用保活）”提示，延迟结果显示；
   - 未打开任何应用也可完成测速，选中的节点可保存。
4. 在租约内打开任一已选应用：应清除探针提示，应用进入正常 tracked；之后全部退出
   按 20 秒宽限停止。
5. 若不打开应用，等待租约到期：`probe_active=false`，随后进入 20 秒宽限并停止内核；
   期间再次点测速应能续租约。
6. 错误路径：无配置 / 未选应用 / daemon 离线时按钮禁用；直接用 CLI 调用 `ui delay`
   应返回明确错误，不应启动内核。

**2026-12-29 真机结果（通过）**：engine=false 时点击“启动并测速”，19:34:08 日志
`probe lease accepted until 2026-12-29T11:36:08Z`、`engine started for probe lease
(no tracked apps, lease until ...)`；测速结束续租到 11:36:16Z，状态 engine
running/ready、tracked 空、`probe_active=true`。19:34:17 打开 Via 后
`tracked apps are active; clearing probe lease`，状态 tracked=`mark.via`、
`probe_active=false`，无新的 `engine starting`（未重启内核）。强停 Via 后 19:34:32
进入 20 秒宽限（deadline 19:34:52Z），19:34:53 停核。另一轮探针到期：19:31:59
`probe lease expired; resuming normal engine lifecycle`，20 秒后 19:32:19 停核。
概览显示“测速模式运行中 / 临时测速”与倒计时。错误路径由 Go/WebUI 自动测试覆盖，
未在真机逐个触发。

### 4.12 应用页已选 chips 的滚动链

1. 选择较多应用（例如 16 个以上），打开应用页；已选 chips 区域限高约 4 行，可上下
   滚动浏览全部已选应用。
2. 从 chips 区域开始向上滑动：chips 滚到自己的底部后，继续滑动应接着滚动整个应用页，
   可以顺畅到达“全部 / 用户应用 / 系统应用”筛选与应用列表（和日志页 `.log-view`
   到顶/到底后继续滚动整页的手感一致）。
3. 反向（向下滑回页面顶部）同样应在 chips 到顶后继续滚动整页。

**2026-12-29 真机结果（通过）**：16 个已选、chips 显示 4 行。从 chips 内上滑，第一次
滚到最后一行（Google Play 游戏 … XBOX），页面未动；在相同位置再次上滑，整页滚动并
露出“全部 671 / 用户应用 248 / 系统应用 423”筛选；第三次继续上滑显示
3 Button Navigation Bar、3DMark、115 等应用行。该次通过热更新
`webroot/styles.css` 验证，daemon 未重启；反向滚动仅由 CSS 默认链式行为保证，
未单独逐步截图。

### 4.13 左右滑动切页、顶部目录栏动画与内层滚动容器

1. 分别在概览/应用/订阅/节点/日志页，于正文空白或普通文本区域左右滑动：
   左滑进入下一页，右滑回到上一页；到首尾页时不越界。切换时整页按方向滑入，
   顶部选中标签的下划线滑动到新标签，选中图标有弹出效果。
2. 历史：概览 → 应用为 push；应用 → 订阅等子页之间为 replace；回到概览为 back，
   与点击标签一致。
3. 在应用页从“已选应用”的 chips 内横向滑动：应切换页面，而不是整页横向漂移。
4. 在日志页从日志文本区横向滑动：应切换页面；在日志文本区内竖向滑动：仍滚动日志/
   页面，不切页。
5. 搜索框：未聚焦时在应用或节点搜索框上横滑应切页且不弹键盘；聚焦输入时不切页
   （该项由 DOM 测试覆盖；键盘避让见 4.14）。订阅 URL、User-Agent 等普通文本
   输入框上横滑始终不切页。
6. 页内子标签：日志页“服务日志”“Mihomo 内核日志”两个子标签标题，以及两个日志
   面板内的同名标题上横滑都应切页；点击子标签切换日志仍正常；日志工具栏在窄屏隐藏
   文件名后缀后，两个标题都应完整显示、不被裁切。
7. 在 chips 内竖向滚动仍应正常，滑到底后继续滚动整页（4.12 的滚动链不回归）。

**2026-12-29 首轮真机结果（通过）**：官方软重启安装候选包后，重新打开 WebUI；从概览正文
左滑进入应用，顶部共享下划线出现在“应用”（随后应用 → 订阅 → 节点 → 日志，及右滑
返回）逐页生效。首版从 chips/日志文本区横滑时出现整页左移且不切页；给
`.pick-chips` 与 `.log-view` 各自加 `touch-action: pan-y pinch-zoom`、并给
`html`/`body` 加 `overflow-x: clip` 后，重新加载 WebUI 验证：从已选 chips 左滑进入
订阅页（页面不再横向漂移）、从日志文本区右滑进入节点页；日志页竖向滚动正常；
chips 内竖向滚动正常，随后横滑仍可切换。该轮中日志子标签条横滑仍不切页，属于当时
有意保留的子标签守卫；后续已按用户反馈修改，见下一段。动画逐帧未录像，方向状态/
历史/边界由 DOM 测试与 CSS/JS 静态检查覆盖。

**2026-12-29 晚第二轮：搜索框与日志标题（通过）**：热推 `webroot/app.js` 与
`webroot/styles.css` 后重新打开 WebUI，无需重启 daemon。

- 节点页：在未聚焦的“搜索节点、策略组或类型”输入框上左滑，切到日志页；键盘未弹出。
- 应用页：在未聚焦的“搜索应用名称或包名”输入框上左滑，切到订阅页；键盘未弹出。
- 日志页：从“服务日志”子标签标题上右滑，切到节点页；再次进入日志页，从“Mihomo
  内核日志”子标签标题上右滑，也切到节点页。
- 日志页两个子标签在 360 CSS px 宽度下完整显示，文件名后缀已隐藏（面板内仍显示
  完整路径）。
- 点击节点搜索框后键盘正常弹出（`dumpsys input_method` 的 `mInputShown=true`），
  返回键收起键盘。聚焦状态下未在键盘覆盖的输入框上做横滑复核；该守卫与日志面板内
  两个标题的横滑由 DOM 测试覆盖。

### 4.14 键盘弹出时文本框避让

1. 节点页/应用页：点搜索框弹出键盘后，输入框应完整显示在键盘上方，不被吸顶标题栏
   或应用页底部“保存并应用”条遮挡；键盘收起后页面仍可正常滚动和横滑。
2. 订阅页：点“订阅链接”输入框、展开“高级选项”后的 User-Agent 输入框、展开
   “或粘贴 YAML 文本”后的 YAML 文本域，弹出键盘后对应输入区域都应位于键盘上方；
   YAML 文本域较高时至少保证顶部和主要编辑区可见，并可在文本框内滚动。
3. 键盘动画期间、输入法高度改变（如候选栏展开）、横竖屏切换时，输入框保持在可见区。
4. 悬浮键盘、分屏/小窗输入法如果不缩小 WebView 视口，当前实现无法测出键盘高度，
   这一场景不保证避让。

**2026-12-29 晚真机结果（通过，目标机标准键盘）**：

- 先用临时诊断脚本确认原问题：键盘收起时 `innerHeight=360×754`、
  `visualViewport=360×754`；聚焦节点搜索框后 `innerHeight=360×481`、
  `visualViewport=360×482`、`scrollY=0`，输入框 `rect.top..bottom=492..538`，完全
  落在 481px 可视高度以下，所以被键盘挡住。WebView 会调整布局视口，但不会自动把
  聚焦框滚入可见区。
- 修复后重新加载 WebUI 并热更新 `app.js`、`index.html`、`modules/keyboard.js`：
  聚焦节点搜索框后，页面自动上滚，搜索框连同“策略组”标题完整显示在键盘上方；
  聚焦应用搜索框后，输入框位于键盘和吸底“已选择 16 个 / 保存并应用”条之间；
  聚焦订阅 URL 后输入框完整显示；展开并聚焦本地 YAML 文本域后，文本框、字符计数
  与“导入粘贴内容”按钮均完整显示在键盘上方。每次检查时
  `dumpsys input_method` 均为 `mInputShown=true`，返回键可收起键盘。
- 实现不写死机型尺寸：取 `min(innerHeight, visualViewport.height)`，并实测
  `.topbar` 底边与 `.apps-bar` 顶边后计算安全区；过高字段只把顶部对齐到标题栏下方。
  未在悬浮/分屏键盘、其他厂商 ROM、横屏旋转与真实输入文字后的候选栏变化上复核。

### 4.15 WebUI 启动器 APK：刷入安装、点图标直开

1. 整包刷入 `NetLattice-Clash-v0.1.4.zip` 并应用更新（热安装、极速软重启或重启；
   APatch 需重启）。
   安装输出应显示“已安装 NetLattice Clash 启动器”和“WebUI root 启动入口已生成
   （管理器包名）”，且 ZIP 中包含 `NetLatticeClashWebUI.apk`。
2. 确认活动模块有 `NetLatticeClashWebUI.apk`、活动 daemon 为新二进制，并生成了
   root-only `/data/adb/netlattice-clash/open-webui.sh`（0700）。
3. 关闭管理器后，点桌面或应用列表里的「NetLattice Clash」图标：
   - 启动器无界面，点图标后直接进入管理器中的模块 WebUI；
   - 不应出现启动器的按钮页、跨应用选择框或目标机的“打开其他应用/关联启动”弹窗；
   - 应用属性应显示版本 `v0.1.4`、versionCode 5、无任何权限。
4. 服务日志应出现 `webui launch request handled`；启动器的私有请求文件
   `/data/user/0/com.netlattice.clash.shortcut/files/webui.open` 应被消费删除。
5. 若 daemon 未运行，点图标约 4 秒后应提示模块服务未就绪，而不是静默无反应。
6. 升级时确认旧助手 APK 被覆盖；旧测试用的蓝边/无边框固定快捷方式不应再保留，
   桌面只使用无边框启动器图标。
7. 进入 WebUI 后查看最近任务：只应有 WebUI 卡片；不应再有「NetLattice Clash」
   启动器卡片。`pidof com.netlattice.clash.shortcut` 应为空。

**APatch 启动路径（尚未真机验证）**：

- 使用 APatch 10568+。刷入输出应为“WebUI root 启动入口已生成（APatch）”，且提示
  安装后重启设备；重启后活动模块应包含新启动器和 daemon。
- `open-webui.sh` 中不应出现 `component=`/`token=`，应包含
  `me.bmax.apatch/.ui.WebUIActivity`、`--es id netlattice_clash`、
  `--es name "NetLattice Clash"` 与 `apatch://webui/netlattice_clash`。
- 点启动器图标应直接进入 APatch 的模块 WebUI；若 APatch 入口失败，脚本会依次尝试
已知 KernelSU Activity 和已安装的 KsuWebUIStandalone。
- 若 APatch 或 ROM 拒绝对未导出 WebUIActivity 的 root 启动，记录 `service.log` 的
`webui launch request failed`，并改用 KsuWebUIStandalone 兜底验证。
- APatch 分支会在安装输出中提醒：若安装失败或 WebUI 打不开，建议安装
  KsuWebUIStandalone，再从宿主应用打开本模块。

**Magisk + KsuWebUIStandalone 验证（2026-12-30，通过）**：

- 设备：OPPO Reno3 5G / Android 11 / Magisk 30.7 / KsuWebUIStandalone /
  Android System WebView 83.0.4103.106。
- 此前构建缺少 Magisk 分支与 KsuWebUI 回退，桌面启动器请求失败；同时 WebView 83
  缺少 `replaceChildren`，页面只显示页头/页脚。更新到包含 `compat.js` 与 Magisk
  分支的本版本后解决。
- Magisk 刷入输出“WebUI root 启动入口已生成（Magisk）”，并提示需要
  KsuWebUIStandalone；重启后活动模块包含新启动器与 daemon。
- `open-webui.sh` 不含 `token=`，尝试 KsuWebUIStandalone；
  KsuWebUI 直接打开与点桌面启动器均进入模块 WebUI，守护进程记录
  `webui launch request handled`，启动器退出；概览与订阅页切换正常。
- **2026-12-30 追加代理/TUN 验证（通过）**：打开 Wi-Fi 并取得默认网络后，通过
  `ui import-url` 导入真实 URL 订阅成功，`ui apps-set` 选择 `mark.via`；打开 Via
  访问 HTTPS：
  - 服务日志：`engine starting: selected_packages=1 tun_stack=gvisor table=2022
    rule=9000`、`engine started for tracked apps: mark.via`；
  - Mihomo：`[TUN] Tun adapter listening at: mnclash0([198.18.0.1/30],[]), mtu:
    9000, ... ip stack: gVisor`；`[TCP] 198.18.0.1:... --> example.com:443 using
    GLOBAL` 与 `www.cloudflare.com:443 using GLOBAL`；
  - 出口：`GLOBAL 🇺🇸美国圣何塞06-0.1倍`；Cloudflare trace 返回 `loc=US`、`colo=SJC`；
  - Via 实际加载 example.com；该出口下 Google 首页在测试窗口内未完成加载。
  - 强停 Via 后 3 秒：`tracked` 为空、`shutdown_pending=true`、TUN 仍保留；
    约 20 秒后日志 `engine shutdown grace expired; engine stopped`，状态
    `engine=false`、`tun_present=false`，`ip link show mnclash0` 已不存在。

**Magisk Alpha + KsuWebUIStandalone 验证（Xiaomi 12 / Android 13，通过）**：

- 设备：Xiaomi 12 / Android 13 / Magisk Alpha + KsuWebUIStandalone。
- Magisk Alpha 刷入、KsuWebUI 直开、桌面启动器直开、订阅页切换通过；
  代理/TUN 业务未在该环境完整验证。

**2026-12-29 晚真机结果（通过）**：

- 构建含 `NetLatticeClashWebUI.apk` 的新 ZIP（58,153 字节启动器；versionCode 5 /
  versionName v0.1.4；应用图标来自 `shortcut-full-noborder.png`，无蓝边图）。
  `ksud module install` 输出 `Module installed successfully!` 并写入
  `modules_update/netlattice_clash`；执行软重启后 `modules_update` 消失，
  活动模块包含新 APK 与新 daemon（ELF SHA-256 与构建一致）。
- 安装脚本在目标机选择 `com.sukisu.ultra`，读取其 `intent_token`，解析导出组件
  `com.sukisu.ultra/.ui.jeksggvxarxActivity`，生成 0700 的
  `/data/adb/netlattice-clash/open-webui.sh`。APK 副本同时写入
  `/sdcard/Download/NetLattice-Clash/NetLatticeClashWebUI.apk`。
- force-stop `com.sukisu.ultra` 后从启动器 Intent 打开应用：请求文件被守护进程
  在 200 ms 轮询中消费，日志出现 `webui launch request handled`，
  `topResumedActivity` 为 `com.sukisu.ultra/.ui.webui.aoiswwnqeowActivity`，
  WebUI 概览正常加载；未弹出目标机的跨应用确认框，也未显示旧助手界面。
- 最近任务修复：启动器 Activity 改为 `excludeFromRecents` + `noHistory`，等待结束用
  `finishAndRemoveTask()`；root 启动脚本在 WebUI 启动成功后额外执行
  `am force-stop com.netlattice.clash.shortcut`。重新刷入后复测：进入 WebUI 后
  `pidof` 无启动器进程，`dumpsys activity recents` 中启动器任务位于
  `mHiddenTasks`（任务大小 0）；最近任务中属于本模块的卡片只剩 WebUI，不再有
  原来的黑色「NetLattice Clash」卡片。
- 旧测试快捷方式清理：清空 SukiSU Ultra 的快捷方式记录（此前只含本模块的
  `module_webui_netlattice_clash`），移除 `/sdcard/Pictures/NetLatticeClash`、
  `/sdcard/Pictures/NetLatticeNoBorder` 图片；桌面上只保留无边框启动器应用图标。
- 方案探索记录：最初把管理器 token 写入 APK 并让它直接启动导出组件。目标机将
  `com.sukisu.ultra` 等管理器对其他应用隐藏（即使声明 `QUERY_ALL_PACKAGES`，
  `getLaunchIntentForPackage` 仍为 null，查询只看到 `FinaSU`），显式启动报
  `ActivityNotFoundException`，系统还会弹出“打开其他应用”确认。最终改为
  “APK 写自身私有触发文件 → 模块 root 守护进程打开 WebUI”，该路径不依赖跨应用
  启动权限或包可见性，已在目标机重刷验证。原版 KernelSU 的 token/导出组件路径
  由安装脚本同一逻辑探测，但未在其它真机验证。

## 5. 日志与导出

1. **激活清空**：每次模块激活（开机或热安装）后，`service.log` / `mihomo.log`
   应只包含本次会话。
   - `su -c 'head -n 1 /data/adb/netlattice-clash/logs/service.log'` 应是本次
     `daemon starting ... version=v0.1.4 timezone=...`，而不是旧的 v0.1.1/UTC 日志。
   - 如果旧日志仍在，确认热安装/重启是否真正生效。
2. **设备时区**：`service.log` 首行时间、Mihomo 行内偏移和设备状态栏时间应一致；
   `daemon starting` 行带 `timezone=` 与 UTC 偏移。日志页的“上次获取”为本地时钟。
3. **进入自动刷新**：从概览切到日志页，应自动出现最新日志，无需点“刷新日志”；
   停留在日志页时不应每 2 秒轮询；切到其他页再回来，应再次自动刷新一次。
4. **新日志在上**：日志区域第一行应是较新的记录，最早的一行在底部；`ui logs` 的
   `service`/`mihomo` 字段也是新→旧。原始文件仍按追加顺序，`tail` 查看为旧→新。
5. **下载日志**：点击日志页“下载日志”，应提示保存到
   `/sdcard/Download/NetLattice-Clash/NetLattice-Clash-logs-<YYYYMMDD-HHMMSS>.log`。
   - 在文件管理器 → Download → NetLattice-Clash 中确认文件存在。
   - 打开文件应包含 `service.log` 与 `mihomo.log` 两段，按时间顺序（旧→新，
     最新在下）；URL/常见凭据已脱敏；仍可能含节点名称/地址。
   - 连续两次点击若落在同一秒，第二次应使用 `-2` 后缀，不覆盖第一个文件。
   - 下载失败时记录页面错误文案；确认 `/sdcard/Download` 可写、存储已挂载。
6. **复制/手动刷新**：复制当前 tab 应复制新→旧顺序的脱敏日志；手动刷新仍可用，
   失败时保留旧内容并显示可重试 notice。

说明：下载路径、WebView 写入共享存储、自动刷新在真机上的实际表现仍需本清单验证；
当前主机测试/预览覆盖了后端导出逻辑与 WebUI 交互（见 README 的验证记录）。

## 6. 选中列表/配置热变更

1. 会话运行中（A 打开/B 关闭）→ 到应用页新增/移除一个选中应用 → 保存。
   - 预期：内核重启一次（`engine.restart_count`/`started_at` 变化），A 仍在 tracked；
     新配置中 `include-package` 已更新。验证 `ui proxies` 仍可用。
2. 会话运行中只切换节点（WebUI → 节点）：
   - 预期：`applied=true`，不重启内核；`ui status` 中 `current_proxy`/`effective_proxy` 更新。
   - 测试节点延迟按钮：应有 loading；失败节点显示 0/无延迟，不应清空选择。
3. 运行中更新订阅：
   - 预期：校验成功则内核重启并使用新配置；失败则保留旧配置（可继续用旧内核）。

## 7. 卸载/关闭

1. 在 WebUI 或终端执行 `shutdown`：
   - 预期：Mihomo 停止，TUN 消失；daemon 退出；WebUI 概览显示后台服务未运行（直到重启/重新启用）。
2. 在 KernelSU 中禁用模块并重启：
   - 预期：不上报代理、无 daemon/mihomo；网络恢复直连。
3. 卸载模块：
   - `uninstall.sh` 会停止进程；`/data/adb/netlattice-clash` 保留（订阅/选择不自动删除）。
   - 如需彻底清除用户数据：`su -c 'rm -rf /data/adb/netlattice-clash'`。
4. 重新安装：验证之前的订阅与应用/节点选择是否恢复。

## 8. 诊断信息采集（反馈用）

脱敏后提供：

```sh
su -c '/data/adb/modules/netlattice_clash/bin/netlattice-clash version'
su -c '/data/adb/modules/netlattice_clash/bin/netlattice-clash ui status'
su -c 'grep "daemon starting" /data/adb/netlattice-clash/logs/service.log | tail -n 2'
su -c 'grep "engine starting" /data/adb/netlattice-clash/logs/service.log | tail -n 2'
su -c 'tail -n 120 /data/adb/netlattice-clash/logs/service.log'
su -c 'tail -n 120 /data/adb/netlattice-clash/logs/mihomo.log'
su -c 'ps -A | grep -E "netlattice-clash|mihomo"'
su -c 'ip link show mnclash0; ip rule | head -60; ip route show table all | grep -E "mnclash0|2022" | head -40'
su -c 'date; getprop persist.sys.timezone'
su -c 'getprop ro.build.version.release; getprop ro.product.model; getprop ro.product.cpu.abi'
```

也可以直接从 WebUI 日志页“下载日志”，文件在
`/sdcard/Download/NetLattice-Clash/`；发送前仍请打开检查并遮蔽节点名称/主机地址。
请勿发送：完整订阅 URL、`/data/adb/netlattice-clash/settings.json`、`base.yaml`、
节点服务器地址/密码。原始日志可能包含节点名/主机地址，请先脱敏。

## 9. 验收记录表

| 项 | 结果 | 备注 |
| --- | --- | --- |
| 安装/热安装/重启/WebUI 可打开 | 通过/失败 | 热安装是否生效、版本是否 v0.1.4 |
| 模块列表名称/介绍 | 通过/失败 | NetLattice Clash、v0.1.4；介绍含快捷方式说明 |
| 新图标与冰蓝主题 | 通过/失败 | WebUI 页头/页脚/标签强调色正常 |
| URL 订阅导入/更新 | 通过/失败 | |
| 本地 YAML 导入 | 通过/失败 | |
| 应用列表/保存 | 通过/失败 | |
| 应用页已选列表/逐项移除/撤销 | 通过/失败 | 与目录勾选、草稿、保存联动 |
| 已卸载选中包标记/清理/保存 | 通过/失败 | 警告、计数、一键清理、保存后后端一致 |
| A 打开自动启动，TUN ready | 通过/失败 | |
| TUN 栈为 GVisor，TCP 可联网 | 通过/失败 | `mihomo.log` 应出现 `[TCP]`，不只是 UDP |
| A 后台保持 | 通过/失败 | |
| B 打开不重启内核 | 通过/失败 | |
| B 退出 A 保持 | 通过/失败 | |
| 全部退出后约 20 秒停止并拆除 TUN | 通过/失败 | 倒计时/`shutdown_pending` 正常；daemon 继续运行 |
| 20 秒宽限内重开任一选中应用 | 通过/失败 | 取消关核；engine PID/restart_count 不变 |
| 概览会话状态按钮为“切换节点 / 管理应用” | 通过/失败 | 等待/启动/已连接/等待断开；其他状态保留针对性按钮 |
| 节点页离线测速自动临时启核 | 通过/失败 | 未打开应用；probe_active/倒计时正常；测速结果可用 |
| 已选 chips 到底后继续滚动整页 | 通过/失败 | 与日志区一致；能到达筛选与应用列表 |
| 左右滑动切页 + 顶部指示条动画 | 通过/失败 | 逐页左右切换；首尾不越界；历史规则正确 |
| chips / 日志文本区横滑切页 | 通过/失败 | 不横向漂移整页；竖向滚动不受影响 |
| 搜索框未聚焦横滑切页、聚焦不切页 | 通过/失败 | 节点/应用搜索框；聚焦守卫由 DOM 覆盖 |
| 日志页两个子标签/标题横滑切页 | 通过/失败 | “服务日志”“Mihomo 内核日志”均可作为起点 |
| 键盘弹出时输入框不被遮挡 | 通过/失败 | 搜索框、订阅 URL、YAML 文本域；吸顶栏/底部条不遮挡 |
| 刷入自动安装 WebUI 启动器 APK | 通过/失败 | versionCode/Name 与模块一致；无权限；无边框图标 |
| 点启动器图标直接进入 WebUI | 通过/失败 | 无中间页、无跨应用确认；日志 `webui launch request handled` |
| APatch 刷入并重启后启动器打开 WebUI | 通过/失败 | APatch 10568+；输出“（APatch）”；`id`/`name` 与 `apatch://webui` 正确 |
| APatch 入口失败时回退 KsuWebUIStandalone | 通过/失败 | 可选；仅当用户已安装 `io.github.a13e300.ksuwebui` |
| APatch 安装失败或打不开时改用宿主 | 通过/失败 | 安装输出有 KsuWebUIStandalone 提示 |
| Magisk 分支识别并生成宿主入口 | 通过/失败 | 输出“（Magisk）”；`open-webui.sh` 无 token，含 KsuWebUIStandalone |
| Magisk + KsuWebUIStandalone 打开 WebUI | 通过/失败 | 宿主已安装并授予 root；宿主直开与桌面启动器均通过 |
| Magisk 导入 URL 订阅 | 通过/失败 | 设备有可用网络；成功后可显示当前配置来源与出口 |
| Magisk 下选中应用经 TUN/GLOBAL 联网 | 通过/失败 | `tun_stack=gvisor`、`mnclash0`、`[TCP] ... using GLOBAL`；真实 HTTPS 页面加载 |
| Magisk 退出应用后 20 秒宽限停核 | 通过/失败 | 先 `shutdown_pending`，约 20 秒后 `engine stopped` 且 `mnclash0` 消失 |
| 进入 WebUI 后启动器不留在最近任务/后台 | 通过/失败 | 最近任务无启动器卡片；启动器进程为空 |
| 探针租约内打开选中应用接管 | 通过/失败 | probe 清除；进入正常 tracked/宽限 |
| 探针租约到期后停止 | 通过/失败 | 经历 20 秒宽限后停核；可再次测速续租 |
| 返回键：子页→概览→退出 WebUI | 通过/失败 | 多级切换后仍只回概览一次 |
| 概览点击 chip 弹出紧凑“强行停止”菜单 | 通过/失败 | 类似微信长按菜单；不误停其他应用 |
| 强行停止最后一个保活应用后进入 20 秒宽限再停核 | 通过/失败 | 宽限内重开可取消 |
| GMS 退后台约 30 秒后不再保活 | 通过/失败 | 不杀 GMS；仅它保活时内核停止 |
| 未打开过的选中应用不触发/不保活 | 通过/失败 | |
| 节点切换不重启、测速 | 通过/失败 | |
| 修改应用列表触发重启 | 通过/失败 | |
| 订阅更新/失败回滚 | 通过/失败 | |
| 私人 DNS/真实节点联网 | 通过/失败 | |
| 激活后日志清空/设备时区 | 通过/失败 | 首行是本次 v0.1.4 daemon 启动，时间与手机一致 |
| 进入日志页自动刷新、新日志在上 | 通过/失败 | 不轮询；切走再回来刷新一次 |
| 下载日志 .log 到 Downloads | 通过/失败 | 含 service/mihomo 两段、已脱敏、重名不覆盖 |
| 卸载/升级保留数据 | 通过/失败 | |

记录 Device/ROM、KernelSU / APatch / Magisk 版本、WebUI 宿主与 WebView 版本，以及
任何不符合预期的现象，附脱敏日志。
