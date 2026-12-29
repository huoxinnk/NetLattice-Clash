# Mihomo v1.19.36 API 与配置校验实测记录

> 研究日期：2026-12-29（Asia/Hong_Kong）。环境：Windows 11 x64，Mihomo v1.19.36 windows/amd64。
> 本文件是**实测记录**（原始 JSON 在 `research/api-samples/`）；面向 lead/QA 的结论摘要见
> `docs/mihomo-notes.md`。本次验证没有启用 TUN、没有使用真实订阅或真实代理。
> 所有假代理都指向 `127.0.0.1:1`（立即拒绝连接），因此失败/超时路径有确定性。

## 0. 结论速览（TL;DR）

1. `GET /proxies` 在 v1.19.36 返回**包装结构** `{"proxies": {name: {...}}}`，不是顶层 map。
2. 不显式定义 `GLOBAL` 时，Mihomo 自动生成 `GLOBAL`（Selector）：
   - 初始 `now = "DIRECT"`（全新 profile；`GLOBAL.all[0]` 是 `DIRECT`）。
   - `all = ["DIRECT", "REJECT", <proxies 声明顺序>, <proxy-groups 声明顺序>]`。
   - `COMPATIBLE` **不在** `all` 中，只作为 `emptyFallback`（`emptyFallback:"COMPATIBLE"`）。
   - 内置的 `COMPATIBLE`/`PASS`/`PASS-RULE`/`REJECT-DROP` 也不在 `all` 中；`all` 只含
     `DIRECT`、`REJECT`、配置的代理和策略组。**过滤内置项是够的**，但 `DIRECT`/`REJECT` 必须过滤。
   - **启动瞬间直连风险**：在 daemon PUT 设置出口之前，GLOBAL 选择的是 `DIRECT`。
3. 显式 `proxy-groups` 定义 `name: GLOBAL` 的 select 组可消除上述风险：初始 `now` = 组内
   第一项（`proxies` 列表第一项，或纯 `use` 时 provider 第一项），`all` 只含列出的项。
4. `PUT /proxies/GLOBAL`：请求体 `{"name":"<选项名>"}`，成功 **204 无 body**；未知/不可选名字
   `400 {"message":"Selector update error: proxy not exist"}`。API **不阻止**选 `DIRECT`（204）。
5. `GET /group/GLOBAL/delay?url=...&timeout=...`：成功 **200**，body 形如 `{"DIRECT":193}`——
   **只包含测速成功的条目，失败/超时节点直接缺席**（不是 0）；自动 GLOBAL 下通常只有 `DIRECT`。
   全部失败 **504** `{"message":"get delay: all proxies timeout"}`；缺 `timeout` 参数 **400**
   `{"message":"Body invalid"}`；对非策略组名字调用 **404**。`timeout` 是硬上限（1500ms 挂起 URL
   实测 1502ms 返回 504）。
6. `GET /proxies/<name>/delay`：成功 `200 {"delay":N}`；节点失败 `503
   {"message":"An error occurred in the delay test"}`；未知节点 404。**节点测速应该用这个接口**，
   不是 `/group/GLOBAL/delay`。
7. `history` 元素结构：`{"time":"<RFC3339Nano，本机时区偏移>","delay":<毫秒，失败为 0>}`；
   `alive` 布尔；`extra` 为 `{testUrl: {alive, history}}`。失败的节点也会追加 `delay:0` 记录。
8. Provider-only（`proxies: []` + `proxy-providers`）：
   - 自动 GLOBAL 时 `all = ["DIRECT","REJECT",<组…>]`，**不含 provider 节点**；`/proxies` 也没有
     provider 节点；`PUT /proxies/GLOBAL` 直接选 provider 节点 → 400。
   - 显式 `GLOBAL` 用 `use: [<provider>]`：`-t` 通过；初始 `now` = provider 第一个节点；
     `GLOBAL.all` = provider 节点列表；`PUT /proxies/GLOBAL` 选 provider 节点 → **204**。
   - `proxies: [<provider 节点名>]` 引用 provider 节点 → `-t` 失败：`'本地节点1' not found`；
     必须用 `use:`。`/proxies` 仍不含 provider 节点（只在 `/providers/proxies`）。
9. 配置校验 `-t`：无 `rules`/`rule-providers`/`geodata-*` 时**不需要** GeoIP/GeoSite，干净 home
   不产生下载；带 `GEOIP`/`GEOSITE` 规则时会尝试下载 `geoip.metadb`/geosite（网络慢/离线会卡住）。
   **完整 TUN 配置（含 `include-package`、`include-interface:[lo]`、iproute2 索引、`ipv6:true`+
   `dns.ipv6:false`、`stack:mixed`、`mtu:9000`）在 Windows 上 `-t` 通过（exit 0）**；`-t` 不启动 TUN，
   Windows 不会因 Android 专属字段拒绝。
10. `/configs` 不包含 `dns`、`external-controller`、`secret` 字段；包含 `mode`、`tun`、`mixed-port`、
    `ipv6` 等。`/configs.tun` 即使 `enable:false` 也会给出默认值（`stack:"Mips"` 等）。

---

## 1. 被测二进制与启动方式

Windows 研究二进制（不打入模块）：

```
research/mihomo-windows-amd64-v1.19.36.zip
  sha256 be7d4d65be38412824e1e2b0a416ca05ddacaaf74153756b4f0b7285c678cde7  size 24829029
research/windows/mihomo-windows-amd64.exe
  size 67503104
```

```
> research\windows\mihomo-windows-amd64.exe -v
Mihomo Meta v1.19.36 windows amd64 with go1.26.12 Thu Dec 24 13:34:34 UTC 2026
Use tags: with_gvisor
```

启动（fixtures 在 `research/yaml/`，每个测试用独立 `-d` home，避免 `cache.db` 记住上一次选择）：

```
mihomo-windows-amd64.exe -d research/tmp/home-run -f research/yaml/api-test.yaml
# 后台运行；探测脚本 research/probe_mihomo_api.py 使用 127.0.0.1:19090 + secret=research-secret
```

`api-test.yaml`：两个假代理（`节点A` socks5、`节点B` http，均 `127.0.0.1:1`）、两个组
（`节点选择` select、`自动选择` url-test）、`tun.enable:false`、`mixed-port:0`、
`external-controller:127.0.0.1:19090`、`secret:"research-secret"`、`mode:global`、无 `rules`。
`research/yaml/geo-rule.yaml`、`explicit-global*.yaml`、`provider-*.yaml` 为其他场景 fixture。

所有请求带 `Authorization: Bearer research-secret`（除非特别标注 no auth）。探测脚本绕开系统代理。

---

## 2. 配置校验（`mihomo -t`）

命令形如 `mihomo.exe -t -d <空 home> -f <fixture>`。`-t` 只执行 `config.Parse`，**不启动 TUN/端口**。

