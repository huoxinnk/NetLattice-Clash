/*
 * app.js — boot, bridge selection, theme, navigation, status polling, global
 * banners and page wiring for NetLattice Clash WebUI.
 *
 * Real devices: everything goes through window.ksu.exec via modules/bridge.js.
 * Preview: only when `?demo=1` is present AND no real `window.ksu.exec` exists
 * does this file inject ./mock.js (same-origin classic script) and install the
 * in-memory demo bridge. Real devices never load or depend on the mock.
 */

import { h, setText } from "./modules/dom.js";
import { createRawExec, createApi, ApiError, describeError } from "./modules/bridge.js";
import { createToaster, openConfirmModal, renderNotices } from "./modules/ui.js";
import { initKeyboardAvoidance } from "./modules/keyboard.js";
import { initOverviewPage } from "./pages/overview.js";
import { initAppsPage } from "./pages/apps.js";
import { initSubscriptionPage } from "./pages/subscription.js";
import { initNodesPage } from "./pages/nodes.js";
import { initLogsPage } from "./pages/logs.js";

const POLL_MS = 2000;
const THEME_KEY = "netlattice-clash.theme";
const THEME_ORDER = ["light", "dark", "system"];
const THEME_LABELS = { light: "浅色", dark: "深色", system: "跟随系统" };
const TAB_ORDER = ["overview", "apps", "subscription", "nodes", "logs"];
const TAB_LABELS = { overview: "概览", apps: "应用", subscription: "订阅", nodes: "节点", logs: "日志" };
const VERSION_FALLBACK = "v0.1.4";
// Horizontal swipe navigation. Distances are CSS pixels (clientX), so the
// thresholds are independent of the device pixel ratio.
const SWIPE_AXIS_SLOP = 8;
const SWIPE_MIN_DISTANCE = 48;
const SWIPE_FLICK_DISTANCE = 20;
const SWIPE_FLICK_VELOCITY = 0.35; // px / ms
const SWIPE_LONG_PRESS_MS = 700;
// Tabs and subtabs are swipe surfaces too: their strips fit at phone widths
// and use pan-y touch-action, so a drag there switches pages instead of being
// swallowed as an inert horizontal scroll. Text inputs are handled separately
// below: a search box is swipeable while unfocused, but once the caret is in it
// a horizontal drag belongs to text editing/IME rather than page navigation.
const SWIPE_IGNORE_TOUCH = "textarea, select, [contenteditable='true'], .tabs, .chip-menu, .file-drop";
const SWIPE_IGNORE_MOUSE = `${SWIPE_IGNORE_TOUCH}, input, .search, a, button, label, .log-view`;

const store = {
  status: null,
  statusLoaded: false,
  statusError: null,
  version: VERSION_FALLBACK,
  apps: {
    packages: [],
    selected: [],
    catalogSource: "",
    catalogWarning: "",
    loaded: false,
    loading: false,
    error: null,
    labelMap: new Map(),
    loadedAt: 0,
  },
};

let api = null;
let controllers = null;
let currentTab = null;
let toast = null;
let demoMode = false;
let demoBackend = null;
let themePref = "system";
let pollTimer = null;
let statusInFlight = null;
let appsInFlight = null;
let daemonDismissed = false;
let statusErrorDismissed = "";
let lastBannerKey = "";
let swipeGesture = null;
let suppressSwipeClick = false;
let indicatorState = null;

function el(id) {
  return document.getElementById(id);
}

function createBus() {
  const listeners = new Map();
  return {
    on(type, handler) {
      if (typeof handler !== "function") return () => {};
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(handler);
      return () => {
        const set = listeners.get(type);
        if (set) set.delete(handler);
      };
    },
    emit(type, payload) {
      const set = listeners.get(type);
      if (!set) return;
      for (const handler of Array.from(set)) {
        try {
          handler(payload);
        } catch (error) {
          /* one failing view must not break polling or other listeners */
        }
      }
    },
  };
}

const bus = createBus();

