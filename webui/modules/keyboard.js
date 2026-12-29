/*
 * keyboard.js — keep the focused text field clear of the on-screen keyboard.
 *
 * Android WebViews are not consistent here: some resize the layout viewport
 * (the target device goes from 360x754 to 360x481 CSS px), some resize only
 * the visual viewport, and a floating or split IME may overlay without
 * reporting any usable size. We therefore:
 *   - take the smaller of innerHeight and visualViewport.height;
 *   - measure the sticky topbar and bottom action bar instead of hard-coding
 *     any device dimensions;
 *   - re-check on focus, window resize, visualViewport resize and orientation
 *     changes (all of which arrive as resize events);
 *   - only scroll when the focused field is outside the safe area, placing it
 *     in the middle of the space that remains above the keyboard.
 *
 * We do not keep a timer running: the user stays in control of scrolling after
 * the keyboard has settled.
 */

const TEXT_INPUT_TYPES = new Set(["text", "search", "url", "email", "tel", "number", "password"]);
const SAFE_MARGIN = 12;

/**
 * True for fields that summon a text keyboard. Buttons, checkboxes, radios,
 * file pickers, selects and hidden inputs must not trigger scrolling.
 */
export function isKeyboardField(element) {
  if (!element || element.nodeType !== 1) return false;
  if (element.disabled || element.readOnly) return false;
  if (element.isContentEditable) return true;
  const tag = String(element.tagName || "").toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag !== "INPUT") return false;
  const typeAttribute = typeof element.getAttribute === "function" ? element.getAttribute("type") : element.type;
  const type = String(typeAttribute || "text").toLowerCase();
  return TEXT_INPUT_TYPES.has(type);
}

/**
 * Height of the WebView area that is not covered by the keyboard. Using the
 * smaller of the two readings handles both layout-viewport resizing and
 * visual-viewport-only resizing. Falls back to innerHeight when
 * visualViewport is unavailable.
 */
export function keyboardViewportHeight(win) {
  if (!win) return 0;
  const heights = [];
  if (Number.isFinite(win.innerHeight) && win.innerHeight > 0) heights.push(win.innerHeight);
  const visual = win.visualViewport;
  if (visual && Number.isFinite(visual.height) && visual.height > 0) heights.push(visual.height);
  return heights.length ? Math.min(...heights) : 0;
}

/**
 * Vertical scroll delta (positive scrolls down) that brings the field into the
 * unobstructed part of the viewport. Returns 0 when the field is already fully
 * visible, so this is safe to call repeatedly.
 *
 * topInset        bottom edge of sticky top chrome, in viewport px
 * bottomObstruction top edge of a sticky bottom bar, in viewport px
 */
export function keyboardScrollDelta({
  fieldTop,
  fieldBottom,
  viewportHeight,
  topInset = 0,
  bottomObstruction = null,
  margin = SAFE_MARGIN,
}) {
  const numeric = [fieldTop, fieldBottom, viewportHeight, topInset];
  if (!numeric.every(Number.isFinite)) return 0;
  if (viewportHeight <= 0 || topInset < 0 || margin < 0) return 0;
  const fieldHeight = fieldBottom - fieldTop;
  if (fieldHeight <= 0) return 0;
  const safeTop = topInset + margin;
  const bottomEdge = Number.isFinite(bottomObstruction) ? Math.min(viewportHeight, bottomObstruction) : viewportHeight;
  const safeBottom = bottomEdge - margin;
  if (safeBottom <= safeTop) return 0;
  if (fieldTop >= safeTop && fieldBottom <= safeBottom) return 0;
  const available = safeBottom - safeTop;
  if (fieldHeight >= available) {
    // Tall fields (e.g. the YAML textarea) cannot fit completely. Keep the top
    // of the field below the header so the caret/start is reachable and the
    // field itself can scroll internally.
    return fieldTop - safeTop;
  }
  const centeredTop = safeTop + (available - fieldHeight) / 2;
  return fieldTop - centeredTop;
}

/**
 * Install focus/resize listeners. Returns a cleanup function.
 */
export function initKeyboardAvoidance({ doc = document, win = window } = {}) {
  if (!doc || !win) return () => {};

  let frame = 0;
  let timers = [];

  const cancelPending = () => {
    if (frame && typeof win.cancelAnimationFrame === "function") win.cancelAnimationFrame(frame);
    frame = 0;
    for (const timer of timers) win.clearTimeout(timer);
    timers = [];
  };

  const ensureVisible = () => {
    const active = doc.activeElement;
    if (!isKeyboardField(active) || active.isConnected === false) return;
    if (typeof active.getBoundingClientRect !== "function") return;
    const rect = active.getBoundingClientRect();
    const viewportHeight = keyboardViewportHeight(win);
    if (!rect || viewportHeight <= 0 || (rect.width === 0 && rect.height === 0)) return;
    const topbar = doc.querySelector(".topbar");
    const topbarRect = topbar && typeof topbar.getBoundingClientRect === "function" ? topbar.getBoundingClientRect() : null;
    const topInset = topbarRect ? Math.max(0, topbarRect.bottom) : 0;
    let bottomObstruction = null;
    const appsBar = doc.querySelector(".apps-bar");
    if (appsBar && typeof appsBar.getBoundingClientRect === "function") {
      const barRect = appsBar.getBoundingClientRect();
      if (barRect.height > 0 && barRect.top > 0 && barRect.top < viewportHeight) bottomObstruction = barRect.top;
    }
    const delta = keyboardScrollDelta({
      fieldTop: rect.top,
      fieldBottom: rect.bottom,
      viewportHeight,
      topInset,
      bottomObstruction,
    });
    if (Math.abs(delta) < 1) return;
    if (typeof win.scrollBy === "function") {
      win.scrollBy(0, delta);
    } else if (typeof win.scrollTo === "function") {
      win.scrollTo(win.scrollX || 0, (win.scrollY || 0) + delta);
    }
  };

  const schedule = () => {
    cancelPending();
    const runNow = () => {
      frame = 0;
      ensureVisible();
    };
    if (typeof win.requestAnimationFrame === "function") frame = win.requestAnimationFrame(runNow);
    else runNow();
    // The keyboard animation can finish after the focus event; the resize
    // handler usually fires too, but these short follow-ups make focus from
    // code/accessibility reliable as well.
    timers = [120, 320].map((delay) => win.setTimeout(ensureVisible, delay));
  };

  const onFocusIn = (event) => {
    if (isKeyboardField(event.target)) schedule();
  };
  const onResize = () => schedule();
  const onFocusOut = () => cancelPending();

  doc.addEventListener("focusin", onFocusIn);
  doc.addEventListener("focusout", onFocusOut);
  win.addEventListener("resize", onResize);
  const visual = win.visualViewport;
  if (visual && typeof visual.addEventListener === "function") visual.addEventListener("resize", onResize);

  return () => {
    cancelPending();
    doc.removeEventListener("focusin", onFocusIn);
    doc.removeEventListener("focusout", onFocusOut);
    win.removeEventListener("resize", onResize);
    if (visual && typeof visual.removeEventListener === "function") visual.removeEventListener("resize", onResize);
  };
}