| fixture | 场景 | 结果 |
| --- | --- | --- |
| `api-test.yaml` | 2 假代理 + 2 组，tun off，无 rules/geodata | **exit 0**，`test is successful`；home 仍为空（无下载、无 cache.db） |
| `full-tun.yaml` | 接近最终运行时：mode global、ipv6 true、DNS fake-ip、TUN enable + include-package 等全部字段、无 rules | **exit 0**（Windows 上接受 `include-package` 等全部字段）；home 生成 `cache.db`（`profile.store-fake-ip:true`） |
| `provider-only.yaml` + `local-provider.yaml` | `proxies: []`、file provider、两个组 `use:[local]` | **exit 0**；provider `path` 相对 `-d` home 解析 |
| `provider-with-direct.yaml` | 组 `proxies:[DIRECT]` + `use:[local]` | **exit 0** |
| `provider-no-groups.yaml` | 只有 provider、无组 | **exit 0**（但运行态无法通过 GLOBAL 选 provider 节点，见 §5） |
| `provider-wrong-ref.yaml` | 组 `proxies:[本地节点1]` 直接引用 provider 节点 | **exit 1**：`proxy group[0]: 错误引用: '本地节点1' not found`，`test failed` |
| `explicit-global.yaml` | 用户自定义 `GLOBAL` select（列组+节点） | **exit 0** |
| `explicit-global-provider.yaml` | 用户自定义 `GLOBAL` select，仅 `use:[local]` | **exit 0** |
| `explicit-global-hybrid.yaml` | `GLOBAL`：`proxies:[节点选择,节点A]` + `use:[local]` | **exit 0** |
| `geo-rule.yaml` | 规则含 `GEOIP,CN,DIRECT`、`GEOSITE,cn,DIRECT`，干净 home 无 geo 数据 | **90 秒未完成**：日志 `Can't find MMDB, start download`，home 出现部分 `geoip.metadb`（1,900,352 字节），进程被终止 |

`geo-rule` 失败的日志（节选）：

```
level=info msg="Start initial configuration in progress"
level=info msg="Geodata Loader mode: memconservative"
level=info msg="Geosite Matcher implementation: succinct"
level=info msg="Can't find MMDB, start download"
```

结论：

- 运行时配置**不保留** `rules`、`rule-providers`、`sub-rules`、`geodata-*`、`geox-url` 时，
  `-t` 完全不触碰 GeoIP/GeoSite 数据，离线可校验成功。
- `dns.fallback-filter.geoip` 默认是 `true`，但**只有 `dns.fallback` 非空时**才会加载 GeoIP
  （mihomo `config/config.go` `parseDNS`：`if len(cfg.Fallback) != 0 { if cfg.FallbackFilter.GeoIP { NewGEOIP... } }`）。
  `src/config.go` 生成的运行时 DNS **没有 `fallback`**，因此不需要 geoip.metadb。
  **注意**：如果以后给运行时 DNS 增加 `fallback:`，必须同时写 `fallback-filter: {geoip: false}`，
  或把 `geoip.metadb` 打进模块，否则启动/校验会尝试联网下载（Android 上可能卡住/失败）。
- 在 Windows 上 `-t` 不会因 `include-package`/`include-interface` 报平台错误——这些字段在 config
  阶段仅做 YAML 解码，Android 专属处理发生在 TUN 真正创建时。**因此 `-t` 通过不代表 Android
  设备上 include-package 的 UID 解析一定成功**（见 §7 风险）。

---

## 3. REST API 实测（自动 GLOBAL，`api-test.yaml`，全新 home）

以下 HTTP 状态码/耗时来自 `research/probe_mihomo_api.py` 的两次运行（两次一致）。

| 请求 | HTTP | 耗时 | body / 关键字段 |
| --- | --- | --- | --- |
| `GET /version` | 200 | ~11ms | `{"meta":true,"version":"v1.19.36"}` |
| `GET /configs` | 200 | — | 含 `mode:"global"`, `mixed-port:0`, `port:0`, `allow-lan:false`, `bind-address:"127.0.0.1"`, `ipv6:false`, `tun:{...}`, `log-level:"info"`, `find-process-mode:"strict"` 等；**无 `dns`、无 `external-controller`、无 `secret`** |
| `GET /proxies/GLOBAL`（初始） | 200 | 1ms | `name:"GLOBAL"`, `type:"Selector"`, `now:"DIRECT"`, `all:["DIRECT","REJECT","节点A","节点B","节点选择","自动选择"]`, `emptyFallback:"COMPATIBLE"`, `history:[]`, `alive:true` |
| `GET /proxies` | 200 | — | `{"proxies":{...}}`，11 个 key：`COMPATIBLE, DIRECT, GLOBAL, PASS, PASS-RULE, REJECT, REJECT-DROP, 自动选择, 节点A, 节点B, 节点选择` |
| `GET /proxies/节点A` | 200 | ~1ms | `name,type:"Socks5",alive:false,history:[{time,delay:0}],extra:{gstatic:{alive:false,history:[...]}},udp:false,...`；**无 `now`/`all`** |
| `GET /proxies/自动选择` | 200 | — | `type:"URLTest", now:"节点A", all:["节点A","节点B"], fixed:"", testUrl:"https://www.gstatic.com/generate_204", emptyFallback:"COMPATIBLE"` |
| `GET /proxies/节点选择` | 200 | — | `type:"Selector", now:"节点A", all:["节点A","节点B"]` |
| `PUT /proxies/GLOBAL` `{"name":"节点选择"}` | **204** | 13ms | body 空；随后 `now:"节点选择"` |
| `PUT /proxies/GLOBAL` `{"name":"节点A"}` | **204** | 12ms | body 空；随后 `now:"节点A"` |
| `PUT /proxies/GLOBAL` `{"name":"不存在"}` | 400 | — | `{"message":"Selector update error: proxy not exist"}` |
| `PUT /proxies/GLOBAL` `{"name":"COMPATIBLE"}` | 400 | — | 同上（COMPATIBLE 不在 all） |
| `PUT /proxies/GLOBAL` `{"name":"DIRECT"}` | **204** | — | API 不阻止选内置 DIRECT；UI 必须自己拒绝 |
| `PUT /proxies/GLOBAL` `{"name":"自动选择"}` | 204 | — | 组也可作为 GLOBAL 选择 |
| `GET /version`（无 Authorization） | 401 | — | `{"message":"Unauthorized"}` |
| `GET /proxies/GLOBAL`（无 Authorization） | 401 | — | `{"message":"Unauthorized"}` |
| `GET /proxies/不存在` | 404 | — | `{"message":"Resource not found"}` |
| `PUT /proxies/节点选择` `{"name":"节点B"}` | 204 | — | 只改组自身选择；组 `now` 变 `节点B`（GLOBAL 不变） |

### 3.1 GLOBAL 的 `all` 生成规则（与源码一致）

`config/config.go` `parseProxies`（v1.19.36）：