// ---------------------------------------------------------------- status/apps
async function refreshStatus() {
  if (statusInFlight) return statusInFlight;
  statusInFlight = (async () => {
    try {
      const raw = await api.status();
      if (!raw || typeof raw !== "object") {
        throw new ApiError("invalid_response", "运行状态返回格式异常。", { kind: "protocol" });
      }
      store.status = raw;
      store.statusLoaded = true;
      store.statusError = null;
      const rawVersion = typeof raw.version === "string" ? raw.version.trim() : "";
      if (rawVersion) store.version = rawVersion.startsWith("v") ? rawVersion : `v${rawVersion}`;
      updateFooter();
      bus.emit("status", raw);
      // Warm the app catalog once so tracked packages can be labelled on the overview.
      if (!store.apps.loaded && !store.apps.loading && !store.apps.error) {
        loadApps().catch(() => {});
      }
      return raw;
    } catch (error) {
      store.statusError = error;
      bus.emit("status:error", { error, hasData: !!store.status });
      throw error;
    } finally {
      statusInFlight = null;
    }
  })();
  return statusInFlight;
}

async function loadApps({ refresh = false } = {}) {
  if (appsInFlight) return appsInFlight;
  store.apps.loading = true;
  store.apps.error = null;
  bus.emit("apps:loading", { refresh });
  appsInFlight = (async () => {
    try {
      const raw = refresh ? await api.appsRefresh() : await api.apps();
      if (!raw || typeof raw !== "object" || !Array.isArray(raw.packages)) {
        throw new ApiError("invalid_response", "应用目录返回格式异常。", { kind: "protocol" });
      }
      const packages = raw.packages;
      const selected = Array.isArray(raw.selected)
        ? raw.selected.filter((item) => typeof item === "string")
        : [];
      const labelMap = new Map();
      for (const entry of packages) {
        if (!entry || typeof entry.packageName !== "string" || !entry.packageName) continue;
        const label = typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : entry.packageName;
        labelMap.set(entry.packageName, label);
      }
      store.apps = {
        packages,
        selected,
        catalogSource: typeof raw.catalog_source === "string" ? raw.catalog_source : "",
        catalogWarning: typeof raw.catalog_warning === "string" ? raw.catalog_warning : "",
        loaded: true,
        loading: false,
        error: null,
        labelMap,
        loadedAt: Date.now(),
      };
      bus.emit("apps:loaded", raw);
      return raw;
    } catch (error) {
      store.apps.loading = false;
      store.apps.error = error;
      bus.emit("apps:error", { error, refresh, hasData: store.apps.loaded });
      throw error;
    } finally {
      appsInFlight = null;
    }
  })();
  return appsInFlight;
}

function labelFor(packageName) {
  return store.apps.labelMap.get(packageName) || packageName;
}

function updateFooter() {
  const footerVersion = el("footer-version");
  if (footerVersion) setText(footerVersion, store.version || VERSION_FALLBACK);
}

// ------------------------------------------------------------------ banners
function renderGlobalBanners() {
  const host = el("global-banners");
  if (!host) return;
  if (!controllers) {
    host.hidden = true;
    return;
  }
  const items = [];
  const error = store.statusError;
  const errorKey = error ? `${error.code || ""}:${error.message || ""}` : "";
  if (!error) statusErrorDismissed = "";
  const onOverview = currentTab === "overview";

  if (error && !(onOverview && !store.status) && statusErrorDismissed !== errorKey) {
    const hasData = !!store.status;
    const base = describeError(error, "无法读取运行状态。").replace(/[。.!！\s]+$/u, "");
    items.push({
      tone: "danger",
      title: "无法读取运行状态",
      text: `${base}。${hasData ? "当前显示上一次成功读取的数据。" : "请稍后重试。"}`,
      dismissible: true,
      onDismiss: () => { statusErrorDismissed = errorKey; renderGlobalBanners(); },
      actions: [{ label: "重试", icon: "refresh", onClick: () => { refreshStatus().catch(() => {}); } }],
    });
  }

  const daemon = store.status && typeof store.status.daemon === "object" && store.status.daemon ? store.status.daemon : null;
  const daemonDown = !!daemon && daemon.running === false;
  if (!daemonDown) daemonDismissed = false;
  // On the overview the hero itself is the "daemon not running" banner; other pages get this one.
  if (daemonDown && !onOverview && !daemonDismissed) {
    items.push({
      tone: "warning",
      title: "后台服务未运行",
      text: "自动代理、测速与实时节点信息暂不可用；订阅、应用与出口设置仍可保存。请重启设备或重新安装模块。",
      dismissible: true,
      onDismiss: () => { daemonDismissed = true; renderGlobalBanners(); },
    });
  }

  const key = items.map((item) => `${item.tone}\u0001${item.title || ""}\u0001${item.text}`).join("\u0002");
  if (key === lastBannerKey) return;
  lastBannerKey = key;
  renderNotices(host, items);
}

