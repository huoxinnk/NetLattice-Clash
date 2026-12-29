# WebUI ↔ 控制器接口契约

WebUI 只通过 KernelSU JS bridge 执行控制器命令，不直接访问文件、网络或
Mihomo API。所有命令由 root 运行，输出到 stdout 的是**一行 JSON**。

```text
命令前缀：/data/adb/modules/netlattice_clash/bin/netlattice-clash ui
```

## 调用方式

KernelSU WebUI 的 `window.ksu.exec(command, optionsJson, callbackName)`：

```js
window.ksu.exec(
  "/data/adb/modules/netlattice_clash/bin/netlattice-clash ui status",
  JSON.stringify({ cwd: "/" }),
  callbackName
);
// callback(errno, stdout, stderr)
```

也可以用官方 `kernelsu` npm 包的 `exec`。本项目的 WebUI **不依赖 npm 包**，
自带一个很小的 Promise 封装。命令通过 `window.ksu.exec` 同步回调，没有
stdin 接口；因此所有复杂参数都用 **标准 Base64（UTF-8）** 作为参数传入。
Base64 字符集为 `A-Za-z0-9+/=`，可直接放在 shell 参数中，无需再转义。

成功（退出码 0）：

```json
{"ok":true,"data":{}}
```

失败（退出码 1，stdout 仍是 JSON）：

```json
{"ok":false,"error":{"code":"invalid_argument","message":"可直接展示的中文错误"}}
```

WebUI 必须先尝试解析 stdout；即使 errno 非 0，也优先展示 `error.message`。
`stderr` 仅用于诊断，不能当作主错误文案。错误文案不会包含完整订阅 URL
或密码，但节点名可能出现在校验错误中，展示时使用纯文本（禁止 `innerHTML`）。

## 通用 UI 约束

- 所有动态内容用 `textContent` / DOM 节点创建；不要拼接 HTML 字符串。
- 任何输入在发给 CLI 前做 Base64：`b64(text) = base64(TextEncoder UTF-8)`。
- 不显示已保存的完整订阅 URL；只显示类型/主机名/更新时间。
- 所有写操作按钮在请求期间禁用并显示 loading。
- 状态轮询 `ui status` 约每 2 秒一次；页面不可见时停止轮询。
- 日志页每次进入时拉取一次 `ui logs`；停留在页面时不轮询，可手动刷新。日志按新→旧
  显示；“下载日志”调用 `ui export-logs`。
- 命令失败时保留上一次成功的界面数据，并展示错误 banner 或 toast。

## 命令一览

| 命令 | 参数 | 用途 |
| --- | --- | --- |
| `ui status` | 无 | 概览/轮询 |
| `ui apps` | 无 | 应用列表（可用缓存） |
| `ui apps-refresh` | 无 | 强制刷新应用列表 |
| `ui apps-set` | `<base64(每行一个包名)>` | 保存选中应用并通知 daemon |
| `ui import-url` | `<base64(url)> [base64(userAgent)]` | 下载、校验并启用 URL 订阅 |
| `ui subscription-update` | 无 | 用已保存 URL/UA 重新拉取 |
| `ui upload-begin` | 无 | 开始本地 YAML 分块上传 |
| `ui upload-chunk` | `<uploadId> <base64(chunk)>` | 追加一块（块 ≤ 48 KiB 原文） |
| `ui upload-commit` | `<uploadId> <base64(fileName)>` | 校验并启用上传的 YAML |
| `ui upload-abort` | `<uploadId>` | 放弃上传 |
| `ui select` | `<base64(proxyOrGroupName)>` | 保存/应用 GLOBAL 出口 |
| `ui proxies` | 无 | 当前 GLOBAL 可选项与延迟 |
| `ui delay` | 无 | 对 GLOBAL 做一次全量延迟测试 |
| `ui logs` | 无 | 最近的服务/内核日志 |
| `ui export-logs` | 无 | 合并导出两份日志到 Downloads，返回保存路径 |
| `ui force-stop` | `<base64(package)>` | 强行停止一个已选应用 |

### 1. `ui status`

