# WebUI 实现简报

> **v0.1.4 增补（实现状态）**：产品为 NetLattice Clash（模块 ID
> `netlattice_clash`，作者“惑心nk”）；主题由初版的“信号橙”改为**冰蓝浅色 +
> 冰蓝强调色**，图标换成新的**科技晶格立方**；概览会话状态统一为“切换节点 /
> 管理应用”；应用页顶部新增已选应用列表（含已卸载清理）；所有应用退出后增加
> 20 秒关核宽限；节点页“测速”在内核未运行时自动申请临时测速租约并启动内核。
> 另新增左右滑动切页（松手后按方向滑入）、顶部共享滑动下划线/选中图标动画；
> 已选 chips 与日志文本区等内层滚动容器保留竖向滚动，横向手势用于切页。
> 下方初版视觉/图标描述保留作历史参考，当前实现以 README、
> `docs/ui-api.md` 与源码为准。

## 交付位置与技术要求

- 源码放在 `netlattice-clash/webui/`，构建后直接作为 KernelSU `webroot/` 使用。
- 纯静态：`index.html` + `styles.css` + `app.js` + `icon.png`（来自 MagicNet）
  + 可选的 `favicon` 同 icon。**不需要 npm、Vue、Tailwind、构建步骤**。
- 全部中文界面；品牌名 `NetLattice Clash`，副标题 `Mihomo · 按应用自动代理`。
- 只通过 `window.ksu.exec` 调用控制器，接口见 `docs/ui-api.md`。
- CSP 禁止远程资源和网络请求；不加载外部字体、图片或脚本。
- 不使用 `innerHTML` 插入任何动态内容；所有节点名、应用名、包名、错误文本
  都用 `textContent` 或 `document.createElement` 渲染。
- 目标为 KernelSU 管理器 WebView（手机竖屏为主），同时适配 360px 到 1024px。
  触控目标 ≥ 44px，安全区内边距，输入框字体 ≥ 16px（避免 WebView 自动缩放）。
- 浏览器没有 `window.ksu` 时，显示清晰的“请通过 KernelSU 模块 WebUI 打开”的
  空状态，不展示假数据。可额外提供 `?demo=1` 的演示模式仅用于本地预览，
  需清楚标记“预览”，且不得被默认真机流程触发。
- 选做（若时间允许）：如果 `window.ksu.exec` 不存在但 `window.ksu.spawn` 存在，
  做降级；否则显示不支持提示。优先保证 `exec` 路径。

请先读：
- `docs/architecture.md`：功能语义，特别是“打开即连接 / 后台保持 / 全部退出才断开”。
- `docs/ui-api.md`：完整 JSON 契约与错误处理。
- `reference/magicnet-android-main/webui/src/styles.css` 与 `App.vue`：视觉语言参考。
- `reference/magicnet-android-main/icon.png`：模块图标。

## 视觉方向（沿用 MagicNet）

MagicNet 的界面气质是“暖纸色控制台 + 黑色墨迹 + 单一信号橙”，不要做成常见
Clash 仪表盘（紫色渐变、圆角玻璃卡片、巨大连接按钮）。

关键 token（可从 MagicNet CSS 复用/精简）：

```css
/* light */
--mn-ivory: #fbfaf7;
--mn-surface-raised: #ffffff;
--mn-surface-sunken: #f1f0ec;
--mn-ink: #1b1a18;
--mn-ink-soft: #3d4149;
--mn-ink-muted: #696660;
--mn-border: #e8e6e1;
--mn-signal: #e75221;         /* 只用于强调/状态，不大面积铺 */
--mn-accent: #aa381a;
--mn-success: #107653;
--mn-success-bg: #e9f0e3;
--mn-warning: #8a5d12;
--mn-warning-bg: #f8eedb;
--mn-danger: #ad2e2a;
--mn-danger-bg: #f9e6e1;
--mn-info: #3c6680;
/* dark */
--mn-ivory: #0c0c0c;
--mn-surface-raised: #141413;
--mn-surface-sunken: #1e1e1d;
--mn-ink: #f4f5f7;
--mn-ink-soft: #d1d4db;
--mn-ink-muted: #a4a9b3;
--mn-border: #282c33;
--mn-signal: #ff7241;
--mn-success: #72d9b2;
--mn-warning: #e5c386;
--mn-danger: #f29a9a;
```

- 字体：系统无衬线（`-apple-system, "Noto Sans CJK SC", "Microsoft YaHei", sans-serif`），
  代码/日志用系统等宽；**不引入远程字体**。
