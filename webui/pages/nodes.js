/*
 * nodes.js — GLOBAL exit selection (strategy groups + nodes) and delay test.
 *
 * Options come from `ui proxies`; selecting a row calls `ui select` with the
 * Base64 name. The list is only refreshed on page entry, manual refresh,
 * config changes or engine running-state transitions — never on the status
 * poll. Native radio inputs provide keyboard semantics inside one group.
 */

import { h, icon, clear, setText } from "../modules/dom.js";
import { emptyState, markBusy, renderNotices as renderNoticeHost } from "../modules/ui.js";
import { ApiError, describeError } from "../modules/bridge.js";
import { delayTone, formatClock } from "../modules/format.js";

function asObject(value) {
  return value && typeof value === "object" ? value : {};
}

function asString(value) {
  return typeof value === "string" ? value : "";
}

function normalizeProxies(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.options)) {
    throw new ApiError("invalid_response", "节点列表返回格式异常。", { kind: "protocol" });
  }
  const options = [];
  for (const entry of raw.options) {
    if (!entry || typeof entry !== "object") continue;
    const name = asString(entry.name);
    if (!name) continue;
    options.push({
      name,
      kind: entry.kind === "group" ? "group" : "node",
      type: asString(entry.type),
      selected: entry.selected === true,
      alive: typeof entry.alive === "boolean" ? entry.alive : null,
      delay: typeof entry.delay === "number" && Number.isFinite(entry.delay) ? entry.delay : null,
    });
  }
  return {
    running: raw.running === true,
    current: asString(raw.current),
    effective: asString(raw.effective),
    source: raw.source === "live" ? "live" : "config",
    options,
  };
}

