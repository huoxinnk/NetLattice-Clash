# NetLattice Clash WebUI 启动器 APK

给 KernelSU / APatch / Magisk 模块 `netlattice_clash` 用的单功能启动器。它没有界面、
按钮、权限或快捷方式管理功能：**在桌面点「NetLattice Clash」图标，直接进入模块
WebUI**，且不留在最近任务/后台。启动器 APK 支持 Android 7.1–17（arm64-v8a）。

模块刷入脚本会安装它并配置 root 启动入口，详见下文“刷入与运行链路”。

## 交付物

| 项 | 值 |
| --- | --- |
| APK | `apk/NetLatticeClashWebUI.apk` |
| 大小 | 58,153 bytes（56.8 KiB） |
| SHA-256 | `0AD0F6B8265CD0DE21FAF0AF1828F316BEBF0C935FD02E8483F3DC17A0DD502A` |
| 包名 | `com.netlattice.clash.shortcut` |
| 应用名 | NetLattice Clash |
| 版本 | `versionCode=5`、`versionName=v0.1.4`（与模块本体一致） |
| minSdk / targetSdk / compileSdk | 25 / 34 / 35 |
| 启动 Activity | `com.netlattice.clash.shortcut.MainActivity`（LAUNCHER，exported，singleTask） |
| 任务属性 | `excludeFromRecents=true`、`noHistory=true`；结束时 `finishAndRemoveTask()` |
| 权限 | 无 |
| 签名 | 自建 PKCS12 keystore，v1+v2+v3 有效；证书 SHA-256 `dfc6e0255b4d659b0b037288d712df5b3a793c48ea90a442bb317e1c9926cd9a` |

应用图标只有一个版本：**无边框、白底、完整图文版**
（`research/icon-candidates/shortcut-full-noborder.png`，512×512，生成 48/72/96/144/192
px 五档 PNG）。不再保留蓝边图标，也不再有固定快捷方式图标、额外 launcher 别名或
adaptive icon XML。

## 刷入与运行链路

启动器不直接启动其它应用，也不申请 root。实际链路如下：

```text
点桌面图标（MainActivity）
  → 在自身私有目录写 webui.open 请求（约 4 秒内等待被消费）
  → 模块 root 守护进程（每 200ms 检查、20 秒 TTL）消费请求
  → 执行 /data/adb/netlattice-clash/open-webui.sh（root-only，0700）
  → KernelSU 系：用 intent_token 启动其导出的 ksu://webui 组件
     （失败时回退到已知的 KernelSU/SukiSU WebUI Activity）
  → APatch：root 直接启动未导出的 me.bmax.apatch/.ui.WebUIActivity，
     传入 id/name 与 apatch://webui 数据
  → Magisk：没有内置模块 WebUI，尝试 KsuWebUIStandalone
  → APatch / KernelSU 系主入口失败后，也尝试 KsuWebUIStandalone；
     非 APatch 刷入的脚本末尾还会尝试 APatch 入口
  → 启动成功后 root 脚本对启动器执行 am force-stop，清掉其后台与最近任务
  → 管理器的模块 WebUI 或 WebUI 宿主直接显示
```

`module/customize.sh` 在刷入时完成：

1. 用 `pm install -r --user 0 -S <size>`（APK 从 stdin 传入）安装或更新本 APK；
   兼容回退为 `pm install -r --user 0 <apk>`。
2. 识别管理器（优先刷入时前台管理器，再按 `com.sukisu.ultra`、`me.weishu.kernelsu`、
   `com.sukisu.nova`、`me.yuki.fina`、`com.rifsxd.ksunext` 顺序），从
   `/data/user/0/<pkg>/shared_prefs/settings.xml` 读取 `intent_token`（也检查
   `/data/user_de/0`），并用 `cmd package resolve-activity` 解析该管理器导出的
   `ksu://webui` 组件。若刷入环境带 `APATCH=true`，则直接选择 `me.bmax.apatch`；
   APatch 的 WebUIActivity 未导出、不使用 KernelSU token，改由 root 守护进程用
   `id`/`name` extras 启动。若 APatch 中安装失败或 WebUI 打不开，建议安装
   KsuWebUIStandalone，再从宿主应用打开本模块。
   若刷入环境带 `MAGISK_VER_CODE` / `MAGISK_VER`（且不是 APatch），则选择
   Magisk 分支；Magisk 没有内置模块 WebUI，必须由用户安装
   KsuWebUIStandalone 作为宿主。
3. 生成 `/data/adb/netlattice-clash/open-webui.sh` 并设为 `0700`。脚本包含注入的
   token，只保存在 root 私有目录；不打印 token，也不写入 APK、共享存储或日志。
   APatch 与 Magisk 模式不写 KernelSU token。KernelSU 系脚本保留已知 WebUI
   Activity 回退；APatch / KernelSU 系脚本都会尝试 KsuWebUIStandalone（若用户
   已安装），KernelSU 系脚本随后还会尝试 APatch 入口。启动器本身仍不申请
   root，也不直接启动宿主。
   脚本在 WebUI 启动成功后执行
   `am force-stop com.netlattice.clash.shortcut`，确保启动器不会停留在后台或
   最近任务。
