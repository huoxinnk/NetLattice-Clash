# NetLattice Clash WebUI 实现说明

> 状态：2026-12-29。纯静态 WebUI 已完成；Node 单测、静态/CSP 检查与 DOM 全流程测试全绿。
> v0.1.4 目标真机 KernelSU WebUI 已由 lead 验证：NetLattice Clash 新品牌/晶格图标/
> 冰蓝主题、概览与应用/日志页、应用页已选列表与已卸载清理、20 秒宽限“等待断开”
> 与重开取消、返回键、紧凑“× 强行停止”菜单及靠边对齐；节点页离线“启动并测速”
> 临时启核、探针倒计时/提示、租约到期停核、租约内打开应用接管、概览“测速模式运行中”。
> 应用页已选 chips 收紧为约 4 行，并验证了“滚到底后继续滑动整页”的滚动链。
> 另外新增左右滑动切页（松手后方向性滑入）、顶部共享滑动指示条与选中图标动画；
> 真机验证了逐页左右切换、从已选 chips 与日志文本区横滑，以及内层滚动容器不再
> 带动整页横向漂移。
> 真机截图存档在
> `reference/device-logs/`（仅内部研究，不进入 ZIP）；未覆盖项见文末。

## 1. 交付文件

| 路径 | 作用 |
| --- | --- |
| `webui/index.html` | 应用外壳、CSP meta、静态 SVG 图标 sprite、五个页面骨架、toast/modal 容器 |
| `webui/styles.css` | 设计 token（浅/深色）、组件、响应式、动效与 reduced-motion |
| `webui/app.js` | 启动、桥接选择、主题、导航/历史、2 s 轮询、全局 banner、预览装配、页面控制器接线 |
| `webui/theme-init.js` | 首屏前从 localStorage/系统偏好写入 `data-theme`，避免主题闪烁；同步放在样式表之前 |
| `webui/mock.js` | 仅本地预览使用的内存后端（UMD，无 import/无网络）；真实路径不会加载 |
| `webui/icon.png` | NetLattice Clash 晶格立方图标（冰蓝浅色版；也作为 favicon） |
| `webui/modules/bytes.js` | UTF-8 / Base64 / 48 KiB 按字节切块（纯函数，Node 直接测试） |
| `webui/modules/format.js` | 字节/时间/URL 校验/延迟分档等展示工具 |
| `webui/modules/dom.js` | `h()`、文本节点、`icon()`、`clear()`、`setText()` 等安全 DOM 工具 |
| `webui/modules/bridge.js` | `window.ksu.exec` → Promise；stdout JSON 解析、错误规范化、各命令编码与超时 |
| `webui/modules/upload.js` | `upload-begin → chunk*（串行）→ commit` 编排；失败/取消时 `upload-abort` |
| `webui/modules/ui.js` | toast、notices、空状态、按钮 busy、ARIA tabs、带焦点陷阱的确认 modal |
| `webui/modules/keyboard.js` | 键盘避让：按可见视口、吸顶标题栏与底部操作条动态计算，聚焦/尺寸变化时把文本框滚到键盘上方（几何计算为纯函数） |
| `webui/modules/compat.js` | 旧 WebView 兼容 shim：缺少 `replaceChildren` 时补齐 Element / Document / DocumentFragment 实现 |
| `webui/pages/overview.js` | 状态 Hero、关键事实、保持连接 chips、三步语义、会话信息 |
| `webui/pages/apps.js` | 应用搜索/筛选、草稿、错误保留、保存/撤销、sticky 操作栏 |
| `webui/pages/subscription.js` | 当前来源卡、URL 导入/更新、文件与粘贴 YAML 分块上传、进度/取消、替换确认 |
| `webui/pages/nodes.js` | 当前出口、策略组/节点选择、离线保存、测速/延迟、搜索、错误回滚 |
| `webui/pages/logs.js` | 服务/Mihomo 日志 tab、进入自动刷新、下载合并 `.log`、复制、空日志/截断提示 |
| `tests/webui/unit.test.mjs` | Node 单测：字节/Base64/分块、上传编排、桥接命令与错误、格式、mock 契约 |
| `tests/webui/static-check.mjs` | CSP/远程资源/内联危险面/危险 DOM API/命令覆盖/import 解析/`node --check` |
| `tests/webui/dom-shim.mjs` | 测试专用最小 DOM（解析真实 index.html；无布局/CSS 引擎） |
| `tests/webui/dom-e2e.mjs` | 用真实 `app.js` + 页面模块跑端到端逻辑（多模式，见第 4 节） |
| `tests/webui/run-all.mjs` | 一次运行全部检查（子进程用 `stdio:'inherit'`，避免管道限制） |

