/*
 * apps.js — app catalog with a local draft.
 *
 * Selection edits live in `draft` until "保存并应用" writes them with
 * `ui apps-set`. Nothing is auto-saved. Rows are rendered with a
 * DocumentFragment; the whole row is a real <button role="checkbox">. Sorting
 * is by localized label and stays stable while toggling so rows never jump.
 */

import { h, icon, clear, setText } from "../modules/dom.js";
import { emptyState, markBusy, renderNotices as renderNoticeHost } from "../modules/ui.js";
import { describeError } from "../modules/bridge.js";

const collator = new Intl.Collator(["zh-CN", "en"], { numeric: true, sensitivity: "base" });
const SEARCH_DEBOUNCE_MS = 150;

function normalizePackages(packages) {
  const seen = new Set();
  const list = [];
  for (const raw of Array.isArray(packages) ? packages : []) {
    if (!raw || typeof raw !== "object") continue;
    const packageName = typeof raw.packageName === "string" ? raw.packageName.trim() : "";
    if (!packageName || seen.has(packageName)) continue;
    seen.add(packageName);
    const label = typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : packageName;
    list.push({
      packageName,
      label,
      labelLower: label.toLocaleLowerCase(),
      packageLower: packageName.toLocaleLowerCase(),
      isSystem: raw.isSystem === true ? true : raw.isSystem === false ? false : null,
    });
  }
  list.sort((a, b) => collator.compare(a.label, b.label) || collator.compare(a.packageName, b.packageName));
  return list;
}

function filterPackages(packages, filter, query) {
  const needle = query.trim().toLocaleLowerCase();
  return packages.filter((app) => {
    if (filter === "system" && app.isSystem !== true) return false;
    if (filter === "user" && app.isSystem === true) return false;
    if (!needle) return true;
    return app.labelLower.includes(needle) || app.packageLower.includes(needle);
  });
}