export function initNodesPage(ctx) {
  const nodes = {
    exitName: document.getElementById("exit-name"),
    exitMeta: document.getElementById("exit-meta"),
    exitBadges: document.getElementById("exit-badges"),
    refresh: document.getElementById("nodes-refresh"),
    delay: document.getElementById("nodes-delay"),
    notices: document.getElementById("nodes-notices"),
    search: document.getElementById("nodes-search"),
    searchClear: document.getElementById("nodes-search-clear"),
    body: document.getElementById("nodes-body"),
  };

  const s = {
    data: null, // normalized proxies data, last success
    loading: false,
    refreshing: false,
    error: null,
    selectError: null,
    delayError: null,
    selecting: null, // name currently being selected
    testing: false,
    delays: null, // { [name]: ms }
    testedAt: null,
    search: "",
    visible: false,
    lastEngineRunning: null,
    probeActive: false,
    emptyKey: "",
  };

  let inFlight = null;

  function engineConfigured() {
    const status = ctx.store.status;
    return !!(status && asObject(status.source).configured);
  }

  // Delay can run for a live engine, or auto-start a temporary probe engine when
  // the daemon is up, a config exists and at least one app is selected. The
  // backend still validates these conditions; this only drives the button state.
  function delayStartAllowed() {
    const data = s.data;
    if (data && data.running) return true;
    const status = ctx.store.status;
    if (!status) return false;
    const daemon = asObject(status.daemon);
    const auto = asObject(status.auto);
    if (daemon.running !== true || !engineConfigured()) return false;
    const selected = Number(auto.selected_count);
    return Number.isFinite(selected) && selected > 0;
  }

  function emptyContextKey() {
    const status = ctx.store.status;
    if (!status) return "unknown";
    return engineConfigured() ? "configured" : "unconfigured";
  }

  // ---- rendering ----------------------------------------------------------
  function renderExit() {
    const data = s.data;
    let name = "读取中…";
    let meta = "GLOBAL · —";
    const badges = [];
    if (!data) {
      if (s.error && !s.loading) {
        name = "暂时不可用";
        meta = "无法读取当前出口";
      }
    } else {
      name = data.effective || data.current || "未选择出口";
      if (data.current && data.effective && data.current !== data.effective) meta = `GLOBAL · ${data.current} → ${data.effective}`;
      else if (data.current) meta = `GLOBAL · ${data.current}`;
      else if (data.effective) meta = `GLOBAL · ${data.effective}`;
      else meta = "GLOBAL · 未选择";
      if (data.source === "live") badges.push({ tone: "live", text: "实时" });
      else badges.push({ tone: "muted", text: data.running ? "离线回退" : "离线配置" });
      badges.push({ text: `${data.options.length} 个选项` });
      badges.push({ text: data.running ? "内核运行中" : "内核未运行" });
      if (s.testedAt) badges.push({ text: `测速于 ${formatClock(s.testedAt)}` });
    }
    setText(nodes.exitName, name);
    if (name.length > 14) nodes.exitName.title = name;
    else nodes.exitName.removeAttribute("title");
    setText(nodes.exitMeta, meta);
    clear(nodes.exitBadges);
    for (const badge of badges) {
      nodes.exitBadges.appendChild(h("span", { class: `badge${badge.tone ? ` badge--${badge.tone}` : ""}` },
        badge.tone === "live" || badge.tone === "muted" ? h("span", { class: "badge-dot", attrs: { "aria-hidden": "true" } }) : null,
        badge.text,
      ));
    }
  }

  function renderNotices() {
    const items = [];
    const data = s.data;
    if (s.error && data) {
      items.push({
        tone: "danger",
        title: "刷新节点列表失败",
        text: `${describeError(s.error)} 已保留上一次成功读取的选项。`,
        dismissible: true,
        onDismiss: () => { s.error = null; renderNotices(); },
        actions: [{ label: "重试", icon: "refresh", onClick: () => { loadProxies({ manual: true }); } }],
      });
    }
    if (data && !data.running && data.options.length > 0) {
      items.push({
        tone: "info",
        text: "内核未运行：现在选择会先保存，打开任一已选应用启动内核后生效；点“测速”会在未打开应用时临时启动内核，测完约 2 分钟后自动关闭。",
      });
    }
    const status = ctx.store.status;
    const auto = asObject(status && status.auto);
    if (auto.probe_active === true && data && data.running) {
      const until = asString(auto.probe_until);
      const deadline = until ? Date.parse(until) : NaN;
      let remaining = "";
      if (Number.isFinite(deadline)) {
        const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        remaining = seconds > 0 ? `约 ${seconds} 秒后自动关闭` : "即将自动关闭";
      } else {
        remaining = "稍后会自动关闭";
      }
      items.push({
        tone: "info",
        text: `测速临时内核运行中（当前没有应用保活）；${remaining}，打开任一已选应用会接管为正常会话。`,
      });
    }
    if (s.selectError) {
      items.push({
        tone: "danger",
        title: "切换出口失败",
        text: `${describeError(s.selectError)} 当前选择保持不变。`,
        dismissible: true,
        onDismiss: () => { s.selectError = null; renderNotices(); },
      });
    }
    if (s.delayError) {
      items.push({
        tone: "warning",
        title: "测速失败",
        text: `${describeError(s.delayError)} 已保留上一次结果与当前选择。`,
        dismissible: true,
        onDismiss: () => { s.delayError = null; renderNotices(); },
      });
    }
    renderNoticeHost(nodes.notices, items);
  }

  function renderControls() {
    const data = s.data;
    const label = nodes.delay.querySelector("[data-btn-label]");
    const idleLabel = data && data.running ? "测速" : "启动并测速";
    const busyLabel = data && data.running ? "测速中…" : "启动内核并测速…";
    markBusy(nodes.refresh, s.refreshing, "正在刷新…");
    nodes.refresh.disabled = s.loading || s.refreshing || s.testing || !!s.selecting;
    markBusy(nodes.delay, s.testing, busyLabel);
    if (label && !s.testing) label.textContent = idleLabel;
    nodes.delay.disabled = !data || s.testing || s.loading || s.refreshing || !!s.selecting || !delayStartAllowed();
    nodes.search.disabled = !!s.selecting;
    nodes.searchClear.disabled = !!s.selecting;
  }

  function delayBadge(option) {
    let badge = null;
    if (s.delays) {
      const has = Object.prototype.hasOwnProperty.call(s.delays, option.name);
      const value = has ? s.delays[option.name] : null;
      if (has && typeof value === "number" && value > 0) {
        badge = { tone: delayTone(value), text: `${Math.round(value)} ms` };
      } else if (has) {
        badge = { tone: "timeout", text: "超时" };
      } else {
        badge = { tone: "timeout", text: "—" };
      }
    } else if (option.delay !== null) {
      if (option.delay > 0) badge = { tone: delayTone(option.delay), text: `${Math.round(option.delay)} ms` };
      else badge = { tone: "timeout", text: "超时" };
    } else if (option.alive === false) {
      badge = { tone: "timeout", text: "离线" };
    }
    if (!badge) return null;
    return h("span", { class: `delay-badge delay-badge--${badge.tone}`, text: badge.text });
  }

  function buildProxyRow(option, index) {
    const kindLabel = option.kind === "group" ? "策略组" : "节点";
    const typeText = `${kindLabel} · ${option.type || kindLabel}`;
    const selected = option.selected;
    const loading = s.selecting === option.name;
    const disabled = s.loading || s.testing || !!s.selecting;
    const input = h("input", {
      class: "proxy-radio-input",
      type: "radio",
      name: "mn-exit",
      value: String(index),
      checked: selected,
      disabled,
      attrs: { "data-proxy-name": option.name, "aria-label": option.name },
      on: { change: () => { selectProxy(option); } },
    });
    return h("li", { class: "proxy-item" },
      h("label", { class: `proxy-row${selected ? " is-selected" : ""}${loading ? " is-loading" : ""}` },
        input,
        h("span", { class: "proxy-mark", attrs: { "aria-hidden": "true" } }),
        h("span", { class: "proxy-content" },
          h("span", { class: "proxy-name", text: option.name }),
          h("span", { class: "proxy-meta" },
            h("span", { class: "proxy-type", text: typeText }),
            option.kind === "node" ? delayBadge(option) : null,
          ),
        ),
      ),
    );
  }

  function buildSection(id, title, entries, labelText) {
    if (entries.length === 0) return null;
    const headingId = `proxy-heading-${id}`;
    return h("section", { class: "proxy-section", attrs: { "aria-labelledby": headingId } },
      h("div", { class: "proxy-section-head" },
        h("h2", { class: "proxy-section-title", id: headingId, text: labelText }),
        h("span", { class: "proxy-section-count", text: `${entries.length} 个` }),
      ),
      h("ul", { class: "proxy-list", attrs: { "aria-label": title } },
        entries.map(({ option, index }) => buildProxyRow(option, index)),
      ),
    );
  }

  function buildSkeleton() {
    const wrap = h("div", { class: "skeleton-list proxy-skeleton", attrs: { "aria-hidden": "true" } });
    for (let index = 0; index < 5; index += 1) {
      wrap.appendChild(h("div", { class: "skeleton-row" },
        h("span", { class: "skeleton skeleton-title" }),
        h("span", { class: "skeleton skeleton-sub" }),
        h("span", { class: "skeleton skeleton-box" }),
      ));
    }
    return wrap;
  }

  function emptyNoOptions() {
    const status = ctx.store.status;
    if (status && !engineConfigured()) {
      return emptyState({
        iconName: "link",
        title: "还没有 Clash 配置",
        text: "导入订阅链接或本地 YAML 后，这里会列出可选的策略组与节点。",
        actions: [{ label: "前往订阅", kind: "primary", icon: "arrow-right", onClick: () => ctx.goto("subscription") }],
      });
    }
    if (!status) {
      return emptyState({
        iconName: "nodes",
        title: "暂无可选出口",
        text: "当前没有可用的代理或策略组。运行状态仍在读取中；也可以前往订阅检查配置。",
        actions: [
          { label: "前往订阅", kind: "primary", icon: "arrow-right", onClick: () => ctx.goto("subscription") },
          { label: "重新读取", kind: "secondary", icon: "refresh", onClick: () => { loadProxies({ manual: true }); } },
        ],
      });
    }
    return emptyState({
      iconName: "nodes",
      title: "暂无可选出口",
      text: "当前配置中没有列出可用选项（例如只提供了 proxy-providers）。打开任一已选应用启动内核后，可在此选择节点。",
      actions: [
        { label: "去应用页", kind: "primary", icon: "arrow-right", onClick: () => ctx.goto("apps") },
        { label: "重新读取", kind: "secondary", icon: "refresh", onClick: () => { loadProxies({ manual: true }); } },
      ],
    });
  }

  function renderBody() {
    const data = s.data;
    if (!data) {
      clear(nodes.body);
      if (s.error && !s.loading) {
        nodes.body.appendChild(emptyState({
          iconName: "alert",
          title: "无法读取节点列表",
          text: describeError(s.error, "无法读取当前出口选项，请稍后重试。"),
          actions: [{ label: "重试", icon: "refresh", kind: "primary", onClick: () => { loadProxies({ manual: true }); } }],
        }));
      } else {
        nodes.body.appendChild(buildSkeleton());
      }
      return;
    }

    if (data.options.length === 0) {
      s.emptyKey = emptyContextKey();
      nodes.body.replaceChildren(emptyNoOptions());
      return;
    }

    const needle = s.search.trim().toLocaleLowerCase();
    const matches = (option) => {
      if (!needle) return true;
      const kindLabel = option.kind === "group" ? "策略组" : "节点";
      return option.name.toLocaleLowerCase().includes(needle)
        || option.type.toLocaleLowerCase().includes(needle)
        || kindLabel.includes(needle);
    };

    const groups = [];
    const nodesOnly = [];
    data.options.forEach((option, index) => {
      if (!matches(option)) return;
      (option.kind === "group" ? groups : nodesOnly).push({ option, index });
    });

    if (groups.length === 0 && nodesOnly.length === 0) {
      nodes.body.replaceChildren(emptyState({
        iconName: "search",
        title: "没有匹配的节点或策略组",
        text: "换个关键词试试，或清除搜索后查看全部选项。",
        actions: [{ label: "清除搜索", kind: "primary", icon: "x", onClick: clearSearch }],
      }));
      return;
    }

    const groupSection = buildSection("groups", "策略组选项", groups, "策略组");
    const nodeSection = buildSection("nodes", "节点选项", nodesOnly, "节点");
    const wrap = h("div", { class: "proxy-sections", attrs: { role: "radiogroup", "aria-label": "GLOBAL 出口选项" } });
    if (groupSection) wrap.appendChild(groupSection);
    if (nodeSection) wrap.appendChild(nodeSection);
    nodes.body.replaceChildren(wrap);
  }

  function renderAll() {
    renderExit();
    renderNotices();
    renderControls();
    renderBody();
    syncSearchClear();
  }

  function syncSearchClear() {
    nodes.searchClear.hidden = nodes.search.value.length === 0;
  }

  function focusProxy(name) {
    if (!name) return;
    const inputs = nodes.body.querySelectorAll(".proxy-radio-input");
    for (const input of inputs) {
      if (input.getAttribute("data-proxy-name") === name) {
        input.focus({ preventScroll: true });
        return;
      }
    }
  }

  // ---- data ---------------------------------------------------------------
  async function loadProxies({ manual = false } = {}) {
    if (inFlight) return inFlight;
    if (manual) {
      s.refreshing = true;
      s.error = null;
    }
    s.loading = true;
    renderAll();
    inFlight = (async () => {
      try {
        const raw = await ctx.api.proxies();
        const data = normalizeProxies(raw);
        s.data = data;
        s.error = null;
        s.selectError = null;
        if (s.testedAt && s.delays) {
          // Keep test results for names that still exist; stale names simply never render.
        }
        return data;
      } catch (error) {
        s.error = error;
        if (manual) ctx.toast.error(`刷新节点失败：${describeError(error)}`);
        return null;
      } finally {
        s.loading = false;
        s.refreshing = false;
        inFlight = null;
        renderAll();
      }
    })();
    return inFlight;
  }

  // ---- actions ------------------------------------------------------------
  function applySelectResult(result, fallbackName) {
    if (!s.data) return;
    const name = result && typeof result.selected_proxy === "string" && result.selected_proxy
      ? result.selected_proxy
      : fallbackName;
    for (const option of s.data.options) option.selected = option.name === name;
    s.data.current = name;
    if (result && typeof result.running === "boolean") s.data.running = result.running;
    const chosen = s.data.options.find((option) => option.name === name);
    if (chosen && chosen.kind === "node") s.data.effective = name;
    else if (result && result.applied === true && chosen && chosen.kind === "group") {
      // The group's effective node is resolved by the refresh that follows.
    }
  }

  async function selectProxy(option) {
    if (!s.data || s.loading || s.testing || s.selecting) return;
    if (option.selected) {
      renderBody();
      return;
    }
    const previousName = s.data.current || (s.data.options.find((item) => item.selected) || {}).name || "";
    const focusWasInList = nodes.body.contains(document.activeElement);
    s.selecting = option.name;
    s.selectError = null;
    renderAll();
    try {
      const result = await ctx.api.select(option.name);
      applySelectResult(result, option.name);
      const selectedName = s.data.current || option.name;
      const applied = !!(result && result.applied === true);
      ctx.toast.success(applied ? `出口已切换：${selectedName}` : `已保存，连接后生效：${selectedName}`);
      ctx.refreshStatus().catch(() => {});
      // Release the per-row lock; the refresh below keeps rows disabled via s.loading.
      s.selecting = null;
      await loadProxies();
      renderAll();
      if (focusWasInList) focusProxy(selectedName);
    } catch (error) {
      s.selecting = null;
      s.selectError = error;
      ctx.toast.error(`切换失败：${describeError(error)}`);
      renderAll();
      if (focusWasInList) focusProxy(previousName);
    }
  }

  async function testDelays() {
    if (!s.data || s.testing || s.selecting || s.loading) return;
    s.testing = true;
    s.delayError = null;
    renderAll();
    try {
      const result = await ctx.api.delay();
      const rawDelays = result && result.delays && typeof result.delays === "object" ? result.delays : {};
      const next = {};
      for (const name of Object.keys(rawDelays)) {
        const value = Number(rawDelays[name]);
        if (Number.isFinite(value)) next[name] = value;
      }
      s.delays = next;
      s.testedAt = result && typeof result.tested_at === "string" && result.tested_at ? result.tested_at : new Date().toISOString();
      s.testing = false;
      ctx.toast.success("测速完成，延迟结果已更新。");
    } catch (error) {
      s.testing = false;
      s.delayError = error;
      ctx.toast.error(`测速失败：${describeError(error)}`);
    }
    renderAll();
    // A probe test may have started the engine. Refresh status and the proxy list
    // so running badges / live options catch up while keeping s.delays and testedAt.
    await ctx.refreshStatus().catch(() => {});
    await loadProxies();
  }

  function clearSearch() {
    nodes.search.value = "";
    s.search = "";
    syncSearchClear();
    renderBody();
    nodes.search.focus({ preventScroll: true });
  }

  // ---- events -------------------------------------------------------------
  nodes.search.addEventListener("input", () => {
    s.search = nodes.search.value;
    syncSearchClear();
    renderBody();
  });

  nodes.search.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && nodes.search.value) {
      event.preventDefault();
      clearSearch();
    }
  });

  nodes.searchClear.addEventListener("click", clearSearch);
  nodes.refresh.addEventListener("click", () => { loadProxies({ manual: true }); });
  nodes.delay.addEventListener("click", () => { testDelays(); });

  ctx.bus.on("config:changed", () => {
    s.delays = null;
    s.testedAt = null;
    s.selectError = null;
    s.delayError = null;
    s.error = null;
    s.search = "";
    nodes.search.value = "";
    syncSearchClear();
    if (s.visible && !s.loading && !s.selecting && !s.testing) loadProxies();
    else if (s.visible) renderAll();
  });

  ctx.bus.on("status", (status) => {
    const running = !!(status && asObject(status.engine).running);
    const previous = s.lastEngineRunning === null
      ? (s.data ? s.data.running : null)
      : s.lastEngineRunning;
    const changed = previous !== null && running !== previous;
    s.lastEngineRunning = running;
    const probeActive = !!(status && asObject(status.auto).probe_active);
    s.probeActive = probeActive;
    if (s.visible) {
      renderControls();
      renderNotices();
    }
    if (s.visible && s.data && s.data.options.length === 0) {
      if (emptyContextKey() !== s.emptyKey) renderBody();
    }
    if (changed && s.visible && !s.loading && !s.selecting && !s.testing) {
      loadProxies();
    }
  });

  renderAll();

  return {
    show() {
      s.visible = true;
      renderAll();
      if (!s.loading && !s.selecting && !s.testing) loadProxies();
    },
    hide() {
      s.visible = false;
    },
  };
}