没有 npm、打包器、外部依赖或构建步骤。`tests/webui/` 不进入模块 `webroot`；`webui/mock.js` 虽在静态目录中，但真机路径不加载它（见第 3 节）。

## 2. 页面结构与视觉

- **顶部**：暖纸背景粘性 header；冰蓝晶格立方图标 + `NetLattice Clash` 字标（Clash 为冰蓝）+ 副标题 `Mihomo · 按应用自动代理`；右侧主题按钮（浅色 → 深色 → 跟随系统，`localStorage` key `netlattice-clash.theme`，默认跟随系统）。下方 5 个带线性 SVG 图标的标签（概览/应用/订阅/节点/日志），选中为墨色；下划线是标签栏内共享的 `.tab-indicator`，由 JS 用 WAAPI 按当前标签的 `offsetLeft/offsetWidth` 平移与变宽（300 ms 缓动），WAAPI 不可用时回退为各标签的 `::after` + `tab-underline-in`；选中图标带 `tab-icon-pop`。窄屏标签栏可横向滚动并自动把选中项滚入可视区。≤639 px 均分铺满（360 px 无需滚动，320 px 可横向滚动）。
- **概览**：Hero（`AUTO PROXY · 自动代理` eyebrow、状态标题/副文案、信号胶囊、CTA、错误块）→ 4 格事实（当前出口 / 已选应用 / 保持连接 / 内核；手机 2 列、≥768 px 4 列）→ 保持连接 chips → 三步语义 `01/02/03` → 会话三格（当前前台 / 最近变化 / 守护服务）。
- **应用**：页面说明 → **已选应用面板**（当前草稿、逐项 × 移除、已卸载标记/警告/一键清理）→ 搜索（150 ms 防抖）+ 刷新 → 分段筛选（全部/用户应用/系统应用，带计数）→ 列表面板 → sticky 底栏（`已选择 N 个`、脏状态、撤销、保存并应用）。应用行是真实 `<button role="checkbox" aria-checked>`，整行可点，右侧为自绘 checkbox；已选行淡蓝底 + 左侧冰蓝线。已选 chips 容器限高约 4 行（`min(174px, 26vh)`）可独立滚动；`overscroll-behavior-y: auto` + `-webkit-overflow-scrolling: touch` 让滚到该区域边界后的手势继续滚动整页（与 `.log-view` 相同），不再用 `contain` 把滚动手势困在内层列表。
- **订阅**：当前来源卡（label/host 或 file_name、更新时间、当前出口；URL 来源有“更新订阅”）→ 导入卡（URL / 本地 YAML 两个 ARIA tab）。URL 表单含可选 User-Agent 折叠区；本地 YAML 有虚线文件区、已选文件行、粘贴折叠区、`<progress>` 进度与取消按钮。
- **节点**：当前出口面板（有效出口大字、`GLOBAL · current → effective`、实时/离线/内核/测速时间徽标）→ 搜索 → 策略组、节点两个分区；行是 label + 原生 radio（方向键可用，整行可点），非 active 项不显示延迟徽标。离线时给 info 提示，测速按钮变为“启动并测速”，通过探针租约临时启核。
- **日志**：敏感提示、服务/Mihomo tab、下载 + 复制 + 刷新。API 返回新→旧；每次进入日志页自动刷新，停留时不轮询；下载由 `ui export-logs` 写入 Downloads 并显示路径。
- **全局**：顶部固定 toast（成功约 2.8 s / 错误约 4.2 s、`aria-live="polite"`、Escape 关闭）；可关闭 notice banner；自定义确认 modal（默认聚焦“取消”，Tab 焦点陷阱，Escape/遮罩取消，关闭后恢复焦点）；`?demo=1` 时显示“预览”胶囊与预览条；无桥接时显示 KernelSU 空状态。
- **设计 token**：暖纸色/墨黑/冰蓝强调色，浅/深双套（v0.1.4 从橙色改为冰蓝；保留 `--mn-*` 语义色）；圆角克制（卡片 14 px、按钮 10 px、胶囊 999 px），无阴影卡片、无玻璃拟态、无远程字体。触摸目标 ≥44 px；输入框/文本域/下拉均 16 px（避免 WebView 自动缩放）；安全区通过 `env(safe-area-inset-*)` 处理。支持 `prefers-reduced-motion` 与 `hover: none` 去粘滞 hover。
- **CSP**：`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'`。无 inline style/事件/脚本；JS 不写 `element.style`/`cssText`；进度用 `<progress>` 属性 + CSS 类。图标为 `index.html` 内静态 `<symbol>` sprite。