function setsEqual(a, b) {
  if (!a || !b || a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

export function initAppsPage(ctx) {
  const nodes = {
    notices: document.getElementById("apps-notices"),
    selectedPanel: document.getElementById("selected-apps-panel"),
    selectedHeading: document.getElementById("selected-apps-heading"),
    selectedCount: document.getElementById("selected-apps-count"),
    selectedClean: document.getElementById("selected-apps-clean"),
    selectedMissingCount: document.getElementById("selected-apps-missing-count"),
    selectedWarning: document.getElementById("selected-apps-warning"),
    selectedList: document.getElementById("selected-apps-list"),
    selectedEmpty: document.getElementById("selected-apps-empty"),
    search: document.getElementById("apps-search"),
    searchClear: document.getElementById("apps-search-clear"),
    refresh: document.getElementById("apps-refresh"),
    filters: Array.from(document.querySelectorAll("[data-app-filter]")),
    countAll: document.getElementById("count-all"),
    countUser: document.getElementById("count-user"),
    countSystem: document.getElementById("count-system"),
    meta: document.getElementById("apps-meta"),
    list: document.getElementById("app-list"),
    state: document.getElementById("apps-state"),
    bar: document.getElementById("apps-bar"),
    count: document.getElementById("apps-count"),
    barState: document.getElementById("apps-bar-state"),
    undo: document.getElementById("apps-undo"),
    save: document.getElementById("apps-save"),
  };

  const s = {
    filter: "all",
    search: "",
    searchRaw: "",
    searchTimer: null,
    draft: null, // Set<string> | null
    baseline: new Set(),
    sorted: [],
    dataRev: 0,
    listKey: null,
    rowMap: new Map(),
    saving: false,
    refreshing: false,
    loadError: null,
    refreshError: null,
    saveError: null,
    catalogWarning: "",
    catalogSource: "",
    selectedKey: null,
  };

  if (ctx.store.apps.loaded) {
    s.sorted = normalizePackages(ctx.store.apps.packages);
    s.catalogWarning = ctx.store.apps.catalogWarning || "";
    s.catalogSource = ctx.store.apps.catalogSource || "";
    s.dataRev += 1;
    syncFromServer(ctx.store.apps.selected);
  }

  function isDirty() {
    return s.draft !== null && !setsEqual(s.draft, s.baseline);
  }

  function syncFromServer(selected) {
    const server = new Set((Array.isArray(selected) ? selected : []).filter((item) => typeof item === "string"));
    if (s.draft === null) s.draft = new Set(server);
    else if (setsEqual(s.draft, s.baseline)) s.draft = new Set(server);
    // Unsaved edits are preserved across a catalog refresh.
    s.baseline = server;
  }

  function paintNotices() {
    const items = [];
    if (s.catalogWarning) items.push({ tone: "warning", title: "应用目录提示", text: s.catalogWarning });
    if (s.catalogSource === "fallback") {
      items.push({
        tone: "info",
        title: "回退目录",
        text: "当前使用回退目录（pm list packages），应用名称可能显示为包名，系统/用户分类也可能不准确。",
      });
    }
    if (s.refreshError) {
      items.push({
        tone: "danger",
        title: "刷新应用目录失败",
        text: `${describeError(s.refreshError)} 已保留上一次的列表与草稿。`,
        dismissible: true,
        onDismiss: () => { s.refreshError = null; paintNotices(); },
        actions: [{ label: "重试", icon: "refresh", onClick: () => { runRefresh(); } }],
      });
    }
    if (s.saveError) {
      items.push({
        tone: "danger",
        title: "保存失败，草稿已保留",
        text: describeError(s.saveError),
        dismissible: true,
        onDismiss: () => { s.saveError = null; paintNotices(); updateBar(); },
      });
    }
    renderNoticeHost(nodes.notices, items);
  }

  function renderCounts() {
    const total = s.sorted.length;
    let system = 0;
    for (const app of s.sorted) if (app.isSystem === true) system += 1;
    setText(nodes.countAll, String(total));
    setText(nodes.countUser, String(total - system));
    setText(nodes.countSystem, String(system));
  }

  function updateControls() {
    const loading = !!ctx.store.apps.loading;
    markBusy(nodes.refresh, s.refreshing, "正在刷新…");
    nodes.refresh.disabled = s.saving || loading || s.refreshing;
    nodes.search.disabled = s.saving;
    nodes.searchClear.disabled = s.saving;
    for (const button of nodes.filters) button.disabled = s.saving;
    nodes.undo.disabled = s.saving || !isDirty();
    renderSelected();
  }

  function updateBar() {
    const count = s.draft ? s.draft.size : 0;
    const dirty = isDirty();
    setText(nodes.count, `已选择 ${count} 个`);
    let stateText;
    if (s.saving) stateText = "正在保存并应用…";
    else if (s.saveError) stateText = "保存失败，草稿已保留";
    else if (dirty) stateText = "有未保存修改";
    else if (count === 0) stateText = "未选择应用，自动代理不会启动";
    else stateText = "与已保存一致";
    setText(nodes.barState, stateText);
    nodes.barState.classList.toggle("is-dirty", dirty && !s.saving && !s.saveError);
    nodes.barState.classList.toggle("is-danger", !!s.saveError && !s.saving);
    if (s.saveError) nodes.barState.title = describeError(s.saveError);
    else nodes.barState.removeAttribute("title");
    const hasSelection = !!s.draft && s.draft.size > 0;
    const hadSelection = !!s.baseline && s.baseline.size > 0;
    nodes.bar.hidden = !(ctx.store.apps.loaded && (s.sorted.length > 0 || hasSelection || hadSelection));
    const lockedByLoad = s.refreshing || !!ctx.store.apps.loading;
    nodes.save.disabled = s.saving || !dirty || lockedByLoad;
    nodes.undo.disabled = s.saving || !dirty || lockedByLoad;
    renderSelected();
  }

  function removeButton(pkg, label) {
    return h("button", {
      class: "pick-chip-remove",
      type: "button",
      disabled: s.saving,
      attrs: { "data-remove-pkg": pkg, "aria-label": `移除 ${label}` },
    }, icon("x", 14));
  }

  // The selected list is independent of the catalog search/filter. It reflects
  // the current draft (saved + unsaved edits) so a selected app can always be
  // removed here. Selected packages that are absent from the installed-app
  // catalog are kept visible and marked as uninstalled instead of vanishing.
  function renderSelected() {
    if (!nodes.selectedPanel) return;
    if (!ctx.store.apps.loaded) {
      nodes.selectedPanel.hidden = true;
      s.selectedKey = null;
      return;
    }
    const draft = s.draft instanceof Set ? s.draft : new Set();
    const installed = s.sorted.filter((app) => draft.has(app.packageName));
    const installedPackages = new Set(s.sorted.map((app) => app.packageName));
    const missing = Array.from(draft)
      .filter((pkg) => !installedPackages.has(pkg))
      .sort((a, b) => collator.compare(a, b));
    const key = [
      s.dataRev,
      s.saving ? "1" : "0",
      s.refreshing ? "1" : "0",
      ctx.store.apps.loading ? "1" : "0",
      installed.map((app) => `${app.packageName}\u0001${app.label}`).join("\u0002"),
      missing.join("\u0002"),
    ].join("\u0003");
    if (key === s.selectedKey) return;
    s.selectedKey = key;

    nodes.selectedPanel.hidden = false;
    setText(nodes.selectedCount, `${draft.size} 个`);
    const fragment = document.createDocumentFragment();
    for (const app of installed) {
      const isPackage = app.label === app.packageName;
      fragment.appendChild(h("li", { class: "pick-chip", attrs: { "data-pkg": app.packageName } },
        h("span", {
          class: `pick-chip-label${isPackage ? " pick-chip-label--pkg" : ""}`,
          title: `${app.label} · ${app.packageName}`,
          text: app.label,
        }),
        removeButton(app.packageName, app.label),
      ));
    }
    for (const pkg of missing) {
      fragment.appendChild(h("li", { class: "pick-chip pick-chip--missing", attrs: { "data-pkg": pkg } },
        h("span", {
          class: "pick-chip-label pick-chip-label--pkg",
          title: `${pkg} · 已卸载（未在当前应用目录中找到）`,
          text: pkg,
        }),
        h("span", { class: "tag tag--missing", text: "已卸载" }),
        removeButton(pkg, pkg),
      ));
    }
    nodes.selectedList.replaceChildren(fragment);
    nodes.selectedEmpty.hidden = draft.size > 0;
    nodes.selectedClean.hidden = missing.length === 0;
    nodes.selectedClean.disabled = s.saving || s.refreshing || !!ctx.store.apps.loading;
    setText(nodes.selectedMissingCount, String(missing.length));
    nodes.selectedWarning.hidden = missing.length === 0;
    setText(nodes.selectedWarning, missing.length > 0
      ? `有 ${missing.length} 个已选应用已不在应用目录中（可能已卸载），它们不会生效。可逐个移除，或点上方按钮一次清理；移除后请点“保存并应用”。`
      : "");
  }

  function buildSkeleton() {
    const wrap = h("div", { class: "skeleton-list", attrs: { "aria-hidden": "true" } });
    for (let index = 0; index < 6; index += 1) {
      wrap.appendChild(h("div", { class: "skeleton-row" },
        h("span", { class: "skeleton skeleton-title" }),
        h("span", { class: "skeleton skeleton-sub" }),
        h("span", { class: "skeleton skeleton-box" }),
      ));
    }
    return wrap;
  }

  function buildRow(app) {
    const selected = s.draft instanceof Set && s.draft.has(app.packageName);
    return h("button", {
      class: `app-row${selected ? " is-selected" : ""}`,
      type: "button",
      role: "checkbox",
      disabled: s.saving,
      attrs: {
        "aria-checked": selected ? "true" : "false",
        "data-pkg": app.packageName,
        title: app.label,
      },
    },
      h("span", { class: "app-content" },
        h("span", { class: "app-label", text: app.label }),
        h("span", { class: "app-meta" },
          h("span", { class: "app-pkg", text: app.packageName }),
          app.isSystem === true ? h("span", { class: "tag tag--system", text: "系统" }) : null,
        ),
      ),
      h("span", { class: "app-check", attrs: { "aria-hidden": "true" } }, icon("check", 14)),
    );
  }

  function refreshRow(packageName) {
    const row = s.rowMap.get(packageName);
    if (!row) return;
    const on = s.draft instanceof Set && s.draft.has(packageName);
    row.classList.toggle("is-selected", on);
    row.setAttribute("aria-checked", on ? "true" : "false");
    row.disabled = s.saving;
  }

  function refreshRows() {
    for (const packageName of s.rowMap.keys()) refreshRow(packageName);
  }

  function emptyActions() {
    const actions = [];
    if (s.search || s.filter !== "all") {
      actions.push({ label: "清除搜索与筛选", icon: "x", kind: "primary", onClick: clearFilters });
    }
    return actions;
  }

  function renderList() {
    const apps = ctx.store.apps;
    const loaded = apps.loaded;
    const loading = !!apps.loading;

    if (!loaded) {
      nodes.list.replaceChildren();
      s.rowMap.clear();
      s.listKey = null;
      if (s.loadError && !loading) {
        nodes.state.replaceChildren(emptyState({
          iconName: "alert",
          title: "应用目录读取失败",
          text: describeError(s.loadError, "无法读取应用目录，请检查模块状态后重试。"),
          actions: [{ label: "重试", icon: "refresh", kind: "primary", onClick: retryLoad }],
        }));
        setText(nodes.meta, "应用目录读取失败");
      } else {
        nodes.state.replaceChildren(buildSkeleton());
        setText(nodes.meta, "正在读取应用目录…");
      }
      updateBar();
      return;
    }

    const visible = filterPackages(s.sorted, s.filter, s.search);

    if (visible.length === 0) {
      nodes.list.replaceChildren();
      s.rowMap.clear();
      s.listKey = null;
      if (s.sorted.length === 0) {
        nodes.state.replaceChildren(emptyState({
          iconName: "apps",
          title: "没有可用的应用",
          text: "应用目录为空。可以刷新目录重试；若设备上确实没有可显示的应用，请检查应用目录桥是否可用。",
          actions: [{ label: "刷新目录", icon: "refresh", kind: "primary", onClick: runRefresh }],
        }));
        setText(nodes.meta, "共 0 个应用");
      } else {
        nodes.state.replaceChildren(emptyState({
          iconName: "search",
          title: "没有找到匹配的应用",
          text: s.search
            ? "换个关键词试试，或清除搜索与筛选。"
            : "当前筛选下没有应用，清除筛选后可查看全部。",
          actions: emptyActions(),
        }));
        setText(nodes.meta, `显示 0 个 · 共 ${s.sorted.length} 个`);
      }
      updateBar();
      return;
    }

    const key = `${s.filter}\u0000${s.search}\u0000${s.dataRev}`;
    if (key === s.listKey) {
      refreshRows();
      return;
    }
    s.listKey = key;
    const fragment = document.createDocumentFragment();
    s.rowMap.clear();
    for (const app of visible) {
      const row = buildRow(app);
      s.rowMap.set(app.packageName, row);
      fragment.appendChild(row);
    }
    nodes.state.replaceChildren();
    nodes.list.replaceChildren(fragment);
    refreshRows();
    setText(nodes.meta, s.search || s.filter !== "all"
      ? `显示 ${visible.length} 个 · 共 ${s.sorted.length} 个`
      : `共 ${s.sorted.length} 个应用`);
    updateBar();
  }

  function renderAll() {
    paintNotices();
    renderCounts();
    updateControls();
    updateBar();
    renderList();
  }

  function syncSearchClear() {
    nodes.searchClear.hidden = nodes.search.value.length === 0;
  }

  function takeSearchFromInput() {
    if (s.searchTimer !== null) {
      clearTimeout(s.searchTimer);
      s.searchTimer = null;
    }
    s.searchRaw = nodes.search.value.trim();
    s.search = s.searchRaw.toLocaleLowerCase();
    syncSearchClear();
  }

  function clearFilters() {
    takeSearchFromInput();
    s.filter = "all";
    s.search = "";
    s.searchRaw = "";
    nodes.search.value = "";
    if (s.searchTimer !== null) {
      clearTimeout(s.searchTimer);
      s.searchTimer = null;
    }
    for (const button of nodes.filters) button.setAttribute("aria-pressed", button.dataset.appFilter === "all" ? "true" : "false");
    syncSearchClear();
    renderList();
    nodes.search.focus({ preventScroll: true });
  }

  function togglePackage(packageName) {
    if (s.saving || s.draft === null) return;
    if (s.draft.has(packageName)) s.draft.delete(packageName);
    else s.draft.add(packageName);
    refreshRow(packageName);
    updateBar();
  }

  function cleanMissingSelected() {
    if (s.saving || s.refreshing || s.draft === null) return;
    const installed = new Set(s.sorted.map((app) => app.packageName));
    let removed = 0;
    for (const pkg of Array.from(s.draft)) {
      if (!installed.has(pkg)) {
        s.draft.delete(pkg);
        removed += 1;
      }
    }
    if (!removed) return;
    refreshRows();
    updateBar();
    if (nodes.selectedHeading) nodes.selectedHeading.focus({ preventScroll: true });
    ctx.toast.info(`已从草稿移除 ${removed} 个已卸载应用，保存后生效。`);
  }

  function retryLoad() {
    s.loadError = null;
    s.refreshError = null;
    paintNotices();
    renderList();
    ctx.loadApps().catch(() => {});
  }

  async function runRefresh() {
    if (s.refreshing || s.saving || ctx.store.apps.loading) return;
    s.refreshing = true;
    s.refreshError = null;
    s.loadError = null;
    paintNotices();
    updateControls();
    if (!ctx.store.apps.loaded) renderList();
    try {
      await ctx.loadApps({ refresh: true });
    } catch (error) {
      if (ctx.store.apps.loaded) {
        s.refreshError = error;
        ctx.toast.error(`刷新应用目录失败：${describeError(error)}`);
        paintNotices();
      }
    } finally {
      s.refreshing = false;
      updateControls();
      updateBar();
      if (!ctx.store.apps.loaded) renderList();
    }
  }

  async function saveDraft() {
    if (s.saving || s.draft === null || !isDirty() || s.refreshing || ctx.store.apps.loading) return;
    takeSearchFromInput();
    renderList();
    const packages = Array.from(s.draft);
    s.saving = true;
    s.saveError = null;
    paintNotices();
    markBusy(nodes.save, true, "正在保存…");
    updateBar();
    updateControls();
    refreshRows();
    try {
      const result = await ctx.api.appsSet(packages);
      const saved = result && Array.isArray(result.selected)
        ? result.selected.filter((item) => typeof item === "string")
        : packages;
      s.baseline = new Set(saved);
      s.draft = new Set(saved);
      ctx.store.apps.selected = saved;
      s.saving = false;
      markBusy(nodes.save, false);
      ctx.toast.success(saved.length === 0
        ? "未选择应用，自动代理不会启动。"
        : "已保存，代理内核将按新列表重载。");
      paintNotices();
      updateBar();
      updateControls();
      refreshRows();
      ctx.refreshStatus().catch(() => {});
    } catch (error) {
      s.saving = false;
      s.saveError = error;
      markBusy(nodes.save, false);
      ctx.toast.error(`保存失败：${describeError(error)}`);
      paintNotices();
      updateBar();
      updateControls();
      refreshRows();
    }
  }

  function undoChanges() {
    if (s.saving || s.draft === null || !isDirty()) return;
    s.draft = new Set(s.baseline);
    s.saveError = null;
    paintNotices();
    updateBar();
    refreshRows();
  }

  // ---- events -------------------------------------------------------------
  nodes.search.addEventListener("input", () => {
    syncSearchClear();
    if (s.searchTimer !== null) clearTimeout(s.searchTimer);
    s.searchTimer = setTimeout(() => {
      s.searchTimer = null;
      s.searchRaw = nodes.search.value.trim();
      s.search = s.searchRaw.toLocaleLowerCase();
      renderList();
    }, SEARCH_DEBOUNCE_MS);
  });

  nodes.search.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && nodes.search.value) {
      event.preventDefault();
      nodes.search.value = "";
      takeSearchFromInput();
      renderList();
    }
  });

  nodes.searchClear.addEventListener("click", () => {
    nodes.search.value = "";
    takeSearchFromInput();
    renderList();
    nodes.search.focus({ preventScroll: true });
  });

  for (const button of nodes.filters) {
    button.addEventListener("click", () => {
      if (s.saving) return;
      takeSearchFromInput();
      s.filter = button.dataset.appFilter || "all";
      for (const other of nodes.filters) other.setAttribute("aria-pressed", other === button ? "true" : "false");
      renderList();
    });
  }

  nodes.refresh.addEventListener("click", () => { runRefresh(); });
  nodes.undo.addEventListener("click", undoChanges);
  nodes.save.addEventListener("click", () => { saveDraft(); });

  nodes.list.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest(".app-row") : null;
    if (!target || !nodes.list.contains(target)) return;
    const packageName = target.getAttribute("data-pkg");
    if (packageName) togglePackage(packageName);
  });

  nodes.selectedList.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest(".pick-chip-remove") : null;
    if (!target || !nodes.selectedList.contains(target)) return;
    const packageName = target.getAttribute("data-remove-pkg");
    if (!packageName || s.saving || s.draft === null || !s.draft.has(packageName)) return;
    const currentButtons = Array.from(nodes.selectedList.querySelectorAll(".pick-chip-remove"));
    const index = currentButtons.indexOf(target);
    s.draft.delete(packageName);
    refreshRow(packageName);
    updateBar();
    const nextButtons = Array.from(nodes.selectedList.querySelectorAll(".pick-chip-remove"));
    try {
      if (nextButtons.length) {
        nextButtons[Math.min(Math.max(index, 0), nextButtons.length - 1)].focus({ preventScroll: true });
      } else if (nodes.selectedHeading) {
        nodes.selectedHeading.focus({ preventScroll: true });
      }
    } catch (error) {
      /* focus restoration is best effort */
    }
  });

  nodes.selectedClean.addEventListener("click", cleanMissingSelected);

  // ---- store events -------------------------------------------------------
  ctx.bus.on("apps:loading", () => {
    if (!ctx.store.apps.loaded) s.loadError = null;
    updateControls();
    updateBar();
    renderList();
  });

  ctx.bus.on("apps:loaded", (data) => {
    s.dataRev += 1;
    s.loadError = null;
    s.refreshError = null;
    s.sorted = normalizePackages(ctx.store.apps.packages);
    s.catalogWarning = typeof data?.catalog_warning === "string" ? data.catalog_warning.trim() : "";
    s.catalogSource = typeof data?.catalog_source === "string" ? data.catalog_source : "";
    syncFromServer(ctx.store.apps.selected);
    renderAll();
  });

  ctx.bus.on("apps:error", ({ error }) => {
    if (!ctx.store.apps.loaded) {
      s.loadError = error;
      updateControls();
      renderList();
    }
  });

  syncSearchClear();
  renderAll();

  return {
    show() {
      if (!ctx.store.apps.loaded && !ctx.store.apps.loading) {
        s.loadError = null;
        renderList();
        updateControls();
        ctx.loadApps().catch(() => {});
      } else {
        renderAll();
      }
    },
    hide() {},
  };
}