- 圆角克制：卡片 12–14px、按钮 10px、标签胶囊 999px；边框细、阴影几乎不用。
- 背景以暖纸色/纯黑为主；卡片可用细边框和浅一层的底色，不用玻璃拟态。
- 橙色仅用于：品牌小标记、状态点/关键数字、主操作按钮或选中态。主按钮可用墨黑
  底白字，橙色作为强调（参考 MagicNet）。
- 标题和 eyebrow 可用小号等宽大写英文（如 `AUTO PROXY`, `SUBSCRIPTION`, `ROUTES`）
  配中文主标题，形成控制台气质。
- 界面要“桌面信息层级 + 手机可操作”，避免卡片套卡片过多。
- 可复刻 MagicNet 的图标（`icon.png`）放在页头。
- 深色/浅色主题切换按钮，记忆到 `localStorage`（key 自定，如
  `netlattice-clash.theme`），默认跟随系统。
- 顶部导航：品牌区 + 右侧主题按钮；下方横向 5 个标签（概览、应用、订阅、节点、日志），
  带简单线性图标和选中下划线/胶囊；手机可横向滚动，不换行。粘性吸顶。
- 底部不放 tab bar，避免双导航；页面内容区最大宽度约 920px，居中。
- 返回键语义：以概览为历史根；非概览页返回先回概览，概览再返回退出 WebUI。
  子页之间切换不堆叠历史；skip-link 不产生额外历史记录。（目标机真实 WebUI 已验证：
  应用→日志→返回回到概览，再返回退出。）

## 页面与交互

### 1. 概览 Overview

信息结构自上而下：

1. **状态 Hero 卡片**
   - eyebrow：`AUTO PROXY · 自动代理`
   - 标题按状态变化：
     - daemon 未运行 → “后台服务未运行”
     - 无配置 → “先导入 Clash 配置”
     - 选中应用为 0 → “等待选择应用”
     - engine.running && engine.ready → “代理已连接”
     - engine.running && !engine.ready → “正在启动代理”
     - 配置+应用就绪、engine 未运行 → “等待选中应用打开”
   - 副文案解释当前状态；例如运行中：“已选中的应用会通过当前出口访问网络。”
   - 状态信号：橙色/绿色点 + 文案。加载中显示轻量 spinner。
   - 主要 CTA：按状态去应用页/订阅页（如“选择应用”）。
   - 错误：若 `last_error` 非空，在 Hero 下方或内部显示 danger 块，展示错误纯文本；
     `daemon.foreground_error` 非空则显示 warning（“前台应用检测异常：…”）。
2. **关键事实网格**（2 列手机 / 4 列桌面）
   - 当前出口：`effective_proxy || current_proxy || selected_proxy || "未选择"`；
     若 current 是策略组，可显示小字 `current_proxy → effective_proxy`。
   - 已选应用：数量。
    - 保持连接：`tracked.length` 个；展开显示应用标签（chips，可滚动/换行）。
     每个 chip 可点击，弹出紧凑小菜单（类似微信长按菜单）中的“× 强行停止”；
     菜单靠近左右屏幕边缘时自动贴边不被裁切；同一时间只开一个菜单，点击外部/
     Escape 关闭，操作前聚焦菜单项。
   - 内核：`running`/`ready` 状态；运行时显示 `core_version`，并标出 TUN `mnclash0`。
3. **“它是怎么工作的”三步**（让人一眼理解自动语义）
   - 01 打开选中应用 → 自动启动 Mihomo 与 TUN
   - 02 切到后台 → 连接保持；打开其他选中应用不重启
   - 03 全部已打开的选中应用彻底退出 → 自动断开
     （Google Play 服务退到后台约 30 秒后不再保活，详见 README/架构说明）。
   - 可以做成三张紧凑卡片或一条竖向/横向步骤带。
   - 小字补充：“以应用进程完全退出为准；系统缓存进程也算仍在运行。”
4. **当前前台 / 最近变化**（可选）
   - 显示前台应用标签（映射不到显示包名）与“刚刚/12 秒前”等相对时间。
   - 不要展示过于技术化的内部字段。

轮询 `ui status` 每 2 秒；页面不可见时暂停。避免轮询引起布局跳动/闪烁。
首次加载显示骨架或安静加载态。

### 2. 应用 Apps

- 顶部说明卡（简短）：打开这些应用时自动开启代理；应用切到后台不断开；
  全部打开的选中应用彻底退出后关闭。
- 工具行：搜索框（label/包名）、刷新按钮、筛选分段：
  `全部` / `用户应用` / `系统应用`（可再带已选数量小标）。