## 3. 预览方式与 Mock 用法

真机：模块把 `webui/` 作为 `webroot/` 提供；页面必须运行在 KernelSU 模块 WebUI 中（`window.ksu.exec` 存在）。真实路径下不会加载 `mock.js`。若没有 `window.ksu.exec`：普通浏览器显示“请通过 KernelSU 模块 WebUI 打开”的空状态（不造假数据），并给本地预览链接；KernelSU 存在但无 `exec` 时提示更新管理器。

本地预览（本次验证端口 **8777**；验证后已停止，不常驻）：

```powershell
cd netlattice-clash
python -m http.server 8777 --bind 127.0.0.1 --directory webui
# 浏览器打开 http://127.0.0.1:8777/?demo=1
```

- 只有 `?demo=1` 且没有真实的 `window.ksu.exec` 时才注入同源 `./mock.js` 并安装模拟 `ksu.exec`；有真实桥接时即使带 `?demo=1` 也走真机路径。启动时会等待 150 ms 给晚注入的桥接一次机会。
- 预览条右上角有“演示场景”下拉，切换后以 `?demo=1&scenario=<id>` 重载（主题保留）。场景 id：

| id | 展示状态 |
| --- | --- |
| `running` | 已连接；当前为策略组，最终出口为香港节点 |
| `waiting` | 有配置+已选应用，内核未运行（等待应用打开） |
| `starting` | 内核运行但未就绪（启动中 spinner） |
| `daemon-down` | 守护服务未运行（概览 Hero；其他页 banner） |
| `unconfigured` | 未导入配置（空状态） |
| `no-apps` | 有配置、未选应用 |
| `error` | 启动异常：`last_error` + `foreground_error` 同时出现 |
| `long` | 6 个 held 应用、超长应用名、14 个节点（含超长节点名） |

- Mock 行为（便于手工验证）：URL 含 `fail`（主机名/路径）→ `download_failed`；含 `notyaml` → `not_clash_yaml`；含 `huge` → `download_too_large`；合法 http(s) 链接成功并更新来源 host。YAML 需含顶层 `proxies:` 或 `proxy-providers:`，否则 `validation_failed`；`proxies` 中的 `name/type` 会被简单解析为新节点列表（用于演示上传后节点页/当前出口变化）。文件名取最后路径段并限制 128 字符，空名回退 `config.yaml`。测速时美国节点返回 0、英国节点缺席（UI 分别显示“超时”“—”）。所有 mock 数据带“预览/模拟数据”标记；日志明确写“预览模拟数据”。
- Mock 测试钩子：`window.__MN_DEMO__.create({scenario})` 返回含 `handle/install/failNext/getState` 的后端（测试用来注入错误与检查内部状态）；它不是 UI 的一部分。真实后端与 `mock.js` 互不依赖。