4. 把 APK 副本复制到 `/sdcard/Download/NetLattice-Clash/NetLatticeClashWebUI.apk`，
   便于手动安装/排查。

为什么不让启动器直接带 token 打开管理器：在目标设备上，普通应用受
“打开其他应用/关联启动”权限与包可见性限制，即使声明 `QUERY_ALL_PACKAGES`，
`com.sukisu.ultra` 等管理器仍不可见，显式启动报 `ActivityNotFoundException` 或
弹出系统确认框。因此改由已运行在 root 下的模块守护进程执行启动。该方案不修改
系统权限、不写入厂商数据库，也不要求用户给启动器授予 root。

守护进程侧实现见 `src/webui_launch.go`：请求新鲜度/TTL 消费、root-only 脚本执行
与 200ms 轮询；宿主测试见 `src/webui_launch_test.go`。

## 真机验证

在目标机（iQOO 15 Ultra / Android 17 / SukiSU Ultra v4.3.0-r2）上完成：

- 重新构建模块 ZIP，经 `ksud module install` 安装（写入
  `/data/adb/modules_update/netlattice_clash`），再执行软重启；
- `modules_update` 消失，活动模块含 `NetLatticeClashWebUI.apk` 与新版本
  `netlattice-clash` 控制器；APK 版本为 v0.1.4 / versionCode 5；
- 安装输出显示启动器安装成功、root 启动入口为 `com.sukisu.ultra`；
- 关闭管理器后从启动器 Intent 打开应用：守护进程日志出现
  `webui launch request handled`，顶部直接进入
  `com.sukisu.ultra/.ui.webui.aoiswwnqeowActivity`，无助手界面、无跨应用确认框。
- 最近任务检查：进入 WebUI 后，启动器进程 `pidof` 为空，`dumpsys activity recents`
  中启动器任务位于 `mHiddenTasks`（`sz=0`）、不出现在最近任务卡片；NetLattice
  相关的最近任务只剩 WebUI 卡片，不再有黑色/透明的「NetLattice Clash」启动器卡片。

**Magisk 实测（2026-12-30，OPPO Reno3 5G / Android 11 / Magisk 30.7 /
KsuWebUIStandalone / WebView 83.0.4103.106）**：

- Magisk 刷入后重启；`open-webui.sh` 为无 token 的 Magisk 分支，包含
  KsuWebUIStandalone 宿主入口；`open-webui.sh` 权限为 0700。
- KsuWebUI 直接打开与点桌面启动器均成功进入 NetLattice Clash 的 WebUI；守护进程
  记录 `webui launch request handled`，启动器进程退出、请求文件已删除。
- WebView 83 下通过 `compat.js` 补齐 `replaceChildren`，页面正常渲染，概览与
  订阅页切换正常。
- 2026-12-30 追加代理/TUN 验证：导入真实 URL 订阅并选择 `mark.via`；打开 Via
  后服务日志出现 `engine starting ... tun_stack=gvisor table=2022 rule=9000`，
  Mihomo 出现 `[TUN] ... mnclash0 ... ip stack: gVisor` 与
  `[TCP] ... --> example.com:443 using GLOBAL`、`www.cloudflare.com:443 using GLOBAL`；
  Cloudflare trace 返回 `loc=US`、`colo=SJC`；Via 加载 example.com 正常（该出口下
  Google 首页未完成加载）。强停 Via 后进入 20 秒宽限，约 20 秒后
  `engine shutdown grace expired; engine stopped`，`mnclash0` 消失。

**Magisk Alpha 实测（Xiaomi 12 / Android 13 / Magisk Alpha + KsuWebUIStandalone）**：

- Magisk Alpha 刷入、KsuWebUI 直开、桌面启动器直开、订阅页切换通过；
  代理/TUN 业务未在该环境完整验证。

APatch 启动入口尚未在对应真机验收。

说明：最终模块 ZIP 在功能验证后又更新了文档并重新构建；APK 与控制器源码/构建
配置未变。重新构建 APK 自身时，由于 `classes.dex`/签名/压缩条目时间戳，SHA-256
可能变化；表中的哈希对应本次交付的 APK。

## 构建

要求 Windows PowerShell 5.1+ 或 PowerShell 7、JDK 17+、Android SDK platform-35
与 build-tools 35.0.1。若 SDK 工具缺失，`build.ps1` 会调用 `tools/fetch_sdk.py` 从
腾讯镜像下载并校验（工具放在 `%TEMP%\netlattice-android-tools`，不进入仓库）。

```powershell
cd netlattice-clash
$env:NETLATTICE_KEYSTORE_PASS = '<本地签名口令>'
powershell -ExecutionPolicy Bypass -File .\apk\build.ps1
```