```json
{
  "ok": true,
  "data": {
    "version": "v0.1.4",
    "module": "netlattice_clash",
    "daemon": {
      "running": true,
      "pid": 2345,
      "started_at": "2026-12-29T05:00:00Z",
      "heartbeat_at": "2026-12-29T05:12:30Z",
      "last_error": "",
      "foreground_error": ""
    },
    "engine": {
      "running": true,
      "ready": true,
      "pid": 2399,
      "started_at": "2026-12-29T05:10:01Z",
      "tun_interface": "mnclash0",
      "tun_present": true,
      "core_version": "v1.19.36",
      "mode": "global",
      "current_proxy": "香港 01",
      "effective_proxy": "香港 01",
      "exit_chain": ["GLOBAL", "香港 01"],
      "last_error": "",
      "restart_count": 0
    },
    "auto": {
      "foreground_package": "com.example.one",
      "tracked": ["com.example.one", "com.example.two"],
      "selected_count": 3,
      "poll_idle_ms": 1500,
      "poll_active_ms": 1000,
      "last_change_at": "2026-12-29T05:11:42Z",
      "shutdown_pending": false,
      "shutdown_at": "",
      "probe_active": false,
      "probe_until": ""
    },
    "source": {
      "configured": true,
      "type": "url",
      "label": "订阅链接",
      "host": "example.com",
      "file_name": "",
      "updated_at": "2026-12-29T04:59:00Z"
    },
    "selected_proxy": "香港 01",
    "selected_packages": ["com.example.one", "com.example.two", "com.example.three"],
    "last_error": "",
    "logs": {
      "service": "/data/adb/netlattice-clash/logs/service.log",
      "mihomo": "/data/adb/netlattice-clash/logs/mihomo.log"
    }
  }
}
```

字段语义：

- `daemon.running`：daemon 锁/PID 是否有效。为 false 时界面显示“后台服务未运行”，
  并提示重启设备或重新安装模块。
- `engine.running`：自有 Mihomo 进程是否存活（含正在启动）。
- `engine.ready`：REST API 已响应且 TUN 接口存在。界面“代理已连接”应以
  `engine.running && engine.ready` 为准。
- `engine.tun_present`：`/sys/class/net/mnclash0` 是否存在。
- `engine.current_proxy`：`GLOBAL` 当前选择（可能是策略组名）。
- `engine.effective_proxy` / `exit_chain`：沿策略组递归得到的最终出口；未知时为空字符串/空数组。
- `auto.foreground_package`：最近一次成功解析到的前台包名；未知时为空字符串。
- `auto.tracked`：本次代理会话中已打开且仍存活的选中应用（顺序不保证）。
- `auto.selected_count`：`selected_packages` 数量。
- `auto.shutdown_pending` / `auto.shutdown_at`：tracked 清空后进入 20 秒关核宽限时为
  `true` / 截止时间（UTC RFC3339）；否则为 `false` / 空字符串。daemon 不在运行或
  engine 已停止时这两个字段会被清空，避免旧状态残留。
- `auto.probe_active` / `auto.probe_until`：节点页“测速”临时启动内核时的探针租约；
  有效期内为 `true` / 截止时间（UTC RFC3339），否则 `false` / 空字符串。daemon
  不在运行或 engine 已停止时清空。探针租约不持久化，daemon 重启后需重新测速。
- `source.configured`：是否已有基础配置。`source.host` 仅对 URL 订阅返回主机名，
  **不返回完整 URL**；本地来源的 `file_name` 是文件名。
- `last_error`：`engine.last_error` 与 daemon 层错误的合并摘要，可能为空。
- `daemon.foreground_error`：前台检测失败时的最近错误（不要覆盖 `last_error`）。
- 时间均为 UTC RFC3339；未知可为 `null`（如尚未启动）。WebUI 应容忍字段为
  `null`/空字符串。
- `exit_chain` 首项通常为 `"GLOBAL"`；若 API 不可用则为空数组。

### 2. `ui apps` / `ui apps-refresh`

```json
{
  "ok": true,
  "data": {
    "packages": [
      {"packageName": "com.example.one", "label": "示例一", "isSystem": false, "selected": true},
      {"packageName": "com.android.settings", "label": "设置", "isSystem": true, "selected": false}
    ],
    "selected": ["com.example.one"],
    "catalog_source": "bridge",
    "catalog_warning": ""
  }
}
```

- 排序不保证；WebUI 自行按 label 本地化排序（勾选不会让行跳动）。
- `label` 可能等于包名（系统标签解析失败时）；`isSystem` 可能为 `null`（回退源未知时）。
- `catalog_source`：`"bridge"`（应用目录桥，推荐）或 `"fallback"`（`pm list packages`，无标签）。
- `catalog_warning` 非空时在应用页顶部显示 warning（纯文本）。
- 列表可能包含系统应用；首版最多返回 4096 个包。
- `selected` 可能包含不在 `packages` 中的包名（已选应用后来被卸载）；这些包仍会
  返回，WebUI 的已选应用列表需以“已卸载”标记并允许移除。
- `apps-refresh` 忽略缓存重建并更新缓存。

### 3. `ui apps-set`