## 4. 测试与验证记录

```powershell
cd netlattice-clash
node tests/webui/run-all.mjs                 # 全部，约 14 s；本次 15/15 组通过
node tests/webui/unit.test.mjs               # node:test 直接运行（52 项）
node tests/webui/static-check.mjs            # 97/97
node tests/webui/dom-e2e.mjs --mode=full     # 233 项
node tests/webui/dom-e2e.mjs --mode=polling  # 8 项
node tests/webui/dom-e2e.mjs --mode=demo     # 9 项
node tests/webui/dom-e2e.mjs --mode=unsupported  # 8 项
node tests/webui/dom-e2e.mjs --mode=boot-error   # 7 项
node tests/webui/dom-e2e.mjs --mode=scenario --scenario=error
node tests/webui/dom-e2e.mjs --mode=scenario --scenario=long
node tests/webui/dom-e2e.mjs --mode=scenario --scenario=running --theme=dark
```

> 本沙箱的 DSH 沙箱禁止匿名管道，`node --test tests/webui/unit.test.mjs` 会因测试运行器起子进程而 `spawn EPERM`；直接 `node tests/webui/unit.test.mjs` 在进程内运行 node:test 正常。`run-all.mjs` 用 `spawnSync(..., {stdio:'inherit'})`，可直接使用。普通开发机若需要可继续用 `node --test`。

最终一轮（全部在本次收尾时重跑）：