- 列表：每行一个应用，整行可点切换选择（checkbox 视觉）。显示：
  - label（粗一点，单行省略可换行；长名称至少显示两行）
  - packageName（等宽小字，浅色）
  - 系统小标签（isSystem === true）
  - 右侧 checkbox / 选中标记；选中行底色淡橙或描边。
- 列表数量可能几百个，用 DocumentFragment 批量渲染；搜索输入防抖 150ms。
- 排序：已选优先？建议默认按名称本地化排序，搜索即筛选；已选优先也可，但要
  保持稳定。选择由“已选数量”和筛选可见。不要让选中项跳到顶部引起误触。
- 底部 sticky 操作栏（在页面内 sticky bottom，注意安全区）：
  - 左：`已选择 N 个`（如有未保存改动，显示“有未保存修改”）
  - 右：主按钮“保存并应用”（disabled：无改动/请求中）
  - 可选“撤销”次按钮。
  - 保存调用 `ui apps-set`，成功后 toast（“已保存，代理内核将按新列表重载”），
    刷新状态；失败保留草稿并显示错误。
  - 若保存空列表，成功 toast 提示“未选择应用，自动代理不会启动”。
- 切换到其他标签时草稿保留在内存；刷新应用列表后尽量保留已选状态。不要自动保存。
- 当 `catalog_warning` 非空时显示 warning。当 `catalog_source==="fallback"` 说明
  应用名称可能显示为包名。
- 目录加载失败：显示错误 + 重试按钮。

### 3. 订阅 Subscription

- 当前来源卡：
  - 标题“当前配置”
  - 已配置：`source.label`、`host` 或 `file_name`、更新时间（相对/本地时间），
    `selected_proxy`。
  - URL 来源显示“更新订阅”按钮（调用 `ui subscription-update`），
    需 loading，失败错误 banner，成功 toast + 刷新所有状态。
  - 未配置：空状态“还没有 Clash 配置”。
- 导入卡：“导入 Clash YAML”
  - 说明：仅支持 Clash YAML（含 `proxies` 或 `proxy-providers`）；分享链接/base64
    订阅需先转换为 Clash YAML。导入会替换当前配置；运行中会重启内核。
  - 两个 tab：`订阅链接` / `本地 YAML`。
  - **订阅链接**：
    - URL 输入框（type=url，inputmode=url，autocapitalize=off，spellcheck=false）。
    - 高级选项折叠：User-Agent（可选），placeholder 如 `clash.meta`。
    - 按钮“导入并启用”，loading 时禁用，最长可能 40 秒；前端超时 60 秒。
    - 成功后清空 URL 输入（避免敏感 URL 停留屏幕），清空错误；toast；跳转/刷新节点与概览。
    - 不要将 URL 写入 localStorage 或日志。
  - **本地 YAML**：
    - 文件选择按钮（接受 `.yaml,.yml,.txt`，也可接受 `application/x-yaml`）；
      显示所选文件名和大小。限制 8 MiB，超限即报错。
    - 备选：`<details>` “或粘贴 YAML 文本”，textarea + 导入按钮；文本按 UTF-8 编码
      后走同样分块上传。文件名用 `pasted-config.yaml`。
    - 上传实现必须按字节分块（每块原始字节 ≤ 48 KiB），逐块 base64 串行发送；
      显示上传/校验进度（块进度或不确定 loading）。完成后刷新。
    - 成功后清空选择/文本。
  - 提交前可选确认对话框（如果已配置）：说明将替换配置并可能重启内核。简单 modal
    或 `window.confirm` 均可；建议自定义 modal 风格一致。若用原生 confirm 也可以接受。
  - 错误展示在表单内的 danger 块，保留用户输入。
- 安全提示小字：订阅链接含有账号凭据，只保存在本机 root 数据目录；不要分享截图/日志。
- 不显示完整已保存 URL。不要新增 URL 编辑回显来“编辑当前订阅”，需要用户重新粘贴。

### 4. 节点 Nodes

- 顶部显示当前出口：
  - 大一点显示 `effective`（最终节点）或 `current`；
  - 小字“GLOBAL · current”；运行中为实时（source=live），未运行为离线配置。
  - 运行中显示“测速”按钮（`ui delay`，loading，结果标注在每行）。
  - 未运行时提示：选择会保存，打开选中应用后生效。
- 选项列表分两组：`策略组` 和 `节点`，每行：
  - 单选框/thick check；名称；类型 badge；选中状态；延迟 badge（若有）。
  - 策略组说明小字/提示：选择策略组后由该组策略决定最终出口。
  - 整行可点，调用 `ui select`（base64 名称）；请求中仅锁定该行或全局锁，
    成功刷新 proxies/status 并 toast（“出口已切换：xxx” / “已保存，连接后生效”）。
  - 失败显示 toast/错误，保持原选择。