参数：一行一个包名的 UTF-8 文本的 Base64。空字符串/空列表表示清空。

```text
ui apps-set <base64("com.example.one\ncom.example.two\n")>
```

成功：

```json
{"ok":true,"data":{"selected":["com.example.one","com.example.two"],"selected_count":2}}
```

- 包名必须匹配 `^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$`，最多 1024 个。
- 去重、排序后保存；daemon 会检测变化并重载。
- 空列表允许保存；概览会提示“未选择应用，自动代理不会启动”。
- 未知/未安装包名不做安装性校验（未来可能卸载）；仅做语法校验。

### 4. `ui import-url`

```text
ui import-url <base64(url)> [base64(userAgent)]
```

成功（结构与 `subscription-update` 相同）：

```json
{
  "ok": true,
  "data": {
    "configured": true,
    "type": "url",
    "label": "订阅链接",
    "host": "example.com",
    "file_name": "",
    "updated_at": "2026-12-29T05:20:00Z",
    "selected_proxy": "香港 01"
  }
}
```

- URL 仅允许 `http`/`https`，最长 8192 字符。
- 未传 UA 时，控制器按顺序尝试 Clash 系 UA（至少 `clash.meta` 与
  `clash-verge/v1.7.7`）；传了 UA 则只使用它。
- 下载阶段最长约 55 秒（含 UA 重试），响应上限 8 MiB；只接受能生成合法运行时
  配置的 Clash YAML。随后执行最多 30 秒的 Mihomo 校验；WebUI 侧命令超时为 90 秒。
- 失败时旧配置、旧来源、旧选中出口保持不变。
- 成功后清除原来的本地文件名；`selected_proxy` 若在新配置中不存在，会回退到
  新导入的默认出口：优先自动选择/URLTest 组，其次主选择组，最后才回退单节点/首项。
- 成功后 daemon 在 1~2 秒内重载；若内核正在运行会重启内核。

错误码（供 UI 分类，不要求逐一展示不同文案）：

`invalid_argument`、`invalid_url`、`download_failed`、`download_too_large`、
`not_clash_yaml`、`validation_failed`、`core_unavailable`、`save_failed`、
`not_configured`、`not_subscription`。

`download_failed` 的 `message` 会包含脱敏后的底层原因（DNS、TLS、HTTP 状态、
超时等），便于在真机上区分“订阅站不可达”“根证书/DNS 问题”和“YAML 校验失败”。

### 5. `ui subscription-update`

无参数。重新下载已保存的 URL 订阅；UA 若保存过则沿用，否则再次自动尝试。
成功/失败语义与 `import-url` 相同。来源为本地文件时返回 `not_subscription`；
未配置时返回 `not_configured`。

### 6. 本地 YAML 分块上传

用于 WebUI 的 `<input type=file>` 或粘贴文本。每一步都是独立 root 命令；
WebUI 必须串行调用。

1. `ui upload-begin` → `{"upload_id":"<32位十六进制>"}`
2. `ui upload-chunk <upload_id> <base64(原始字节块)>` → `{"received_bytes":12345}`
   - 原始块不超过 48 KiB；UTF-8 文本先按字节切块再做 Base64，**不能按字符切**。
   - 每个上传最大 8 MiB。
3. `ui upload-commit <upload_id> <base64(文件名)>` → 与 `import-url` 相同的成功结构，
   但 `type:"file"`、`label:"本地 YAML"`、`host:""`、`file_name` 为文件名（仅保留
   最后一段，去除路径分隔符，最长 128 字符）。
4. 失败/取消：`ui upload-abort <upload_id>`（尽力清理）。

上传失败后可重新 `upload-begin`；超过 10 分钟未完成的上传会被清理。
`upload-commit` 校验失败时保留旧配置，并清理临时上传。

### 7. `ui proxies`

```json
{
  "ok": true,
  "data": {
    "running": true,
    "current": "香港 01",
    "effective": "香港 01",
    "exit_chain": ["GLOBAL", "香港 01"],
    "source": "live",
    "options": [
      {"name": "🚀 节点选择", "kind": "group", "type": "Selector", "selected": false},
      {"name": "香港 01", "kind": "node", "type": "Shadowsocks", "selected": true, "alive": true, "delay": 123}
    ]
  }
}
```

- `running`：内核是否存活。`source`：`"live"`（Mihomo API）或 `"config"`（离线解析 base.yaml）。
- 选项按“策略组在前、节点在后”的顺序；各自内部保持来源顺序（离线按 YAML 顺序，
  在线按 Mihomo `GLOBAL.all` 返回顺序，或按用户配置顺序整理）。
