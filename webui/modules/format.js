/*
 * format.js — presentation helpers shared by pages and Node tests.
 * Pure functions only: no DOM, no clock side effects unless `now` is omitted.
 */

const URL_MAX_LENGTH = 8192;

/** Human readable byte size using binary units (1 KB = 1024 B). */
export function formatBytes(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const fixed = value >= 100 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, "");
  return `${fixed} ${units[unit]}`;
}

/** Collapse whitespace and cut a long string for compact surfaces (toasts). */
export function shorten(text, max = 160) {
  const flat = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(1, max - 1))}…`;
}

function parseTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return NaN;
  return Date.parse(value);
}

/** "刚刚", "12 秒前", "3 分钟前", "2 小时前", "4 天前". Unknown -> "未知". */
export function relativeTime(value, now = Date.now()) {
  const time = parseTimestamp(value);
  if (!Number.isFinite(time)) return "未知";
  const diff = now - time;
  if (diff < 5000) return "刚刚";
  if (diff < 60000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  return `${Math.floor(diff / 86400000)} 天前`;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

/** Local time "YYYY-MM-DD HH:mm". Unknown -> "未知". */
export function formatDateTime(value) {
  const time = parseTimestamp(value);
  if (!Number.isFinite(time)) return "未知";
  const date = new Date(time);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** Local clock "HH:mm:ss". Unknown -> "—". */
export function formatClock(value) {
  const time = typeof value === "number" ? value : parseTimestamp(value);
  if (!Number.isFinite(time)) return "—";
  const date = new Date(time);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/**
 * Basic client-side validation for the subscription URL field. The controller
 * still validates; this only avoids an obviously pointless command and keeps
 * the user's input when it is rejected. The URL is never logged or stored.
 */
export function validateSubscriptionUrl(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return { ok: false, value, message: "请输入订阅链接。" };
  if (value.length > URL_MAX_LENGTH) {
    return { ok: false, value, message: `订阅链接过长（最多 ${URL_MAX_LENGTH} 个字符）。` };
  }
  if (!/^https?:\/\//i.test(value)) {
    return { ok: false, value, message: "仅支持 http:// 或 https:// 开头的订阅链接。" };
  }
  try {
    const parsed = new URL(value);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      return { ok: false, value, message: "订阅链接格式不正确，请检查后重试。" };
    }
  } catch (error) {
    return { ok: false, value, message: "订阅链接格式不正确，请检查后重试。" };
  }
  return { ok: true, value, message: "" };
}

/** Positive ms delay badge bucket. */
export function delayTone(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return "timeout";
  if (milliseconds <= 200) return "good";
  if (milliseconds <= 600) return "fair";
  return "slow";
}
