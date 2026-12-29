/*
 * ui.js — shared UI primitives: button busy state, toast, notices, empty
 * states, accessible tabs and the confirmation modal. All content is built
 * from DOM nodes/textContent; nothing here interprets HTML strings.
 */

import { h, icon, clear } from "./dom.js";
import { shorten } from "./format.js";

/**
 * Toggle the visual busy state of a `.btn`. Callers remain responsible for
 * `disabled`. Buttons opt into a label slot with `[data-btn-label]`; the label
 * is restored automatically when busy ends.
 */
export function markBusy(button, busy, busyLabel = "") {
  if (!button) return;
  const label = button.querySelector("[data-btn-label]");
  if (busy) {
    if (label && !button.dataset.idleLabel) button.dataset.idleLabel = label.textContent;
    if (label && busyLabel) label.textContent = busyLabel;
    button.classList.add("is-busy");
    button.setAttribute("aria-busy", "true");
  } else {
    if (label && button.dataset.idleLabel) {
      label.textContent = button.dataset.idleLabel;
      delete button.dataset.idleLabel;
    }
    button.classList.remove("is-busy");
    button.removeAttribute("aria-busy");
  }
}

/** Fixed toast surface. `region` should be an empty aria-live container. */
export function createToaster(region) {
  let timer = null;
  let current = null;

  function dismiss() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (current) {
      current.remove();
      current = null;
    }
  }

  function show(message, tone = "info") {
    dismiss();
    const text = shorten(message, tone === "error" ? 190 : 170);
    if (!text || !region) return;
    const iconName = tone === "error" ? "alert" : tone === "success" ? "check" : "info";
    const close = h("button", {
      class: "toast-close",
      type: "button",
      attrs: { "aria-label": "关闭提示" },
      on: { click: dismiss },
    }, icon("x", 16));
    const node = h("div", { class: `toast toast--${tone}` },
      h("span", { class: "toast-icon" }, icon(iconName, 18)),
      h("p", { class: "toast-text", text }),
      close,
    );
    region.replaceChildren(node);
    current = node;
    timer = setTimeout(dismiss, tone === "error" ? 4200 : 2800);
  }

  return {
    success: (message) => show(message, "success"),
    error: (message) => show(message, "error"),
    info: (message) => show(message, "info"),
    dismiss,
  };
}

/** Build one inline notice block. Text is always rendered as text content. */
export function notice({ tone = "info", title = "", text = "", dismissible = false, onDismiss = null, actions = [] }) {
  const iconName = tone === "danger" || tone === "warning" ? "alert" : tone === "success" ? "check" : "info";
  const body = h("div", { class: "notice-body" },
    title ? h("p", { class: "notice-title", text: title }) : null,
    text ? h("p", { class: "notice-text", text }) : null,
    actions.length
      ? h("div", { class: "notice-actions" }, actions.map((action) => h("button", {
        class: `btn btn-compact ${action.kind === "primary" ? "btn-primary" : "btn-secondary"}`,
        type: "button",
        on: { click: action.onClick },
      }, action.icon ? icon(action.icon, 15) : null, h("span", {}, action.label))))
      : null,
  );
  const close = dismissible
    ? h("button", {
      class: "notice-close",
      type: "button",
      attrs: { "aria-label": "关闭提示" },
      on: { click: () => { if (typeof onDismiss === "function") onDismiss(); } },
    }, icon("x", 16))
    : null;
  return h("div", { class: `notice notice--${tone}`, attrs: { role: tone === "danger" ? "alert" : "status" } },
    h("span", { class: "notice-icon" }, icon(iconName, 18)),
    body,
    close,
  );
}

/** Replace a host's content with notices (or hide it when empty). */
export function renderNotices(host, items) {
  if (!host) return;
  clear(host);
  if (!items || items.length === 0) {
    host.hidden = true;
    return;
  }
  host.hidden = false;
  for (const item of items) host.appendChild(notice(item));
}

/** Standard centered empty / error state with optional action buttons. */
export function emptyState({ iconName = "info", title = "", text = "", actions = [] }) {
  return h("div", { class: "empty" },
    h("span", { class: "empty-icon" }, icon(iconName, 24)),
    title ? h("p", { class: "empty-title", text: title }) : null,
    text ? h("p", { class: "empty-text", text }) : null,
    actions.length
      ? h("div", { class: "empty-actions" }, actions.map((action) => h("button", {
        class: `btn ${action.kind === "primary" ? "btn-primary" : action.kind === "ghost" ? "btn-ghost" : "btn-secondary"}`,
        type: "button",
        on: { click: action.onClick },
      }, action.icon ? icon(action.icon, 17) : null, h("span", {}, action.label))))
      : null,
  );
}

