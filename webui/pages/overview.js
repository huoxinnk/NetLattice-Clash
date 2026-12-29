/*
 * overview.js — the status hero, key facts, tracked apps, the 3-step model
 * and the current-session strip. Every string from the controller is rendered
 * as text; nothing from status is ever treated as markup.
 */

import { h, icon, clear, setText } from "../modules/dom.js";
import { renderNotices } from "../modules/ui.js";
import { describeError } from "../modules/bridge.js";
import { formatDateTime, relativeTime } from "../modules/format.js";

function asObject(value) {
  return value && typeof value === "object" ? value : {};
}

function asString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function asStringList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item).map((item) => item.trim()) : [];
}

function trackedOf(status) {
  const auto = asObject(asObject(status).auto);
  return asStringList(auto.tracked);
}

// Decide how the compact chip menu should be anchored horizontally. The
// default is centered under the chip; when that would cross a viewport edge we
// align the menu with the chip's left/right edge instead so it stays on screen.
export function chipMenuAlignment(itemRect, menuRect, viewportWidth, margin = 8) {
  const view = Number(viewportWidth);
  if (!Number.isFinite(view) || view <= 0) return "center";
  const itemLeft = Number(itemRect && itemRect.left) || 0;
  const itemWidth = Number(itemRect && itemRect.width) || 0;
  const menuWidth = Number(menuRect && menuRect.width) || 0;
  if (itemWidth <= 0 || menuWidth <= 0) return "center";
  const centeredLeft = itemLeft + (itemWidth - menuWidth) / 2;
  const centeredRight = centeredLeft + menuWidth;
  const fitsLeft = centeredLeft >= margin;
  const fitsRight = centeredRight <= view - margin;
  if (fitsLeft && fitsRight) return "center";
  if (!fitsLeft && fitsRight) return "left";
  if (fitsLeft && !fitsRight) return "right";
  // Both edges would overflow on an unusually narrow viewport: use the nearer.
  return itemLeft + itemWidth / 2 < view / 2 ? "left" : "right";
}