- 永远过滤内置项：`DIRECT`、`REJECT`、`REJECT-DROP`、`PASS`、`PASS-RULE`、
  `COMPATIBLE`、`GLOBAL`，以及类型为 Direct/Reject/Pass/Compatible 的条目。
- `kind`：`"group"` 或 `"node"`。策略组类型如 `Selector`/`URLTest`/`Fallback`/
  `LoadBalance`/`Relay`；节点类型如 `Shadowsocks`/`Vmess`/`Vless`/`Hysteria2`。
- `proxy-providers` 中的节点也会出现在 `options`（Mihomo v1.19.36 的 `/proxies`
  不含它们；控制器从 `/providers/proxies` 合并）。它们与普通节点一样可选。
- `selected` 表示该选项是否是 `GLOBAL` 当前选择；若当前选择不在过滤后的选项中，
  所有 `selected` 都为 false。`effective` 为最终出口。
- 在线模式可从 `/proxies` 获取 `alive` 与 `history` 中最近一次延迟；未知省略或 null。
- 未配置基础配置时返回空选项，不报错（`running:false`, `source:"config"`, `options:[]`）。
- 内核在运行但 API 暂时未就绪时，仍可回退到 `source:"config"` 并返回离线选项。

### 8. `ui select`

```text
ui select <base64(名称)>
```

成功：

```json
{"ok":true,"data":{"selected_proxy":"香港 01","applied":true,"running":true}}
```

- 名称必须出现在当前可用选项（在线优先，否则离线）中，内置项一律拒绝。
- 保存到 `settings.json`；若内核运行且 API 就绪，立即 PUT `/proxies/GLOBAL`，
  `applied:true`；否则仅保存，`applied:false`，daemon 启动/重载时应用。
- 若该名称在配置中不再存在：`unknown_proxy`。
- 失败时不保存。

### 9. `ui delay`

无参数。控制器读取 `GLOBAL` 中的**节点**列表（不含策略组），并发调用 Mihomo 做测速：
普通节点使用
`GET /proxies/{name}/delay?url=https://www.gstatic.com/generate_204&timeout=5000`；
provider 节点使用
`GET /providers/proxies/{provider}/{name}/healthcheck?...`（它们没有
`/proxies/{name}/delay` 路由）。注意：不要依赖 `/group/GLOBAL/delay` ——
v1.19.36 实测它可能只返回 `DIRECT` 一项。

```json
{"ok":true,"data":{"delays":{"香港 01":123,"新加坡 01":0},"tested_at":"2026-12-29T05:30:00Z"}}
```

- 超时/失败节点为 `0`；策略组不会出现在 map 中。Mihomo 的节点 delay 接口失败时
  返回 503/404（不是 JSON 0），控制器会归一为 `0`。整体无节点或控制器不可用返回
  `engine_unavailable` / `delay_failed`；无配置/无已选应用/daemon 离线等返回对应错误。
- **离线自动启核（v0.1.4）**：engine 未运行但 daemon 正在运行、配置存在且有已选应用
  时，`ui delay` 会写一个约 120 秒的探针租约（`state/probe.request`）并通知 daemon；
  daemon 在没有 tracked 应用的情况下临时启动内核。测速前写/续租约，测速完成后再续
  约 120 秒（供查看结果、选择节点）；打开任一已选应用会清除租约并由正常会话接管。
  若 engine 已在运行但 tracked 为空（20 秒宽限或已有探针），测速也会续租约并取消
  待关核状态；若 tracked 非空，则不写租约，不影响正常自动会话结束。
- 节点较多时（实测 69 个节点）最长约 25–45 秒；加上自动启核等待，WebUI 的 `delay`
  超时设为 90 秒，并在按钮上显示“启动内核并测速…/测速中…”。

### 10. `ui logs`

```json
{"ok":true,"data":{"service":"...","mihomo":"...","truncated":false}}
```

- 返回两个日志文件最后约 200 行（每个最多 64 KiB），按 UTF-8 替换非法字节；
  **文本按新→旧排列**（`reverseLogLines`），便于日志页第一行显示最新记录。
- 控制器返回给 WebUI 前会脱敏 `http(s)://...`、`password=/token=/secret=/uuid=/key=`
  以及 `Bearer ...` 形式的文本；原始日志文件仍保存在 root 专属目录，可能包含节点名、
  主机地址与错误堆栈。用户仍应自行检查日志截图中的节点名称/主机信息。
- WebUI 每次进入日志页时调用一次；停留在页面时不实时轮询，用户可点击“刷新日志”。
  原始日志文件（`<DATA>/logs/*.log`）仍是追加顺序；时间使用设备时区。

