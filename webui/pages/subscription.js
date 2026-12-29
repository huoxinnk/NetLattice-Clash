/*
 * subscription.js — current source card, URL import / refresh, and local YAML
 * import of a file or pasted text through chunked Base64 uploads.
 *
 * Security: the subscription URL never leaves the input/command path. It is
 * not stored in localStorage, never logged, never echoed back after a
 * successful import, and only host/file/label metadata from the controller is
 * rendered in the source card.
 */

import { h, icon, clear, setText } from "../modules/dom.js";
import {
  emptyState,
  initTabs,
  markBusy,
  renderNotices as renderNoticeHost,
} from "../modules/ui.js";
import { ApiError, describeError } from "../modules/bridge.js";
import { MAX_UPLOAD_BYTES, utf8Bytes, utf8ByteLength } from "../modules/bytes.js";
import { formatBytes, formatDateTime, relativeTime, validateSubscriptionUrl } from "../modules/format.js";
import { uploadYaml } from "../modules/upload.js";

function asObject(value) {
  return value && typeof value === "object" ? value : {};
}

function asString(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function initSubscriptionPage(ctx) {
  const nodes = {
    sourceActions: document.getElementById("source-actions"),
    sourceBody: document.getElementById("source-body"),
    sourceError: document.getElementById("source-error"),
    importTabs: [document.getElementById("import-tab-url"), document.getElementById("import-tab-file")],
    importPanels: [document.getElementById("import-panel-url"), document.getElementById("import-panel-file")],
    urlForm: document.getElementById("url-form"),
    urlInput: document.getElementById("sub-url"),
    uaInput: document.getElementById("sub-ua"),
    urlError: document.getElementById("url-error"),
    urlSubmit: document.getElementById("url-submit"),
    urlStatus: document.getElementById("url-status"),
    fileInput: document.getElementById("yaml-file"),
    fileSelected: document.getElementById("file-selected"),
    fileName: document.getElementById("file-name"),
    fileSize: document.getElementById("file-size"),
    fileRemove: document.getElementById("file-remove"),
    fileError: document.getElementById("file-error"),
    fileSubmit: document.getElementById("file-submit"),
    pasteDetails: document.getElementById("paste-details"),
    yamlText: document.getElementById("yaml-text"),
    yamlTextMeta: document.getElementById("yaml-text-meta"),
    pasteSubmit: document.getElementById("paste-submit"),
    uploadProgress: document.getElementById("upload-progress"),
    uploadStage: document.getElementById("upload-stage"),
    uploadPercent: document.getElementById("upload-percent"),
    uploadBar: document.getElementById("upload-bar"),
    uploadDetail: document.getElementById("upload-detail"),
    uploadCancel: document.getElementById("upload-cancel"),
  };

  const s = {
    importTab: "url",
    configured: false,
    updateBusy: false,
    updateError: null,
    urlBusy: false,
    fileBusy: false,
    selectedFile: null,
    urlNotice: null, // { tone, text }
    localNotice: null, // { tone, text } — shared by file picker and paste
    uploadOrigin: null, // "file" | "paste"
    cancelRequested: false,
  };

  let lastSourceSig = "";

  // ---- current source -----------------------------------------------------
  function applySourceResult(result) {
    if (!result || typeof result !== "object" || !ctx.store.status) return;
    if (result.configured === true) {
      const status = ctx.store.status;
      status.source = {
        configured: true,
        type: typeof result.type === "string" ? result.type : "",
        label: typeof result.label === "string" ? result.label : "",
        host: typeof result.host === "string" ? result.host : "",
        file_name: typeof result.file_name === "string" ? result.file_name : "",
        updated_at: typeof result.updated_at === "string" ? result.updated_at : null,
      };
      if (typeof result.selected_proxy === "string") status.selected_proxy = result.selected_proxy;
    }
    renderSource();
  }

  function renderSourceActions(showUpdate) {
    clear(nodes.sourceActions);
    if (!showUpdate) return;
    const anyBusy = s.urlBusy || s.fileBusy || s.updateBusy;
    const button = h("button", {
      class: `btn btn-secondary${s.updateBusy ? " is-busy" : ""}`,
      type: "button",
      id: "sub-update",
      disabled: anyBusy,
      attrs: s.updateBusy ? { "aria-busy": "true" } : {},
    },
      h("span", { class: "btn-icon" }, icon("refresh", 17)),
      h("span", { attrs: { "data-btn-label": "" }, text: s.updateBusy ? "正在更新…" : "更新订阅" }),
    );
    button.addEventListener("click", () => { updateSubscription(); });
    nodes.sourceActions.appendChild(button);
  }

  function renderSource() {
    const status = ctx.store.status;
    const source = status ? asObject(status.source) : {};
    const engine = status ? asObject(status.engine) : {};
    const statusError = ctx.store.statusError;
    const sig = JSON.stringify([
      status ? 1 : 0,
      statusError ? asString(statusError.message) : "",
      source.configured === true,
      asString(source.type),
      asString(source.label),
      asString(source.host),
      asString(source.file_name),
      asString(source.updated_at),
      asString(source.updated_at) ? relativeTime(source.updated_at) : "",
      status ? asString(status.selected_proxy) : "",
      asString(engine.effective_proxy),
      s.updateBusy,
      s.updateError ? asString(s.updateError.message) : "",
    ]);
    if (sig === lastSourceSig) return;
    lastSourceSig = sig;

    const configured = !!source.configured;
    s.configured = configured;
    renderSourceActions(configured && source.type === "url");
    renderNoticeHost(nodes.sourceError, s.updateError
      ? [{
        tone: "danger",
        title: "更新订阅失败",
        text: `${describeError(s.updateError)} 当前配置保持不变。`,
        dismissible: true,
        onDismiss: () => { s.updateError = null; renderSource(); },
      }]
      : []);

    if (!status) {
      if (statusError) {
        nodes.sourceBody.replaceChildren(emptyState({
          iconName: "alert",
          title: "暂时无法读取当前配置",
          text: "运行状态读取失败，请稍后重试；当前配置未被修改。",
          actions: [{ label: "重试", icon: "refresh", kind: "primary", onClick: () => { ctx.refreshStatus().catch(() => {}); } }],
        }));
      } else {
        nodes.sourceBody.replaceChildren(h("div", { class: "source-skeleton", attrs: { "aria-hidden": "true" } },
          h("span", { class: "skeleton skeleton-title" }),
          h("span", { class: "skeleton skeleton-sub" }),
        ));
      }
      return;
    }

    if (!configured) {
      nodes.sourceBody.replaceChildren(emptyState({
        iconName: "link",
        title: "还没有 Clash 配置",
        text: "在下方粘贴订阅链接，或上传本地 Clash YAML 文件开始。导入成功后，这里会显示来源、更新时间与当前出口。",
      }));
      return;
    }

    const type = asString(source.type);
    const typeLabel = type === "url" ? "订阅链接" : type === "file" ? "本地 YAML" : "当前配置";
    const label = asString(source.label) || typeLabel;
    const badge = type === "url" ? "URL" : type === "file" ? "FILE" : "CONFIG";
    const detail = asString(source.host) || asString(source.file_name) || "—";
    const updatedAt = asString(source.updated_at);
    const updatedValid = updatedAt !== "" && Number.isFinite(Date.parse(updatedAt));
    const selectedProxy = asString(status.selected_proxy) || asString(source.selected_proxy) || "未选择";
    const effective = asString(engine.effective_proxy);
    const exitSub = effective && effective !== selectedProxy ? `实际出口：${effective}` : "GLOBAL 已保存选择";

    const grid = h("dl", { class: "source-grid" },
      h("div", { class: "source-item" },
        h("dt", { class: "fact-label", text: "来源" }),
        h("dd", { class: "source-value" },
          h("span", { class: "source-label", text: label }),
          h("span", { class: "badge", text: badge }),
        ),
        h("p", { class: "source-sub", text: detail, attrs: { title: detail } }),
      ),
      h("div", { class: "source-item" },
        h("dt", { class: "fact-label", text: "更新时间" }),
        h("dd", { class: "source-value" },
          h("time", { text: updatedValid ? formatDateTime(updatedAt) : "未知", attrs: updatedValid ? { datetime: updatedAt } : {} }),
        ),
        h("p", { class: "source-sub", text: updatedValid ? relativeTime(updatedAt) : "暂无记录" }),
      ),
      h("div", { class: "source-item" },
        h("dt", { class: "fact-label", text: "当前出口" }),
        h("dd", { class: "source-value", text: selectedProxy, attrs: selectedProxy.length > 16 ? { title: selectedProxy } : {} }),
        h("p", { class: "source-sub", text: exitSub }),
      ),
    );
    const fragment = document.createDocumentFragment();
    fragment.appendChild(grid);
    if (type !== "url") {
      fragment.appendChild(h("p", { class: "panel-hint source-note", text: "本地配置不会自动更新；需要更新时请重新导入 YAML。" }));
    }
    nodes.sourceBody.replaceChildren(fragment);
  }

  async function updateSubscription() {
    if (s.urlBusy || s.fileBusy || s.updateBusy) return;
    s.updateBusy = true;
    s.updateError = null;
    renderSource();
    syncControls();
    try {
      const result = await ctx.api.subscriptionUpdate();
      applySourceResult(result);
      ctx.toast.success("订阅已更新并启用。");
      ctx.bus.emit("config:changed", result);
      renderSource();
      ctx.refreshStatus().catch(() => {});
    } catch (error) {
      s.updateError = error;
      ctx.toast.error(`更新订阅失败：${describeError(error)}`);
      renderSource();
    } finally {
      s.updateBusy = false;
      renderSource();
      syncControls();
    }
  }

  // ---- form notices -------------------------------------------------------
  function paintUrlNotice() {
    renderNoticeHost(nodes.urlError, s.urlNotice
      ? [{
        tone: s.urlNotice.tone,
        text: s.urlNotice.text,
        dismissible: true,
        onDismiss: () => { s.urlNotice = null; paintUrlNotice(); },
      }]
      : []);
  }

  function paintLocalNotice() {
    renderNoticeHost(nodes.fileError, s.localNotice
      ? [{
        tone: s.localNotice.tone,
        text: s.localNotice.text,
        dismissible: true,
        onDismiss: () => { s.localNotice = null; paintLocalNotice(); },
      }]
      : []);
  }

  // ---- import controls ----------------------------------------------------
  function syncControls() {
    const anyBusy = s.urlBusy || s.fileBusy || s.updateBusy;
    nodes.urlInput.disabled = anyBusy;
    nodes.uaInput.disabled = anyBusy;
    nodes.urlSubmit.disabled = anyBusy;
    nodes.fileInput.disabled = anyBusy;
    nodes.fileRemove.disabled = anyBusy;
    nodes.pasteSubmit.disabled = anyBusy;
    nodes.yamlText.disabled = anyBusy;
    nodes.fileSubmit.disabled = anyBusy || !s.selectedFile;
    for (const tab of nodes.importTabs) tab.disabled = anyBusy;
    const updateButton = document.getElementById("sub-update");
    if (updateButton) updateButton.disabled = anyBusy;
  }

  function confirmReplace(kindLabel) {
    return ctx.confirm({
      eyebrow: "REPLACE · 替换配置",
      title: "替换当前配置？",
      message: `导入${kindLabel}后会替换当前配置；若内核正在运行，会重启内核。当前订阅来源将被新的 YAML 覆盖。如果校验失败，当前配置保持不变。`,
      confirmLabel: "替换并导入",
      cancelLabel: "取消",
      tone: "danger",
    });
  }

  // ---- URL import ---------------------------------------------------------
  async function importFromUrl() {
    const validation = validateSubscriptionUrl(nodes.urlInput.value);
    if (!validation.ok) {
      s.urlNotice = { tone: "danger", text: validation.message };
      paintUrlNotice();
      nodes.urlInput.focus({ preventScroll: true });
      return;
    }
    const url = validation.value;
    const userAgent = nodes.uaInput.value.trim();
    if (s.urlBusy || s.fileBusy || s.updateBusy) return;
    if (s.configured) {
      const confirmed = await confirmReplace("订阅");
      if (!confirmed) return;
      if (s.urlBusy || s.fileBusy || s.updateBusy) return;
    }

    s.urlNotice = null;
    paintUrlNotice();
    s.urlBusy = true;
    markBusy(nodes.urlSubmit, true, "正在下载并校验…");
    setText(nodes.urlStatus, "正在下载并校验订阅，最长约 90 秒，请保持页面打开…");
    nodes.urlStatus.hidden = false;
    nodes.urlStatus.classList.add("is-loading");
    syncControls();
    try {
      const result = await ctx.api.importUrl(url, userAgent);
      nodes.urlInput.value = "";
      nodes.uaInput.value = "";
      applySourceResult(result);
      ctx.toast.success("订阅已导入并启用。");
      ctx.bus.emit("config:changed", result);
      renderSource();
      ctx.refreshStatus().catch(() => {});
    } catch (error) {
      const message = describeError(error, "导入失败，请检查订阅链接后重试。");
      s.urlNotice = { tone: "danger", text: `${message} 当前配置保持不变。` };
      paintUrlNotice();
      ctx.toast.error(`导入失败：${message}`);
    } finally {
      s.urlBusy = false;
      nodes.urlStatus.hidden = true;
      nodes.urlStatus.classList.remove("is-loading");
      setText(nodes.urlStatus, "");
      markBusy(nodes.urlSubmit, false);
      syncControls();
    }
  }

  // ---- local file / paste -------------------------------------------------
  function updatePasteMeta() {
    const text = nodes.yamlText.value;
    const bytes = utf8ByteLength(text);
    const over = bytes > MAX_UPLOAD_BYTES;
    nodes.yamlTextMeta.classList.toggle("is-over", over);
    setText(nodes.yamlTextMeta, `${text.length.toLocaleString("zh-CN")} 字符 · ${formatBytes(bytes)}${over ? " · 超过 8 MiB" : ""}`);
  }

  function clearSelectedFile() {
    s.selectedFile = null;
    nodes.fileInput.value = "";
    nodes.fileSelected.hidden = true;
    setText(nodes.fileName, "");
    setText(nodes.fileSize, "");
    nodes.fileName.removeAttribute("title");
    syncControls();
  }

  function renderSelectedFile() {
    const file = s.selectedFile;
    if (!file) {
      nodes.fileSelected.hidden = true;
      setText(nodes.fileName, "");
      setText(nodes.fileSize, "");
      nodes.fileName.removeAttribute("title");
      return;
    }
    nodes.fileSelected.hidden = false;
    setText(nodes.fileName, file.name || "config.yaml");
    nodes.fileName.title = file.name || "config.yaml";
    setText(nodes.fileSize, `${formatBytes(file.size)} · ${file.size.toLocaleString("zh-CN")} 字节`);
  }

  function pickFile(file) {
    if (s.fileBusy || s.urlBusy || s.updateBusy) return;
    s.localNotice = null;
    paintLocalNotice();
    if (!file) {
      clearSelectedFile();
      return;
    }
    if (file.size === 0) {
      clearSelectedFile();
      nodes.fileInput.value = "";
      s.localNotice = { tone: "danger", text: "文件为空，请选择有效的 Clash YAML。" };
      paintLocalNotice();
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      clearSelectedFile();
      nodes.fileInput.value = "";
      s.localNotice = { tone: "danger", text: `文件超过 8 MiB 上限（当前 ${formatBytes(file.size)}）。` };
      paintLocalNotice();
      return;
    }
    s.selectedFile = file;
    renderSelectedFile();
    syncControls();
  }

  function setProgress(progress) {
    const total = Number(progress.total) || 0;
    let percent = 0;
    if (progress.phase === "done" || progress.phase === "validating") percent = 100;
    else if (total > 0) percent = Math.max(0, Math.min(100, Math.round((Number(progress.sent) / total) * 100)));
    nodes.uploadBar.value = percent;
    setText(nodes.uploadPercent, `${percent}%`);
    if (progress.phase === "uploading") {
      setText(nodes.uploadStage, "正在上传 YAML…");
      setText(nodes.uploadDetail, `第 ${progress.chunkIndex}/${progress.chunkCount} 块 · ${formatBytes(Number(progress.sent) || 0)} / ${formatBytes(total)} · 每块 ≤ 48 KiB 原始字节`);
      nodes.uploadCancel.hidden = false;
    } else if (progress.phase === "validating") {
      setText(nodes.uploadStage, "正在校验并启用配置…");
      setText(nodes.uploadDetail, "内核校验可能需要几秒；完成后会自动刷新状态。");
      nodes.uploadCancel.hidden = true;
    } else if (progress.phase === "done") {
      setText(nodes.uploadStage, "上传完成");
      setText(nodes.uploadDetail, `共 ${formatBytes(total)}，正在刷新状态…`);
      nodes.uploadCancel.hidden = true;
    } else {
      setText(nodes.uploadStage, "准备上传…");
      setText(nodes.uploadDetail, s.uploadOrigin === "paste" ? "正在按 UTF-8 编码粘贴文本…" : "正在读取本地文件…");
      nodes.uploadCancel.hidden = true;
    }
  }

  function beginUploadState(origin) {
    s.fileBusy = true;
    s.uploadOrigin = origin;
    s.cancelRequested = false;
    nodes.uploadProgress.hidden = false;
    nodes.uploadCancel.disabled = false;
    nodes.uploadCancel.hidden = true;
    setProgress({ phase: "preparing", sent: 0, total: 0, chunkIndex: 0, chunkCount: 0 });
    markBusy(origin === "paste" ? nodes.pasteSubmit : nodes.fileSubmit, true, "正在上传…");
    syncControls();
  }

  function endUploadState() {
    s.fileBusy = false;
    s.uploadOrigin = null;
    s.cancelRequested = false;
    nodes.uploadProgress.hidden = true;
    nodes.uploadCancel.hidden = true;
    nodes.uploadCancel.disabled = false;
    markBusy(nodes.fileSubmit, false);
    markBusy(nodes.pasteSubmit, false);
    syncControls();
  }

  function handleUploadSuccess(origin, result) {
    s.selectedFile = null;
    nodes.fileInput.value = "";
    nodes.fileSelected.hidden = true;
    setText(nodes.fileName, "");
    setText(nodes.fileSize, "");
    nodes.fileName.removeAttribute("title");
    nodes.yamlText.value = "";
    updatePasteMeta();
    s.localNotice = null;
    paintLocalNotice();
    applySourceResult(result);
    ctx.toast.success(origin === "paste" ? "粘贴的 YAML 已导入并启用。" : "本地 YAML 已导入并启用。");
    ctx.bus.emit("config:changed", result);
    renderSource();
    ctx.refreshStatus().catch(() => {});
  }

  function handleUploadFailure(origin, error) {
    if (error instanceof ApiError && error.code === "cancelled") {
      s.localNotice = { tone: "info", text: "已取消上传，当前配置未更改。" };
      paintLocalNotice();
      ctx.toast.info("已取消上传。");
      return;
    }
    const message = describeError(error, "导入失败，请检查 YAML 内容后重试。");
    s.localNotice = { tone: "danger", text: message };
    paintLocalNotice();
    ctx.toast.error(`导入失败：${message}`);
  }

  async function performUpload(origin, bytesFactory, fileName) {
    beginUploadState(origin);
    try {
      const bytes = await bytesFactory();
      const result = await uploadYaml({
        api: ctx.api,
        bytes,
        fileName,
        shouldCancel: () => s.cancelRequested,
        onProgress: (progress) => { if (s.fileBusy) setProgress(progress); },
      });
      handleUploadSuccess(origin, result);
    } catch (error) {
      handleUploadFailure(origin, error);
    } finally {
      endUploadState();
    }
  }

  async function startFileUpload() {
    if (s.urlBusy || s.fileBusy || s.updateBusy) return;
    const file = s.selectedFile;
    if (!file) {
      s.localNotice = { tone: "danger", text: "请先选择 YAML 文件。" };
      paintLocalNotice();
      return;
    }
    if (file.size === 0) {
      s.localNotice = { tone: "danger", text: "文件为空，无法上传。" };
      paintLocalNotice();
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      s.localNotice = { tone: "danger", text: `文件超过 8 MiB 上限（当前 ${formatBytes(file.size)}）。` };
      paintLocalNotice();
      return;
    }
    if (s.configured) {
      const confirmed = await confirmReplace("本地 YAML");
      if (!confirmed) return;
      if (s.urlBusy || s.fileBusy || s.updateBusy) return;
    }
    s.localNotice = null;
    paintLocalNotice();
    const fileName = file.name || "config.yaml";
    await performUpload("file", async () => {
      try {
        const buffer = await file.arrayBuffer();
        return new Uint8Array(buffer);
      } catch (error) {
        throw new ApiError("file_read_failed", "无法读取所选文件，请重试或更换文件。", { kind: "client" });
      }
    }, fileName);
  }

  async function startPasteUpload() {
    if (s.urlBusy || s.fileBusy || s.updateBusy) return;
    const text = nodes.yamlText.value;
    if (!text.trim()) {
      s.localNotice = { tone: "danger", text: "请先粘贴 Clash YAML 内容。" };
      paintLocalNotice();
      nodes.yamlText.focus({ preventScroll: true });
      return;
    }
    const bytes = utf8Bytes(text);
    if (bytes.byteLength > MAX_UPLOAD_BYTES) {
      s.localNotice = { tone: "danger", text: `粘贴内容为 ${formatBytes(bytes.byteLength)}，超过 8 MiB 上限。` };
      paintLocalNotice();
      return;
    }
    if (s.configured) {
      const confirmed = await confirmReplace("粘贴的 YAML");
      if (!confirmed) return;
      if (s.urlBusy || s.fileBusy || s.updateBusy) return;
    }
    s.localNotice = null;
    paintLocalNotice();
    await performUpload("paste", async () => bytes, "pasted-config.yaml");
  }

  // ---- events -------------------------------------------------------------
  const tabs = initTabs({
    tabs: nodes.importTabs,
    panels: nodes.importPanels,
    initial: 0,
    onChange: (index) => { s.importTab = index === 0 ? "url" : "file"; },
  });
  void tabs;

  nodes.urlForm.addEventListener("submit", (event) => {
    event.preventDefault();
    importFromUrl();
  });

  nodes.urlInput.addEventListener("input", () => {
    if (s.urlNotice) {
      s.urlNotice = null;
      paintUrlNotice();
    }
  });
  nodes.uaInput.addEventListener("input", () => {
    if (s.urlNotice) {
      s.urlNotice = null;
      paintUrlNotice();
    }
  });

  nodes.fileInput.addEventListener("change", () => {
    const file = nodes.fileInput.files && nodes.fileInput.files[0] ? nodes.fileInput.files[0] : null;
    pickFile(file);
  });

  nodes.fileRemove.addEventListener("click", () => {
    if (s.fileBusy || s.urlBusy || s.updateBusy) return;
    s.localNotice = null;
    paintLocalNotice();
    clearSelectedFile();
    nodes.fileInput.focus({ preventScroll: true });
  });

  nodes.fileSubmit.addEventListener("click", () => { startFileUpload(); });
  nodes.pasteSubmit.addEventListener("click", () => { startPasteUpload(); });

  nodes.yamlText.addEventListener("input", () => {
    updatePasteMeta();
    if (s.localNotice) {
      s.localNotice = null;
      paintLocalNotice();
    }
  });

  nodes.uploadCancel.addEventListener("click", () => {
    if (!s.fileBusy || s.uploadOrigin === null) return;
    s.cancelRequested = true;
    nodes.uploadCancel.disabled = true;
    setText(nodes.uploadStage, "正在取消上传…");
  });

  ctx.bus.on("status", renderSource);
  ctx.bus.on("status:error", renderSource);

  // ---- boot page ----------------------------------------------------------
  renderSource();
  updatePasteMeta();
  syncControls();

  return {
    show() {},
    hide() {},
  };
}