// -------------------------------------------------------------------- theme
function readThemePref() {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (THEME_ORDER.includes(saved)) return saved;
  } catch (error) {
    /* localStorage can be unavailable; follow system */
  }
  return "system";
}

function resolveTheme(pref) {
  if (pref === "dark") return "dark";
  if (pref === "light") return "light";
  try {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch (error) {
    return "light";
  }
}

function applyTheme() {
  const resolved = resolveTheme(themePref);
  const root = document.documentElement;
  root.setAttribute("data-theme", resolved);
  root.setAttribute("data-theme-pref", themePref);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", resolved === "dark" ? "#0c0c0c" : "#fbfaf7");
  const button = el("theme-toggle");
  if (button) {
    const index = THEME_ORDER.indexOf(themePref);
    const next = THEME_ORDER[(index + 1) % THEME_ORDER.length];
    button.setAttribute("aria-label", `外观主题：${THEME_LABELS[themePref]}，点击切换为${THEME_LABELS[next]}`);
    button.title = `外观主题：${THEME_LABELS[themePref]}（点击切换）`;
  }
}

function initTheme() {
  themePref = readThemePref();
  applyTheme();
  const button = el("theme-toggle");
  if (button) {
    button.addEventListener("click", () => {
      const index = THEME_ORDER.indexOf(themePref);
      const next = THEME_ORDER[(index + 1) % THEME_ORDER.length];
      themePref = next;
      try {
        window.localStorage.setItem(THEME_KEY, next);
      } catch (error) {
        /* theme still applies for this session */
      }
      applyTheme();
      if (toast) toast.info(`外观：${THEME_LABELS[next]}`);
    });
  }
  try {
    const media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    if (media) {
      const handler = () => {
        if (themePref === "system") applyTheme();
      };
      if (typeof media.addEventListener === "function") media.addEventListener("change", handler);
      else if (typeof media.addListener === "function") media.addListener(handler);
    }
  } catch (error) {
    /* matchMedia is optional */
  }
}

// ---------------------------------------------------------------- navigation
function updateTitle() {
  const label = TAB_LABELS[currentTab] || "概览";
  document.title = `${label} · NetLattice Clash${demoMode ? "（预览）" : ""}`;
}

function tabDirection(from, to) {
  const fromIndex = TAB_ORDER.indexOf(from);
  const toIndex = TAB_ORDER.indexOf(to);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return "";
  return toIndex > fromIndex ? "forward" : "back";
}

function setTab(tab, { scroll = false, initial = false } = {}) {
  if (!TAB_ORDER.includes(tab)) return;
  const previous = currentTab;
  if (previous === tab && !initial) {
    if (scroll) window.scrollTo({ top: 0, behavior: "auto" });
    return;
  }
  if (previous && controllers && controllers[previous] && typeof controllers[previous].hide === "function") {
    try {
      controllers[previous].hide();
    } catch (error) {
      /* view cleanup must not block navigation */
    }
  }
  const direction = initial || !previous ? "" : tabDirection(previous, tab);
  currentTab = tab;
  for (const name of TAB_ORDER) {
    const button = el(`tab-${name}`);
    const page = el(`page-${name}`);
    const active = name === tab;
    if (button) {
      button.setAttribute("aria-selected", active ? "true" : "false");
      button.tabIndex = active ? 0 : -1;
    }
    if (page) {
      page.hidden = !active;
      if (active && direction) page.setAttribute("data-enter", direction);
      else page.removeAttribute("data-enter");
    }
  }
  const tablist = el("tablist");
  if (tablist) tablist.setAttribute("data-active", tab);
  if (controllers && controllers[tab] && typeof controllers[tab].show === "function") {
    try {
      controllers[tab].show();
    } catch (error) {
      /* a view's show() shouldn't take down navigation */
    }
  }
  if (scroll) window.scrollTo({ top: 0, behavior: "auto" });
  updateTitle();
  renderGlobalBanners();
  positionTabIndicator(!initial);
  revealActiveTab(!initial);
}

function onLocationChange() {
  if (!controllers) return;
  const raw = location.hash.replace(/^#/, "");
  let tab;
  if (raw === "") tab = "overview";
  else if (TAB_ORDER.includes(raw)) tab = raw;
  else return; // e.g. skip-link "#main": leave the current view alone
  if (tab !== currentTab) setTab(tab, { scroll: true });
}

// History invariant: the WebUI has one root entry (overview) and at most one
// non-overview entry above it. Android/WebView back therefore goes from any
// subpage to overview, and from overview (no remaining entry) exits the WebUI.
// Repeated tab switches replace the single non-overview entry instead of piling
// up an arbitrary back stack.
function initHistory(initialTab) {
  try {
    history.replaceState({ mnTab: "overview", mnRoot: true }, "", "#overview");
    if (initialTab !== "overview") {
      history.pushState({ mnTab: initialTab }, "", `#${initialTab}`);
    }
  } catch (error) {
    /* history may be restricted; view switching still works */
  }
}

function navigateTo(tab) {
  if (!controllers || !TAB_ORDER.includes(tab)) return;
  if (currentTab === tab) {
    window.scrollTo({ top: 0, behavior: "auto" });
    return;
  }
  const from = currentTab;
  if (tab === "overview") {
    // Pop the only non-overview entry. The immediate setTab keeps the UI
    // responsive while popstate/hashchange reconcile the root URL.
    try {
      history.back();
    } catch (error) {
      /* history may be restricted; view switching still works */
    }
    setTab("overview", { scroll: true });
    return;
  }
  try {
    if (from === "overview" || !from) {
      history.pushState({ mnTab: tab }, "", `#${tab}`);
    } else {
      // Moving between subpages must not add another back step.
      history.replaceState({ mnTab: tab }, "", `#${tab}`);
    }
  } catch (error) {
    /* history may be restricted; view switching still works */
  }
  setTab(tab, { scroll: true });
}

// ------------------------------------------------------------ tab indicator
function tabIndicatorGeometry() {
  const tabs = el("tablist");
  const active = tabs ? tabs.querySelector('.tab[aria-selected="true"]') : null;
  if (!tabs || !active || typeof active.offsetLeft !== "number" || typeof active.offsetWidth !== "number") return null;
  let padLeft = 0;
  let padRight = 0;
  try {
    const computed = window.getComputedStyle(active);
    padLeft = Number.parseFloat(computed.paddingLeft) || 0;
    padRight = Number.parseFloat(computed.paddingRight) || 0;
  } catch (error) {
    /* fall back to the full tab width */
  }
  const width = Math.max(0, active.offsetWidth - padLeft - padRight);
  if (!width) return null;
  return { x: active.offsetLeft + padLeft, width };
}

// The shared underline is driven with WAAPI (element.animate) instead of
// inline styling, keeping the strict CSP and the static style gate intact.
// If WAAPI is unavailable the per-tab ::after underline stays in place.
function positionTabIndicator(animate = true) {
  const tabs = el("tablist");
  const indicator = el("tab-indicator");
  if (!tabs || !indicator || typeof indicator.animate !== "function") return;
  const next = tabIndicatorGeometry();
  if (!next) return;
  const previous = indicatorState;
  indicatorState = next;
  const reduced = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const duration = animate && !reduced && previous ? 300 : 0;
  const from = previous || next;
  try {
    if (typeof indicator.getAnimations === "function") {
      for (const animation of indicator.getAnimations()) animation.cancel();
    }
    indicator.animate(
      [
        { transform: `translate3d(${from.x}px, 0, 0)`, width: `${from.width}px` },
        { transform: `translate3d(${next.x}px, 0, 0)`, width: `${next.width}px` },
      ],
      { duration, easing: "cubic-bezier(0.22, 0.82, 0.24, 1)", fill: "forwards" },
    );
    tabs.classList.add("tabs--indicator");
  } catch (error) {
    tabs.classList.remove("tabs--indicator");
  }
}

function revealActiveTab(smooth = true) {
  const tabs = el("tablist");
  if (!tabs || typeof tabs.scrollTo !== "function") return;
  const active = tabs.querySelector('.tab[aria-selected="true"]');
  if (!active || typeof active.offsetLeft !== "number" || typeof active.offsetWidth !== "number") return;
  const max = tabs.scrollWidth - tabs.clientWidth;
  if (!(max > 1)) return;
  const target = active.offsetLeft - (tabs.clientWidth - active.offsetWidth) / 2;
  const left = Math.max(0, Math.min(max, target));
  const reduced = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  try {
    tabs.scrollTo({ left, behavior: smooth && !reduced ? "smooth" : "auto" });
  } catch (error) {
    /* scrolling the tab strip is an enhancement */
  }
}

function scheduleIndicatorSync() {
  if (typeof requestAnimationFrame !== "function") return;
  requestAnimationFrame(() => {
    positionTabIndicator(false);
    revealActiveTab(false);
  });
}

// --------------------------------------------------------------- swipe nav
function pointerIdOf(event) {
  return event.pointerId === undefined ? 0 : event.pointerId;
}

function swipeStartAllowed(event, target) {
  if (event.isPrimary === false) return false;
  if (typeof event.button === "number" && event.button !== 0) return false;
  if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return false;
  if (!target || typeof target.closest !== "function") return false;
  const pointerType = typeof event.pointerType === "string" && event.pointerType ? event.pointerType : "touch";
  if (pointerType === "mouse") return !target.closest(SWIPE_IGNORE_MOUSE);
  if (target.closest(SWIPE_IGNORE_TOUCH)) return false;
  const field = target.closest("input");
  if (field) {
    const isSearch = field.matches('.search-input, [type="search"]');
    if (!isSearch || document.activeElement === field) return false;
  }
  return true;
}

function initSwipe() {
  const main = el("main");
  if (!main) return;
  // Any fresh pointer interaction starts clean; the click that can follow the
  // gesture just ended is handled before a new pointerdown (or keydown) lands.
  document.addEventListener("pointerdown", () => { suppressSwipeClick = false; }, true);
  document.addEventListener("keydown", () => { suppressSwipeClick = false; }, true);
  main.addEventListener("pointerdown", (event) => {
    if (swipeGesture || !controllers || !currentTab) return;
    if (!swipeStartAllowed(event, event.target)) return;
    swipeGesture = {
      pointerId: pointerIdOf(event),
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      startedAt: Date.now(),
      axis: null,
    };
  }, { passive: true });
  document.addEventListener("pointermove", (event) => {
    const gesture = swipeGesture;
    if (!gesture || pointerIdOf(event) !== gesture.pointerId) return;
    const x = Number.isFinite(event.clientX) ? event.clientX : gesture.lastX;
    const y = Number.isFinite(event.clientY) ? event.clientY : gesture.lastY;
    gesture.lastX = x;
    gesture.lastY = y;
    if (gesture.axis !== null) return;
    const dx = x - gesture.startX;
    const dy = y - gesture.startY;
    if (Date.now() - gesture.startedAt > SWIPE_LONG_PRESS_MS) {
      gesture.axis = "stale";
      return;
    }
    if (Math.abs(dx) < SWIPE_AXIS_SLOP && Math.abs(dy) < SWIPE_AXIS_SLOP) return;
    if (Math.abs(dx) > Math.abs(dy) * 1.25) gesture.axis = "x";
    else if (Math.abs(dy) > Math.abs(dx) * 1.25) gesture.axis = "y";
  }, { passive: true });
  const finishSwipe = (event, cancelled) => {
    const gesture = swipeGesture;
    if (!gesture || pointerIdOf(event) !== gesture.pointerId) return;
    swipeGesture = null;
    if (cancelled || !controllers || !currentTab) return;
    const x = Number.isFinite(event.clientX) ? event.clientX : gesture.lastX;
    const y = Number.isFinite(event.clientY) ? event.clientY : gesture.lastY;
    const dx = x - gesture.startX;
    const dy = y - gesture.startY;
    const elapsed = Math.max(1, Date.now() - gesture.startedAt);
    // Some browsers coalesce pointermoves; a fast, clean flick can still be a
    // swipe even if no intermediate move picked an axis.
    const horizontalByEnd = Math.abs(dx) >= SWIPE_MIN_DISTANCE && Math.abs(dx) > Math.abs(dy) * 1.25;
    if (gesture.axis !== "x" && !(gesture.axis === null && horizontalByEnd && elapsed < SWIPE_LONG_PRESS_MS)) return;
    if (Math.abs(dx) <= Math.abs(dy) * 1.15) return;
    suppressSwipeClick = true;
    const distanceOk = Math.abs(dx) >= SWIPE_MIN_DISTANCE;
    const flickOk = Math.abs(dx) >= SWIPE_FLICK_DISTANCE && Math.abs(dx) / elapsed >= SWIPE_FLICK_VELOCITY;
    if (!distanceOk && !flickOk) return;
    const index = TAB_ORDER.indexOf(currentTab);
    if (index < 0) return;
    const next = TAB_ORDER[index + (dx < 0 ? 1 : -1)];
    if (!next) return;
    navigateTo(next);
  };
  document.addEventListener("pointerup", (event) => { finishSwipe(event, false); }, { passive: true });
  document.addEventListener("pointercancel", (event) => { finishSwipe(event, true); }, { passive: true });
  window.addEventListener("blur", () => {
    swipeGesture = null;
    suppressSwipeClick = false;
  });
  window.addEventListener("resize", () => { positionTabIndicator(false); }, { passive: true });
  if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
    document.fonts.ready.then(() => { positionTabIndicator(false); }).catch(() => {});
  }
  document.addEventListener("click", (event) => {
    if (!suppressSwipeClick) return;
    const main = el("main");
    const target = event.target;
    // Only a click that lands inside the page area can be the ghost click of
    // the swipe; header actions (tabs, theme, brand) always stay clickable.
    const insideMain = !!(main && target && typeof main.contains === "function" && main.contains(target));
    suppressSwipeClick = false;
    if (!insideMain) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

function initNav() {
  initSwipe();
  for (const tab of TAB_ORDER) {
    const button = el(`tab-${tab}`);
    if (button) button.addEventListener("click", () => navigateTo(tab));
  }
  const brand = el("brand-home");
  if (brand) brand.addEventListener("click", () => navigateTo("overview"));

  // The skip link must not add a hash-history entry on overview, otherwise
  // Android back would need an extra press before leaving the WebUI.
  const skip = document.querySelector(".skip-link");
  const main = el("main");
  if (skip && main) {
    skip.addEventListener("click", (event) => {
      event.preventDefault();
      try {
        main.focus({ preventScroll: true });
      } catch (error) {
        /* focus is best effort */
      }
      main.scrollIntoView({ block: "start", behavior: "auto" });
    });
  }

  const tablist = el("tablist");
  if (tablist) {
    tablist.addEventListener("keydown", (event) => {
      const target = event.target instanceof Element ? event.target.closest(".tab") : null;
      if (!target) return;
      const index = TAB_ORDER.indexOf(target.getAttribute("data-tab") || "");
      if (index < 0) return;
      let nextIndex = null;
      if (event.key === "ArrowRight") nextIndex = (index + 1) % TAB_ORDER.length;
      else if (event.key === "ArrowLeft") nextIndex = (index - 1 + TAB_ORDER.length) % TAB_ORDER.length;
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = TAB_ORDER.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      const nextTab = TAB_ORDER[nextIndex];
      const nextButton = el(`tab-${nextTab}`);
      if (nextButton) {
        nextButton.focus({ preventScroll: true });
        try {
          nextButton.scrollIntoView({ block: "nearest", inline: "nearest" });
        } catch (error) {
          /* scrollIntoView options may be unsupported; focus is enough */
        }
      }
      navigateTo(nextTab);
    });
  }

  window.addEventListener("popstate", onLocationChange);
  window.addEventListener("hashchange", onLocationChange);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && toast) toast.dismiss();
  });
}

// ------------------------------------------------------------------ polling
function startPollTimer() {
  if (pollTimer !== null || !controllers) return;
  if (document.hidden) return;
  pollTimer = setInterval(() => {
    if (!document.hidden) refreshStatus().catch(() => {});
  }, POLL_MS);
}

function stopPollTimer() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function initVisibility() {
  document.addEventListener("visibilitychange", () => {
    if (!controllers) return;
    if (document.hidden) {
      stopPollTimer();
    } else {
      refreshStatus().catch(() => {});
      startPollTimer();
    }
  });
}

// -------------------------------------------------------------- unsupported
function showUnsupported({ title, text, allowPreview }) {
  controllers = null;
  stopPollTimer();
  const unsupported = el("unsupported");
  if (!unsupported) return;
  const pages = el("pages");
  if (pages) pages.hidden = true;
  const tabs = el("tabs-wrap");
  if (tabs) tabs.hidden = true;
  const previewBar = el("preview-bar");
  if (previewBar) previewBar.hidden = true;
  const previewPill = el("preview-pill");
  if (previewPill) previewPill.hidden = true;
  const banners = el("global-banners");
  if (banners) {
    banners.hidden = true;
    banners.replaceChildren();
  }
  lastBannerKey = "";
  setText(el("unsupported-title"), title);
  setText(el("unsupported-text"), text);
  const preview = el("unsupported-preview");
  if (preview) preview.hidden = !allowPreview;
  unsupported.hidden = false;
  document.title = "NetLattice Clash";
  document.body.dataset.mode = "unsupported";
}

// -------------------------------------------------------------------- demo
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = false;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("preview script failed to load"));
    document.head.appendChild(script);
  });
}

