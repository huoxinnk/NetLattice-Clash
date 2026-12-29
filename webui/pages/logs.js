/*
 * logs.js — service.log / mihomo.log viewer.
 *
 * The API returns each log newest-first. This page reloads the log tail every
 * time it becomes visible (and on the manual refresh button); the 2 s status
 * poll never triggers log reads. "下载日志" asks the controller to write a
 * combined, redacted .log bundle into Downloads. Log text is written with
 * textContent; copy uses the Clipboard API when present.
 */

import { setText } from "../modules/dom.js";
import {
  initTabs,
  markBusy,
  renderNotices as renderNoticeHost,
} from "../modules/ui.js";
import { ApiError, describeError } from "../modules/bridge.js";
import { formatBytes, formatClock } from "../modules/format.js";

export function initLogsPage(ctx) {
  const nodes = {
    tabs: [document.getElementById("logs-tab-service"), document.getElementById("logs-tab-mihomo")],
    panels: [document.getElementById("logs-panel-service"), document.getElementById("logs-panel-mihomo")],
    service: document.getElementById("log-service"),
    mihomo: document.getElementById("log-mihomo"),
    pathService: document.getElementById("logs-path-service"),
    pathMihomo: document.getElementById("logs-path-mihomo"),
    copy: document.getElementById("logs-copy"),
    download: document.getElementById("logs-download"),
    refresh: document.getElementById("logs-refresh"),
    notices: document.getElementById("logs-notices"),
    foot: document.getElementById("logs-foot"),
  };

  const s = {
    data: null, // { service, mihomo, truncated }
    loaded: false,
    loading: false,
    error: null,
    fetchedAt: null,
    tab: "service",
    visible: false,
    exporting: false,
    exported: null, // { path, bytes, mock }
    exportError: null,
  };

  function activeText() {
    if (!s.loaded || !s.data) return "";
    return s.tab === "mihomo" ? s.data.mihomo : s.data.service;
  }

  function hasLogContent() {
    if (!s.loaded || !s.data) return false;
    return Boolean(String(s.data.service || "").trim() || String(s.data.mihomo || "").trim());
  }

  function statusLogPath(key, fallback) {
    const status = ctx.store.status;
    const logs = status && typeof status.logs === "object" && status.logs ? status.logs : null;
    const value = logs && typeof logs[key] === "string" ? logs[key] : "";
    return value || fallback;
  }

  function updatePaths() {
    setText(nodes.pathService, statusLogPath("service", "service.log"));
    setText(nodes.pathMihomo, statusLogPath("mihomo", "mihomo.log"));
  }

  function renderFoot() {
    const version = ctx.store.version || "v0.1.3";
    const fetched = s.fetchedAt ? ` · 上次获取 ${formatClock(s.fetchedAt)}` : "";
    setText(nodes.foot, `NetLattice Clash ${version} · 进入日志页自动刷新，不实时轮询 · 新日志在上${fetched}`);
  }

  function paintNotices() {
    const items = [];
    if (s.error) {
      items.push({
        tone: "danger",
        title: s.loaded ? "刷新日志失败" : "读取日志失败",
        text: `${describeError(s.error)}${s.loaded ? " 已保留上一次成功读取的内容。" : ""}`,
        dismissible: true,
        onDismiss: () => { s.error = null; paintNotices(); renderLogs(); renderControls(); },
        actions: [{ label: "重试", icon: "refresh", onClick: () => { loadLogs(); } }],
      });
    }
    if (s.exported) {
      const mock = s.exported.mock === true;
      items.push({
        tone: "success",
        title: mock ? "预览模式：已模拟保存日志" : "日志已保存到下载目录",
        text: mock
          ? `预览模式不会写入设备文件；真实设备会保存到 ${s.exported.path}（${formatBytes(s.exported.bytes)}）。`
          : `已导出服务日志与 Mihomo 日志（文件按时间顺序，URL/凭据已脱敏）：${s.exported.path}（${formatBytes(s.exported.bytes)}）。可在文件管理器的 Download/NetLattice-Clash 中查看。`,
        dismissible: true,
        onDismiss: () => { s.exported = null; paintNotices(); renderControls(); },
      });
    }
    if (s.exportError) {
      items.push({
        tone: "danger",
        title: "下载日志失败",
        text: describeError(s.exportError),
        dismissible: true,
        onDismiss: () => { s.exportError = null; paintNotices(); renderControls(); },
        actions: [{ label: "重试", icon: "refresh", onClick: () => { downloadLogs(); } }],
      });
    }
    if (s.data && s.data.truncated) {
      items.push({ tone: "info", text: "日志较多，仅显示最近约 200 行（每个文件最多 64 KiB）。" });
    }
    renderNoticeHost(nodes.notices, items);
  }

  function setLogView(element, content) {
    if (content === null || content === undefined) {
      setText(element, "正在读取日志…");
      element.classList.add("is-empty");
      return;
    }
    if (!content.trim()) {
      setText(element, "暂无日志");
      element.classList.add("is-empty");
      return;
    }
    setText(element, content);
    element.classList.remove("is-empty");
  }

  function renderLogs() {
    if (s.loaded && s.data) {
      setLogView(nodes.service, s.data.service);
      setLogView(nodes.mihomo, s.data.mihomo);
    } else if (s.error && !s.loading) {
      setLogView(nodes.service, null);
      setLogView(nodes.mihomo, null);
      setText(nodes.service, "暂时无法读取日志。");
      setText(nodes.mihomo, "暂时无法读取日志。");
      nodes.service.classList.add("is-empty");
      nodes.mihomo.classList.add("is-empty");
    } else {
      setLogView(nodes.service, null);
      setLogView(nodes.mihomo, null);
    }
  }

  function renderControls() {
    markBusy(nodes.refresh, s.loading, "正在读取…");
    markBusy(nodes.download, s.exporting, "正在下载…");
    nodes.refresh.disabled = s.loading;
    nodes.copy.disabled = s.loading || !activeText().trim();
    nodes.download.disabled = s.loading || s.exporting || !hasLogContent();
  }

  function renderAll() {
    updatePaths();
    renderFoot();
    paintNotices();
    renderLogs();
    renderControls();
  }

  async function loadLogs() {
    if (s.loading) return;
    s.loading = true;
    s.error = null;
    renderAll();
    try {
      const data = await ctx.api.logs();
      if (!data || typeof data !== "object") {
        throw new ApiError("invalid_response", "日志返回格式异常。", { kind: "protocol" });
      }
      s.data = {
        service: typeof data.service === "string" ? data.service : "",
        mihomo: typeof data.mihomo === "string" ? data.mihomo : "",
        truncated: data.truncated === true,
      };
      s.loaded = true;
      s.fetchedAt = new Date().toISOString();
    } catch (error) {
      s.error = error;
      ctx.toast.error(`读取日志失败：${describeError(error)}`);
    } finally {
      s.loading = false;
      renderAll();
    }
  }

  async function downloadLogs() {
    if (s.exporting) return;
    s.exporting = true;
    s.exportError = null;
    renderAll();
    try {
      const data = await ctx.api.exportLogs();
      if (!data || typeof data.path !== "string" || !data.path) {
        throw new ApiError("invalid_response", "日志导出返回格式异常。", { kind: "protocol" });
      }
      const bytes = Number(data.bytes);
      s.exported = {
        path: data.path,
        bytes: Number.isFinite(bytes) && bytes >= 0 ? bytes : 0,
        mock: data.mock === true,
      };
      ctx.toast.success(s.exported.mock ? "预览模式：已模拟保存日志。" : "日志已保存到下载目录。");
    } catch (error) {
      s.exported = null;
      s.exportError = error;
      ctx.toast.error(`下载日志失败：${describeError(error)}`);
    } finally {
      s.exporting = false;
      renderAll();
    }
  }

  async function copyCurrent() {
    const text = activeText();
    if (!text.trim()) {
      ctx.toast.info("当前没有可复制的日志。");
      return;
    }
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(text);
      ctx.toast.success("已复制当前日志。");
    } catch (error) {
      ctx.toast.error("无法自动复制，请长按日志区域选择文本后手动复制。");
    }
  }

  initTabs({
    tabs: nodes.tabs,
    panels: nodes.panels,
    initial: 0,
    onChange: (index) => {
      s.tab = index === 0 ? "service" : "mihomo";
      renderControls();
    },
  });

  nodes.refresh.addEventListener("click", () => { loadLogs(); });
  nodes.download.addEventListener("click", () => { downloadLogs(); });
  nodes.copy.addEventListener("click", () => { copyCurrent(); });

  ctx.bus.on("status", () => {
    updatePaths();
    renderFoot();
  });
  ctx.bus.on("status:error", () => {
    updatePaths();
    renderFoot();
  });

  renderAll();

  return {
    show() {
      s.visible = true;
      // Refresh on every entry into the logs page; there is no periodic poll.
      if (!s.loading) loadLogs();
      else renderAll();
    },
    hide() {
      s.visible = false;
    },
  };
}