/**
 * Wire a WAI-ARIA tablist with arrow/Home/End keyboard support. Panels are
 * toggled with the `hidden` attribute. `onChange` fires for user-driven
 * changes. Returns a controller for programmatic selection.
 */
export function initTabs({ tabs, panels, onChange = null, initial = 0 }) {
  const tabList = Array.from(tabs || []);
  const panelList = Array.from(panels || []);
  let currentIndex = -1;

  function select(index, { focus = false, notify = true } = {}) {
    if (!tabList.length) return;
    const next = Math.max(0, Math.min(tabList.length - 1, index));
    if (next === currentIndex) {
      if (focus) tabList[next].focus();
      return;
    }
    currentIndex = next;
    tabList.forEach((tab, position) => {
      const active = position === next;
      tab.setAttribute("aria-selected", active ? "true" : "false");
      tab.tabIndex = active ? 0 : -1;
    });
    panelList.forEach((panel, position) => {
      panel.hidden = position !== next;
    });
    if (notify && typeof onChange === "function") onChange(next);
    if (focus) tabList[next].focus();
  }

  tabList.forEach((tab, position) => {
    tab.addEventListener("click", () => select(position));
    tab.addEventListener("keydown", (event) => {
      let target = null;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") target = (position + 1) % tabList.length;
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") target = (position - 1 + tabList.length) % tabList.length;
      else if (event.key === "Home") target = 0;
      else if (event.key === "End") target = tabList.length - 1;
      if (target === null) return;
      event.preventDefault();
      select(target, { focus: true });
    });
  });

  select(initial, { notify: false });
  return {
    get index() { return currentIndex; },
    select: (index) => select(index, { notify: false }),
  };
}

let activeModal = null;

/**
 * Custom confirmation modal. Resolves true on confirm, false on cancel,
 * backdrop click, Escape, or if another modal is already open. Focus defaults
 * to the safe (cancel) action and Tab is trapped between the two buttons.
 */
export function openConfirmModal(root, options = {}) {
  if (!root || activeModal) return Promise.resolve(false);
  const {
    eyebrow = "CONFIRM · 请确认",
    title = "请确认",
    message = "",
    confirmLabel = "确认",
    cancelLabel = "取消",
    tone = "primary",
  } = options;

  return new Promise((resolve) => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let closed = false;

    const cancelButton = h("button", {
      class: "btn btn-secondary",
      type: "button",
      attrs: { "data-modal-cancel": "" },
    }, cancelLabel);
    const confirmButton = h("button", {
      class: `btn ${tone === "danger" ? "btn-danger" : "btn-primary"}`,
      type: "button",
      attrs: { "data-modal-confirm": "" },
    }, confirmLabel);
    const dialog = h("div", {
      class: "modal",
      attrs: { role: "dialog", "aria-modal": "true", "aria-labelledby": "modal-title", "aria-describedby": "modal-desc", tabindex: "-1" },
    },
      h("p", { class: "eyebrow" }, h("span", { class: "eyebrow-mark", attrs: { "aria-hidden": "true" } }), eyebrow),
      h("h2", { class: "modal-title", id: "modal-title", text: title }),
      h("p", { class: "modal-text", id: "modal-desc", text: message }),
      h("div", { class: "modal-actions" }, cancelButton, confirmButton),
    );

    function onKeydown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(false);
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [cancelButton, confirmButton];
      const index = focusable.indexOf(document.activeElement);
      let nextIndex;
      if (event.shiftKey) nextIndex = index <= 0 ? focusable.length - 1 : index - 1;
      else nextIndex = index === -1 || index === focusable.length - 1 ? 0 : index + 1;
      event.preventDefault();
      focusable[nextIndex].focus();
    }

    function close(result) {
      if (closed) return;
      closed = true;
      document.removeEventListener("keydown", onKeydown, true);
      root.hidden = true;
      clear(root);
      document.body.classList.remove("modal-open");
      activeModal = null;
      if (previousFocus && document.contains(previousFocus) && typeof previousFocus.focus === "function") {
        try {
          previousFocus.focus({ preventScroll: true });
        } catch (error) {
          /* focus restore is best effort */
        }
      }
      resolve(!!result);
    }

    const backdrop = h("div", { class: "modal-backdrop", on: { click: () => close(false) } });
    const layer = h("div", { class: "modal-layer" }, backdrop, dialog);

    cancelButton.addEventListener("click", () => close(false));
    confirmButton.addEventListener("click", () => close(true));

    activeModal = { close };
    root.replaceChildren(layer);
    root.hidden = false;
    document.body.classList.add("modal-open");
    document.addEventListener("keydown", onKeydown, true);
    cancelButton.focus({ preventScroll: true });
  });
}