- 预置内置项：`DIRECT, REJECT, REJECT-DROP, COMPATIBLE, PASS, PASS-RULE`。
- `proxyList = [DIRECT, REJECT] + proxies（YAML 顺序）+ proxy-groups（YAML 顺序）`。
- 自动 `GLOBAL` = `NewSelector(..., emptyFallback=COMPATIBLE, providers=[CompatibleProvider("default", ps)])`，
  其中 `ps = 去掉 PASS/PASS-RULE 后的 proxyList`。
- `Selector.Set(name)` 只在 `GetProxies()` 的名字里查找；`Now()` 找不到 selected 时取第一个，
  因此全新状态 `now = DIRECT`；没有任何代理/组时 `all=[DIRECT,REJECT]`，`now=DIRECT`，
  `COMPATIBLE` 只会在 `all` 为空时作 `emptyFallback`（正常配置不会出现）。

**过滤内置项**：`docs/ui-api.md` §7 的名单（`DIRECT, REJECT, REJECT-DROP, PASS, PASS-RULE,
COMPATIBLE, GLOBAL` + 类型 Direct/Reject/Pass/Compatible）足以覆盖自动 GLOBAL 的 `all`。
实测 `all` 中只会混入 `DIRECT`、`REJECT`；`COMPATIBLE`/`PASS`/`PASS-RULE`/`REJECT-DROP` 不在
`all` 里，但过滤仍应保留以兼容显式/旧版本。

### 3.2 `/proxies` 与节点状态

- v1.19.36：`{"proxies": {name: object}}`。顶层 key 为 map 序列化后的**字典序**（Go map），
  不要依赖 `/proxies` 顶层顺序；选项顺序应来自 `GLOBAL.all`。
- 节点对象字段（实测）：`name, type, alive, history, extra, udp, uot, xudp, tfo, mptcp, smux,
  interface, routing-mark, provider-name, dialer-proxy`；策略组对象额外有 `now, all, fixed`（url-test）、
  `testUrl, expectedStatus, emptyFallback, hidden, icon` 等；Selector 无 `fixed`，有 `emptyFallback`。
- **启动即可能有 history**：`自动选择`（url-test）启动时立刻做健康检查；本次所有假节点失败，
  启动后 `/proxies` 中 `节点A`、`节点B` 已出现 `history:[{"time":"2026-12-29T12:41:17.7765567+08:00","delay":0}]`、
  `alive:false`。UI 读取 `history` 最后一项时应把 `delay==0` 当作“失败/未通过”，不要显示成 0ms。
- `history` 只保留最近若干条（源码 `defaultHistoriesNum`）；本测试 4 次失败后有 4 条。
- `time` 为带本机时区偏移的 RFC3339Nano 字符串（Android 上将是设备时区）。

### 3.3 鉴权

- 所有 `/proxies`、`/group`、`/configs`、`/version` 都需要 `Authorization: Bearer <secret>`；
  缺失 → `401 {"message":"Unauthorized"}`。`PUT` 同样需要。
- `/configs` 不回显 `secret`/`external-controller`；`src` 的 API 客户端用固定 secret 访问
  `127.0.0.1:19090` 即可。

---

## 4. 延迟测试行为（重点）

### 4.1 `GET /group/GLOBAL/delay?url=https://www.gstatic.com/generate_204&timeout=3000`

自动 GLOBAL（all 含 DIRECT/REJECT/假节点/组）：

```
HTTP 200, elapsed 195ms
{"DIRECT":193}
```

- 只有**成功**的条目进入 map；`节点A`/`节点B`（拒连）、`REJECT`、`自动选择`（其节点都失败）都**缺席**。
  `DIRECT` 是真实直连测试，本机可出网所以成功；若 DIRECT 也失败，可能返回空 map 或 504。
- 另一轮运行得到 `{"DIRECT":224}`（224ms）；耗时约 0.2s（节点立即拒连，不等满 timeout）。
- **对 UI 的含义**：自动 GLOBAL 下这个接口不能代表节点延迟，不能据此显示各节点延迟；
  `DIRECT` 也会混进 map。`docs/ui-api.md` §9 的 `delays` 需要过滤内置项，或按 lead 的新方案改逐节点测试。

全失败场景（`url=http://127.0.0.1:1/&timeout=1500`，所有项立即失败）：

```
HTTP 504, elapsed 2ms
{"message":"get delay: all proxies timeout"}
```

挂起 URL（`url=http://10.255.255.1:81/&timeout=1500`）：

```
HTTP 504, elapsed 1502ms
{"message":"get delay: all proxies timeout"}
```

其他：

| 请求 | HTTP | body |
| --- | --- | --- |
| `/group/GLOBAL/delay?url=...`（缺 `timeout`） | 400 | `{"message":"Body invalid"}` |
| `/group/节点A/delay?...`（非策略组） | 404 | `{"message":"Resource not found"}` |

源码补充（`hub/route/groups.go`、`outboundgroup/groupbase.go`、`outboundgroup/urltest.go`）：

- 组测速并发测 `GLOBAL.all` 的每一项；任何错误（含超时）只“不写入 map”，不写 0。
  `len(mp)==0` 才返回 504 `get delay: all proxies timeout`。
- 若 `all` 中含 url-test 组：该组的 `URLTest` 用**组自己的 `testUrl`**，忽略查询串里的 `url`
  （Selector 内嵌 `GroupBase.URLTest` 则使用传入 url）。所以混合组场景的延迟语义不一致。
- 对非 Selector 的可选组（url-test 等）调用 `/group/.../delay` 且未带 `keep-fixed=true` 时，
  会 `ForceSet("")` 清掉已固定的 `selected`（源码 `groups.go:78-83`）。不要对 url-test 组随意调该接口。

### 4.2 `GET /proxies/{name}/delay?url=...&timeout=...`

- 假节点：`HTTP 503, {"message":"An error occurred in the delay test"}`（1ms，立即拒连）。
- 成功：`HTTP 200, {"delay":<ms>}`（源码 `hub/route/proxies.go:145-147`）。
- ctx 超时：`HTTP 504 {"message":"Timeout"}`（源码 `ErrRequestTimeout`；本次未单独触发）。
- 未知名字：404。
- 副作用：写入该节点的 `alive`、`history`（失败也追加 `delay:0`）、`extra[testUrl]`。
  实测 `节点A` 经多次测试后 `alive:false`，`history` 4 条 `delay:0`。
- **建议**：节点选项的 `alive`/`delay` 从 `/proxies/{name}` 或 `/proxies`（并用 `/proxies/{name}/delay`
  触发测试）获取；`ui delay` 改为只测实际节点（跳过组/内置项）。组选项不适合直接测“延迟”。

---

## 5. Provider-only（`proxies: []` + `proxy-providers`）

fixture `provider-only.yaml` + home 下 `local-provider.yaml`（`本地节点1`、`本地节点2`）。
provider 名为 `local`，`type: file`，`path: local-provider.yaml`（相对 `-d` home 解析；源码
`adapter/provider/parser.go:81` `C.Path.Resolve(schema.Path)`，不允许越出安全路径）。