| 组 | 结果 |
| --- | --- |
| 单元测试 | **52 / 52**：UTF-8 Base64、二进制 0–255、48 KiB 边界、跨多字节字符的字节流重组、format、URL 校验；bridge 命令/编码/回调清理/超时/stderr 不泄漏；上传串行、失败/取消 abort、不掩盖主错误、8 MiB/空文件拦截；mock 全命令与边界（含 export-logs 路径/字段/错误注入、force-stop 宽限/到期停核、未安装选中包保留、离线测速自动启核/租约到期）；紧凑菜单靠边对齐决策；键盘避让的字段判定、双视口高度取值、吸顶栏/底部操作条/过高文本框几何、resize 后单次滚动与监听清理；旧 WebView 缺少 `replaceChildren` 时的兼容 shim 行为与原生方法优先 |
| 静态/CSP | **97 / 97**：必需文件、严格 CSP、无远程资源、无 inline style/事件/脚本、禁用 `innerHTML/outerHTML/eval/new Function/动态 import/fetch/...`、无 `console`、不写内联样式、16 个 `ui` 子命令全覆盖、localStorage 仅主题 key、mock 仅 demo gate、图标解析、CSS 变量全定义、全部 JS `node --check`、日志检查、历史根、强行停止菜单、菜单对齐、20 秒等待断开、已选列表/已卸载标记、离线测速探针检查、已选 chips 滚动链检查、顶部指示条/方向动画检查、滑动手势/输入守卫/touch-action 检查（含搜索框与子标签的 `pan-y`、chips/日志内层滚动容器、日志窄屏标题压缩与根 `overflow-x: clip`）、键盘避让接线与 viewport `interactive-widget=resizes-content` |
| DOM 全流程 `full` | **233 项**：概览、主题循环、应用目录/搜索/筛选/草稿/保存失败保留/撤销/刷新失败、已选列表逐项移除/撤销/未保存保留、已卸载标记/警告/单项移除/一键清理/保存、20 秒等待断开/宽限内重开取消、会话按钮、节点切换/分组/失败回滚/测速/敌意字符串纯文本渲染、URL 导入失败与成功/更新、模态 Escape/Tab 焦点陷阱、粘贴与文件 YAML 上传、日志自动刷新/新日志在上/下载模拟/路径提示/不轮询/再次进入刷新、历史根/push/replace/back、左右滑动切页/方向动画/历史规则/边界/竖向拖动/输入守卫（普通输入框、聚焦搜索框不切页，未聚焦搜索框切页）/页内子标签与两个日志子标签、两个日志内标题均可切页/从已选 chips 与应用行开始/幽灵点击拦截、顶部指示条标记、紧凑菜单/聚焦/Escape/靠边对齐/强行停止、键盘 Tab 导航、popstate、toast Escape、localStorage 检查 |
| DOM 其它 | `polling` 8（2 s 轮询、隐藏暂停、恢复立即刷新、状态错误 banner 保留旧数据并清除）；`demo` 9（动态加载 mock、预览标记、8 场景、数据走真实 UI）；`unsupported` 8；`boot-error` 7（首次 status 失败→Hero 错误/其他页 banner/应用仍可用/恢复）；`scenario` 共 61（daemon-down 9、unconfigured 8（含首次无确认上传）、no-apps 5、error 8、starting 7、waiting 18（含离线测速自动启核/探针提示/概览测速模式）、long 6）；深色偏好启动 2 |
| 本地静态服务 | 用 `python -m http.server 8777 --bind 127.0.0.1 --directory webui` 实际起服：`/`、`/?demo=1`、`styles.css`、`app.js`、`theme-init.js`、`mock.js`、`modules/bridge.js`、`modules/bytes.js`、`pages/overview.js`、`icon.png` 全部 200 且 MIME 正确；不存在路径 404；验证后已停止服务（端口 8777 已关闭） |
| HTML 解析 | 捆绑 Python + lxml：`index.html` 465 个元素、150 个 id 无重复、5 个 page section、2 个 script（theme-init/app.js）、1 个 stylesheet |
| 真实浏览器 | lead 集成时用 Edge 打开 `?demo=1`：概览/应用/订阅页 DOM 与交互正常；截图未取得（CUA `WINDOW_CHANGED`）。本实现者环境无法启动 Edge（Mojo 命名管道被沙箱阻断），未自行做浏览器截图 |

**已通过测试确认的行为**：`window.ksu.exec(command, JSON.stringify({cwd:'/'}), callbackName)` 精确调用；stdout JSON 先于 errno 解析；错误仅展示控制器 `error.message`，stderr 不展示/不落日志；`apps-set` 空列表发送空 Base64（shell 去尾随空格后 0 参数，lead 确认后端视为空列表）；URL/UA/节点名/包名/文件名均 Base64(UTF-8)；URL 成功导入后清空输入框与 UA；URL 不落 localStorage、不进 toast/notice 文本；错误/节点名中的 HTML 仅以文本出现；上传 `upload-begin → upload-chunk* → upload-commit` 严格串行、每块 ≤48 KiB 原始字节、中文 UTF-8 跨块逐字节重组一致、失败/取消调用 `upload-abort`；轮询隐藏暂停；日志不随 2 s 轮询刷新；每次进入日志页主动刷新；日志新→旧；`export-logs` 由下载按钮调用并显示保存路径（预览模式标注模拟保存）。**左右滑动**：Pointer Events（主轴判定 1.25:1、阈值 48 px 或 ≥20 px 且 ≥0.35 px/ms 的快滑）、松手后按方向触发 `navigateTo` 与 `data-enter` 动画；触摸起点为 textarea/select/可编辑区、`.tabs`、`.chip-menu`、`.file-drop` 时忽略；`input` 中非搜索输入框始终忽略，搜索框（`.search-input` 或 `type=search`）仅在未聚焦时可启动、聚焦时留给编辑；页内 `.subtabs` 与 `.search` 容器可启动（子标签条与搜索框使用 `touch-action: pan-y pinch-zoom`），已选 chips、应用行与日志文本区也可开始手势；竖向拖动、短慢横拖、首尾边界不切页；横向手势后的幽灵点击在 `#main` 内被捕获吞掉，header 上的标签/主题/品牌按钮不受影响。鼠标指针仍使用更严格的 `SWIPE_IGNORE_MOUSE`（含 input、`.search`、a/button/label、`.log-view`）。**键盘避让**：`isKeyboardField` 只匹配文本输入框/textarea/contenteditable；`keyboardViewportHeight` 在 `innerHeight` 与 `visualViewport.height` 中取较小值；`keyboardScrollDelta` 用吸顶 `.topbar` 底边 + 12 px 作为安全上界，用 `.apps-bar` 顶边（若在视口内）与视口底边取小值再减 12 px 作为安全下界，字段已完整可见时返回 0，否则把字段居中到安全区；高于安全区的 textarea 只把顶部对齐安全上界。`initKeyboardAvoidance` 监听 focusin/focusout、window resize、visualViewport resize，焦点在文本字段时在 rAF + 120/320 ms 重新校正；返回清理函数，不保留常驻定时器。真机 360×754 → 键盘弹出 360×481 的 WebView 上，节点搜索、应用搜索、订阅 URL、YAML 文本域均被滚到键盘上方。