export function initOverviewPage(ctx) {
  const nodes = {
    title: document.getElementById("hero-title"),
    desc: document.getElementById("hero-desc"),
    signal: document.getElementById("hero-signal"),
    signalText: document.getElementById("hero-signal-text"),
    actions: document.getElementById("hero-actions"),
    alerts: document.getElementById("hero-alerts"),
    factExit: document.getElementById("fact-exit"),
    factExitSub: document.getElementById("fact-exit-sub"),
    factApps: document.getElementById("fact-apps"),
    factAppsSub: document.getElementById("fact-apps-sub"),
    factTracked: document.getElementById("fact-tracked"),
    factTrackedSub: document.getElementById("fact-tracked-sub"),
    factEngine: document.getElementById("fact-engine"),
    factEngineSub: document.getElementById("fact-engine-sub"),
    trackedPanel: document.getElementById("tracked-panel"),
    trackedChips: document.getElementById("tracked-chips"),
    trackedNote: document.getElementById("tracked-note"),
    foreground: document.getElementById("session-foreground"),
    foregroundSub: document.getElementById("session-foreground-sub"),
    change: document.getElementById("session-change"),
    changeSub: document.getElementById("session-change-sub"),
    daemon: document.getElementById("session-daemon"),
    daemonSub: document.getElementById("session-daemon-sub"),
  };

  let lastActionsKey = "";
  let lastAlertsKey = "";
  let lastTrackedKey = "";
  let lastSessionKey = "";
  let openChipMenu = null; // { pkg, item, button, menu, action }
  let menuSeq = 0;
  const stoppingPackages = new Set();

  function setFact(node, main, unit = "") {
    if (!node) return;
    const text = String(main);
    const key = `${text}\u0000${unit}`;
    if (node.__mnFactKey === key) return;
    node.__mnFactKey = key;
    clear(node);
    node.appendChild(document.createTextNode(text));
    if (unit) node.appendChild(h("span", { class: "unit", text: unit }));
    if (text.length > 14) node.title = text;
    else node.removeAttribute("title");
  }

  function renderActions(ctas) {
    const key = ctas.map((item) => `${item.kind}|${item.label}`).join("\u0001");
    if (key === lastActionsKey) return;
    lastActionsKey = key;
    clear(nodes.actions);
    for (const item of ctas) {
      nodes.actions.appendChild(h("button", {
        class: `btn ${item.kind === "primary" ? "btn-primary" : "btn-ghost"}`,
        type: "button",
        on: { click: item.onClick },
      }, item.label, icon(item.icon || "arrow-right", 17)));
    }
  }

  function renderHero({ title, desc, signal, tone = "neutral", busy = false, ctas = [] }) {
    setText(nodes.title, title);
    setText(nodes.desc, desc);
    setText(nodes.signalText, signal);
    const className = `signal${tone === "neutral" ? "" : ` signal--${tone}`}${busy ? " signal--busy" : ""}`;
    if (nodes.signal.className !== className) nodes.signal.className = className;
    renderActions(ctas);
  }

  function renderAlerts(lastError, foregroundError) {
    const key = `${lastError}\u0001${foregroundError}`;
    if (key === lastAlertsKey) return;
    lastAlertsKey = key;
    const items = [];
    if (lastError) items.push({ tone: "danger", title: "最近错误", text: lastError });
    if (foregroundError) items.push({ tone: "warning", title: "前台应用检测异常", text: foregroundError });
    renderNotices(nodes.alerts, items);
  }

  function closeChipMenu(restoreFocus = false) {
    if (!openChipMenu) return;
    const { item, button, menu } = openChipMenu;
    openChipMenu = null;
    menu.hidden = true;
    menu.classList.remove("chip-menu--align-left", "chip-menu--align-right");
    button.setAttribute("aria-expanded", "false");
    if (restoreFocus && button.parentNode) {
      try {
        button.focus({ preventScroll: true });
      } catch (error) {
        /* focus restoration is best effort */
      }
    }
    void item;
  }

  function alignChipMenu(menu, item) {
    menu.classList.remove("chip-menu--align-left", "chip-menu--align-right");
    if (typeof item.getBoundingClientRect !== "function" || typeof menu.getBoundingClientRect !== "function") return;
    const viewportWidth = Number(window.innerWidth) || Number(document.documentElement && document.documentElement.clientWidth) || 0;
    const align = chipMenuAlignment(item.getBoundingClientRect(), menu.getBoundingClientRect(), viewportWidth);
    if (align === "left") menu.classList.add("chip-menu--align-left");
    else if (align === "right") menu.classList.add("chip-menu--align-right");
  }

  function toggleChipMenu(pkg, item, button, menu, action) {
    if (openChipMenu && openChipMenu.pkg === pkg) {
      closeChipMenu(true);
      return;
    }
    closeChipMenu(false);
    openChipMenu = { pkg, item, button, menu, action };
    menu.hidden = false;
    alignChipMenu(menu, item);
    button.setAttribute("aria-expanded", "true");
    try {
      action.focus({ preventScroll: true });
    } catch (error) {
      /* focus is best effort */
    }
  }

  async function forceStopApp(pkg, label) {
    if (stoppingPackages.has(pkg)) return;
    stoppingPackages.add(pkg);
    try {
      await ctx.api.forceStop(pkg);
      ctx.toast.success(`已强行停止：${label}`);
      // Real force-stop lands asynchronously; refresh now and shortly after so
      // the chip disappears once the daemon's next tick notices the process is gone.
      ctx.refreshStatus().catch(() => {});
      setTimeout(() => { ctx.refreshStatus().catch(() => {}); }, 700);
      setTimeout(() => { ctx.refreshStatus().catch(() => {}); }, 1800);
    } catch (error) {
      ctx.toast.error(`强行停止失败：${describeError(error)}`);
    } finally {
      stoppingPackages.delete(pkg);
    }
  }

  function renderTracked(tracked) {
    nodes.trackedPanel.hidden = tracked.length === 0;
    if (tracked.length === 0) closeChipMenu(false);
    setText(nodes.trackedNote, tracked.length ? `${tracked.length} 个进程组` : "");
    const key = tracked.map((pkg) => `${pkg}\u0001${ctx.labelFor(pkg)}`).join("\u0002");
    if (key === lastTrackedKey) return;
    lastTrackedKey = key;
    closeChipMenu(false);
    clear(nodes.trackedChips);
    menuSeq = 0;
    for (const pkg of tracked) {
      const label = ctx.labelFor(pkg);
      const isPackage = label === pkg;
      const title = isPackage ? pkg : `${label} · ${pkg}`;
      const menuId = `tracked-menu-${++menuSeq}`;
      const item = h("li", { class: "chip-item" });
      let button;
      let action;
      let menu;
      button = h("button", {
        class: `chip chip-button${isPackage ? " chip--pkg" : ""}`,
        type: "button",
        attrs: {
          title: `${title} · 点击可强行停止`,
          "aria-haspopup": "menu",
          "aria-expanded": "false",
          "aria-controls": menuId,
        },
        on: { click: () => toggleChipMenu(pkg, item, button, menu, action) },
      }, h("span", { class: "chip-label", text: label }));
      action = h("button", {
        class: "chip-menu-item",
        type: "button",
        attrs: { role: "menuitem", "aria-label": `强行停止 ${label}` },
        on: {
          click: (event) => {
            event.stopPropagation();
            closeChipMenu(true);
            forceStopApp(pkg, label);
          },
        },
      }, icon("x", 14), h("span", { text: "强行停止" }));
      menu = h("ul", {
        class: "chip-menu",
        hidden: true,
        attrs: { id: menuId, role: "menu", "aria-label": `${label} 操作` },
      }, h("li", { class: "chip-menu-row", attrs: { role: "none" } }, action));
      item.appendChild(button);
      item.appendChild(menu);
      nodes.trackedChips.appendChild(item);
    }
  }

  function renderSession(auto, daemon) {
    const foreground = asString(auto.foreground_package);
    const changedAt = asString(auto.last_change_at);
    const daemonRunning = !!daemon.running;
    const daemonPid = Number(daemon.pid);
    const daemonStarted = asString(daemon.started_at);
    const foregroundLabel = foreground ? ctx.labelFor(foreground) : "";
    const changeText = changedAt ? relativeTime(changedAt) : "—";
    const changeSub = changedAt ? formatDateTime(changedAt) : "暂无变化记录";
    const daemonText = daemonRunning ? "运行中" : "未运行";
    let daemonSub = "重启设备或重新安装模块";
    if (daemonRunning) {
      const parts = [];
      if (Number.isFinite(daemonPid) && daemonPid > 0) parts.push(`PID ${daemonPid}`);
      if (daemonStarted) parts.push(`启动于 ${relativeTime(daemonStarted)}`);
      daemonSub = parts.join(" · ") || "服务正常";
    }
    const key = [foreground, foregroundLabel, changedAt, changeText, changeSub, daemonRunning, daemonPid, daemonStarted, daemonText, daemonSub].join("\u0001");
    if (key === lastSessionKey) return;
    lastSessionKey = key;
    if (foreground) {
      setText(nodes.foreground, foregroundLabel);
      setText(nodes.foregroundSub, foregroundLabel !== foreground ? foreground : "当前前台应用");
    } else {
      setText(nodes.foreground, "—");
      setText(nodes.foregroundSub, "未检测到前台应用");
    }
    setText(nodes.change, changeText);
    setText(nodes.changeSub, changeSub);
    setText(nodes.daemon, daemonText);
    setText(nodes.daemonSub, daemonSub);
  }

  const go = (tab) => () => ctx.goto(tab);
  const retry = () => { ctx.refreshStatus().catch(() => {}); };

  function renderEmptyFacts(sub) {
    setFact(nodes.factExit, "—");
    setText(nodes.factExitSub, sub);
    setFact(nodes.factApps, "—");
    setText(nodes.factAppsSub, sub);
    setFact(nodes.factTracked, "—");
    setText(nodes.factTrackedSub, sub);
    setFact(nodes.factEngine, "—");
    setText(nodes.factEngineSub, sub);
    nodes.factExit.removeAttribute("title");
  }

  function render() {
    const status = ctx.store.status;

    if (!status) {
      if (ctx.store.statusError) {
        renderHero({
          title: "无法读取运行状态",
          desc: "暂时无法与 NetLattice 控制器通信。请确认页面是通过 KernelSU 模块 WebUI 打开的，然后重试。",
          signal: "连接失败",
          tone: "danger",
          ctas: [{ label: "重试", icon: "refresh", kind: "primary", onClick: retry }],
        });
        renderAlerts("", "");
        renderEmptyFacts("状态不可用");
        renderTracked([]);
        lastSessionKey = "";
        setText(nodes.foreground, "—");
        setText(nodes.foregroundSub, "");
        setText(nodes.change, "—");
        setText(nodes.changeSub, "");
        setText(nodes.daemon, "—");
        setText(nodes.daemonSub, "");
      } else {
        renderHero({
          title: "正在读取状态",
          desc: "正在读取守护服务与内核状态，请稍候。",
          signal: "读取中",
          busy: true,
          ctas: [],
        });
        renderAlerts("", "");
        renderEmptyFacts("读取中");
        renderTracked([]);
        lastSessionKey = "";
        setText(nodes.foreground, "—");
        setText(nodes.foregroundSub, "");
        setText(nodes.change, "—");
        setText(nodes.changeSub, "");
        setText(nodes.daemon, "—");
        setText(nodes.daemonSub, "");
      }
      return;
    }

    const daemon = asObject(status.daemon);
    const engine = asObject(status.engine);
    const auto = asObject(status.auto);
    const source = asObject(status.source);
    const selectedPackages = asStringList(status.selected_packages);
    const tracked = trackedOf(status);
    const configured = !!source.configured;
    const daemonRunning = !!daemon.running;
    const engineRunning = !!engine.running;
    const engineReady = !!engine.ready;
    const shutdownPending = auto.shutdown_pending === true;
    const shutdownAt = asString(auto.shutdown_at);
    const shutdownWaiting = engineRunning && shutdownPending && tracked.length === 0;
    const probeActive = auto.probe_active === true;
    const probeUntil = asString(auto.probe_until);
    const probeWaiting = engineRunning && engineReady && probeActive && tracked.length === 0 && !shutdownPending;
    let probeSeconds = 0;
    let probeKnown = false;
    if (probeWaiting && probeUntil) {
      const probeDeadline = Date.parse(probeUntil);
      if (Number.isFinite(probeDeadline)) {
        probeSeconds = Math.max(0, Math.ceil((probeDeadline - Date.now()) / 1000));
        probeKnown = true;
      }
    }
    let shutdownSeconds = 0;
    let shutdownKnown = false;
    if (shutdownWaiting && shutdownAt) {
      const deadline = Date.parse(shutdownAt);
      if (Number.isFinite(deadline)) {
        shutdownSeconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        shutdownKnown = true;
      }
    }
    const lastError = asString(status.last_error) || asString(engine.last_error);
    const foregroundError = asString(daemon.foreground_error);
    const selectedCountRaw = Number(auto.selected_count);
    const selectedCount = Number.isFinite(selectedCountRaw) ? selectedCountRaw : selectedPackages.length;
    const current = asString(engine.current_proxy) || asString(status.selected_proxy);
    const effective = asString(engine.effective_proxy);
    const chain = asStringList(engine.exit_chain);
    const tunName = asString(engine.tun_interface) || "mnclash0";

    if (!daemonRunning) {
      const ctas = configured
        ? [
          { label: "重新检查", icon: "refresh", kind: "primary", onClick: retry },
          { label: "管理应用", kind: "ghost", icon: "arrow-right", onClick: go("apps") },
        ]
        : [{ label: "前往订阅", kind: "primary", icon: "arrow-right", onClick: go("subscription") }];
      renderHero({
        title: "后台服务未运行",
        desc: "后台服务未运行，自动代理不会生效。请重启设备或重新安装模块；订阅、应用与出口设置仍可保存。",
        signal: "守护服务离线",
        tone: "danger",
        ctas,
      });
    } else if (!configured) {
      renderHero({
        title: "先导入 Clash 配置",
        desc: "还没有 Clash 配置。导入订阅链接或本地 YAML 后，再选择需要自动代理的应用。",
        signal: "尚未配置",
        tone: "warning",
        ctas: [{ label: "前往订阅", kind: "primary", icon: "arrow-right", onClick: go("subscription") }],
      });
    } else if (selectedCount === 0) {
      renderHero({
        title: "等待选择应用",
        desc: "还没有选择需要自动代理的应用。勾选后，打开这些应用时才会启动代理；未选中的应用保持直连。",
        signal: "等待选择应用",
        tone: "warning",
        ctas: [
          { label: "选择应用", kind: "primary", icon: "arrow-right", onClick: go("apps") },
          { label: "查看订阅", kind: "ghost", icon: "arrow-right", onClick: go("subscription") },
        ],
      });
    } else if (shutdownWaiting) {
      const shutdownDesc = shutdownKnown
        ? (shutdownSeconds > 0
          ? `所有保活应用均已关闭。内核将在约 ${shutdownSeconds} 秒后停止并拆除 TUN；期间重新打开任一选中应用会立即继续使用，无需重启内核。`
          : "所有保活应用均已关闭，内核即将停止并拆除 TUN。")
        : "所有保活应用均已关闭。内核将在宽限期结束后停止并拆除 TUN；期间重新打开任一选中应用会立即继续使用，无需重启内核。";
      renderHero({
        title: "等待断开代理",
        desc: shutdownDesc,
        signal: "等待断开",
        tone: "neutral",
        ctas: [
          { label: "切换节点", kind: "primary", icon: "arrow-right", onClick: go("nodes") },
          { label: "管理应用", kind: "ghost", icon: "arrow-right", onClick: go("apps") },
        ],
      });
    } else if (probeWaiting) {
      const probeDesc = probeKnown
        ? (probeSeconds > 0
          ? `内核由节点页测速临时启动，当前没有应用保活；将在约 ${probeSeconds} 秒后自动关闭并拆除 TUN。打开任一选中应用后会接管为正常会话。`
          : "内核由节点页测速临时启动，当前没有应用保活；即将自动关闭并拆除 TUN。打开任一选中应用后会接管为正常会话。")
        : "内核由节点页测速临时启动，当前没有应用保活；稍后会自动关闭并拆除 TUN。打开任一选中应用后会接管为正常会话。";
      renderHero({
        title: "测速模式运行中",
        desc: probeDesc,
        signal: "临时测速",
        tone: "neutral",
        ctas: [
          { label: "切换节点", kind: "primary", icon: "arrow-right", onClick: go("nodes") },
          { label: "管理应用", kind: "ghost", icon: "arrow-right", onClick: go("apps") },
        ],
      });
    } else if (engineRunning && engineReady) {
      renderHero({
        title: "代理已连接",
        desc: "已选中的应用会通过当前出口访问网络。切到后台连接保持；全部彻底退出后约 20 秒自动断开，期间重新打开任一选中应用可继续使用。",
        signal: "代理已连接",
        tone: "success",
        ctas: [
          { label: "切换节点", kind: "primary", icon: "arrow-right", onClick: go("nodes") },
          { label: "管理应用", kind: "ghost", icon: "arrow-right", onClick: go("apps") },
        ],
      });
    } else if (engineRunning) {
      renderHero({
        title: "正在启动代理",
        desc: lastError
          ? "内核已启动，但就绪检查尚未通过。控制器会自动退避重试；可查看日志了解详情。"
          : "Mihomo 已启动，正在等待 TUN 与控制器就绪。",
        signal: lastError ? "启动异常，正在重试" : "正在启动",
        tone: lastError ? "danger" : "warning",
        busy: true,
        ctas: [
          { label: "切换节点", kind: "primary", icon: "arrow-right", onClick: go("nodes") },
          { label: "管理应用", kind: "ghost", icon: "arrow-right", onClick: go("apps") },
        ],
      });
    } else {
      renderHero({
        title: "等待选中应用打开",
        desc: "打开任一已选应用后，Mihomo 与 TUN 会自动启动；切到后台保持连接，全部退出进程后约 20 秒断开。",
        signal: "等待应用打开",
        tone: "neutral",
        ctas: [
          { label: "切换节点", kind: "primary", icon: "arrow-right", onClick: go("nodes") },
          { label: "管理应用", kind: "ghost", icon: "arrow-right", onClick: go("apps") },
        ],
      });
    }

    renderAlerts(lastError, foregroundError);

    // 01 — current exit -----------------------------------------------------
    setFact(nodes.factExit, effective || current || "未选择");
    let exitSub;
    if (current && effective && current !== effective) exitSub = `${current} → ${effective}`;
    else if (chain.length > 1) exitSub = chain.join(" → ");
    else if (!configured) exitSub = "导入配置后可选";
    else if (!engineRunning) exitSub = "打开选中应用后生效";
    else exitSub = "GLOBAL 当前出口";
    setText(nodes.factExitSub, exitSub);

    // 02 — selected apps ----------------------------------------------------
    setFact(nodes.factApps, String(selectedCount), "个");
    setText(nodes.factAppsSub, selectedCount === 0
      ? "未选择应用，自动代理不会启动"
      : configured ? "打开时自动启动代理" : "还需导入 Clash 配置");

    // 03 — tracked apps -----------------------------------------------------
    setFact(nodes.factTracked, String(tracked.length), "个");
    setText(nodes.factTrackedSub, shutdownWaiting
      ? "所有应用已关闭，等待断开"
      : probeWaiting ? "当前没有应用保活"
        : tracked.length === 0 ? "暂无保持连接的进程" : "本次会话已打开且仍存活");

    // 04 — engine -----------------------------------------------------------
    if (engineRunning) {
      setFact(nodes.factEngine, engineReady ? "运行中" : "启动中");
      const parts = [];
      const coreVersion = asString(engine.core_version);
      if (coreVersion) parts.push(`Mihomo ${coreVersion}`);
      if (engineReady) parts.push(`TUN ${tunName} 已就绪`);
      else if (engine.tun_present) parts.push(`TUN ${tunName} 已建立，等待就绪`);
      else parts.push("TUN 尚未就绪");
      if (shutdownWaiting) parts.push("等待断开");
      if (probeWaiting) parts.push("临时测速");
      setText(nodes.factEngineSub, parts.join(" · "));
    } else {
      setFact(nodes.factEngine, "未运行");
      setText(nodes.factEngineSub, lastError ? "启动异常，见下方错误" : configured ? "等待选中应用打开" : "尚未启动");
    }

    renderTracked(tracked);
    renderSession(auto, daemon);
  }

  ctx.bus.on("status", render);
  ctx.bus.on("status:error", render);
  ctx.bus.on("apps:loaded", render);
  ctx.bus.on("apps:error", render);

  document.addEventListener("click", (event) => {
    if (!openChipMenu) return;
    if (openChipMenu.item.contains(event.target)) return;
    closeChipMenu(false);
  });
  document.addEventListener("keydown", (event) => {
    if (!openChipMenu) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeChipMenu(true);
    }
  });
  document.addEventListener("focusin", (event) => {
    if (!openChipMenu) return;
    if (openChipMenu.item.contains(event.target)) return;
    closeChipMenu(false);
  });
  window.addEventListener("resize", () => {
    if (openChipMenu) alignChipMenu(openChipMenu.menu, openChipMenu.item);
  });

  render();

  return {
    show() {
      if (!ctx.store.apps.loaded && !ctx.store.apps.loading && !ctx.store.apps.error) ctx.loadApps().catch(() => {});
    },
    hide() {
      closeChipMenu(false);
    },
    render,
  };
}