### 5.1 自动 GLOBAL（未定义 GLOBAL）

| 请求/字段 | 实测 |
| --- | --- |
| `GLOBAL.now` | `"DIRECT"` |
| `GLOBAL.all` | `["DIRECT","REJECT","提供商选择","提供商自动"]`（**无 provider 节点**） |
| `GET /proxies` keys | `COMPATIBLE, DIRECT, GLOBAL, PASS, PASS-RULE, REJECT, REJECT-DROP, 提供商自动, 提供商选择`（9 个；**无 本地节点1/2**） |
| `GET /proxies/本地节点1` | **404** `{"message":"Resource not found"}` |
| `PUT /proxies/GLOBAL {"name":"本地节点1"}` | **400** `{"message":"Selector update error: proxy not exist"}` |
| `GET /providers/proxies` | `{"providers":{"default":{...},"local":{"name":"local","type":"Proxy","vehicleType":"File","proxies":[{name:"本地节点1",...},{name:"本地节点2",...}]}}}`；provider 节点只在这里（及组的 `all` 里） |
| `GET /proxies/提供商选择` | `type:"Selector", now:"本地节点1", all:["本地节点1","本地节点2"]` |
| `/group/GLOBAL/delay?...` | `200 {"DIRECT":175}`（仍只有 DIRECT） |

结论：**只配置 provider、不写组或 GLOBAL 不 `use` provider 时，GLOBAL 无法选到任何 provider 节点**。
组 `use:[local]` 是 provider 节点进入 `all` 的必要条件；组内 `all` 能看到 provider 节点，但
`/proxies` 顶层没有它们。

### 5.2 显式 GLOBAL + `use:[local]`（推荐方案，已实测）

`explicit-global-provider.yaml`：

```yaml
proxies: []
proxy-providers:
  local: {type: file, path: local-provider.yaml, health-check: {...}}
proxy-groups:
  - name: GLOBAL
    type: select
    use: [local]
  - name: 提供商选择
    type: select
    use: [local]
```

| 字段/请求 | 实测 |
| --- | --- |
| `-t` | exit 0 |
| `GLOBAL.now`（全新 home） | `"本地节点1"`（provider 第一个节点） |
| `GLOBAL.all` | `["本地节点1","本地节点2"]`；**无 DIRECT/REJECT/COMPATIBLE** |
| `emptyFallback` | `"COMPATIBLE"`（仅 fallback，不在 all） |
| `PUT /proxies/GLOBAL {"name":"本地节点2"}` | **204**；随后 `now:"本地节点2"` |
| `PUT /proxies/GLOBAL {"name":"提供商选择"}` | **400** `proxy not exist`（GLOBAL 未列出该组；它不是 GLOBAL 的成员） |
| `GET /proxies` keys | `COMPATIBLE, DIRECT, GLOBAL, PASS, PASS-RULE, REJECT, REJECT-DROP, 提供商选择`（8 个；**仍无 provider 节点**） |
| `GET /proxies/本地节点1` | 404 |
| `GET /providers/proxies` | provider 节点在此 |

**对 src 的影响（重要）**：`src/mihomo.go` 的 `liveOptions` 目前对 `GLOBAL.all` 的每个名字
`proxy, ok := proxies[name]; if !ok { continue }`。`/proxies` 不含 provider 节点，所以该写法会把
显式 GLOBAL 的 provider 节点**全部丢弃**（options 只剩组，纯 `use` 时甚至为空）。选项候选必须
以 `GLOBAL.all` 为准；对不在 `/proxies` 的名字，从 `/providers/proxies` 的 `providers.*.proxies`
补全（或在 UI 在线模式合成 `kind:"node"`、`type:"Provider"`、alive/delay 未知的选项），
并让 `ui select` 允许这些名字（PUT 已实测 204）。若不做补全，就保持“GLOBAL 只列组”的设计。

### 5.3 混合 `proxies` + `use`（顺序/初始 now）

`explicit-global-hybrid.yaml`：`GLOBAL: proxies:[节点选择, 节点A], use:[local]`。

```
GLOBAL.now = "节点选择"
GLOBAL.all = ["节点选择", "节点A", "本地节点1", "本地节点2"]
PUT GLOBAL 本地节点2 -> 204, now=本地节点2
PUT GLOBAL 节点A    -> 204, now=节点A
```

源码 `outboundgroup/parser.go`：先加入 `use` 的 provider，再把 `proxies` 的 CompatibleProvider
**插到最前**（`providers = append([]P.ProxyProvider{pd}, providers...)`），所以 `all` 顺序是
“显式 `proxies`（按列出顺序）→ `use` provider 节点（provider 内顺序）”，初始 `now` 为第一项。
**因此**：若保存的出口是 provider 节点，不要同时在显式 GLOBAL 的 `proxies:` 里放别的项，否则
该节点无法排第一；纯 `use` 时初始 = provider 第一个节点。要“第一项=保存的 provider 节点”，
可把该节点放进一个 select 组（组作为 GLOBAL 第一项，靠组内 `now`/`default-selected` 选中），
或调整 provider 内顺序。

### 5.4 直接引用 provider 节点会失败

`provider-wrong-ref.yaml` 的组 `proxies: [本地节点1, 本地节点2]`（无 `use`）：

```
level=error msg="proxy group[0]: 错误引用: '本地节点1' not found"
configuration file ... test failed          (exit 1)
```

provider 节点只能通过 `use:`（或 `include-all-proxies` 等自动包含）进入组；不能写进 `proxies:`。

---

## 6. 与 `docs/ui-api.md` 的对照（只报告，不改契约）