### 11. `ui export-logs`

无参数。将两份日志尾部合并写入一个 `.log` 文件到手机下载目录：
`/sdcard/Download/NetLattice-Clash/NetLattice-Clash-logs-<YYYYMMDD-HHMMSS>.log`。

```json
{
  "ok": true,
  "data": {
    "path": "/sdcard/Download/NetLattice-Clash/NetLattice-Clash-logs-20261229-153000.log",
    "filename": "NetLattice-Clash-logs-20261229-153000.log",
    "bytes": 123456,
    "exported_at": "2026-12-29T15:30:00+08:00",
    "timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "service_lines": 123,
    "mihomo_lines": 456,
    "truncated": false
  }
}
```

- 每个日志文件最多读取最近 4 MiB；文件内依次为导出信息头和
  `service.log`、`mihomo.log` 两段，**每段按规范时间顺序（旧→新，最新在下）**。
  WebUI 与 `ui logs` 仍返回新→旧，便于从最新记录开始阅读。
- 与 `ui logs` 使用同一套脱敏规则（URL、常见凭据字段、Bearer token）；仍可能包含
  节点名称/地址。文件以 0600 写入；Android 共享存储的实际权限由系统管理。
- 文件名使用设备本地时间；同一秒内重复导出使用 `-2`、`-3` 等后缀，不覆盖旧文件。
- 导出不联网、不改变配置或运行状态，也不删除原始日志。失败返回
  `export_failed`（读取日志、创建下载目录或写入文件失败）。WebUI 应展示
  `path` 或错误文案。
- `exported_at`、`timezone`、`utc_offset` 来自设备时区；即使从 WebUI 直接调用 CLI，
  控制器也读取 `persist.sys.timezone`（内嵌 tzdata）。

### 12. `ui force-stop`

`ui force-stop <base64(package)>`。强制停止一个**已选择**应用（Android
`am force-stop <package>`），用于概览“保持连接的应用”里的紧凑操作菜单。

```json
{"ok":true,"data":{"package":"com.example.one","force_stopped":true}}
```

- 包名必须符合 Android 包名格式，且必须存在于 `settings.json` 的
  `selected_packages`；否则分别返回 `invalid_argument` / `not_selected`。
- 控制器执行 `/system/bin/am force-stop <pkg>`（超时约 12 秒），成功后给 daemon
  发 SIGHUP 促使其尽快重新检查 tracked。失败返回 `force_stop_failed`。
- 只操作指定包，不会停止内核或其他应用；daemon 发现该应用进程消失后将其从
  tracked 移除；如果它是最后一个保活应用，daemon 进入 20 秒关核宽限，宽限结束后
  才停止内核并拆除 TUN（宽限内重开任一选中应用会取消关核）。
- WebUI 只能从当前 tracked 应用的小菜单发起；该命令本身仍会校验“已选择”。

## 非 WebUI 命令（仅供模块脚本/终端）

- `netlattice-clash daemon`：启动常驻控制器（service.sh 调用）。
- `netlattice-clash shutdown`：停止 daemon 与内核（uninstall.sh 调用）。
- `netlattice-clash version`：打印版本信息（人类可读）。

## WebUI 状态展示规则（建议）

- 无配置：总览标题“先导入 Clash 配置”，主按钮去订阅页。
- daemon 未运行：标题“后台服务未运行”，提示重启设备/重新安装。
- 有配置、选中 0 个应用：标题“等待选择应用”，主按钮去应用页。
- 内核运行且 ready：标题“代理已连接”，显示当前出口与 tracked 数。
- 内核 running 但未 ready：标题“正在启动代理”，显示 spinner。
- 内核未运行、选中 >0：标题“等待选中应用打开”，提示打开任一已选应用。
- `auto.shutdown_pending` 且 tracked 为空：标题“等待断开代理”，展示倒计时并提示
  宽限内重开任一选中应用可继续；宽限结束后转为内核未运行状态。
- `auto.probe_active` 且 engine ready、tracked 为空（节点页测速临时启核）：标题
  “测速模式运行中”、信号“临时测速”，展示租约倒计时并提示打开任一选中应用可接管；
  节点页显示“测速临时内核运行中（当前没有应用保活）”，测速按钮保持可重复测速。
- 自动代理会话状态（等待应用打开、启动中、已连接、等待断开）统一提供
  “切换节点 / 管理应用”；测速模式也使用同一对按钮。未配置、未选应用、daemon
  离线等状态保留针对性按钮。
- 有 `last_error`：在概览顶部显示 danger banner（含最近错误）。
- `tracked` 的标签通过应用目录映射；目录中找不到时回退显示包名。