async function setupDemo() {
  await loadScript("./mock.js");
  const demo = window.__MN_DEMO__;
  if (!demo || typeof demo.create !== "function") throw new Error("preview backend unavailable");
  const params = new URLSearchParams(location.search);
  const backend = demo.create({ scenario: params.get("scenario") || "running" });
  backend.install(window);
  demoBackend = backend;
  const select = el("demo-scenario");
  if (select) {
    for (const item of demo.SCENARIOS) {
      select.appendChild(h("option", { value: item.id, text: item.label }));
    }
    select.value = backend.getScenario();
    select.addEventListener("change", () => {
      const url = new URL(location.href);
      url.searchParams.set("scenario", select.value);
      location.href = url.toString();
    });
  }
  const previewBar = el("preview-bar");
  if (previewBar) previewBar.hidden = false;
  const previewPill = el("preview-pill");
  if (previewPill) previewPill.hidden = false;
  return backend;
}

// -------------------------------------------------------------------- boot
async function boot() {
  toast = createToaster(el("toast-region"));
  initTheme();
  initNav();
  initKeyboardAvoidance();
  initVisibility();

  const params = new URLSearchParams(location.search);
  const demoRequested = params.get("demo") === "1";
  let hasExec = !!(window.ksu && typeof window.ksu.exec === "function");
  if (!hasExec) {
    // KernelSU normally injects the bridge before the page loads; give a late
    // injection one brief chance before declaring the bridge unavailable.
    await new Promise((resolve) => setTimeout(resolve, 150));
    hasExec = !!(window.ksu && typeof window.ksu.exec === "function");
  }

  if (!hasExec) {
    if (demoRequested) {
      try {
        await setupDemo();
        demoMode = true;
      } catch (error) {
        showUnsupported({
          title: "无法加载预览模式",
          text: "本地预览脚本 mock.js 未能加载，请确认 webui 目录完整后重试。",
          allowPreview: false,
        });
        return;
      }
    } else {
      const hasKsu = !!window.ksu;
      showUnsupported({
        title: hasKsu ? "当前 KernelSU 不支持此 WebUI" : "请通过 KernelSU 模块 WebUI 打开",
        text: hasKsu
          ? "已检测到 KernelSU，但缺少 window.ksu.exec 命令接口。请更新 KernelSU 管理器后重试。"
          : "此页面需要运行在 KernelSU 管理器的模块 WebUI 中，才能通过 window.ksu.exec 调用本机控制器。当前页面没有检测到该接口。",
        allowPreview: !hasKsu,
      });
      return;
    }
  }

  const rawExec = createRawExec({ win: window });
  api = createApi(rawExec);

  const ctx = {
    api,
    bus,
    store,
    mode: demoMode ? "demo" : "real",
    demo: demoBackend,
    toast,
    confirm: (options) => openConfirmModal(el("modal-root"), options),
    goto: navigateTo,
    refreshStatus,
    loadApps,
    labelFor,
  };

  controllers = {
    overview: initOverviewPage(ctx),
    apps: initAppsPage(ctx),
    subscription: initSubscriptionPage(ctx),
    nodes: initNodesPage(ctx),
    logs: initLogsPage(ctx),
  };

  bus.on("status", renderGlobalBanners);
  bus.on("status:error", renderGlobalBanners);

  document.body.dataset.mode = demoMode ? "demo" : "real";

  const rawHash = location.hash.replace(/^#/, "");
  const initialTab = TAB_ORDER.includes(rawHash) ? rawHash : "overview";
  initHistory(initialTab);
  setTab(initialTab, { initial: true, scroll: false });
  scheduleIndicatorSync();

  if (!document.hidden) {
    refreshStatus().catch(() => {});
    startPollTimer();
  }
}

boot().catch(() => {
  try {
    showUnsupported({
      title: "页面初始化失败",
      text: "WebUI 初始化时出现错误，请重新加载页面；若问题持续，请检查模块是否完整安装。",
      allowPreview: false,
    });
  } catch (ignored) {
    /* nothing else we can render */
  }
});