**内层滚动容器与触摸方向**：`.pick-chips` 与 `.log-view` 都是 `main` 内部的滚动容器，`main` 上的 `touch-action` 不会自动约束它们；两者各自声明 `touch-action: pan-y pinch-zoom`（保留竖向滚动与双指缩放，横向手势交给 Pointer Events），`.subtabs` 声明 `touch-action: auto` 保留横向滚动；`html`/`body` 增加 `overflow-x: clip` 防止整页横向漂移。真机首版从 chips 横滑时出现整页左移、不切页，补上这条规则后 chips → 订阅、日志文本区 → 节点均正常切换。

## 5. 与契约/简报的差异与实现假设

- **初版实现未改动 `docs/ui-api.md` 或 Go 后端**；v0.1.2 集成时已新增 `ui export-logs`、日志顺序/设备时区/示例数据与对应文档、测试。
- **v0.1.3 新增**：`ui force-stop` 紧凑菜单；概览为根的历史策略（子页 push/replace，回概览 back）；`ui-api` 已同步第 12 节。
- **v0.1.4**：冰蓝浅色主题与晶格图标，页脚含 MagicNet 视觉与设计致敬；应用页已选应用列表与已卸载清理；概览会话按钮统一；20 秒关核宽限的“等待断开”状态与重开取消；`status.auto.shutdown_pending` / `shutdown_at` 已同步 `ui-api`；节点页离线“启动并测速”走探针租约临时启核，展示探针提示/可重测，`ui delay` 超时 90 秒；已选 chips 滚动区收紧到约 4 行并恢复滚动链（滑到底继续滚整页，和日志区一致）。
- **超时调整（按 lead 集成同步）**：`import-url`、`subscription-update` 前端超时 90 s，页面文案同步为“最长约 90 秒”（简报原写 60 s；后端下载约 40–55 s + Mihomo 校验最多约 30 s）；`upload-commit` 也设为 90 s 以覆盖校验等待。`delay`（测速）前端超时 90 s：后端并发 16、真实订阅 69 个节点时最多约 45 s，v0.1.4 起还可能先等待最多 20 s 自动启核并测速后续租 120 s，因此从原 60 s 提高并显示“启动内核并测速…/测速中…”。v0.1.2 新增 `export-logs` 前端超时 30 s（读取两份日志、脱敏并写共享存储）。其余：status 10 s、apps 20 s、apps-refresh 30 s、apps-set 15 s、upload-begin 15 s、upload-chunk 30 s、upload-abort 10 s、select 15 s、proxies 15 s、logs 15 s。
- **空 `apps-set`**：`buildCommand` 产生 `... apps-set `（无参数）。已与 lead 确认后端把 0 参数当空列表；未改契约。
- **banner 去重**：概览页 Hero 已表达“后台服务未运行”和“首次 status 读取失败”，因此这两种全局 banner 在概览页不重复显示；切到应用/订阅/节点/日志或已有旧数据时，全局 banner 正常出现。Toast 仍提示写操作错误。
- **节点延迟徽标**：只在 `kind:"node"` 行显示（策略组行只显示“策略组 · 类型”）；`delay` 为 0 显示“超时”，测速后未出现在 map 显示“—”，测速前仅当 `/proxies` 给出 `delay` 才显示历史值，`alive:false` 显示“离线”。`ui delay` 失败不清空已有选择/旧结果；仅 toast + 可关闭 warning notice。
- **应用排序与筛选**：按本地化 label 稳定排序（不把已选项顶到最前，避免误触）；`isSystem:null` 归入“用户应用”且无“系统”标签；`fallback` 目录显示 info 说明。真实目录加载失败/`catalog_warning` 已实现，但 mock 始终返回 `bridge` 空 warning，未做对应场景截图。
- **订阅确认**：仅当已取得 status 且 `source.configured===true` 时弹“替换当前配置？”。若首次 status 尚未成功或读取失败，导入不会弹确认（此时无法知道是否已有配置）；这是有意的降级，非契约要求。
- **URL 校验**：前端先做非空 / `http(s)` / ≤8192 / `new URL` 基本校验；合法判断仍以控制器为准。校验错误不回显 URL。
- **当前出口事实**：优先 `engine.effective_proxy || engine.current_proxy || status.selected_proxy`；内核未运行时显示已保存选择（无 effective），小字“打开选中应用后生效”。因此 `no-apps` 场景显示保存的策略组而非离线解析的节点。
- **日志**：后台 API 新→旧返回，原始文件仍追加顺序；导出文件按标准时间顺序（旧→新，最新在下）。每次进入日志页自动读取；停留期间不轮询，可手动刷新；失败保留旧内容。下载按钮调用 `ui export-logs`，成功显示保存路径（预览模式标注模拟保存），失败显示可重试错误。空文件显示“暂无日志”；`truncated:true` 显示 info 提示；复制当前 tab 的新→旧脱敏文本，优先 `navigator.clipboard`，失败提示长按选择；不降级到 `execCommand`。
- **无 `window.ksu.spawn` 降级**（简报选做项，未实现）；缺少 `exec` 时明确提示，不造假数据。
- **启动桥接**：检查 `window.ksu.exec` 等待 150 ms；若更晚注入，首次会显示不支持，需要刷新页面。

