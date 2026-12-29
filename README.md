# NetLattice Clash

基于 [MagicNet](https://github.com/LIghtJUNction/MagicNet) 的设计与模块思路、
把代理内核换成 **Mihomo（Clash Meta）** 的 KernelSU / APatch / Magisk 模块。

它解决一个具体问题：**正常自动会话只在你勾选的应用打开时才启动代理；应用退到
后台仍保持；全部已打开的选中应用进程彻底退出后，再保留约 20 秒才自动断开，期间
重新打开任一选中应用可继续。** 节点页“测速”可在没有打开应用时临时启核测节点；
其他应用不经过代理。

WebUI 采用暖纸色 / 墨黑 / 冰蓝强调色的控制台风格；新图标是晶格立方。界面用零依赖
的原生 HTML/CSS/JS 重新实现，功能聚焦在：订阅、应用、节点、状态、日志。

> 当前状态：v0.1.4（NetLattice Clash）已完成图标与冰蓝主题更新、主机端测试和真机
> 验证。目标真机上模块 `netlattice_clash` 已激活；已选应用、订阅、节点配置正常；
> 20 秒关核宽限（到期停止、宽限内重开取消且不重启内核）、应用页已选列表与已卸载
> 清理、强行停止、软重启升级、gVisor/TCP、节点页离线测速自动启核（探针租约到期→
> 20 秒宽限→停核；租约内打开已选应用接管且内核不重启；概览“测速模式运行中”倒
> 计时）均已真机验证。GMS 退后台约 30 秒解除保活已通过 Go 状态机测试，真实
> Android 场景仍待确认。
> 应用页已选 chips 滚动区已收紧为约 4 行并恢复滚动链：滑到底后继续滑动会滚动整页
> （真机验证可到达筛选与应用列表）。
> 新增左右滑动切页与顶部标签栏动画；真机验证了逐页左右切换、顶部指示条、从已选
> chips 与日志文本区横滑切页，以及内层滚动容器不再带动整页横向漂移。
> 刷入时自动安装单功能 WebUI 启动器 APK：桌面点「NetLattice Clash」图标，由模块
> root 守护进程直接打开模块 WebUI；KernelSU 系与 Magisk 已用整包重刷验证，
> APatch 10568+ 走独立的 WebUIActivity 启动分支（未真机验证）。Magisk 没有内置
> 模块 WebUI，需要 KsuWebUIStandalone 作为宿主。
> 主机端验证包括 Go 单元测试、真实 Mihomo v1.19.36 的 `-t` 校验，以及真实
> Mihomo REST API 集成测试。

## 特性

- **Mihomo 内核**：Android arm64-v8a 官方 v1.19.36，root TUN（`mnclash0`），
  不占用 Android VPN 槽位。
- **TUN 栈**：固定 `gvisor`（TCP/UDP 用户态），避免 `mixed/system` 内核 listener
  在 `include-package` 白名单下因 root 回包绕过 TUN 导致 TCP 失败。
- **按应用生命周期自动开关**：前台发现选中应用 → 启动内核；后台保持；
  其他选中应用打开时不重启；所有已打开过的选中应用进程退出后进入约 20 秒宽限，
  宽限结束时停止内核并拆除 TUN。
- **按应用范围**：TUN 的 `include-package` 仅包含选中应用，其他应用直连；
  Mihomo `mode: global`，被捕获的流量全部从 `GLOBAL` 出口发出。
- **Clash YAML 配置**：URL 订阅（自动尝试 Clash 系 User-Agent、约 55s 下载超时、
  8MiB 上限；WebUI 命令 90s 兜底）或本地 YAML 文件/粘贴；导入前用真实
  `mihomo -t` 校验，失败保留旧配置。
- **provider 支持**：仅 `proxy-providers` 的配置同样可用；provider 内的节点可
  直接作为 GLOBAL 出口选择（控制器会合并 Mihomo 的 `/providers/proxies`）。
- **节点选择**：WebUI 选择 GLOBAL 出口（具体节点或策略组），支持运行中测速；
  离线也可保存选择。
- **离线测速临时启核**：内核未运行时，节点页点“测速”会向 daemon 申请临时测速租约，
  自动启动内核完成节点测速；测速后租约再保留约 2 分钟，供查看结果/选择节点；打开
  任一已选应用会接管为正常会话。租约期间概览显示“测速模式运行中”与倒计时。若没有
  配置、没有选择应用或 daemon 离线则给出明确错误。租约到期后按正常 20 秒宽限停止。
- **WebUI**：概览、应用、订阅、节点、日志；暖纸/墨黑与冰蓝强调色，深色/浅色主题；
  移动端布局；概览在会话状态固定显示“切换节点 / 管理应用”；
  只通过管理器的 `window.ksu.exec` 调 root CLI（KernelSU / APatch 均提供该桥接），
  不加载任何远程资源。Android
  返回键始终先回到概览，概览再返回即退出 WebUI。
- **左右滑动切页与顶部动画**：在页面内容区左右滑动可切换上一页/下一页
  （概览 ↔ 应用 ↔ 订阅 ↔ 节点 ↔ 日志），松手后按方向从左侧/右侧滑入；
  顶部标签栏使用共享的滑动下划线（300 ms 缓动）与选中图标弹出动画。竖向滚动、
  普通输入框与已聚焦的搜索框、弹出菜单不抢手势；未聚焦的搜索框和页内子标签
  （含日志页两个标题）也可作为横滑起点，日志文本区可横滑切页、竖向滚动正常。
  滑动切页遵循同一历史规则
  （概览为根；子页间替换；返回概览回退），滑动后的幽灵点击会被拦截。
- **键盘不遮挡输入框**：搜索框、订阅 URL、User-Agent、YAML 文本框获得焦点时，
  页面会按当前可见高度自动将它滚到软键盘上方，并避开吸顶标题栏与应用页底部操作条；
  键盘动画、横竖屏切换和输入法高度变化时会重新校正，不写死机型尺寸。
- **点图标直开 WebUI（启动器 APK）**：模块刷入时自动安装
  `NetLatticeClashWebUI.apk`（与模块同为 `v0.1.4` / versionCode 5，仅使用无边框
  白底完整图文图标）。启动器无任何权限、不申请 root，也不直接启动其他应用；点桌面
  图标只在自身私有目录写入 `webui.open` 请求，模块 root 守护进程在约 200 ms 内
  响应并打开当前管理器的模块 WebUI。启动器设置为不进入最近任务且不保留活动历史，
  等待结束用 `finishAndRemoveTask()`；WebUI 启动成功后 root 脚本再执行
  `am force-stop com.netlattice.clash.shortcut`，因此后台不留启动器进程、最近任务
  不显示启动器卡片，同时避开了“打开其他应用”权限、“关联启动”弹窗与包可见性
  限制，也不改变系统权限或 root 授权。
- **已选应用列表**：应用页顶部列出当前草稿中的已选应用，可逐个移除；已不在安装
  目录中的选中包会标记“已卸载”并保留，支持逐个移除或一键清理，仍需“保存并应用”。
  已选 chips 区域限高约 4 行（`min(174px, 26vh)`）可独立滚动；滑到该区域底部后继续
  滑动会接着滚动整个应用页（与日志区一致），不会被内层列表卡住。
- **强行停止保持连接的应用**：概览“保持连接的应用”中每个应用都可点击，弹出菜单后
  选择“× 强行停止”，执行 `am force-stop` 并让 daemon 尽快刷新会话；最后一个应用
  被强停时同样先经过 20 秒宽限再关核。
- **日志**：进入日志页自动刷新、新日志在上、时间对齐设备时区；每次模块激活
  清空一次；可下载合并 `.log` 到手机下载目录。
- **离线安装**：ZIP 自带控制器、Mihomo、应用名称桥和 WebUI，不依赖安装时联网。
- **安全边界**：控制器只监听 `127.0.0.1`；订阅 URL、配置、密钥保存在
  `/data/adb/netlattice-clash`（0700/0600）；WebUI 不回显完整订阅 URL。
- **模块标识**：模块标题为 NetLattice Clash，模块 ID 为 `netlattice_clash`，
  数据目录为 `/data/adb/netlattice-clash`。

## 自动连接语义

```
选中应用 A 打开 ──► 启动 Mihomo + TUN（仅选中应用进入捕获名单）
A 退到后台     ──► 不断开（A 的进程还在）
选中应用 B 打开 ──► 不重启内核；B 加入 tracked（TUN 已包含全部选中应用）
B 进程退出     ──► 移除 B；A 仍在，保持
A 进程退出     ──► tracked 为空，进入 20 秒关核宽限，Mihomo/TUN 暂时保留
宽限内重开任一选中应用 ──► 取消关核，不重启内核
宽限结束仍无 tracked ──► 停止 Mihomo 并拆除 TUN
Google Play 服务退后台约 30s ──► 不再计入 tracked；若它是最后一个保活应用，进入 20 秒宽限
节点页点“测速”且无应用打开 ──► 申请约 2 分钟探针租约，临时启动内核；打开应用则接管
从未打开过的选中应用 C ──► 不触发启动，也不延长会话
```

细节：

- `tracked` 是“本次会话中曾在前台出现、且进程仍存活的选中应用”；Google Play 服务
  连续退到后台约 30 秒后会被移出 tracked（不杀进程、不改 TUN 名单），详见下文。
- 选中 0 个应用时运行时 TUN 会被禁用，绝不捕获全部应用。
- “彻底关闭”以进程为准：`/proc/*/cmdline` 中包名 `pkg` 或 `pkg:*` 进程都不存在。
  **Android 的缓存进程也算未彻底关闭**；如果某个应用（如常驻 IM）一直保留后台
  进程，代理会一直保持，直到系统回收、用户在概览里强行停止，或系统停止它。
- 运行中的会话会捕获**全部当前选中应用**（不只是已经打开过的），这样 B 打开时
  无需修改 TUN 配置、无需重启内核。未打开的选中应用若有后台网络，也会走代理。
- 用户修改选中应用列表会使 daemon 重启内核（`include-package` 不能无损热更新），
  可能造成短暂中断；只切换节点不会重启内核。
- 首次打开选中应用后，从检测到应用、启动 Mihomo 到 TUN 就绪需要约 1–4 秒；
  这段时间内的初始连接可能直连。本模块不是“防漏首发包”的强制隔离方案。
- **Google Play 服务规则**：仅针对 `com.google.android.gms`，在其连续退到后台约
  30 秒后解除保活（不再计入 tracked）；不会强行停止 GMS，也不修改静态
  `include-package` 名单。若此时没有其他保活应用，daemon 会进入 20 秒关核宽限，
  随后停止 Mihomo 并拆除 TUN，GMS 也随之停止走代理；若其他选中应用仍保活，GMS
  只是不再阻止会话结束。
- **强行停止**：点击概览“保持连接的应用”中的任一应用，会弹出菜单，选择“强行停止”
  后由控制器校验该应用已在选中列表并执行 `am force-stop <package>`；随后 daemon
  重新检查 tracked。强行停止最后一个保活应用会先进入 20 秒关核宽限，再停止内核
  并拆除 TUN。该操作只影响被点选的应用。
- **20 秒关核宽限**：最后一个 tracked 应用消失后，Mihomo/TUN 再保留约 20 秒；期间
  重新打开任一选中应用只取消定时，不重启内核。宽限状态写入
  `auto.shutdown_pending` / `auto.shutdown_at`，概览显示“等待断开代理”和倒计时。
  配置或选中列表改变时不会继续使用旧 TUN，而是立即停核；清空选中应用、删除配置
  也立即停核。`ui force-stop` 最后一个应用同样进入宽限。
- **已选应用列表**：应用页顶部的列表跟随当前草稿，可逐个移除；不在安装目录里的
  已选包会以包名展示并标记“已卸载”，可逐个移除或一键清理。该列表不受应用目录的
  搜索/筛选影响；删除/清理仍需保存并应用后才会写入设置。
- **返回键**：以概览为历史根；子页之间切换只替换当前历史项，返回只会先回概览，
  在概览再次返回即退出 WebUI；skip-link 不写历史，不会多出一层返回。

## 支持范围与已验证设备

- **Android 7.1–17，arm64-v8a**（APK `minSdk 25`）。当前真机验证了 Android 11、
  Android 13 与 Android 17；Android 7.1–10、12、14–16 未逐一真机验证。
- **KernelSU 系**（SukiSU Ultra、原版 KernelSU 等）：使用管理器内置模块 WebUI。
- **APatch 10568+**：优先使用 APatch 内置模块 WebUI；若 APatch 中安装失败或
  WebUI 无法打开，建议安装 **KsuWebUIStandalone**，再从宿主应用打开本模块。
- **Magisk**：Magisk 管理器本身没有模块 WebUI，**必须**额外安装
  **KsuWebUIStandalone** 并授予 root，再从宿主应用或桌面启动器打开本模块。

| 设备 | Android | Root / WebUI 宿主 | 验证结果 |
| --- | --- | --- | --- |
| iQOO 15 Ultra（V2546A） | 17 | SukiSU Ultra v4.3.0-r2（内置 WebUI） | 完整刷入、启动器直开、WebUI 与页面切换通过 |
| OPPO Reno3 5G | 11 | Magisk 30.7 + KsuWebUIStandalone；系统 WebView 83.0.4103.106 | Magisk 刷入、KsuWebUI 直开、桌面启动器、URL 订阅导入、Via 经 TUN/GLOBAL 联网、20 秒宽限停核通过 |
| Xiaomi 12 | 13 | Magisk Alpha + KsuWebUIStandalone | Magisk Alpha 刷入、KsuWebUI 直接打开、桌面启动器打开、订阅页切换通过；代理/TUN 未完整验证 |

APatch 的启动入口尚未真机验证。KsuWebUIStandalone 已在 Android 11 + Magisk 与
Android 13 + Magisk Alpha 上验证。

## 环境要求

- Android **7.1–17**，**arm64-v8a**，已 root。当前真机验证范围为 Android 11、
  Android 13 与 Android 17。
- 管理器：**KernelSU**（含模块 WebUI 的版本）、**APatch 10568+** 或 **Magisk**。
  Magisk 需另行安装 **KsuWebUIStandalone** 并授予 root；APatch 若安装/打开失败
  也建议尝试 KsuWebUIStandalone。
- 内核支持 `/dev/tun`（或 `/dev/net/tun`）。安装脚本会检查并提示。
- 建议关闭 Android 的“私人 DNS / Private DNS”，避免系统级 DoT 绕过 TUN 的
  DNS 劫持路径。
- 不要同时启用其他会创建 VPN/TUN 的代理模块或 VPN App；本模块会在需要时创建
  `mnclash0` 并写入自己的策略路由。与 MagicNet、Clash for Android、v2rayNG 等
  共存不在首版范围内。
- WebUI 依赖系统 WebView。Android 11 等旧设备可能仍自带 WebView 83，本版本通过
  `webui/modules/compat.js` 补齐其缺少的 `Element.replaceChildren`；已在
  WebView 83 + KsuWebUIStandalone 上验证页面可正常渲染。旧 WebView 不支持 flex
  `gap` 等较新 CSS，间距会略紧凑，完整视觉建议更新系统 WebView。
- 没有系统 `curl` 依赖。订阅下载由控制器完成：内置公共 CA bundle，并额外读取
  Android 系统/用户 CA；订阅域名使用公共 DNS 解析（不依赖 Android netd 的
  `/etc/resolv.conf`），失败时再回退系统解析器。

## 安装

1. 从 `dist/` 取得模块 ZIP：`NetLattice-Clash-v0.1.4.zip`。
2. 在 KernelSU、APatch（10568+）或 Magisk 管理器中安装 ZIP。使用 Magisk 时，请
   先安装 **KsuWebUIStandalone** 并授予 root；APatch 若安装或打开 WebUI 失败，
   也尝试安装 KsuWebUIStandalone。
3. 安装完成后：
   - 支持热安装的 KernelSU 会运行 `hotinstall.sh`，自动停止旧 daemon 并启动新版；
   - 若使用会保留后台进程的软重启，安装后执行软重启即可；
     当前版本的 `service.sh` 会在服务阶段先停旧 daemon、清日志并启动新版；
   - APatch 不支持本模块的 KernelSU 热安装，安装完成后请**重启设备**；若 APatch
     中安装失败或 WebUI 打不开，尝试安装 KsuWebUIStandalone 后从宿主应用打开
     本模块；
   - Magisk 同样需要重启设备；WebUI 需要 KsuWebUIStandalone 作为宿主；
   - 若不支持软重启/热安装、安装输出提示需要重启，或热切换未生效，请**重启设备**。
4. 模块安装时会同时安装 **NetLattice Clash** 启动器：点桌面/应用列表里的
   「NetLattice Clash」图标即可直接进入模块 WebUI；也可从 KernelSU / APatch
   管理器或 KsuWebUIStandalone 应用内打开。

升级（同一模块 ID）：直接刷入新 ZIP 覆盖安装，`/data/adb/netlattice-clash` 下的
订阅、应用与节点选择会保留；支持热安装或软重启时无需硬重启。每次 `service.sh`
启动前会停止旧 daemon，因此升级后新进程才会接管 TUN。日志会在每次模块激活时清空
一次，已下载到手机里的历史 `.log` 文件不受影响。

`v0.1.2` 修复：TUN 栈从 `mixed` 改为 `gvisor`，解决“TUN 已建立、出口是真实节点，
但选中应用只有 UDP 捕获、TCP 无法联网”的问题；加入 KernelSU 热安装；日志改为
新日志在上、设备时区、进入日志页自动刷新、激活时清空，并支持导出 `.log`。升级仍
保留你之前保存的出口；如果所选单节点不可用，请在 WebUI → 节点改选 `♻️自动选择`
或一个已知可用节点。

`v0.1.1` 修复：URL 导入在 Android 上的 DNS/根证书问题；默认出口改为优先选择
“自动选择/节点选择”策略组；路由表/规则索引改回 Mihomo Android 默认的
`2022/9000`。如果你从 `v0.1.0` 升级且之前选的是某个单节点，升级后仍会保留该
节点；若节点不可用，请在 WebUI → 节点选择 `♻️自动选择` / `🚀节点选择` 或一个
已知可用的节点。

`v0.1.3` 修复：`service.sh` 每次运行（开机、热安装、`ksud services` 软重启）都会先
用新二进制的跨版本 `shutdown` 停掉旧 daemon，等旧进程退出后再清空日志并启动新版。
这解决了“文件已是新版、旧 v0.1.1 进程仍占锁”的问题——尤其是会让后台 daemon
存活的极速软重启。v0.1.3 不改变 v0.1.2 的 gVisor/日志行为。

`v0.1.4` 更新：新冰蓝浅色主题与晶格立方图标；所有应用关闭后增加 20 秒关核宽限；
应用页新增已选应用列表与已卸载选中包清理；概览会话状态统一为“切换节点 / 管理
应用”；默认出口仍保留；自动入口仍为打开已选应用。

## 首次使用

1. **订阅**：粘贴 Clash YAML 订阅链接（可选填 User-Agent），或导入本地
   `.yaml/.yml` 文件/粘贴 YAML。只支持 Clash YAML（含 `proxies` 或
   `proxy-providers`）；`ss://`、`vmess://` 等分享链接和 base64 订阅需先转换为
   Clash YAML。导入会替换当前配置，失败不会破坏旧配置。
2. **应用**：搜索并勾选需要自动代理的应用，点“保存并应用”。建议先用 1–2 个
   容易彻底关闭的应用测试（例如浏览器 + 一个测试 App）。
3. **节点**：确认当前出口；可选具体节点或策略组（如“自动选择”）。
4. **打开任一已选应用**：概览应显示“代理已连接”。切到后台、打开另一个已选应用，
   观察内核保持运行且没有重启；关闭全部已打开过的选中应用进程后，内核会在约
   20 秒后停止；若在宽限内重新打开任一选中应用，则应取消关核且不重启内核。

WebUI 的“概览”会显示服务状态、内核状态、TUN、当前出口、前台应用、tracked
应用和错误；详细排查看“日志”页或下文命令。

### 本地预览 WebUI（演示数据）

不安装模块也可以先看界面。只使用 `mock.js` 的模拟数据，不会执行任何设备命令：

```powershell
cd netlattice-clash
python -m http.server 8777 --bind 127.0.0.1 --directory webui
# 打开 http://127.0.0.1:8777/?demo=1
```

预览页可用顶部场景下拉切换“运行中 / 等待 / 启动中 / 服务未运行 / 未配置 /
未选应用 / 错误 / 长文本”。真机 WebUI 地址不带 `?demo=1`，在 KernelSU / APatch
管理器中打开；没有管理器桥接时会显示明确的空状态，不展示假数据。

## 配置与行为说明

- 运行时配置由控制器生成，不改写用户原始 `base.yaml`。
- 为符合“选中应用全部走代理”，运行时不使用订阅的分流规则：去掉 `rules`、
  `rule-providers`、`sub-rules`、Geo 数据配置以及订阅自带的 `tun`、`dns`、
  `mode`、`port(s)`、外部控制等字段。这样也避免缺少 GeoIP/GeoSite 时启动失败。
- 运行时使用：
  - `mode: global`；被 TUN 捕获的流量全部走 `GLOBAL`。
   - 显式生成 `GLOBAL` select 组，第一项是用户保存的出口（新导入默认优先
     “自动选择”URLTest 组，其次主选择组，最后才回退单节点/首项），
    其余为订阅策略组/节点；因此全新启动时不会以 Mihomo 默认的 `DIRECT` 出口
    开始。之后控制器仍然通过 API 校正为用户选择。
    provider 内节点不在 `/proxies` 而是 `/providers/proxies`；控制器已合并两处
    数据，因此 provider 节点也可直接作为出口。
  - `tun.include-package` 为全部选中应用；`include-interface: [lo]` 仅接管
    本机应用流量；`strict-route`、DNS hijack、fake-ip。
  - 顶层 `ipv6: true` 让 TUN 接管 IPv6；DNS 侧默认不返回 AAAA（`dns.ipv6: false`），
    减少节点无 IPv6 出口导致的失败。纯 IPv6 字面量仍会进入 TUN。
  - `iproute2-table-index: 2022`、`iproute2-rule-index: 9000`（Mihomo Android
    默认值）。不要与本模块同时运行其他 Root TUN 模块。
- TUN 栈固定为 `gvisor`。v0.1.2 起不再使用 `mixed/system`：本模块的
  `include-package` 白名单会排除 root（UID 0），而 `mixed/system` 的 TCP 由内核
  listener 处理、回包以 root 发出，会绕过 TUN 表，导致 TCP 握手无法完成（v0.1.1
  真机日志表现为只有 UDP、没有 TCP）。代价是 gVisor 的 CPU/吞吐可能略低于
  system/mixed；后续如做性能优化，需在真机验证 listener 回程规则后再评估。
- 日志：`service.log` 与 `mihomo.log` 在每次模块激活（开机或热安装）时清空一次；
  Go 控制器、Mihomo 与导出文件使用设备当前时区；WebUI 每次进入日志页自动刷新，
  不随状态轮询，且界面新日志在上（`ui logs` 同为新→旧）。`下载日志` 会把两份日志
  合并写入
  `/sdcard/Download/NetLattice-Clash/NetLattice-Clash-logs-<本地时间>.log`；文件已脱敏
  URL 与常见凭据、按标准时间顺序（旧→新，最新在下），但仍可能含节点名称/地址。
- 仅支持 GLOBAL 出口选择；不支持规则模式、单应用 Direct/Bypass、Wi-Fi/热点策略、
  自定义规则、eBPF、Tailscale、MCP、订阅节点编辑等 MagicNet 高级功能。
- 若已选应用被卸载，它的包名会留在选中列表中；应用页顶部“已选应用”会标出“已卸载”
  并提供单个/一键清理。Mihomo 会忽略无法解析的包名，但只要仍有有效选中应用，就
  不会放宽 UID 白名单。选中 0 个应用时 TUN 会禁用。
- Android 14+ 的部分 ROM 对 `auto-detect-interface` 有已知兼容性讨论；真实节点
  全部不可用时请先按排错表收集 `mihomo.log` 与 `ip rule`。该风险尚未在真机验证。
- 如果 `v0.1.4` 仍出现“已连接但应用无网络”，先确认 WebUI 当前出口不是
  `🛑广告拦截`/直连组；再提供 `service.log` 的 `engine starting`（应显示
  `tun_stack=gvisor`）与 `mihomo.log` 中实际转发错误/是否出现 `[TCP]`。这能区分
  “出口节点不可用”、“出口选到了拦截组”和 TUN 栈问题。
- 应用列表的显示名由 MagicNet 的 `AppCatalogBridge`（DEX jar + `app_process`）
  读取；失败时自动回退为 `pm list packages` 的包名列表。
- 测速使用 `/proxies/{name}/delay` 并发测试当前 GLOBAL 中的节点；策略组不参与
  测速；provider 节点改用 `/providers/proxies/{provider}/{name}/healthcheck`。
  并发上限 16、总超时 45 秒；离线自动启核时另等最多 20 秒就绪，WebUI 命令 90 秒
  兜底。Mihomo v1.19.36 的
  `/group/GLOBAL/delay` 可能只返回 `DIRECT`，因此未采用。
- 不提供“手动一直开着”模式；启动触发是打开选中应用，或节点页“测速”的临时租约
  （租约约 2 分钟，可重复测速续期）。

## 常用命令（root）

```sh
MOD=/data/adb/modules/netlattice_clash
BIN=$MOD/bin/netlattice-clash

# 状态（JSON，与 WebUI 同源）
su -c "$BIN ui status"
su -c "$BIN ui proxies"
su -c "$BIN ui logs"
su -c "$BIN ui export-logs"     # 导出合并 .log 到 Downloads，返回保存路径

# 日志（原始文件/导出文件为旧→新；WebUI 显示新→旧）
su -c 'grep "daemon starting" /data/adb/netlattice-clash/logs/service.log | tail -n 2'
su -c 'grep "engine starting" /data/adb/netlattice-clash/logs/service.log | tail -n 2'
su -c 'tail -n 80 /data/adb/netlattice-clash/logs/service.log'
su -c 'tail -n 80 /data/adb/netlattice-clash/logs/mihomo.log'

# 进程 / TUN / 路由
su -c 'ps -A | grep -E "netlattice-clash|mihomo"'
su -c 'ip link show mnclash0'
su -c 'ip rule | grep -E "^9000:|^9001:|^9002:|^9003:"'

# 停止（卸载脚本也会调用）
su -c "$BIN shutdown"
```

首次运行或排错建议先查看 `service.log` 与 `mihomo.log`；WebUI/错误信息里返回的
日志会脱敏 URL 与常见凭据字段，原始日志文件仍可能包含节点地址、节点名称等
信息，分享前请自行检查并脱敏。模块自身不会把订阅 URL 写入日志。

## 排错速查

| 现象 | 优先检查 |
| --- | --- |
| 概览显示“后台服务未运行” | 是否重启过；`service.log` 是否有启动错误 |
| 看到旧版本或 UTC 旧日志 | 每次模块激活会清空日志；确认 `grep "daemon starting"` 最后一次是 `v0.1.4` 且带 `timezone=`。软重启/热安装未生效时重启一次 |
| URL 导入失败 | 看错误里的脱敏原因：DNS/TLS 失败先换 Wi-Fi/移动网络或改用本地 YAML；HTTP 错误检查订阅链接；校验失败确认是 Clash YAML 且节点提供者可访问 |
| 打开应用后内核没启动 | 是否选了应用并保存；应用是否真的到了前台；`ui status` 的 `foreground_error`、`last_error` |
| 内核启动但应用无法上网 | 先确认 WebUI 当前出口不是 `🛑广告拦截`/仅直连组，改选 `♻️自动选择` 或已知可用节点；关闭私人 DNS；确认 `engine starting` 为 `gvisor`，再看 `GLOBAL exit applied` 与 `mihomo.log` 是否有 `[TCP]`/转发错误 |
| 下载日志失败 | 确认已加载到日志；检查 `/sdcard/Download` 是否可写、存储是否挂载；重试“下载日志”或查看 `ui export-logs` 的报错 |
| 切到后台代理就断了 | 系统是否杀掉了应用进程（缓存的 `pkg:*` 进程是否还在）；看 tracked；最后一个进程消失后还会有约 20 秒宽限 |
| 所有应用关闭后代理还在 | 先看是否在 20 秒宽限内（概览会显示“等待断开代理”）；否则是否还有 tracked 进程（缓存进程/常驻服务） |
| 代理耗尽电量/耗电高 | 前台轮询为 1–1.5 秒；确认没有被系统保活的长驻应用持续 tracked |
| 与另一个代理冲突 | 关闭其他 VPN/TUN 模块；本模块不负责清理其他模块的路由 |

## 构建

源码构建需要 Python 3.9+ 与 Go（开发时使用 Go 1.27.5）。依赖已 vendored，
安装时不需要联网；`assets/` 已包含 Mihomo / 应用目录桥 / 许可证。

```powershell
cd netlattice-clash
$env:NETLATTICE_KEYSTORE_PASS = '<本地签名口令>'
powershell -ExecutionPolicy Bypass -File .\apk\build.ps1
python tools/build_release.py
```

首次构建 APK 需要设置签名口令 `NETLATTICE_KEYSTORE_PASS`，或使用被 `.gitignore`
排除的 `apk/keystore/password.txt`；签名密钥与口令不进入仓库，详见
[apk/README.md](apk/README.md)。

`apk\build.ps1` 需要 JDK 17+ 与 Android SDK 35 工具；缺失时其 `fetch_sdk.py`
会从腾讯镜像下载并校验（详见 [apk/README.md](apk/README.md)）。先构建启动器 APK，
再构建模块 ZIP；模块构建会校验并打包该 APK。也可使用仓库的 `tools/build.ps1`
（仅构建模块 ZIP，需已有 `apk/NetLatticeClashWebUI.apk`）。构建会先跑
`go test ./...`，然后生成
`dist/NetLattice-Clash-v0.1.4.zip`、`.sha256` 与 `dist/build-report.json`。
真实 Mihomo 的宿主端集成测试默认跳过；设置 `NETLATTICE_CLASH_TEST_MIHOMO` 指向
Windows/Linux 的 Mihomo 可执行文件后再运行 `go test ./...` 即可启用。

```powershell
$env:NETLATTICE_CLASH_TEST_MIHOMO = "C:\path\to\mihomo.exe"
cd src; go test ./...
```

首次安装/运行资产时，`assets/SHA256SUMS` 内的哈希会被构建脚本校验；缺失或哈希
不匹配会中止打包。`research/` 与 `reference/` 仅用于开发研究，不进入 ZIP；
公开仓库只保留 `research/` 中小体积的笔记、fixture 与图标源，Windows 二进制、
`research/legacy-scripts/` 和 `reference/` 不提交。

## 已完成的验证

- Go 单元测试：配置生成/剥离、GLOBAL 构建、离线选项、前台解析（多版本
  `dumpsys` 格式）、自动会话状态机、上传/导入事务、安全文件名、状态脱敏。
- Go 状态机覆盖：A 打开→后台保持→B 打开不重启→B 关闭→A 关闭停止；
  未打开过的选中应用不延长会话；取消/新增选中应用触发重启；缺配置时停内核；
  失败退避；内核意外退出重启；检测失败不误停；fallback 选择回调。
- Go 关核宽限测试：最后应用退出后保持内核并设 20s 期限；19.999s 不停、整 20s
  停止；宽限内重开原应用或另一选中应用取消且不重启；配置/选中列表变化、清空选中、
  配置缺失立即停核；engine 意外退出/Stop 失败重试；GMS 30s 后进入 20s 宽限、
  GMS 宽限中返回取消；状态 `shutdown_pending` / `shutdown_at` 的填充与离线清理。
- Go 离线测速探针测试：租约文件写入/原子替换/0600、单行 UTC RFC3339、损坏/超长/
  多行/过期文件丢弃、10 分钟 clamp、daemon tick 先消费再推进状态机、宽限中收到租约
  取消 `ShutdownAt`、同时运行 daemon 与 engine 时的 CLI 流程（20 秒就绪等待、成功/
  失败后都续租、tracked 非空不写租约、超时清理残留请求）、无配置/无选中/daemon
  离线/启动失败/未就绪错误码、状态 `probe_active` / `probe_until` 的填充与离线清理、
  探针启动失败清租约且不无限重试、tracked 回归清租约、探针配置变化重启。独立复跑
  `go test -count=1 ./...` 通过（顶层 104 PASS，含真实 Mihomo API/provider/`-t`）。
  WebUI 启动器请求测试覆盖：缺失请求不触发、新鲜请求触发并删除、过期/未来时间
  异常请求丢弃并删除、同名目录不触发且不删除。
- 模块启动脚本测试（`sh tests/module/test_webui_launcher.sh`，POSIX sh + 假 `am`，
  57 项）：APatch 识别与 `id`/`name` 启动参数、APatch 失败后 KsuWebUI 兜底、
  Magisk 分支识别与 KsuWebUI 优先、KernelSU token 深链与 Activity 回退、KernelSU
  + MAGISK_* 兼容环境不被误判为 Magisk、通用脚本不残留旧 token、KernelSU 选择
  逻辑回归。APatch 入口尚未做真机验证；KsuWebUIStandalone 已在 Android 11 +
  Magisk 与 Android 13 + Magisk Alpha 实测。
- WebUI 测试（`node tests/webui/run-all.mjs`，15/15 组）：52 项单元测试、
  97 项静态安全检查（严格 CSP、无远程资源、无 XSS 汇、16 个命令全覆盖、旧
  WebView 兼容层加载顺序）、
  233 项 DOM 全流程检查（含 20 秒等待断开、应用页已选列表/已卸载清理、左右滑动
  切页/方向动画/指示条、日志自动
  刷新/新日志在上/下载、返回栈、强行停止紧凑菜单与靠边对齐、上传/选择/错误/键盘
  等）；其他模式与场景组全部通过。
- 滑动手势 WebUI 覆盖：从左滑到下一页、从右滑回上一页、子页间 replace 与回概览
  back 的历史规则、`data-enter` 前/后方向、边界不越界、竖向拖动不切页、短慢横拖
  不切页、普通输入框与已聚焦搜索框不启动手势、未聚焦的搜索框与页内子标签可启动
  手势、从已选 chips 与应用行开始的手势生效、滑动后的幽灵点击被拦截。
- 离线测速 WebUI 覆盖：引擎未运行但 daemon/配置/已选应用就绪时，节点页“启动并测速”
  自动启核并展示结果、probe 提示、延迟徽标；daemon 离线/未配置/未选应用/内核未就绪
  的错误分支；mock 上 probe 租约到期后进入 20 秒宽限再停核。
- 键盘避让 WebUI 覆盖：文本输入框判定（排除 checkbox/file/button 等）、
  `innerHeight`/`visualViewport.height` 取较小值、按吸顶标题栏与底部操作条动态
  计算安全区、已可见时不滚动、过高文本框只保证顶部可见、resize 后只滚动一次且
  可清理监听。
- 应用页已选 chips 滚动修复：容器改为约 4 行（`min(174px, 26vh)`），去掉
  `overscroll-behavior: contain`、改为 `overscroll-behavior-y: auto` 并加
  `-webkit-overflow-scrolling: touch`，与 `.log-view` 一样允许滚动手势在列表边界
  继续滚动整页；静态检查锁定该规则，真机已验证内层滚动→整页续滚。
- Go 新规则测试：GMS 退后台约 30s 解除保活、回前台恢复、计时重置/探测失败暂停、
  仅 GMS 保活时停内核、其他应用仍保活时不重启内核；`ui force-stop` 校验已选包名、
  成功/失败结果与错误码。
- Go 日志/时区测试：`reverseLogLines`（含尾部换行）、`ui logs` 新→旧顺序、
  `ui export-logs` 合并文件/标准旧→新顺序/URL 与凭据脱敏/同秒重名不覆盖、内嵌
  `time/tzdata` 与 UTC offset 解析；导出测试使用临时目录，不写共享存储。
- 真实 Mihomo v1.19.36 Windows 主机测试：生成的运行时配置通过 `mihomo -t`；
  通过真实 REST API 验证 `GLOBAL` 初始出口、`/proxies` 包装结构解析、
  节点/策略组设置、有效出口链。
- 真实订阅验证：导入一份真实 Clash YAML 订阅（69 个节点、9 个策略组）成功，
  生成运行时通过 `mihomo -t`；在主机 Mihomo 上以保存节点为初始 GLOBAL 出口，
  经本地 HTTP 入口访问 HTTPS 返回 204。订阅内容与节点信息未写入本仓库或 ZIP。
- `v0.1.1` 重新验证：不设置任何代理环境变量，URL 导入经由新的公共 DNS/内置 CA
  解析链直接成功；默认出口为“自动选择”组，经生成的本地 HTTP 入口访问 HTTPS
  返回 204。
- 打包验证：ZIP 必含文件、Unix 可执行位、AArch64 ELF、资产哈希、许可证。

- v0.1.1 真机日志：daemon v0.1.1 启动；`mnclash0` 建立；
  `GLOBAL exit applied` 的出口是真实节点；但 `ip stack: Mixed` 下只记录到
  `[UDP]`，没有任何 `[TCP]`。这组证据用于确定 v0.1.2 的 `gvisor` 方案。
- v0.1.2 真机（目标设备，Android 17 / KernelSU 4.3.0-r2，临时 root）：
  - 首次安装后，软重启只重跑 `ksud post-fs-data → ksud services`，旧
    v0.1.1 daemon（pid 8107）仍存活；新实例报 `daemon already running`，而活动文件
    已是 v0.1.2。该现象直接促使 v0.1.3 在 `service.sh` 中主动停旧 daemon。
  - 手动执行 `netlattice-clash shutdown` + `service.sh` 后：新 daemon 为 v0.1.2；
    `service.log` 首行为本地时间 `16:21:25` 且带 `timezone=Asia/Shanghai (UTC+08:00)`，
    旧日志已清空；`engine starting ... tun_stack=gvisor`；Mihomo 日志
    `ip stack: gVisor`。
  - Via 打开 `https://www.google.com` 页面成功；Mihomo 记录到 47 条 `[TCP]`、
    23 条 `[UDP]`（统计时点），包含 `[TCP] ... www.google.com:443 using GLOBAL`。
  - `ui subscription-update` 使用已保存 URL 重新下载成功（保留原出口）；
    `ui export-logs` 写入 `/sdcard/Download/NetLattice-Clash/`，头部显示设备时区、文件
    按旧→新排列；WebUI“下载日志”也由用户成功导出。
- v0.1.3 真机（同一临时 root 设备）：
  - `ksud module install` 把新包放进 `modules_update`（未执行热安装）；执行设备的
    软重启（`ksud post-fs-data → ksud services`）后，新 `service.sh`
    先停旧 daemon：新 daemon 为 pid 61705 / v0.1.3，旧 v0.1.2 进程退出，日志清空，
    `modules_update` 消失。软重启升级路径验证通过。
  - 打开 Via 访问 Google：`engine starting ... tun_stack=gvisor`，
    `ip stack: gVisor`，在测试窗口记录了 `[TCP]` 与 `[UDP]`。
  - `ui force-stop bWFyay52aWE=` 返回 `{"force_stopped":true,"package":"mark.via"}`；
    Via 进程退出、tracked 移除，因它是唯一保活应用，Mihomo 停止并拆除 TUN。
  - 真实 KernelSU WebUI（模块“打开”）：概览正常显示后端状态；从概览切到“应用”再
    切到“日志”，按 Android 返回键只回到概览，再按返回退出 WebUI 回到管理器；子页
    切换不累积返回层级。
  - 概览“保持连接的应用”中点击 Via 的 chip，弹出紧凑菜单（“× 强行停止”）；靠屏幕
    左侧的菜单会自动对齐 chip 且不越出屏幕；点击外部可关闭，菜单在数秒内稳定显示。
  - 通过该菜单强行停止 Via：Via 进程消失、tracked 清空，Mihomo 停止并拆除 TUN，
    daemon 继续运行；结果与 `ui force-stop` CLI 一致。（KernelSU 会同时弹出一次
    “Shell 已被授予超级用户权限”的自身提示，不是本模块的错误。）
- v0.1.4 真机（同一临时 root 设备）：
  - **模块列表**：更新后的介绍包含刷入时自动安装快捷方式（桌面图标）的说明。
  - **WebUI**：新冰蓝主题与晶格立方图标生效；概览/应用/日志页视觉正常。
  - **20 秒宽限（到期）**：从概览“× 强行停止”停掉最后一个保活应用后，tracked 清空
    而内核继续运行；概览显示“等待断开代理”和约 16 秒倒计时；约 20 秒后 daemon 记录
    `engine shutdown grace expired; engine stopped`，Mihomo 与 TUN 停止，daemon 继续运行。
  - **20 秒宽限（重开取消）**：强停 Via 后约 3 秒内重新打开 Via；engine PID 28456 与
    restart_count 未变，`shutdown_pending` 清除，日志记录
    `keep-alive app returned during shutdown grace; shutdown cancelled, engine stays running`。
  - **应用页已选列表**：真机显示 16 个已选应用，可逐个移除；临时加入一个不存在的包后
    刷新目录，面板出现“移除已卸载的 1 个”和警告；一键清理（草稿变 16，仍未保存）后
    点“保存并应用”，后端选择回到原来的 16 个（与测试前逐项比对无差异）。
  - **gVisor/TCP**：service 日志含 `tun_stack=gvisor`，Mihomo 日志
    `ip stack: gVisor`，测试窗口记录 16 条 `[TCP]` 与 5 条 `[UDP]`。
  - **离线测速自动启核**：引擎停止（`engine=false`）、tracked 为空时，节点页显示
    “启动并测速”与离线说明。点击后 service 日志出现
    `probe lease accepted until 2026-12-29T11:31:50Z`、
    `engine started for probe lease (no tracked apps, lease until ...)`；约 8 秒后
    `ui delay` 测速结束把租约续到 11:31:58Z。状态为 engine running/ready、tracked 空、
    `probe_active=true`、`probe_until` 有效；节点页显示延迟结果与
    “测速临时内核运行中（当前没有应用保活）；约 … 秒后自动关闭…”，测速按钮恢复可
    重复测速。
  - **探针租约到期**：19:31:59 日志 `probe lease expired; resuming normal engine lifecycle`，
    随即进入 20 秒关核宽限（deadline 19:32:19）；19:32:19
    `engine shutdown grace expired; engine stopped`，engine=false、probe 字段清空，daemon
    仍在运行。
  - **租约内打开已选应用接管**：19:34:08 探针启动（probe_until 11:36:08Z），19:34:16
    测速结束续租到 11:36:16Z；19:34:17 打开 Via 后日志
    `tracking selected app from foreground: mark.via`、
    `tracked apps are active; clearing probe lease`；状态变为 tracked=`mark.via`、
    `probe_active=false`、`shutdown_pending=false`，且没有新的 `engine starting`，即
    内核未重启直接接管。随后 `am force-stop mark.via` 使进程完全退出，19:34:32 日志
    `tracking ended, app process fully gone` → 20 秒宽限（deadline 19:34:52Z）→
    19:34:53 停核。
  - **概览测速模式**：真机显示标题“测速模式运行中”、信号“临时测速”、约 114 秒倒计时
    及“打开任一选中应用后会接管为正常会话”；按钮为“切换节点 / 管理应用”，事实区显示
    “保持连接 0 个 / 当前没有应用保活”和“内核 运行中 … · 临时测速”。
  - **应用页已选 chips 滚动**：16 个已选时 chips 区域显示 4 行并独立滚动。从 chips
    区域上滑第 1 次，内层列表滚到最后一行（Google Play 游戏 … XBOX）；在同一位置继续
    上滑，整页开始滚动，露出“全部 671 / 用户应用 248 / 系统应用 423”筛选；再次上滑
    正常显示 3 Button Navigation Bar、3DMark、115 等应用行。修复前
    `overscroll-behavior: contain` 会把滚动手势困在 chips 内。该轮通过热更新
    `webroot/styles.css` 验证，未重启 daemon；完整模块包以 `dist/` 与下载目录的
    最终 ZIP 为准。
  - **左右滑动切页与顶部指示条**：在正文区域左滑可从概览 → 应用 → 订阅 → 节点 →
    日志，右滑逐页返回并回到概览；顶部共享下划线出现在当前标签（应用/订阅/节点/
    日志），选中图标带弹出动画。历史规则保持：概览为根、子页之间 replace、回概览
    back。动画本身由 DOM 的 `data-enter`/方向状态与静态规则/WAAPI 断言覆盖，真机
    验证的是逐页切换结果与指示条位置（未逐帧录像）。
  - **已选 chips 与日志文本区的滑动修复**：第一版在 `#main` 上声明
    `touch-action: pan-y pinch-zoom`，但 chips 与 `.log-view` 是内层滚动容器，浏览器
    仍把其中的横向手势用于平移，表现为整页被横向带动且不切页。修复为：
    `.pick-chips`、`.log-view` 各自设置 `touch-action: pan-y pinch-zoom`（保留竖向
    滚动/双指缩放，把横向手势留给 JS），`html`/`body` 增加 `overflow-x: clip`。
    真机验证：从已选 chips 左滑可进入订阅页；从日志文本区右滑可进入节点页；日志页
    竖向滚动正常；chips 内竖滑仍正常。
  - **搜索框与日志子标签横滑修复（2026-12-29 晚）**：此前 `SWIPE_IGNORE_TOUCH`
    包含 `input`/`.search`/`.subtabs`，且 `.subtabs` 的 `touch-action:auto` 把横向
    手势留给浏览器，导致应用/节点搜索框和日志页两个子标签标题上左右划不动。
    修复后：未聚焦的搜索框和页内 `.subtabs` 可启动切页，已聚焦搜索框与非搜索
    输入框仍不启动；搜索框/子标签条设置 `touch-action: pan-y pinch-zoom`；日志
    工具栏在 ≤440 px 隐藏文件名后缀，让“服务日志”“Mihomo 内核日志”两个标题完整
    显示。真机（1440×3168、密度 640、360 CSS px）验证：节点搜索框左滑进入日志、
    应用搜索框左滑进入订阅，键盘均未弹出；从两个日志子标签分别右滑都回到节点。
    输入时键盘正常弹出；聚焦时不切页由 DOM 测试覆盖（当时尚未实现键盘避让，
    真机键盘覆盖了搜索框，未在其上做横滑复核，见下条）。本轮改动仅热推到激活模块的 `webroot/app.js` 与
    `webroot/styles.css`，最终 ZIP 未重建。
  - **键盘避让（2026-12-29 晚）**：模块 WebView 在键盘弹出时会把布局视口从
    360×754 缩到 360×481 CSS px，但不会自动滚动聚焦输入框（节点搜索框聚焦后
    位于 492–538px，完全在 481px 以下）。新增 `webui/modules/keyboard.js`：焦点
    进入文本输入框或 window/visualViewport 发生 resize 时，读取较小的
    `innerHeight`/`visualViewport.height`，扣除吸顶 `.topbar` 与底部 `.apps-bar`
    后，把输入框滚到剩余安全区中央；YAML 大文本框过高时改为顶部对齐到标题栏下方。
    真机验证：节点搜索框、应用搜索框、订阅 URL、本地 YAML 文本域聚焦后均完整显示
    在键盘上方（`mInputShown=true`）；应用页搜索框位于吸底“保存并应用”操作条
    上方；返回键收起键盘后页面可继续滚动/滑动。`index.html` 的 viewport 增加
    `interactive-widget=resizes-content`；不写死机型尺寸，无 `visualViewport` 时
    回退到 `innerHeight`。悬浮/分屏键盘若完全不缩小 WebView 视口，无法保证避让。
  - **WebUI 启动器 APK 与整包重刷（2026-12-29 晚）**：新增单功能启动器
    `apk/NetLatticeClashWebUI.apk`（`com.netlattice.clash.shortcut`，versionCode 5 /
    versionName v0.1.4，58,153 bytes，应用图标仅无边框白底完整图文版），由
    `module/customize.sh` 在刷入时通过 `pm install -r --user 0` 安装。启动器没有
    任何权限，也不调用 root 或其他应用；点击后只写
    `/data/user/0/com.netlattice.clash.shortcut/files/webui.open`。模块 root 守护进程
    每 200 ms 检查该文件（20 秒 TTL），消费后执行安装时生成的
     `/data/adb/netlattice-clash/open-webui.sh`：
     - KernelSU 系：优先用当前管理器的 `intent_token` + 解析出的 `ksu://webui`
       导出组件启动，失败则回退到已知的 SukiSU/KernelSU WebUI Activity；
     - APatch（10568+）：在 `APATCH=true` 的刷入环境中选择 `me.bmax.apatch`，
       由 root 守护进程直接启动未导出的
       `me.bmax.apatch/.ui.WebUIActivity`，传入 `id=netlattice_clash`、
       `name=NetLattice Clash` 与 `apatch://webui/netlattice_clash`；若 APatch
       中安装失败或 WebUI 打不开，建议安装 KsuWebUIStandalone，
       再从宿主应用打开本模块；
     - Magisk：安装脚本通过 `MAGISK_VER_CODE` / `MAGISK_VER` 识别刷入环境；Magisk
       没有内置模块 WebUI，脚本尝试 KsuWebUIStandalone；
     - KsuWebUIStandalone 同时作为 APatch 和 KernelSU 系的兜底；KernelSU 系脚本
       随后还会尝试 APatch 入口。
     启动成功后脚本执行 `am force-stop` 启动器。安装脚本在 KernelSU 下优先识别
     刷入时前台管理器，按 `com.sukisu.ultra → me.weishu.kernelsu →
     com.sukisu.nova → me.yuki.fina → com.rifsxd.ksunext` 顺序取带 token 和
     导出组件的候选；脚本权限 0700、token 只保存在 root 私有目录，不打印、不写入
     APK 或共享存储。APatch 入口未做真机验证；KsuWebUIStandalone 已在
     Android 11 + Magisk 与 Android 13 + Magisk Alpha 实测；非 APatch 刷入时生成的
     脚本也保留 APatch 与宿主回退，便于用户切换管理器后尝试打开。
    - 真机流程：构建含 APK 的新 ZIP → `ksud module install` 安装到
      `modules_update` → 软重启 → 激活模块目录含 58,153 字节的
      `NetLatticeClashWebUI.apk` 和新守护进程（ELF SHA-256 与构建一致），旧助手
      APK 被 versionCode 5 覆盖；`/data/adb/netlattice-clash/open-webui.sh` 已生成。
      force-stop 管理器后点启动器图标：守护进程日志记录
      `webui launch request handled`，顶部直接进入
      `com.sukisu.ultra/.ui.webui.aoiswwnqeowActivity`，请求文件已删除；无中间页、
      无跨应用选择框。进入 WebUI 后启动器 `pidof` 为空，`dumpsys activity recents`
     中启动器任务只存在于 `mHiddenTasks`（`sz=0`）；最近任务中属于 NetLattice
     的卡片只剩 WebUI，不再出现此前截图中的黑色启动器卡片。
    - Magisk 实测（2026-12-30，OPPO Reno3 5G / Android 11 / Magisk 30.7 /
      KsuWebUIStandalone / WebView 83.0.4103.106）：Magisk 刷入并重启后，
      KsuWebUI 直接打开与点桌面启动器均成功进入模块 WebUI，订阅页切换正常；
      导入真实 URL 订阅并选择 Via 后：服务日志出现
      `engine starting ... tun_stack=gvisor table=2022 rule=9000`；Mihomo 日志
      `[TUN] Tun adapter listening at: mnclash0(...), ip stack: gVisor`，以及
      `[TCP] ... --> example.com:443 using GLOBAL`、`www.cloudflare.com:443`；
      Cloudflare trace 返回 `loc=US`、`colo=SJC`。强停 Via 后 3 秒进入
      `shutdown_pending` 且 TUN 保留，约 20 秒后 `engine shutdown grace expired;
      engine stopped`，`mnclash0` 消失。该出口下 Google 首页未完成加载；
      example.com 与 Cloudflare trace 正常。
    - Magisk Alpha 实测（Xiaomi 12 / Android 13 / Magisk Alpha +
      KsuWebUIStandalone）：Magisk Alpha 刷入、KsuWebUI 直接打开、桌面启动器
      打开、订阅页切换通过；代理/TUN 业务未在该环境完整验证。
    - 方案取舍：早期尝试让 APK 直接带 token 启动管理器的导出组件，在目标机上被
      “打开其他应用”权限/管理器包隐藏/AppJumpPrompt 拦截（日志为
      `ActivityNotFoundException` 或只暴露 `FinaSU`）。最终改为“APK 写私有触发文件、
      root 守护进程打开 WebUI”，绕开厂商跨应用限制。旧伴生 APK 的界面、固定
      快捷方式、蓝边/无边框快捷方式图标与 `module/icons` 已全部移除；不再保留蓝边
      图标版本。

**尚未验证**：GMS 退后台 30 秒规则的真实 Android 场景（仅 Go 状态机测试）；
KernelSU 热安装在支持的版本上是否真的由管理器执行；`include-package` 对未选应用的
隔离范围；KernelSU / APatch / Magisk 宿主 WebView 的 `window.ksu.exec` 全量交互；
各厂商省电策略；其他 ROM 的软重启行为；`dumpsys` 在本机 ROM 的前台格式；各厂商
软键盘/悬浮键盘的避让（仅目标机标准键盘已实测）；原版 KernelSU 等其它管理器的
token 提取/导出组件探测/启动脚本未经真机验证（目标机为 SukiSU Ultra；旧版无
`ksu://webui` 时依赖 WebUI Activity 回退名称）；APatch 的未导出 WebUIActivity
启动、Xiaomi 12（Magisk Alpha）的代理/TUN 业务未经真机验证（KsuWebUIStandalone
已在 Android 11 + Magisk 与 Android 13 + Magisk Alpha 验证；OPPO Reno3 5G 的
Magisk 订阅导入、Via 经 TUN/GLOBAL、出口 US/SJC 与 20 秒宽限停核已通过）；
Android 7.1–10、
12、14–16 未逐一真机验证；启动器与 daemon 请求路径固定为 user 0；v0.1.4 的返回键
未单独复测（v0.1.3 真机已验证，且 v0.1.4 历史逻辑未改）。请按
[真机验收清单](docs/device-testing.md) 测试后反馈。

（真实订阅/节点连通性已在主机 Mihomo 上验证；v0.1.1 真机 TUN 路径已部分验证；
v0.1.2 真机已验证 gVisor/TCP 联网、URL 更新、日志导出与激活清空；v0.1.3 真机验证
了软重启自动换 daemon、gVisor/TCP、返回键与强行停止命令；v0.1.4 真机验证了
冰蓝主题与图标、20 秒宽限到期/取消、应用页已选列表与已卸载清理、节点页离线
测速自动启核（到期/接管/概览测速模式）、已选 chips 与日志文本区的左右滑动切页；
OPPO Reno3 5G 的 Magisk 订阅导入与代理/TUN 也已验证。
日志页视觉已由真机截图确认。）

## 目录结构

```text
netlattice-clash/
  README.md                   本文件
  LICENSE                     MIT（本项目）
  THIRD_PARTY_NOTICES.md      第三方声明
  docs/                       架构、WebUI API、WebUI 简报、Mihomo 说明、真机验收
  module/                     KernelSU / APatch 安装脚本（含 hotinstall.sh）与 module.prop
  apk/                        单功能 WebUI 启动器 APK 源码、资源与无 Gradle 构建脚本
  webui/                      原生静态 WebUI 源码
  src/                        Go 控制器源码与测试（含 vendor）
  assets/                     已固定的二进制、jar、许可证、校验和
  tools/                      构建脚本
  tests/                      WebUI 自测、静态检查与模块启动脚本测试
  dist/                       构建产物（ZIP、SHA256、报告）
  research/                   资产/接口研究笔记（不打包）
```

## 许可与致谢

- 本项目代码：MIT（见 [LICENSE](LICENSE)）。
- 暖纸/墨黑控制台的视觉思路与 Android 应用目录桥来自 **MagicNet**，MIT，
  Copyright (c) 2025 LIghtJUNction；当前 NetLattice Clash 的晶格立方图标与冰蓝
  强调色为本项目新设计。
- 代理内核 **Mihomo**，GPL-3.0；其二进制与对应源码归档随附，详见
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 感谢 MagicNet、MetaCubeX/Mihomo、KernelSU 以及相关 Root 模块社区的公开工作。
