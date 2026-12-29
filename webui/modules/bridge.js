/*
 * bridge.js — KernelSU `window.ksu.exec` Promise wrapper + API client.
 *
 * Contract (docs/ui-api.md): exec(command, optionsJson, callbackName) and the
 * callback receives (errno, stdout, stderr). stdout is one line of JSON:
 *   {"ok":true,"data":{...}}  or  {"ok":false,"error":{"code","message"}}
 * Error messages from the controller are already user-facing Chinese text.
 * stderr is diagnostic only and is never displayed or logged.
 */

import { bytesToBase64, utf8ToBase64 } from "./bytes.js";

export const COMMAND_PREFIX = "/data/adb/modules/netlattice_clash/bin/netlattice-clash ui";
export const EXEC_OPTIONS = JSON.stringify({ cwd: "/" });

export class ApiError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = "ApiError";
    this.code = typeof code === "string" && code ? code : "unknown_error";
    this.exitCode = options.exitCode === undefined ? null : options.exitCode;
    this.kind = options.kind || "api";
  }
}

/** User-facing message for an error thrown by the bridge/upload helpers. */
export function describeError(error, fallback = "操作失败，请稍后重试。") {
  if (error instanceof ApiError && typeof error.message === "string" && error.message) return error.message;
  return fallback;
}

/**
 * Build the exact command string. Arguments are Base64 (or the upload id from
 * the controller), so no shell quoting is needed. A single empty argument
 * (e.g. clearing the app list) becomes the controller's "no argument" case.
 */
export function buildCommand(subcommand, args = []) {
  const base = `${COMMAND_PREFIX} ${subcommand}`;
  return args.length ? `${base} ${args.join(" ")}` : base;
}

function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    return undefined;
  }
}

/**
 * Turn one callback result into data or an ApiError. Parsing stdout comes
 * first, even when errno is non-zero: controller error messages win.
 */
export function parseResult(errno, stdout, stderr = "") {
  // `stderr` is intentionally ignored: diagnostics only, never the user-facing message.
  void stderr;
  const exitCode = Number(errno);
  const exitKnown = Number.isFinite(exitCode);
  const text = typeof stdout === "string" ? stdout.trim() : "";
  let envelope = text ? tryParseJson(text) : undefined;
  if (envelope === undefined && text) {
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const parsed = tryParseJson(lines[index]);
      if (parsed !== undefined) {
        envelope = parsed;
        break;
      }
    }
  }

  if (envelope && typeof envelope === "object" && envelope.ok === false) {
    const detail = envelope.error && typeof envelope.error === "object" ? envelope.error : {};
    const code = typeof detail.code === "string" && detail.code ? detail.code : "command_failed";
    const message = typeof detail.message === "string" && detail.message.trim()
      ? detail.message.trim()
      : `命令执行失败（退出码 ${exitKnown ? exitCode : "未知"}）`;
    throw new ApiError(code, message, { exitCode: exitKnown ? exitCode : null, kind: "controller" });
  }

  if (!exitKnown || exitCode !== 0) {
    throw new ApiError(
      "command_failed",
      `命令执行失败（退出码 ${exitKnown ? exitCode : "未知"}）`,
      { exitCode: exitKnown ? exitCode : null, kind: "process" },
    );
  }

  if (!envelope || typeof envelope !== "object" || envelope.ok !== true
    || !Object.prototype.hasOwnProperty.call(envelope, "data")) {
    throw new ApiError("invalid_response", "控制器返回了无法解析的结果。", { exitCode, kind: "protocol" });
  }
  return envelope.data;
}

let callbackSequence = 0;

/**
 * Create the raw command runner bound to a window-like object with `ksu.exec`.
 * Tests inject a fake window; the real app passes the global window.
 */
export function createRawExec({ win = (typeof window !== "undefined" ? window : globalThis), defaultTimeout = 10000 } = {}) {
  return function rawExec(subcommand, args = [], timeoutMs = defaultTimeout) {
    return new Promise((resolve, reject) => {
      const ksu = win && win.ksu;
      if (!ksu || typeof ksu.exec !== "function") {
        reject(new ApiError("bridge_unavailable", "未检测到 KernelSU WebUI 接口，请通过 KernelSU 模块 WebUI 打开。", { kind: "bridge" }));
        return;
      }

      const command = buildCommand(subcommand, args);
      const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : defaultTimeout;
      callbackSequence += 1;
      const callbackName = `__mnClashExec_${Date.now().toString(36)}_${callbackSequence}`;
      let settled = false;
      let timer = null;

      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        try {
          delete win[callbackName];
        } catch (error) {
          try {
            win[callbackName] = undefined;
          } catch (ignored) {
            /* nothing else we can do */
          }
        }
      };

      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn(value);
      };

      win[callbackName] = (errno, stdout, stderr) => {
        try {
          const data = parseResult(errno, stdout, stderr);
          settle(resolve, data);
        } catch (error) {
          settle(reject, error);
        }
      };

      timer = setTimeout(() => {
        const seconds = limit >= 1000 ? `${Math.round(limit / 1000)} 秒` : `${Math.round(limit)} 毫秒`;
        settle(reject, new ApiError("timeout", `操作超时（${seconds}），请稍后重试。`, { kind: "timeout" }));
      }, limit);

      try {
        ksu.exec(command, EXEC_OPTIONS, callbackName);
      } catch (error) {
        settle(reject, new ApiError("bridge_error", "调用 KernelSU 接口失败，请重试。", { kind: "bridge" }));
      }
    });
  };
}

/**
 * API client. Every method maps 1:1 to a documented `ui ...` subcommand.
 * Client-side timeouts sit above the controller's documented limits (late
 * status polls are harmless; import/update allow the 40 s download + margin).
 */
export function createApi(rawExec) {
  return {
    status: () => rawExec("status", [], 10000),
    apps: () => rawExec("apps", [], 20000),
    appsRefresh: () => rawExec("apps-refresh", [], 30000),
    appsSet: (packages) => rawExec(
      "apps-set",
      [utf8ToBase64((Array.isArray(packages) ? packages : []).join("\n"))],
      15000,
    ),
    importUrl: (url, userAgent = "") => {
      const args = [utf8ToBase64(String(url))];
      const agent = typeof userAgent === "string" ? userAgent.trim() : "";
      if (agent) args.push(utf8ToBase64(agent));
      return rawExec("import-url", args, 90000);
    },
    subscriptionUpdate: () => rawExec("subscription-update", [], 90000),
    uploadBegin: () => rawExec("upload-begin", [], 15000),
    uploadChunk: (uploadId, chunk) => rawExec("upload-chunk", [String(uploadId), bytesToBase64(chunk)], 30000),
    uploadCommit: (uploadId, fileName) => rawExec("upload-commit", [String(uploadId), utf8ToBase64(String(fileName))], 90000),
    uploadAbort: (uploadId) => rawExec("upload-abort", [String(uploadId)], 10000),
    select: (name) => rawExec("select", [utf8ToBase64(String(name))], 15000),
    proxies: () => rawExec("proxies", [], 15000),
    delay: () => rawExec("delay", [], 90000),
    logs: () => rawExec("logs", [], 15000),
    exportLogs: () => rawExec("export-logs", [], 30000),
    forceStop: (pkg) => rawExec("force-stop", [utf8ToBase64(String(pkg))], 20000),
  };
}