| 契约位置 | 契约假设 | 实测/源码 | 结论 |
| --- | --- | --- | --- |
| §7 `ui proxies` | 在线模式通过 `/proxies` 取 alive/history | v1.19.36 `/proxies` 是 `{"proxies":{...}}` 包装；节点/组信息需从 `proxies` 子对象取 | **需按包装结构解析**（当前 src 已兼容两种；旧版本才是裸 map） |
| §7 options | 来自 `GLOBAL.all`，过滤内置项 | 自动 GLOBAL 的 `all` = DIRECT, REJECT, 声明序 proxies, 声明序 groups；不含 COMPATIBLE/PASS 等 | 过滤名单**足够**，但必须过滤 DIRECT/REJECT |
| §7 options / provider | 未提及 provider 节点的来源 | provider 节点不在 `/proxies`，只在 GLOBAL.all（显式 `use` 时）/`/providers/proxies`/组的 `all` | **`/proxies` 查表会漏掉 provider 节点**；需补全或只列组（见 §5.2） |
| §7 `selected`/`effective` | `GLOBAL.now` 是当前选择 | 实测自动 GLOBAL 全新时 `now=DIRECT`；`now` 可被 `cache.db` 记住（`profile.store-selected` 默认 true）；显式 GLOBAL 初始=第一项 | 实现按 `GLOBAL.now` 计算即可；**启动瞬间 DIRECT 需要显式 GLOBAL 消除** |
| §9 `ui delay` | 调 `/group/GLOBAL/delay?...timeout=5000`；“超时/失败节点为 0 或不出现在 map” | 成功 200 只含成功项（失败**缺席**，不是 0）；自动 GLOBAL 往往只有 `{"DIRECT":193}`；全部失败 504；缺 timeout 400；挂起 URL 受 timeout 约束 | 契约文字与“失败缺席”一致，但**自动 GLOBAL 的 group delay 不可用于节点测速**；UI 必须过滤内置项，或改为逐节点 `/proxies/{name}/delay`（lead 已改） |
| §9 `ui delay` 错误分类 | 整体失败 → `engine_unavailable`/`delay_failed` | 504/400/连接失败都需映射为错误；逐节点失败是 503（每个节点单独处理） | 新逐节点方案下：503 视为该节点失败（显示 0/—），不要整体报错 |
| §7 `history` | “最近一次延迟” | history 为数组 `{time,delay}`；失败 `delay:0`；启动时的 url-test 健康检查可能已写入失败记录 | 取最后一项；`delay==0` 或 `alive==false` → 显示不可用/未测，不显示 0ms |
| §8 `ui select` | PUT `/proxies/GLOBAL`，内置项拒绝 | PUT 成功 204；未知/COMPATIBLE → 400；**DIRECT 会被 API 接受（204）** | CLI/UI 必须在客户端拒绝内置项；成功判断用 204（或 200），不能只看 2xx+body |
| §7 `/proxies` 顶层 key 顺序 | 未承诺 | Go map 字典序；不可依赖 | 顺序一律取 `GLOBAL.all` 或离线 YAML 顺序 |
| §4/§7 `GLOBAL` 来源 | 契约没写自动 vs 显式 | 显式 `GLOBAL` 时 Mihomo 不再自动生成；`all` 完全是配置内容；`GLOBAL` 自身仍是 Selector | 建议运行时显式生成 `GLOBAL`（lead 方案），初始即代理、无内置项 |

补充：`GET /configs` 无 `dns` 字段，因此不能用 `/configs.dns` 检查 DNS 是否生效；`mode`、`tun`、
`mixed-port`、`ipv6`、`log-level` 等字段存在且与配置一致（`tun.enable:false` 时仍返回默认 tun 对象）。
`GET /configs` 的 `find-process-mode` 实测默认 `"strict"`（运行时配置写 `"off"` 时应为 `"off"`）。

---

## 7. 完整 TUN 配置与风险

`full-tun.yaml` 与 `src/config.go` 的 `runtimeHeader` 对齐：`mode:global`、`ipv6:true`、
`log-level:info`、`allow-lan:false`、`bind-address:127.0.0.1`、`external-controller`、`secret`、
`unified-delay:true`、`tcp-concurrent:true`、`find-process-mode:off`、`profile.store-selected/store-fake-ip`、
DNS fake-ip（`ipv6:false`、`default-nameserver` 纯 IP、`nameserver`/`proxy-server-nameserver` DoH、
无 `fallback`）、TUN：`enable:true, stack:mixed, device:mnclash0, mtu:9000, auto-route:true,
auto-detect-interface:true, strict-route:true, auto-redirect:false, include-interface:[lo],
include-package:[com.example.one,com.example.two], dns-hijack:["any:53","tcp://any:53"],
iproute2-table-index:2023, iproute2-rule-index:12000`，无 rules。Windows `-t` 结果：**exit 0**。
这是配置解析层验证；**未在 Android 上实际建立 TUN**。

### 7.1 风险清单