- 搜索框（节点多时有用），可按名称/类型过滤。
- 为空时：
  - 无配置 → 空状态 + 去订阅。
  - 有配置但无选项（例如只有 provider 且内核未运行）→ 说明“打开任一已选应用启动内核后，
    可在此选择节点”，提供去应用页；不要把“无选项”表现成错误。
- 测速失败用 toast 或行内 `—`，不要清空已有选择。
- 如果 `current` 是策略组，selected 行是组，effective 显示最终节点。

### 5. 日志 Logs

- 顶部说明：日志可能含节点地址/名称，请勿公开分享；不包含订阅 URL。进入页面自动
  刷新，新日志在上；下载会同时导出两份日志（文件按时间顺序旧→新）并脱敏 URL/凭据。
- 工具栏：下载按钮（`ui export-logs`，保存合并 `.log` 到
  `/sdcard/Download/NetLattice-Clash/`）、复制按钮（navigator.clipboard 可能不可用，
  失败时提示长按选择；不要依赖）、刷新按钮（`ui logs`）。
- 两个日志区（可以 tab 或上下排列）：
  - `服务日志 service.log`
  - `Mihomo 内核日志 mihomo.log`
- `<pre>` 等宽、自动换行或横向滚动（长行建议 pre-wrap；日志可能含中文）。
- 空日志显示“暂无日志”。
- 每次进入页面自动拉取一次；停留在页面时不轮询；新日志在上；加载/刷新状态；失败
  错误块并保留旧内容。
- 下载状态/成功通知显示保存路径；失败显示可重试错误；预览模式明确标注“模拟保存”。
- 副信息：当前版本、日志文件路径（来自 status.logs）可以放在页脚。

### 6. 全局组件

- Toast：右上或底部浮层，自动消失（成功 2–3 秒，错误 4 秒），`aria-live=polite`。
- 错误 banner：可关闭，样式清晰，不用大面积红色。
- Modal 确认（可选）：标题、说明、取消/确认；背景遮罩；焦点管理基本可用；
  Escape 关闭（如果实现）。
- 加载骨架/loading：按钮显示 spinner + 文字，不要布局塌陷。
- 页脚：`NetLattice Clash v0.1.4 · 基于 MagicNet 视觉与设计 · Mihomo 内核`
  版本号来自 status.data.version（若未取得则显示 v0.1.4）。
- 当 daemon 未运行时，所有页面仍可读取/保存配置（CLI 可独立工作），但操作会显示
  “后台服务未运行”的 banner。应用列表、配置读写应尽量可用；节点即时切换会仅保存。

## 无障碍与稳健性

- 所有按钮真实 `<button>`，有 `aria-label`（图标按钮）和 `aria-pressed`/`aria-selected`
  状态；表单 label 关联；tab 语义可用。
- 键盘 Escape 关 modal/toast；焦点可见；颜色对比度达标。
- 网络/命令失败绝不白屏；保留已有数据。
- 不要把任何 token/URL 输出到 console。
- 不要使用 `eval`、`new Function`、动态 import 或远程 URL。
- 所有动态字符串经过转义/文本节点；特别注意节点名称、应用名称、错误信息。

## 建议文件结构

```text
webui/
  index.html        # 外壳、导航、五个 section、toast/modal 容器（可用 JS 渲染页面）
  styles.css        # 设计 token、布局、组件、深色主题、响应式
  app.js            # KSU 桥、API、状态、轮询、页面渲染、上传
  icon.png          # 从 reference 复制
```

可将 JS 拆成多个 `<script type="module">` 文件（由 `index.html` 引用），但必须
在 `webroot/` 内相对引用且无需构建。若拆文件，注意 CSP `script-src 'self'` 允许
同源 ES module。建议一个 `app.js` 或少量模块，代码清晰、注释适量。

## 自测要求

- 用本地 mock 注入 `window.ksu.exec`，验证 status/apps/import/upload/select/logs 全流程。
  可在 `webui/` 外放测试脚本（如 `tests/webui-mock.*`），不要把 mock 逻辑混入真机路径。
- 至少检查 360px、412px、768px、1024px 宽度；深色和浅色；长应用名/长节点名。
- 验证文件分块上传：按字节切片再 base64（包含中文 YAML）不会破坏 UTF-8。
- 验证 `innerHTML` 未用于动态内容。
- 不引入 Emoji 作为界面图标（节点名称本身可以含 Emoji）；界面图标用内联 SVG。
- 保持页面在 KSU WebView 内的初始加载快速（无大型依赖）。

完成后请报告：文件清单、如何本地预览、已自测项、任何 API 假设/待确认点。