## 6. 未验证 / 已知限制

- **视觉/布局仅部分真机确认**：v0.1.4 目标机（1440×3168、浅色）已确认新图标、冰蓝主题、模块列表新介绍、概览/应用/日志页、已选应用面板、未安装警告/清理、等待断开与重新打开取消、节点页离线“启动并测速”/测速结果/探针提示与概览“测速模式运行中”；360/412 窄屏、深色主题、节点页列表与模态的视觉、系统字体差异、安全区、长名称换行与 sticky 栏重叠仍未做像素级复核。
- **真实 KernelSU WebView 已部分验证**：目标机上 ES modules、严格 CSP 页面加载、`window.ksu.exec` 状态/日志/强行停止、返回键历史行为和 `localStorage` 主题路径可用；文件选择器、剪贴板权限、Android WebView 字体/缩放、safe-area 仍需按需复核。若极旧 KernelSU 用 `file://` 提供 webroot，同源 ES module 可能受 CORS 限制，需要改为单文件打包（本实现按简报允许的同源 module 方案）。
- **真实 Go 控制器/真实 Mihomo 已真机联调**：状态、启动/停止、URL 更新、日志导出、`ui force-stop`、20 秒宽限到期/取消、应用页已选列表与模拟未安装包清理、节点页离线测速自动启核（到期/接管/概览测速模式）已在目标机验证；mock 仅用于预览与边界注入。
- **极端情况**：4096 应用的搜索重渲染性能、8 MiB 文件在低端机上的 171 块上传耗时、慢网络下 URL 导入 90 s 内表现、剪贴板权限拒绝、WebView 无 `Intl.Collator`/`<progress>` 样式差异、时钟偏差与相对时间均未实测。
- **滚动链依赖 WebView 原生行为**：`.pick-chips` 与 `.log-view` 都使用默认 overscroll 链（无 `contain`），DOM shim 无布局无法自动验证手势；静态检查锁定 CSS 规则，并已在目标真机验证：chips 滚到底后继续上滑会滚动整页并露出筛选/应用列表（见 `docs/device-testing.md` 4.12）。
- **滑动切页是“松手后方向性滑入”**，不是逐像素跟手拖拽，也不显示相邻页预览：手指拖动用于判定方向/距离，松手后整页以 40 px 位移 + 淡入（280 ms）进入，顶部指示条同步滑动。这个实现避开了 sticky 底栏与相邻页高度差带来的布局问题；如需跟手/双页并排，可在后续版本用独立 stage 重做。
- **切页动画未逐帧真机录像**：真机确认了逐页切换、指示条落在选中标签、chips/日志文本区/未聚焦搜索框/日志两个子标签标题横滑生效及内层竖向滚动正常；`data-enter` 方向、历史规则、边界、聚焦搜索框守卫、指示条/WAAPI 结构由 DOM/静态检查覆盖。真机上聚焦搜索框会弹出键盘（键盘避让会把输入框滚到键盘上方），因此“聚焦时横滑不切页”仅由 DOM 测试覆盖，未在键盘打开时于输入框上复核。
- **键盘避让依赖 WebView 视口变化**：目标机标准软键盘会把布局视口从 360×754 缩到 360×481 CSS px，已实测节点/应用搜索框、订阅 URL 与 YAML 文本域；其他厂商的悬浮键盘、分屏/小窗键盘若只覆盖画面而不缩小 `innerHeight` 或 `visualViewport.height`，WebUI 无法测得键盘高度，不能保证避让。`interactive-widget=resizes-content` 在支持的新版 WebView 上帮助统一布局视口行为，旧内核会忽略；无 `visualViewport` 时回退到 `innerHeight`。
- **确认弹窗在 status 未知时不出现**（见第 5 节）；若希望强制确认，可在集成时调整。
- **Mock 简单 YAML 解析**只识别 `proxies:` 下 `- name:` / `- {name:...}` 形式；仅用于预览，不代表真实校验。真实 `proxy-providers` 在 mock 中保留旧节点仅为演示。

## 7. 建议的后续核验

1. 真机（KernelSU WebUI）已覆盖：v0.1.4 新品牌/图标/冰蓝主题、模块列表新介绍、应用页已选列表与未安装清理、已选 chips 滚动链（到底后继续滚整页）、左右滑动切页（含 chips 与日志文本区）、顶部指示条位置、20 秒宽限到期/重开取消、概览“测速模式运行中”、节点页离线“启动并测速”→自动启核→测速结果→探针提示→到期停核/应用接管、概览/应用/日志页加载；v0.1.3 已覆盖返回键（子页→概览→退出）、紧凑强停菜单（含叉号、靠边对齐、点击外部关闭）。仍建议复核：应用保存/空列表、本地文件与粘贴 YAML（中文、>48 KiB）、运行中节点切换与测速交互、日志下载按钮与复制、`ui export-logs` 共享存储写入、深色主题及不同宽度。
2. Edge/Chrome 360、412、768、1024 浅/深色截图；重点看 Hero 环形装饰、长名称、sticky 应用栏、模态、toast、深色对比度与安全区。
3. 若需要真实截图，可在 `tests/webui/screenshots/` 产出并补充到交付说明（本次未产出）。