签名口令从环境变量 `NETLATTICE_KEYSTORE_PASS` 读取；也可以把它放在本地、已被
`.gitignore` 排除的 `apk/keystore/password.txt`（维护者机器如此配置）。
首次在全新环境构建且没有 keystore 时，脚本会用该口令生成新的自签名密钥；
已有 keystore 时需要提供与其一致的口令。**不要把 keystore、口令或 password.txt
提交到仓库。**

可选参数：

| 参数 | 说明 |
| --- | --- |
| `-Jdk <dir>` | 指定 JDK 目录 |
| `-ToolsDir <dir>` | 指定 android.jar / build-tools 所在目录 |
| `-BuildDir <dir>` | 中间产物目录，默认 `%TEMP%\netlattice-apk-build` |
| `-SkipIcons` | 不重新生成 mipmap，沿用 `apk/res` 中现有图标 |
| `-SkipDownload` | 缺少工具时直接失败，不下载 |

脚本流程：生成无边框 launcher mipmap → 复制输入到 ASCII 临时目录（规避 aapt2 对
中文路径的限制）→ `aapt2 compile/link` → `javac` → `d8` → 写入 `classes.dex` →
`zipalign` → `apksigner` 签名与校验 → 核对 `classes.dex`、`resources.arsc` Stored
后发布到 `apk/NetLatticeClashWebUI.apk`。

签名身份：`keystore/netlattice-shortcut.p12`（PKCS12，alias `netlattice`）。
这是用于持续覆盖更新的自签名 key；虽然不用于应用商店，但泄露后可能被用来伪造
同包名更新，因此**签名密钥和口令都不要提交**。`.gitignore` 已排除
`apk/keystore/` 和 `*.p12`；签名密钥由维护者私下备份。没有这份 keystore
时仍可构建 APK，但签名会变化，已安装用户需要卸载旧版后重装。

## 已知限制

- 启动器只安装到 Android user 0；守护进程请求路径固定为
  `/data/user/0/com.netlattice.clash.shortcut/files/webui.open`。其它用户/工作资料
  不在支持范围。
- 打开 WebUI 依赖模块 root 守护进程运行；模块被禁用、守护进程未启动或请求超时时，
  启动器会在约 4 秒后提示“模块服务未就绪”。管理器侧的 WebUI 仍可正常使用。
- 启动器本身已退出且不在最近任务显示；Android 可能仍保留一条大小为 0 的隐藏
  任务记录（`mHiddenTasks`），它不可见且不占进程，不影响使用。
- 安装脚本对原版 KernelSU / SukiSU Nova / KernelSU Next 使用同一套 token/组件
  探测逻辑，但真机只在 SukiSU Ultra 验证。旧版管理器若不支持 `ksu://webui`，
  脚本会回退到 SukiSU/KernelSU WebUI Activity 名称。
- APatch（10568+）使用独立的 `APATCH=true` → `me.bmax.apatch` 分支；它依赖
  root UID 启动未导出的 `me.bmax.apatch/.ui.WebUIActivity`，尚未做 APatch 真机
  验证。若 APatch 中安装失败或 WebUI 打不开，可安装 KsuWebUIStandalone 作为
  替代宿主；脚本会在管理器入口失败后尝试它。
- Magisk 没有内置模块 WebUI：必须额外安装 KsuWebUIStandalone
  （`io.github.a13e300.ksuwebui`）并授予 root。KsuWebUIStandalone 已在
  Android 11 + Magisk 与 Android 13 + Magisk Alpha 验证。Magisk 刷入后需重启，
  不支持 KernelSU 热安装。
- 若用户之后清空管理器数据使其 `intent_token` 变更，或切换到另一个管理器，需要
  重新刷入本模块以刷新 `open-webui.sh`；旧 token 失效时脚本会尝试通用回退。
- Launcher 图标沿用 legacy PNG（非 adaptive/themed）；不同桌面可能套自己的底板或
  裁切。
- 本 APK 不通过应用商店分发，也不自动更新；升级由模块刷入时的 `pm install -r`
  完成。签名必须保持一致。
- 没有任何权限；因此也不具备网络、存储、通知或读取其它应用的能力。若用户手动
  安装 APK 而未刷入模块，它只会提示服务未就绪。

## 目录

```text
apk/
  NetLatticeClashWebUI.apk          已签名交付物
  AndroidManifest.xml               单 Activity、零权限、启动器图标
  java/.../MainActivity.java        写私有 webui.open 请求并等待消费
  res/values/strings.xml            应用名与提示文案
  res/mipmap-*/ic_launcher.png      五档无边框白底完整图文图标
  build.ps1                         无 Gradle 构建脚本
  tools/make_icons.ps1              仅生成无边框 launcher mipmap
  tools/fetch_sdk.py                SDK 下载与校验（缺失时）
  keystore/netlattice-shortcut.p12  持续升级用签名密钥
```