1. **Android 14+ 的 auto-detect-interface / netlink（高关注）**
   - Mihomo v1.19.36 `listener/sing_tun/server.go:344` 在 `AutoRoute || AutoDetectInterface` 时会创建并启动
     `NetworkUpdateMonitor`（sing-tun）与 `DefaultInterfaceMonitor`；源码注释明确提到
     “don't start NetworkUpdateMonitor because netlink banned by google on Android14+”（该注释与行为存在矛盾：
     条件仍会启动监视器）。
   - 社区报告（非上游保证）：root TUN + mihomo 在 Android 14+ 上 `auto-detect-interface` 可能拿到空/`<invalid>`
     默认网卡，导致出站 dial 全部 `no such device`；另有项目用 `auto-detect-interface:false` +
     显式 `interface-name` 规避。参考：[tunclash PR #16](https://github.com/De4869/tunclash/pull/16)、
     [ClashEdge PR #119](https://github.com/akaspyrean/clashedge/pull/119)。
   - 当前运行时配置固定 `auto-detect-interface:true`、且会移除订阅里的 `interface-name`；若目标设备
     触发上述问题，所有节点不可用。**建议**：真机（Android 14/15/16）优先验证；daemon 增加兜底——
     启动后若 TUN 存在但出站持续 `no such device`/默认接口为空，则改用显式 `interface-name`
     （由 daemon 探测默认网络接口）+ `auto-detect-interface:false` 重启内核；或在模块里提供回退开关。
     `restart`/退避逻辑已有，但当前不会改变配置。
2. **include-package 解析失败 → UID 过滤可能退化（高风险，需真机/QA 验证）**
   - `sing-tun/tun_rules.go BuildAndroidRules`：对 `include-package` 每个包调用
     `IDBySharedPackage`/`IDByPackage`；找不到时调用 errorHandler，**不加入 IncludeUID**。
   - 在 Mihomo 中 errorHandler 是 `ListenerHandler.NewError`，只 `log.Warnln("... listener get error: ...")`
     （`listener/sing/sing.go:252`），TUN 继续启动。
   - `ExcludedRanges()`：若 `IncludeUID` 为空，则**没有任何 UID 排除规则**；在 `iif lo` +
     `auto-route` 下，可能导致**所有 UID 的本机流量进入 TUN**（超出“仅选中应用”范围），
     而不是只代理选中应用。
   - 触发场景：0 个选中应用（旧实现曾使用占位包，现已改为禁用 TUN）、
     选中应用在启动前被卸载/包名失效、或系统用户/共享 UID 解析异常。
   - **建议**：(a) daemon 启动内核前用包管理器/桥校验每个 include-package 仍存在；(b) 若未解析到
     任何 UID，拒绝启动 TUN（或降级停止）；(c) 解析 mihomo 日志里的 `package to include not found`
     并视为异常；(d) QA 加“选中后卸载应用/无效包名”用例，观察是否误接管全局流量。
   - 注解：`include-package` 只有 Android 构建生效（`server_android.go`），Windows `-t` 无法验证。
3. **strict-route 与 IPv6**
   - sing-tun `tun_linux.go`：`strict-route` 对**未被捕获的地址族**添加 `FR_ACT_UNREACHABLE` 规则；
     `ipv6:true` 且系统 IPv6 可用时 p6 生效，会接管 IPv6；若系统无 IPv6（`verifyIP6()` 失败），
     `parseIPV6` 会清空 TUN 的 inet6 地址，strict-route 使 IPv6 不可达（避免绕过，预期行为）。
   - `dns.ipv6:false` 只影响 DNS 返回 AAAA/fake-ip 分配（不返回 IPv6）；应用仍可能用字面量 IPv6 地址
     直连并被 TUN 捕获，然后经节点转发。若节点无 IPv6 出口，此类连接会失败；`ipv6:true` 的价值是
     防止 IPv6 绕过 TUN（泄漏）。建议保持 `ipv6:true` + `dns.ipv6:false`，真机验证 IPv6-only 应用。
4. **include-interface:[lo] + include-package 组合**
   - sing-tun 会对 `include-interface` 生成 `iif lo` 跳转规则，其他 iif 跳到 `nopPriority`；
     因此只捕获本机（lo）产生的流量，热点/转发流量不接管，符合架构意图。
   - 但 `lo` 匹配依赖内核将本机发出的流量视为 iif lo（Android 通常如此）。这是“选中应用之外
     不接管”的第二道保障；与 `include-package` 的 UID 规则共同生效。若 `include-package` 解析失败
     （风险 2），`include-interface:[lo]` 仍会把所有本机 UID 流量纳入（比仅 lo 无限扩大），所以风险 2
     不能靠 lo 兜底。
5. **iproute2 索引冲突**
   - `iproute2-table-index:2023`、`iproute2-rule-index:12000`：sing-tun 规则 priority 从 12000 起，
     nopPriority=12010。若其他模块/系统已使用 2023 表或 12000-12010 的规则，`rule add`/route add 可能失败，
     导致 TUN 启动失败（错误日志 `add rule`/`add route`）。建议：真机先 `ip rule`/`ip route show table 2023`
     确认空闲；冲突时改索引（需要真机验证，Windows 无法覆盖）。strict-route 的 unreachable 规则也占用
     同一 priority 区间（在 12000 起之后、nop 之前），排查时一并看。
6. **TUN 启动延迟与“ready”判定**
   - `engine.ready` 应等 REST API 响应 + `/sys/class/net/mnclash0` 存在；`-t` 无法测 TUN 创建耗时。
   - 创建 TUN 需要解析包列表、读 UID、添加路由/规则、启动 gVisor/mixed 栈；首次启动可能数百 ms 到秒级。
     在此期间被选中应用的流量可能直连（内核尚未接管）；daemon 应按现有退避/重启策略处理，不把
     “进程启动”当作“已接管”。真机 QA 建议记录 `start→tun_present→ready` 的时间并验证无直连泄漏。
   - 多个选中应用变更会重启内核（include-package 固定）；重启窗口内流量直连属已知代价。
7. **0 选中时禁用 TUN**
   - 旧实现曾写占位包仅用于 `-t` 能通过；真机若以该配置启动 TUN，会因无 UID 白名单而可能扩大
     接管范围。该占位包已移除：当前 0 选中时运行时直接 `tun.enable: false`，`Engine.Start` 也拒绝
     空应用列表；daemon 逻辑保证“无 tracked 不启动内核”，QA 应验证这一不变量（尤其取消全部选中/
     强停后）。
8. **其他**
   - 运行时配置移除了 `geodata-*`/`geox-url`；但若未来保留 `dns.fallback`，见 §2 的 GeoIP 依赖。
   - `profile.store-fake-ip:true` 会在 `-d` 目录写 `cache.db`；Android 上 runtime 目录需可写，重启后
     fake-ip 映射/selected 会从 cache 恢复（`store-selected` 默认 true）。测试时清理 runtime 目录以获得
     全新初始状态；`GLOBAL` 初始 now 可能被 cache 覆盖（本测试每次使用全新 home 排除）。
   - `mixed-port:0` 在实测中未开监听（`/configs` 显示 0），TUN 是唯一入口；符合“不暴露本地代理端口”。

---

## 8. 复现

```powershell
# 将 $root 改为包含 netlattice-clash 的父目录；Windows 版 Mihomo 需自行放入
# research/windows/（大体积二进制不纳入 Git）。
$root = 'C:\path\to\parent'
$exe  = "$root\netlattice-clash\research\windows\mihomo-windows-amd64.exe"
$y    = "$root\netlattice-clash\research\yaml"
$tmp  = "$root\netlattice-clash\research\tmp"

# 1) 配置校验（每个 fixture 用空 home；provider 类需先把 provider-local.yaml 复制成 home\local-provider.yaml）
& $exe -t -d "$tmp\home-full" -f "$y\full-tun.yaml"; $LASTEXITCODE
& $exe -t -d "$tmp\home-provider" -f "$y\provider-only.yaml"; $LASTEXITCODE

# 2) 启动 API 测试实例（后台；探测完务必停止）
New-Item -ItemType Directory -Force "$tmp\home-run" | Out-Null
& $exe -d "$tmp\home-run" -f "$y\api-test.yaml"    # 另开终端保持运行

# 3) 探测（127.0.0.1:19090，secret=research-secret），原始结果写入 research/api-samples/
python research\probe_mihomo_api.py
```

- 脚本：`research/probe_mihomo_api.py`（API 探测）、`research/resilient_download.py` +
  `research/fetch_assets.py`（下载/校验）、`research/crosscheck_mirror.py`（独立镜像哈希交叉验证）。
- 测试完成后已停止所有本地 mihomo 进程；`research/tmp` 已清理（可用上述命令重建）。
- 限制：未在 Android 设备运行 arm64 二进制；未真正建立 TUN（Windows 上无 Wintun、也未提权）；
  未测试真实代理节点/真实订阅；未测 mihomo Android 构建的 `-t` 行为差异（理论上相同）。

---

## 9. 原始样例索引（`research/api-samples/`）

| 文件 | 内容 |
| --- | --- |
| `01-version.json` | `/version` |
| `02-configs.json` | `/configs`（含完整 tun 对象） |
| `03-proxies-GLOBAL-initial.json` | 自动 GLOBAL 初始（now=DIRECT） |
| `04-proxies.json` | `/proxies` 全量（11 项，含包装结构） |
| `05-proxies-0-节点A.json` … `05-proxies-6-GLOBAL.json` | 各单个代理/组对象 |
| `06/08-put-GLOBAL-*.json` | PUT 204 空 body 记录 |
| `07/09-proxies-GLOBAL-after-*.json` | PUT 后 now 变化 |
| `10-put-GLOBAL-*.json` | 未知/COMPATIBLE/DIRECT/组 的 PUT 结果 |
| `11/12-*.json` | 无鉴权 401 |
| `13-group-GLOBAL-delay-3000.json` | `{"DIRECT":193}`（另一轮运行 224） |
| `14/21-group-GLOBAL-delay-*.json` | 全失败/挂起 → 504 |
| `15-group-GLOBAL-delay-missing-timeout.json` | 400 |
| `16-group-node-delay.json` | 非组 404 |
| `17/18-proxies-nodeA-*.json` | 节点测速 503 与 history 增长 |
| `19-unknown-proxy.json` | 未知 404 |
| `20-put-group-node-select.json` | 组自身选择 204 |
| `30-provider-GLOBAL.json` … `32-provider-providers.json` | 自动 GLOBAL 的 provider-only |
| `40-explicit-provider-GLOBAL.json` … `42-explicit-hybrid-GLOBAL.json` | 显式 GLOBAL `use` / 混合 |

> `api-samples/*.json` 为便于阅读使用 `ensure_ascii=False` 的 UTF-8 JSON；`research/probe_mihomo_api.py`
> 的 `save()` 会写入 `request/http_status/elapsed_ms/body` 包装。

---

## 10. Android Root TUN：`include-package` + `stack: mixed` 的 TCP 回程问题（2026-12-29 排查）

真机反馈：TUN 已创建、选中应用流量进入 `GLOBAL`，Mihomo 日志中出现大量
`[UDP] ... using GLOBAL`，但**没有任何 `[TCP]` 行**，应用“已连接但无法联网”。
同时服务日志显示 v0.1.1 安装后仍在运行 `version=v0.1.0` 的 daemon。

### 10.1 先排除版本/生效问题

- 真机现场（重启前）：`/data/adb/modules/netlattice_clash/bin/netlattice-clash`
  打印的 usage 顶部已是 `NetLattice Clash v0.1.1`，且对
  `/data/adb/modules_update/netlattice_clash/module.prop` 的 grep 无输出；但
  `service.log` 中唯一的 `daemon starting` 仍是 `version=v0.1.0`。说明文件已经
  替换到活动目录，**仍在内存中的旧 daemon 没有被替换**，重启才会清掉。
  KernelSU 文档说明默认更新会暂存到 `/data/adb/modules_update/<id>`、重启后
  生效；不同管理方式/版本下活动文件可能已更新，因此不能仅凭文件版本判断运行
  版本，必须看 `grep "daemon starting" service.log | tail` 的 `version=`。
  本项目 v0.1.1 没有请求热安装（`MODULE_HOT_INSTALL_REQUEST=true`），安装成功
  提示也容易被理解为“已经生效”。
- 服务日志时间戳为 UTC，Mihomo 日志为 `+08:00`；两者相差 8 小时。判断版本应以
  `grep "daemon starting" service.log | tail` 中的 `version=` 为准，而不是
  WebUI 底部的静态版本号或 ZIP 安装成功提示。
- 后续版本应在 `customize.sh` 请求热安装，并提供 `hotinstall.sh`：
  调用新二进制 `shutdown` 停掉旧 daemon，再执行 `service.sh` 启动新 daemon；
  KernelSU 不支持热安装时仍回退为重启后生效。

### 10.2 源码机理（Mihomo v1.19.36 / metacubex/sing-tun v0.4.30）

- Mihomo `go.mod` 依赖 `github.com/metacubex/sing-tun v0.4.30`。
  `listener/sing_tun/server.go` 把 `stack` 传给 `tun.NewStack`。
- `sing-tun/stack_mixed.go`：mixed = **TCP 使用 `System` 栈**、
  UDP 使用 gVisor 栈。`stack_system.go` 的 `System.start()` 在 TUN 地址
  （本项目 `198.18.0.1`）上创建一个内核 TCP listener，并启动 `acceptLoop`。
  `processIPv4TCP` 将应用的 TCP 流改写/重定向到该 listener
  （`198.18.0.2:nat -> 198.18.0.1:listener`）。
- `sing-tun/tun_rules.go` 的 `BuildAndroidRules`：`include-package` 只把选中
  应用的 UID 加入 `IncludeUID`。`ExcludedRanges()` 通过 `Revert` 生成其余所有
  UID 的排除范围，**包含 root 的 UID 0**。
- `sing-tun/tun_linux.go` 的 `rules()`：排除 UID 的规则排在前面，命中后
  `goto nopPriority`（本项目为 9010）；而把 `iif lo src 198.18.0.0/30`
  送回 TUN 表的规则位于这些排除规则之后。root listener 发出的 SYN-ACK
  从 `198.18.0.1` 发出、UID 为 0，先命中 UID 排除规则并跳过 TUN 表，因此
  回包从物理网卡离开，应用 TCP 握手无法完成。
- UDP 由 gVisor 用户态处理，不经过该内核 listener，所以只有 UDP 能进入
  Mihomo handler，日志里也只有 `[UDP]`。这解释了“TUN/路由都在、UDP 有流量、
  TCP 完全没有转发日志”的组合。
- 对照：公开的 Root TUN 教程常用 `stack: mixed` + `include-interface: lo`
  且**不使用 `include-package`**（即不排除 root），在 Android 上可正常工作；
  本项目为“仅代理选中应用”必须使用 UID 白名单，因而触发该路径。
- 公开修复参考：[Kasumi-Proxy PR #404](https://github.com/loss-and-quick/Kasumi-Proxy/pull/404)
  针对 sing-box 的同一 sing-tun system/mixed listener 机制，在 priority 1017
  安装 `from <tun> to <tun-subnet> iif lo lookup <table>` 回程规则；其说明也
  指出本地应用在 native + `auto_redirect` 下会被转到 loopback listener 而掩盖
  问题，而本项目 `auto-redirect: false` 不掩盖。
- 以上为源码推导 + 公开对照，**尚未在目标真机上完成 A/B 验证**，也未验证
  `ip rule` 实际输出。重启 v0.1.1 后应先确认 `engine GLOBAL exit applied` 的
  `effective` 是真实代理节点，而非 `DIRECT`/`REJECT`（例如选中了广告拦截组），
  再判断是否为该问题。

### 10.3 下一版候选修复

1. **首选：`stack: gvisor`**。TCP/UDP 都在用户态，彻底绕开 root listener 回程
   问题；代价是 CPU/吞吐可能不如 system/mixed。需在真机验证后台/前台切换、
   IPv4/IPv6、DNS hijack 与浏览器 HTTPS。
2. **性能优先（需真机 A/B）：保留 mixed，由控制器管理 listener 回程规则**。
   本项目运行参数为 TUN `198.18.0.1/30` + `fdfe:dcba:9876::1/126`、
   table 2022、rule index 9000；可先手动验证：

   ```sh
   # v0.1.1 生效且内核运行后；确认 1017 未被占用
   su -c 'ip rule | grep "^1017:"'
   su -c 'ip -4 rule add pref 1017 from 198.18.0.1 to 198.18.0.0/30 iif lo lookup 2022'
   # 打开已选浏览器访问 HTTPS；若 TCP 立即恢复，则机理确认
   su -c 'ip -4 rule del pref 1017'   # 临时诊断规则，测完必须删除
   ```

   若采用该方案，v0.1.2 需处理规则归属、启动/停止/异常退出的幂等清理，并避免
   与 1017 上既有规则冲突；在完成真机验证前不应替换更简单的 gvisor 方案。
3. 安装流程加入 KernelSU 热安装支持与 `hotinstall.sh`，避免升级后旧 daemon
   继续运行；旧内核/管理器不支持时回退提示重启。

### 10.4 v0.1.2 实现状态（待真机复测）

- 真机反馈进一步确认：重启后 `service.log` 出现 `daemon starting ... version=v0.1.1`；
  `engine GLOBAL exit applied` 的 `now/effective` 是真实单节点、`fallback=false`；
  Mihomo 日志仍为 `ip stack: Mixed`，连续 5 分钟只有 `[UDP]`、没有 `[TCP]`。
  因此根因不是“没装上 v0.1.1”或“出口是 DIRECT/REJECT”，而是 mixed/system 栈的
  TCP 路径。该节点本身也出现过一次 UDP 出站超时，所以验证时仍应切到
  `♻️自动选择` 或换一个已知可用节点，避免把节点故障混入 TUN 结论。
- v0.1.2 已实现：`runtimeTunStack = "gvisor"`（`config.go`）；`engine starting` 日志
  记录 `tun_stack=gvisor/table=2022/rule=9000`；`customize.sh` 请求热安装并提供
  `hotinstall.sh`（停旧 daemon → `service.sh` 启动新 daemon）；日志设备时区、
  激活清空、进入日志页自动刷新、`ui export-logs` 写入 Downloads（文件旧→新，
  UI/`ui logs` 新→旧）；Go 测试覆盖
  tzdata、时区偏移、倒序、导出脱敏/重名。
- **仍待真机验证**：gVisor 下是否出现 `[TCP]` 且应用 HTTPS 正常、热安装在该
  KernelSU 版本是否生效、`/sdcard/Download/NetLattice-Clash/` 是否可写可见，以及
  `include-package` 的 UID 范围/后台保持语义在 gVisor 下不变。性能（CPU/吞吐）也
  需要真机 A/B；在确认前不切换回 mixed。

### 10.5 v0.1.3 真机结果（2026-12-29）

- 目标设备（Android 17 / SukiSU Ultra v4.3.0-r2 / 临时 root）上：gVisor 生效，Via 打开
  google.com 成功，Mihomo 日志同时出现 `[TCP]` 与 `[UDP]`，确认 v0.1.2 的 gVisor
  方案解决了 TCP 无日志问题。
- 软重启只执行 `ksud post-fs-data` / `ksud services`，不杀后台 daemon；
  v0.1.2 活动文件已更新但旧 v0.1.1 进程仍占锁。v0.1.3 的 `service.sh` 先调用
  新二进制 `shutdown`（跨版本按 PID 停止），软重启后 daemon 从 v0.1.2 pid 20471
  切到 v0.1.3 pid 61705，旧进程退出、日志清空、`modules_update` 消失。
- 通过 `ui force-stop bWFyay52aWE=` 实测：返回 `force_stopped=true`，Via 进程消失，
  tracked 移除；因它是唯一保活应用，Mihomo 停止并拆除 TUN。
- 真实 KernelSU WebUI 实测：概览加载正常；概览→应用→日志后按 Android 返回键只回
  概览，再按返回退出 WebUI；点击 tracked Via chip 弹出紧凑菜单（“× 强行停止”），
  靠左 chip 的菜单对齐屏幕内，点击外部关闭；点击菜单项后 Via 进程消失、tracked
  清空、Mihomo 停止并拆除 TUN，daemon 继续运行。
- 最终修正包再次经 `ksud module install` + 软重启安装，活动 `webroot` 文件
  哈希与本地一致；daemon pid 30042 / v0.1.3，日志清空。
- 仍需真机确认：GMS 退后台 30s 解除保活的真实 Android 场景（仅 Go 状态机测试），
  以及 KernelSU 支持的版本上热安装是否实际执行、其他应用隔离/省电策略等。

### 10.6 v0.1.4 真机结果（2026-12-29）

- 冰蓝主题、晶格图标；页脚为 `NetLattice Clash v0.1.4 · 基于 MagicNet 视觉与设计 ·
  Mihomo 内核`；模块列表介绍包含桌面启动器说明。
- 补充设备验证：OPPO Reno3 5G / Android 11 / Magisk 30.7 + KsuWebUIStandalone
  （WebView 83）与 Xiaomi 12 / Android 13 / Magisk Alpha + KsuWebUIStandalone；
  Magisk / Magisk Alpha 刷入、KsuWebUI 直开、桌面启动器直开、订阅页切换通过，
  Xiaomi 12 的代理/TUN 未完整验证。
- OPPO Reno3 5G（Magisk 30.7）追加验证（2026-12-30）：真实 URL 订阅导入成功；
  Via 选中后 `tun_stack=gvisor table=2022 rule=9000`，Mihomo `mnclash0` 使用
  gVisor，`[TCP] ... example.com:443 using GLOBAL`、`www.cloudflare.com:443 using GLOBAL`；
  出口 `GLOBAL 🇺🇸美国圣何塞06-0.1倍`，Cloudflare trace `loc=US`/`colo=SJC`；
  强停 Via 后 3 秒 `shutdown_pending`、约 20 秒 `engine shutdown grace expired;
  engine stopped`、`mnclash0` 消失。该出口下 Google 首页未完成加载。
- 20 秒关核宽限：强停最后一个保活应用后进入宽限，约 20 秒到期停核；宽限内重开
  Via 取消待关核（engine PID/restart_count 不变）；GMS 规则仍仅 Go 状态机测试。
- 应用页已选列表：16 个已选可逐项移除；加入不存在的包后显示未安装警告与“移除已
  卸载的 1 个”，清理并保存后后端选择与测试前逐项一致。
- **节点页离线测速（探针租约）**：engine 未运行、tracked 为空时点击“启动并测速”，
  daemon 接受 `state/probe.request`（120s UTC RFC3339 截止时间）后临时启动内核；
  测速结束续租约 120s；节点页显示延迟结果与探针提示，概览显示“测速模式运行中”与
  倒计时。19:31:59 租约到期→20 秒宽限→19:32:19 停核；19:34:17 租约内打开 Via
  后日志 `tracked apps are active; clearing probe lease`，由正常会话接管且内核未
  重启；随后 Via 进程退出仍按 20 秒宽限停核。
- `ui delay` 前端超时 90s；Go 测试顶层 103 PASS（含真实 Mihomo API/provider/`-t`
  集成）；WebUI 46 单元 / 92 静态 / 206 DOM 全流程检查通过。
- 仍需真机确认：GMS 退后台 30s 真实场景、KernelSU 支持的版本上热安装是否实际执行、
  其他应用隔离/省电策略、未选应用/无配置/daemon 离线的错误路径（仅自动测试）。
