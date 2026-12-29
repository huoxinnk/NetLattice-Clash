/*
 * unit.test.mjs — Node-only logic tests for the NetLattice Clash WebUI.
 *
 * Run from the project root (netlattice-clash/):
 *   node --test tests/webui/unit.test.mjs
 *
 * Covers: Base64/UTF-8 byte chunking, chunked upload orchestration, the
 * KernelSU exec bridge (commands, envelopes, errors, timeout), formatting and
 * URL validation, and the in-memory preview backend's contract behaviour.
 * No browser, network or npm dependency is required.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import {
  CHUNK_BYTES,
  MAX_UPLOAD_BYTES,
  base64ToBytes,
  base64ToText,
  bytesToBase64,
  chunkBytes,
  concatBytes,
  utf8ByteLength,
  utf8Bytes,
  utf8ToBase64,
} from "../../webui/modules/bytes.js";
import {
  delayTone,
  formatBytes,
  formatClock,
  formatDateTime,
  relativeTime,
  shorten,
  validateSubscriptionUrl,
} from "../../webui/modules/format.js";
import {
  ApiError,
  COMMAND_PREFIX,
  EXEC_OPTIONS,
  buildCommand,
  createApi,
  createRawExec,
  describeError,
  parseResult,
} from "../../webui/modules/bridge.js";
import { uploadYaml } from "../../webui/modules/upload.js";
import {
  initKeyboardAvoidance,
  isKeyboardField,
  keyboardScrollDelta,
  keyboardViewportHeight,
} from "../../webui/modules/keyboard.js";
import { chipMenuAlignment } from "../../webui/pages/overview.js";

const require = createRequire(import.meta.url);
const demo = require("../../webui/mock.js");

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function b64(text) {
  return utf8ToBase64(text);
}

function makeYamlText(extraComments = 0) {
  const lines = [
    "mixed-port: 7890",
    "mode: rule",
    "proxies:",
    "  - name: 香港测试 01",
    "    type: ss",
    "    server: 198.51.100.10",
    "    port: 443",
    "    cipher: aes-128-gcm",
    "    password: \"测试密码\"",
    "  - name: 日本测试 02",
    "    type: vmess",
    "    server: 198.51.100.11",
    "    port: 443",
    "    uuid: 00000000-0000-0000-0000-000000000000",
    "  - name: 新加坡测试 03",
    "    type: trojan",
    "    server: 198.51.100.12",
    "    port: 443",
    "    password: \"另一个测试密码\"",
  ];
  const comments = [];
  for (let index = 0; index < extraComments; index += 1) {
    comments.push(`# 中文注释行 ${index}：这是一段用于跨分块边界的 UTF-8 文本，包含多字节字符与 English words。`);
  }
  // Put comments before the top-level key so the mock's simple parser still sees proxies.
  return [...comments, ...lines].join("\n") + "\n";
}

function expectOk(result) {
  assert.equal(result.ok, true, `expected ok envelope, got: ${JSON.stringify(result)}`);
  return result.data;
}

function expectErr(result, code) {
  assert.equal(result.ok, false, `expected error envelope, got: ${JSON.stringify(result)}`);
  if (code) assert.equal(result.error.code, code);
  return result.error;
}

function callBackend(backend, subcommand, args = []) {
  const command = `${demo.prefix} ${subcommand}${args.length ? ` ${args.join(" ")}` : ""}`;
  return backend.handle(command);
}

function uploadToBackend(backend, text, fileName, chunkSize = CHUNK_BYTES) {
  const bytes = utf8Bytes(text);
  const begin = expectOk(callBackend(backend, "upload-begin"));
  assert.match(begin.upload_id, /^[0-9a-f]{32}$/);
  const chunks = chunkBytes(bytes, chunkSize);
  for (const chunk of chunks) {
    const res = expectOk(callBackend(backend, "upload-chunk", [begin.upload_id, bytesToBase64(chunk)]));
  }
  return { begin, chunks, result: callBackend(backend, "upload-commit", [begin.upload_id, b64(fileName)]) };
}

// ---------------------------------------------------------------------------
// bytes.js
// ---------------------------------------------------------------------------

test("UTF-8 Base64 matches the platform encoder for Chinese, emoji and ASCII", () => {
  for (const text of ["", "NetLattice Clash", "香港 01 · HKG Premium", "中文与 emoji 🚀🇭🇰，以及标点。", "a\nb\tc"]) {
    assert.equal(utf8ToBase64(text), Buffer.from(text, "utf8").toString("base64"));
    assert.equal(base64ToText(utf8ToBase64(text)), text);
  }
  assert.equal(utf8ByteLength("中"), 3);
  assert.equal(utf8ByteLength("🚀"), 4);
});

test("bytesToBase64 handles every byte value without string encoding loss", () => {
  const all = new Uint8Array(256);
  for (let index = 0; index < 256; index += 1) all[index] = index;
  const encoded = bytesToBase64(all);
  assert.equal(encoded, Buffer.from(all).toString("base64"));
  assert.deepEqual(Array.from(base64ToBytes(encoded)), Array.from(all));
  const empty = bytesToBase64(new Uint8Array(0));
  assert.equal(empty, "");
  assert.equal(base64ToBytes("").length, 0);
});

test("chunkBytes cuts on raw byte boundaries with 48 KiB default and preserves order", () => {
  assert.deepEqual(chunkBytes(new Uint8Array(0)), []);
  assert.equal(chunkBytes(new Uint8Array(1)).length, 1);
  assert.equal(chunkBytes(new Uint8Array(CHUNK_BYTES)).length, 1);
  assert.equal(chunkBytes(new Uint8Array(CHUNK_BYTES + 1)).length, 2);
  const data = new Uint8Array(130000);
  for (let index = 0; index < data.length; index += 1) data[index] = index % 251;
  const chunks = chunkBytes(data);
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks.map((chunk) => chunk.byteLength), [49152, 49152, 31696]);
  for (const chunk of chunks) assert.ok(chunk.byteLength <= CHUNK_BYTES);
  assert.deepEqual(concatBytes(chunks), data);
  assert.deepEqual(concatBytes(chunkBytes(data, 7)), data);
});

test("multi-byte UTF-8 characters can span chunks and still reassemble exactly", () => {
  const text = "中文A";
  const bytes = utf8Bytes(text);
  assert.equal(bytes.byteLength, 7);
  const chunks = chunkBytes(bytes, 5);
  assert.deepEqual(chunks.map((chunk) => chunk.byteLength), [5, 2]);
  // A single chunk is intentionally not valid UTF-8; only the byte stream is.
  assert.throws(() => new TextDecoder("utf-8", { fatal: true }).decode(chunks[0]));
  const joined = concatBytes(chunks.map((chunk) => base64ToBytes(bytesToBase64(chunk))));
  assert.equal(new TextDecoder("utf-8", { fatal: true }).decode(joined), text);
});

test("a large Chinese YAML payload survives byte chunking + Base64 round-trips", () => {
  const text = makeYamlText(900);
  const bytes = utf8Bytes(text);
  assert.ok(bytes.byteLength > CHUNK_BYTES * 2, `payload too small: ${bytes.byteLength}`);
  const chunks = chunkBytes(bytes);
  assert.ok(chunks.length >= 3);
  for (const chunk of chunks) assert.ok(chunk.byteLength <= CHUNK_BYTES);
  const rebuilt = concatBytes(chunks.map((chunk) => base64ToBytes(bytesToBase64(chunk))));
  assert.deepEqual(rebuilt, bytes);
  assert.equal(new TextDecoder("utf-8", { fatal: true }).decode(rebuilt), text);
  // At least one cut lands inside a multi-byte character (not guaranteed for
  // every possible length, so this is asserted only for this fixed fixture).
  let cutInsideCharacter = false;
  for (let offset = CHUNK_BYTES; offset < bytes.byteLength; offset += CHUNK_BYTES) {
    if ((bytes[offset] & 0xc0) === 0x80) cutInsideCharacter = true;
  }
  assert.equal(cutInsideCharacter, true);
});

// ---------------------------------------------------------------------------
// format.js
// ---------------------------------------------------------------------------

test("formatBytes uses binary units and renders a friendly range", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1023), "1023 B");
  assert.equal(formatBytes(1024), "1 KB");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(49152), "48 KB");
  assert.equal(formatBytes(8 * 1024 * 1024), "8 MB");
  assert.equal(formatBytes(1024 * 1024 * 1.5), "1.5 MB");
  assert.equal(formatBytes(-1), "—");
  assert.equal(formatBytes(NaN), "—");
});

test("relativeTime and absolute formatters tolerate null, garbage and skew", () => {
  const now = Date.parse("2026-12-29T05:30:00Z");
  assert.equal(relativeTime("2026-12-29T05:29:48Z", now), "12 秒前");
  assert.equal(relativeTime("2026-12-29T05:29:56Z", now), "刚刚");
  assert.equal(relativeTime("2026-12-29T05:27:00Z", now), "3 分钟前");
  assert.equal(relativeTime("2026-12-29T03:30:00Z", now), "2 小时前");
  assert.equal(relativeTime("2026-12-27T05:30:00Z", now), "2 天前");
  assert.equal(relativeTime("not-a-date", now), "未知");
  assert.equal(relativeTime(null, now), "未知");
  assert.equal(relativeTime("2026-12-29T05:31:00Z", now), "刚刚");
  assert.equal(formatDateTime(null), "未知");
  assert.equal(formatDateTime("not-a-date"), "未知");
  assert.match(formatDateTime("2026-12-29T05:30:00Z"), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.match(formatClock("2026-12-29T05:30:00Z"), /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(formatClock("nope"), "—");
});

test("shorten flattens whitespace and truncates with an ellipsis", () => {
  assert.equal(shorten("  a \n b  "), "a b");
  assert.equal(shorten("abcdefghij", 5), "abcd…");
  assert.equal(shorten("短文本", 10), "短文本");
  assert.equal(shorten(null), "");
});

test("validateSubscriptionUrl accepts only http(s) URLs up to 8192 characters", () => {
  assert.equal(validateSubscriptionUrl("").ok, false);
  assert.equal(validateSubscriptionUrl("   ").ok, false);
  assert.equal(validateSubscriptionUrl("ftp://example.com/sub").ok, false);
  assert.equal(validateSubscriptionUrl("example.com/sub").ok, false);
  assert.equal(validateSubscriptionUrl("http://").ok, false);
  const tooLong = validateSubscriptionUrl(`https://example.com/${"a".repeat(8200)}`);
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.message, /8192/);
  const good = validateSubscriptionUrl("  https://example.com/sub?token=abc#frag  ");
  assert.equal(good.ok, true);
  assert.equal(good.value, "https://example.com/sub?token=abc#frag");
  assert.equal(validateSubscriptionUrl("http://example.com/x").ok, true);
  // Validation errors never echo the URL back.
  assert.equal(tooLong.message.includes("https://example.com"), false);
  assert.equal(validateSubscriptionUrl("ftp://secret.example/token123").message.includes("secret.example"), false);
});

test("delayTone buckets are stable", () => {
  assert.equal(delayTone(120), "good");
  assert.equal(delayTone(201), "fair");
  assert.equal(delayTone(601), "slow");
  assert.equal(delayTone(0), "timeout");
  assert.equal(delayTone(undefined), "timeout");
});

// ---------------------------------------------------------------------------
// bridge.js — command construction & envelope parsing
// ---------------------------------------------------------------------------

function splitCommand(command) {
  assert.ok(command.startsWith(`${COMMAND_PREFIX} `), command);
  const rest = command.slice(COMMAND_PREFIX.length + 1);
  const firstSpace = rest.indexOf(" ");
  if (firstSpace < 0) return { sub: rest, args: [] };
  const sub = rest.slice(0, firstSpace);
  const tail = rest.slice(firstSpace + 1);
  return { sub, args: tail === "" ? [""] : tail.split(" ") };
}

test("buildCommand emits the contract prefix and raw Base64-safe arguments", () => {
  assert.equal(EXEC_OPTIONS, JSON.stringify({ cwd: "/" }));
  assert.equal(buildCommand("status"), `${COMMAND_PREFIX} status`);
  assert.equal(buildCommand("upload-chunk", ["abc", "ZGVm"]), `${COMMAND_PREFIX} upload-chunk abc ZGVm`);
  const empty = buildCommand("apps-set", [""]);
  assert.equal(empty, `${COMMAND_PREFIX} apps-set `);
  assert.deepEqual(splitCommand(empty).args, [""]);
});

test("parseResult prefers stdout error.message even when errno is non-zero", () => {
  const data = parseResult(0, JSON.stringify({ ok: true, data: { version: "v0.1.4" } }), "");
  assert.deepEqual(data, { version: "v0.1.4" });
  assert.throws(
    () => parseResult(1, JSON.stringify({ ok: false, error: { code: "invalid_url", message: "仅支持 http/https。" } }), "stderr with secret https://secret"),
    (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, "invalid_url");
      assert.equal(error.message, "仅支持 http/https。");
      assert.equal(error.exitCode, 1);
      assert.equal(error.message.includes("secret"), false);
      return true;
    },
  );
  // Controller message wins even if the process reported 0.
  assert.throws(
    () => parseResult(0, JSON.stringify({ ok: false, error: { code: "not_configured", message: "尚未配置。" } }), ""),
    (error) => error.code === "not_configured" && error.message === "尚未配置。",
  );
  // A JSON line after diagnostic noise is still found.
  const noisy = `some diagnostic line\n${JSON.stringify({ ok: false, error: { code: "save_failed", message: "保存失败。" } })}\n`;
  assert.throws(() => parseResult(1, noisy, ""), (error) => error.code === "save_failed" && error.message === "保存失败。");
});

test("parseResult does not expose stderr and rejects malformed output", () => {
  assert.throws(
    () => parseResult(2, "", "stderr-secret-token https://sub.example/secret"),
    (error) => {
      assert.equal(error.code, "command_failed");
      assert.equal(error.message.includes("stderr-secret-token"), false);
      assert.equal(error.message.includes("secret"), false);
      return true;
    },
  );
  assert.throws(() => parseResult(0, "", ""), (error) => error.code === "invalid_response");
  assert.throws(() => parseResult(0, "not json", ""), (error) => error.code === "invalid_response");
  assert.throws(() => parseResult(0, JSON.stringify({ ok: true }), ""), (error) => error.code === "invalid_response");
  assert.throws(() => parseResult(0, JSON.stringify({ ok: false }), ""), (error) => error.code === "command_failed");
});

test("describeError only returns controller messages for ApiError", () => {
  assert.equal(describeError(new ApiError("x", "中文错误"), "fallback"), "中文错误");
  assert.equal(describeError(new TypeError("Cannot read properties of undefined"), "回退文案"), "回退文案");
  assert.equal(describeError(null, "回退文案"), "回退文案");
});

// ---------------------------------------------------------------------------
// bridge.js — rawExec / createApi
// ---------------------------------------------------------------------------

function fakeExec(handler) {
  const calls = [];
  const win = {};
  win.ksu = {
    exec(command, optionsJson, callbackName) {
      calls.push({ command, optionsJson, callbackName });
      handler({ win, command, optionsJson, callbackName, calls });
    },
  };
  return { win, calls };
}

test("rawExec uses window.ksu.exec(command, optionsJson, callbackName) and resolves data", async () => {
  const { win, calls } = fakeExec(({ win, callbackName }) => {
    win[callbackName](0, JSON.stringify({ ok: true, data: { fine: "好" } }), "");
  });
  const rawExec = createRawExec({ win });
  const data = await rawExec("status", [], 500);
  assert.deepEqual(data, { fine: "好" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, `${COMMAND_PREFIX} status`);
  assert.equal(calls[0].optionsJson, JSON.stringify({ cwd: "/" }));
  assert.equal(win[calls[0].callbackName], undefined, "callback must be cleaned up");
});

test("rawExec cleans up even when the callback resolves asynchronously or errors", async () => {
  const asyncCase = fakeExec(({ win, callbackName }) => {
    setTimeout(() => win[callbackName](0, JSON.stringify({ ok: true, data: { async: true } }), ""), 5);
  });
  assert.deepEqual(await createRawExec({ win: asyncCase.win })("apps", [], 500), { async: true });
  assert.equal(asyncCase.win[asyncCase.calls[0].callbackName], undefined);

  const errCase = fakeExec(({ win, callbackName }) => {
    win[callbackName](1, JSON.stringify({ ok: false, error: { code: "unknown_proxy", message: "节点或策略组不存在。" } }), "stderr");
  });
  await assert.rejects(createRawExec({ win: errCase.win })("select", [b64("x")], 500), (error) => error.code === "unknown_proxy");
  assert.equal(errCase.win[errCase.calls[0].callbackName], undefined);
});

test("rawExec times out, cleans up and ignores a late callback", async () => {
  const { win, calls } = fakeExec(() => {});
  const rawExec = createRawExec({ win });
  const promise = rawExec("status", [], 25);
  await assert.rejects(promise, (error) => error.code === "timeout" && error.kind === "timeout");
  assert.equal(win[calls[0].callbackName], undefined);
  assert.equal(typeof calls[0].callbackName, "string");
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(win[calls[0].callbackName], undefined);
});

test("rawExec rejects gracefully without a bridge and when exec throws", async () => {
  await assert.rejects(createRawExec({ win: {} })("status", [], 100), (error) => error.code === "bridge_unavailable");
  const { win } = fakeExec(() => { throw new Error("synthetic exec failure"); });
  await assert.rejects(createRawExec({ win })("status", [], 100), (error) => error.code === "bridge_error");
});

test("createApi maps every method to the documented ui subcommand and encoding", async () => {
  const seen = [];
  const { win } = fakeExec(({ win: w, command, callbackName }) => {
    seen.push(command);
    w[callbackName](0, JSON.stringify({ ok: true, data: {} }), "");
  });
  const api = createApi(createRawExec({ win }));

  await api.status();
  await api.apps();
  await api.appsRefresh();
  await api.appsSet(["com.example.one", "com.example.two"]);
  await api.appsSet([]);
  await api.importUrl("https://example.com/sub?token=abc", "  TestAgent/1.0  ");
  await api.importUrl("https://example.com/sub2");
  await api.subscriptionUpdate();
  await api.uploadBegin();
  await api.uploadChunk("a".repeat(32), new Uint8Array([0, 1, 2, 250, 255]));
  await api.uploadCommit("a".repeat(32), "测试配置.yaml");
  await api.uploadAbort("a".repeat(32));
  await api.select("🚀 节点选择");
  await api.proxies();
  await api.delay();
  await api.logs();
  await api.exportLogs();
  await api.forceStop("com.example.one");

  const parsed = seen.map(splitCommand);
  assert.deepEqual(parsed.map((entry) => entry.sub), [
    "status", "apps", "apps-refresh", "apps-set", "apps-set",
    "import-url", "import-url", "subscription-update", "upload-begin",
    "upload-chunk", "upload-commit", "upload-abort", "select", "proxies", "delay", "logs", "export-logs", "force-stop",
  ]);
  assert.deepEqual(parsed[0].args, []);
  assert.equal(base64ToText(parsed[3].args[0]), "com.example.one\ncom.example.two");
  assert.deepEqual(parsed[4].args, [""]);
  assert.equal(base64ToText(parsed[5].args[0]), "https://example.com/sub?token=abc");
  assert.equal(base64ToText(parsed[5].args[1]), "TestAgent/1.0");
  assert.equal(parsed[6].args.length, 1, "no UA argument when User-Agent is empty");
  assert.equal(base64ToText(parsed[6].args[0]), "https://example.com/sub2");
  assert.deepEqual(parsed[8].args, [], "upload-begin takes no arguments");
  assert.equal(parsed[9].args[0], "a".repeat(32));
  assert.deepEqual(Array.from(base64ToBytes(parsed[9].args[1])), [0, 1, 2, 250, 255]);
  assert.equal(parsed[10].args[0], "a".repeat(32));
  assert.equal(base64ToText(parsed[10].args[1]), "测试配置.yaml");
  assert.equal(parsed[11].args[0], "a".repeat(32));
  assert.equal(base64ToText(parsed[12].args[0]), "🚀 节点选择");
  for (const entry of seen) assert.ok(entry.startsWith(`${COMMAND_PREFIX} `));
});

// ---------------------------------------------------------------------------
// upload.js
// ---------------------------------------------------------------------------

function createUploadApi(options = {}) {
  const state = {
    begin: 0,
    order: [],
    chunks: [],
    commit: null,
    aborts: 0,
    active: 0,
    maxActive: 0,
  };
  let shouldCancel = false;
  const delay = () => new Promise((resolve) => setTimeout(resolve, options.delayMs === undefined ? 1 : options.delayMs));
  const api = {
    async uploadBegin() {
      state.begin += 1;
      state.order.push("begin");
      await delay();
      if (options.failBegin) throw new ApiError("save_failed", "无法创建上传会话。");
      return { upload_id: options.uploadId === undefined ? "0123456789abcdef0123456789abcdef" : options.uploadId };
    },
    async uploadChunk(id, chunk) {
      state.order.push("chunk");
      state.active += 1;
      state.maxActive = Math.max(state.maxActive, state.active);
      await delay();
      state.active -= 1;
      state.chunks.push({ id, bytes: Uint8Array.from(chunk) });
      if (options.cancelAfterChunk !== undefined && state.chunks.length >= options.cancelAfterChunk) shouldCancel = true;
      if (options.failChunkAt !== undefined && state.chunks.length >= options.failChunkAt) {
        throw new ApiError("save_failed", "写入临时文件失败。");
      }
      return { received_bytes: state.chunks.reduce((sum, entry) => sum + entry.bytes.byteLength, 0) };
    },
    async uploadCommit(id, fileName) {
      state.order.push("commit");
      state.commit = { id, fileName };
      await delay();
      if (options.failCommit) throw new ApiError("validation_failed", "配置校验失败：仅支持 Clash YAML。");
      return {
        configured: true,
        type: "file",
        label: "本地 YAML",
        host: "",
        file_name: fileName,
        updated_at: new Date().toISOString(),
        selected_proxy: "香港 01",
      };
    },
    async uploadAbort(id) {
      state.order.push("abort");
      state.aborts += 1;
      await delay();
      if (options.abortThrows) throw new ApiError("save_failed", "清理失败。");
      return { aborted: true };
    },
  };
  return { api, state, cancel: () => { shouldCancel = true; }, shouldCancel: () => shouldCancel };
}

test("uploadYaml uploads serially in <=48 KiB Base64 chunks and commits the original bytes", async () => {
  const yaml = makeYamlText(900);
  const bytes = utf8Bytes(yaml);
  const { api, state } = createUploadApi();
  const progress = [];
  const result = await uploadYaml({
    api,
    bytes,
    fileName: "中文配置.yaml",
    onProgress: (update) => progress.push({ ...update }),
  });
  assert.equal(result.file_name, "中文配置.yaml");
  assert.equal(state.begin, 1);
  assert.equal(state.aborts, 0);
  assert.deepEqual(state.order, ["begin", ...Array(chunkBytes(bytes).length).fill("chunk"), "commit"]);
  assert.equal(state.maxActive, 1, "chunk uploads must be serial");
  for (const chunk of state.chunks) assert.ok(chunk.bytes.byteLength <= CHUNK_BYTES);
  assert.deepEqual(concatBytes(state.chunks.map((chunk) => chunk.bytes)), bytes);
  assert.equal(new TextDecoder("utf-8", { fatal: true }).decode(concatBytes(state.chunks.map((chunk) => chunk.bytes))), yaml);
  assert.equal(state.commit.fileName, "中文配置.yaml");
  assert.equal(state.commit.id, "0123456789abcdef0123456789abcdef");
  assert.ok(state.chunks.length >= 3);
  assert.ok(progress.some((entry) => entry.phase === "uploading" && entry.chunkIndex >= 1));
  assert.ok(progress.some((entry) => entry.phase === "validating"));
  assert.equal(progress[progress.length - 1].phase, "done");
  const firstUpload = progress.find((entry) => entry.phase === "uploading");
  assert.equal(firstUpload.sent, 0);
  assert.equal(firstUpload.total, bytes.byteLength);
});

test("uploadYaml handles a 5-byte chunk size without corrupting Chinese text", async () => {
  const text = "中文A";
  const bytes = utf8Bytes(text);
  const { api, state } = createUploadApi({ delayMs: 0 });
  await uploadYaml({ api, bytes, fileName: "", chunkSize: 5 });
  assert.deepEqual(state.chunks.map((chunk) => chunk.bytes.byteLength), [5, 2]);
  assert.equal(new TextDecoder("utf-8", { fatal: true }).decode(concatBytes(state.chunks.map((chunk) => chunk.bytes))), text);
  assert.equal(state.commit.fileName, "config.yaml", "empty file names fall back to config.yaml");
});

test("uploadYaml uses exactly one chunk at the 48 KiB boundary and two just above it", async () => {
  const one = createUploadApi({ delayMs: 0 });
  await uploadYaml({ api: one.api, bytes: new Uint8Array(CHUNK_BYTES), fileName: "a.yaml" });
  assert.equal(one.state.chunks.length, 1);
  const two = createUploadApi({ delayMs: 0 });
  await uploadYaml({ api: two.api, bytes: new Uint8Array(CHUNK_BYTES + 1), fileName: "b.yaml" });
  assert.equal(two.state.chunks.length, 2);
});

test("uploadYaml rejects empty and oversized payloads before contacting the controller", async () => {
  const { api, state } = createUploadApi({ delayMs: 0 });
  await assert.rejects(uploadYaml({ api, bytes: new Uint8Array(0), fileName: "a.yaml" }), (error) => error.code === "empty_file");
  await assert.rejects(uploadYaml({ api, bytes: new Uint8Array(MAX_UPLOAD_BYTES + 1), fileName: "a.yaml" }), (error) => error.code === "file_too_large");
  assert.equal(state.begin, 0);
  assert.equal(state.order.length, 0);
});

test("uploadYaml aborts once on chunk failure and keeps the controller error", async () => {
  const { api, state } = createUploadApi({ delayMs: 0, failChunkAt: 2 });
  const bytes = utf8Bytes(makeYamlText(900));
  await assert.rejects(
    uploadYaml({ api, bytes, fileName: "x.yaml" }),
    (error) => error instanceof ApiError && error.code === "save_failed" && error.message === "写入临时文件失败。",
  );
  assert.equal(state.aborts, 1);
  assert.equal(state.commit, null);
  assert.equal(state.order[state.order.length - 1], "abort");
});

test("uploadYaml aborts once on commit failure and on cancellation", async () => {
  const commitFail = createUploadApi({ delayMs: 0, failCommit: true });
  await assert.rejects(
    uploadYaml({ api: commitFail.api, bytes: utf8Bytes("proxies: []\n"), fileName: "x.yaml" }),
    (error) => error.code === "validation_failed",
  );
  assert.equal(commitFail.state.aborts, 1);
  assert.equal(commitFail.state.order.filter((entry) => entry === "abort").length, 1);

  const cancelled = createUploadApi({ delayMs: 0, cancelAfterChunk: 1 });
  const bytes = utf8Bytes(makeYamlText(900));
  await assert.rejects(
    uploadYaml({ api: cancelled.api, bytes, fileName: "x.yaml", shouldCancel: cancelled.shouldCancel }),
    (error) => error.code === "cancelled",
  );
  assert.equal(cancelled.state.commit, null);
  assert.equal(cancelled.state.aborts, 1);
  assert.equal(cancelled.state.order.filter((entry) => entry === "chunk").length, 1);
});

test("uploadYaml does not mask the primary error when abort also fails", async () => {
  const { api, state } = createUploadApi({ delayMs: 0, failChunkAt: 1, abortThrows: true });
  await assert.rejects(
    uploadYaml({ api, bytes: utf8Bytes(makeYamlText(900)), fileName: "x.yaml" }),
    (error) => error.code === "save_failed" && error.message === "写入临时文件失败。",
  );
  assert.equal(state.aborts, 1);
});

test("uploadYaml validates the upload id and begin failures without aborting", async () => {
  const badId = createUploadApi({ delayMs: 0, uploadId: "not-hex" });
  await assert.rejects(uploadYaml({ api: badId.api, bytes: utf8Bytes("proxies: []\n"), fileName: "a.yaml" }), (error) => error.code === "invalid_response");
  assert.equal(badId.state.aborts, 0);
  assert.equal(badId.state.order.filter((entry) => entry === "chunk").length, 0);

  const beginFail = createUploadApi({ delayMs: 0, failBegin: true });
  await assert.rejects(uploadYaml({ api: beginFail.api, bytes: utf8Bytes("proxies: []\n"), fileName: "a.yaml" }), (error) => error.code === "save_failed");
  assert.equal(beginFail.state.order.length, 1);
  assert.equal(beginFail.state.order[0], "begin");
});

// ---------------------------------------------------------------------------
// mock.js — preview backend behaves like the controller contract
// ---------------------------------------------------------------------------

test("mock: every scenario returns a valid status envelope and stable identity", () => {
  for (const scenario of demo.SCENARIOS) {
    const backend = demo.create({ scenario: scenario.id });
    const status = expectOk(callBackend(backend, "status"));
    assert.equal(status.version, "v0.1.4");
    assert.equal(status.module, "netlattice_clash");
    assert.equal(status.engine.mode, "global");
    assert.equal(status.engine.tun_interface, "mnclash0");
    assert.equal(typeof status.daemon.running, "boolean");
    assert.equal(typeof status.engine.running, "boolean");
    assert.equal(typeof status.engine.ready, "boolean");
    assert.ok(Array.isArray(status.auto.tracked));
    assert.equal(typeof status.auto.shutdown_pending, "boolean");
    assert.equal(typeof status.auto.shutdown_at, "string");
    assert.equal(typeof status.auto.probe_active, "boolean");
    assert.equal(typeof status.auto.probe_until, "string");
    assert.ok(Array.isArray(status.selected_packages));
    assert.equal(status.selected_packages.length, status.auto.selected_count);
    assert.equal(typeof status.source.configured, "boolean");
    assert.equal(status.last_error, status.engine.last_error || "");
    assert.match(status.logs.service, /\/logs\/service\.log$/);
    // Every scenario should also serve a clean proxies + logs payload.
    const proxies = expectOk(callBackend(backend, "proxies"));
    assert.ok(Array.isArray(proxies.options));
    const logs = expectOk(callBackend(backend, "logs"));
    assert.equal(typeof logs.service, "string");
    assert.equal(typeof logs.mihomo, "string");
    assert.equal(logs.truncated, false);
    assert.equal(logs.service.includes("http"), false, "logs must not contain URLs");
    assert.equal(logs.mihomo.includes("http"), false, "logs must not contain URLs");
  }
});

test("mock: scenario-specific state lines up with the UI decision table", () => {
  const running = expectOk(callBackend(demo.create({ scenario: "running" }), "status"));
  assert.equal(running.daemon.running, true);
  assert.equal(running.engine.running && running.engine.ready, true);
  assert.equal(running.engine.effective_proxy, "香港 01 · HKG Premium IPLC");
  assert.equal(running.engine.current_proxy, "🚀 节点选择");
  assert.equal(running.auto.tracked.length, 2);
  assert.equal(running.auto.shutdown_pending, false);
  assert.equal(running.auto.shutdown_at, "");
  assert.equal(running.auto.probe_active, false);
  assert.equal(running.auto.probe_until, "");
  assert.equal(running.source.host, "example.com");

  const waiting = expectOk(callBackend(demo.create({ scenario: "waiting" }), "status"));
  assert.equal(waiting.engine.running, false);
  assert.equal(waiting.auto.tracked.length, 0);
  assert.ok(waiting.selected_packages.length > 0);

  const starting = expectOk(callBackend(demo.create({ scenario: "starting" }), "status"));
  assert.equal(starting.engine.running, true);
  assert.equal(starting.engine.ready, false);
  assert.equal(starting.engine.tun_present, false);

  const daemonDown = expectOk(callBackend(demo.create({ scenario: "daemon-down" }), "status"));
  assert.equal(daemonDown.daemon.running, false);
  assert.equal(daemonDown.daemon.pid, null);

  const unconfigured = expectOk(callBackend(demo.create({ scenario: "unconfigured" }), "status"));
  assert.equal(unconfigured.source.configured, false);
  assert.deepEqual(expectOk(callBackend(demo.create({ scenario: "unconfigured" }), "proxies")).options, []);

  const noApps = expectOk(callBackend(demo.create({ scenario: "no-apps" }), "status"));
  assert.equal(noApps.source.configured, true);
  assert.equal(noApps.auto.selected_count, 0);

  const error = expectOk(callBackend(demo.create({ scenario: "error" }), "status"));
  assert.match(error.last_error, /TUN/);
  assert.match(error.daemon.foreground_error, /前台应用/);
  assert.equal(error.engine.ready, false);

  const long = expectOk(callBackend(demo.create({ scenario: "long" }), "status"));
  assert.ok(long.auto.tracked.length >= 5);
  assert.ok(long.auto.tracked.includes("com.example.really.long.application.package.name.for.layout.testing"));
});

test("mock: apps catalog, sorting, validation and save semantics", () => {
  const backend = demo.create({ scenario: "running" });
  const apps = expectOk(callBackend(backend, "apps"));
  assert.ok(apps.packages.length >= 20);
  assert.equal(apps.catalog_source, "bridge");
  assert.equal(apps.catalog_warning, "");
  assert.deepEqual(apps.selected, ["com.autonavi.minimap", "com.tencent.mm", "tv.danmaku.bili"]);
  assert.ok(apps.packages.some((app) => app.isSystem === true));
  assert.ok(apps.packages.some((app) => app.label.includes("非常长")));
  assert.deepEqual(expectOk(callBackend(backend, "apps-refresh")).packages.length, apps.packages.length);

  const saved = expectOk(callBackend(backend, "apps-set", [b64("tv.danmaku.bili\ncom.tencent.mm\ncom.tencent.mm\n")]));
  assert.deepEqual(saved.selected, ["com.tencent.mm", "tv.danmaku.bili"]);
  assert.equal(saved.selected_count, 2);
  const after = expectOk(callBackend(backend, "status"));
  assert.deepEqual(after.selected_packages, ["com.tencent.mm", "tv.danmaku.bili"]);
  assert.deepEqual(after.auto.tracked, ["com.tencent.mm", "tv.danmaku.bili"]);

  const bad = expectErr(callBackend(backend, "apps-set", [b64("com.example.one\nnot a package\n")]), "invalid_argument");
  assert.match(bad.message, /包名/);
  assert.deepEqual(expectOk(callBackend(backend, "status")).selected_packages, ["com.tencent.mm", "tv.danmaku.bili"]);

  const id = "com.example.really.long.application.package.name.for.layout.testing";
  expectOk(callBackend(backend, "apps-set", [b64(`${id}\ncom.zhihu.android\n`)]));
  const trackedGone = expectOk(callBackend(backend, "status"));
  assert.deepEqual(trackedGone.auto.tracked, [], "removing all tracked apps stops the engine");
  assert.equal(trackedGone.engine.running, false);
  assert.equal(trackedGone.engine.ready, false);

  // Empty list is allowed and is encoded as a missing/empty argument.
  expectOk(callBackend(backend, "apps-set", [b64("")]));
  assert.deepEqual(expectOk(callBackend(backend, "status")).selected_packages, []);
  assert.equal(expectOk(callBackend(backend, "apps-set", [b64("")])).selected_count, 0);
});

test("mock: apps keeps selected packages that are absent from the installed catalog", () => {
  const backend = demo.create({ scenario: "running" });
  backend.getState().selected.push("com.example.removed");
  const apps = expectOk(callBackend(backend, "apps"));
  assert.equal(apps.selected.includes("com.example.removed"), true, "selected keeps the uninstalled package");
  assert.equal(apps.packages.some((app) => app.packageName === "com.example.removed"), false, "uninstalled package is not added to the catalog");
  assert.ok(apps.packages.length > 0);
});

test("mock: import-url validates, persists source, falls back and keeps old config on failure", () => {
  const backend = demo.create({ scenario: "running" });
  const before = expectOk(callBackend(backend, "proxies"));
  const beforeCurrent = before.current;

  const imported = expectOk(callBackend(backend, "import-url", [b64("https://sub.example.com/clash?token=hidden"), b64("Clash/1.0")]));
  assert.equal(imported.configured, true);
  assert.equal(imported.type, "url");
  assert.equal(imported.label, "订阅链接");
  assert.equal(imported.host, "sub.example.com");
  assert.equal(imported.file_name, "");
  assert.equal(imported.selected_proxy, beforeCurrent);
  let status = expectOk(callBackend(backend, "status"));
  assert.equal(status.source.host, "sub.example.com");
  assert.equal(status.source.configured, true);

  const failed = expectErr(callBackend(backend, "import-url", [b64("https://fail.example.com/sub")]), "download_failed");
  assert.equal(failed.message.includes("https://"), false, "errors must not echo the subscription URL");
  status = expectOk(callBackend(backend, "status"));
  assert.equal(status.source.host, "sub.example.com", "failed import keeps the old source");

  expectErr(callBackend(backend, "import-url", [b64("ftp://example.com/sub")]), "invalid_url");
  expectErr(callBackend(backend, "import-url", [b64("https://example.com/notyaml")]), "not_clash_yaml");
  expectErr(callBackend(backend, "import-url", [b64("https://example.com/huge")]), "download_too_large");
  // An empty Base64 argument disappears in shell parsing, so the mock (like the
  // real CLI) sees a missing argument rather than an empty URL.
  expectErr(callBackend(backend, "import-url", [b64("")]), "invalid_argument");
  expectErr(callBackend(backend, "import-url", [b64("   ")]), "invalid_url");
  expectErr(callBackend(backend, "import-url", [b64(`https://example.com/${"a".repeat(8200)}`)]), "invalid_url");
  expectErr(callBackend(backend, "import-url", []), "invalid_argument");
  expectErr(callBackend(backend, "import-url", ["!!!not-base64!!!"]), "invalid_argument");

  const updated = expectOk(callBackend(backend, "subscription-update"));
  assert.equal(updated.type, "url");
  assert.equal(updated.host, "sub.example.com");
  assert.ok(updated.selected_proxy);
});

test("mock: subscription-update rejects unconfigured and local sources", () => {
  expectErr(callBackend(demo.create({ scenario: "unconfigured" }), "subscription-update"), "not_configured");
  const backend = demo.create({ scenario: "running" });
  uploadToBackend(backend, "proxies:\n  - name: 本地节点\n    type: ss\n", "local.yaml");
  expectErr(callBackend(backend, "subscription-update"), "not_subscription");
});

test("mock: chunked upload commits a large Chinese YAML, parses nodes and sanitizes the file name", () => {
  const backend = demo.create({ scenario: "running" });
  const yaml = makeYamlText(900);
  const bytes = utf8Bytes(yaml);
  const begin = expectOk(callBackend(backend, "upload-begin"));
  const chunks = chunkBytes(bytes);
  assert.ok(chunks.length >= 3, "fixture should span several chunks");
  let expectedTotal = 0;
  for (const chunk of chunks) {
    expectedTotal += chunk.byteLength;
    assert.ok(chunk.byteLength <= 48 * 1024);
    const res = expectOk(callBackend(backend, "upload-chunk", [begin.upload_id, bytesToBase64(chunk)]));
    assert.equal(res.received_bytes, expectedTotal);
  }
  const committed = expectOk(callBackend(backend, "upload-commit", [begin.upload_id, b64("C:\\Users\\demo\\测试配置.yaml")]));
  assert.equal(committed.configured, true);
  assert.equal(committed.type, "file");
  assert.equal(committed.label, "本地 YAML");
  assert.equal(committed.host, "");
  assert.equal(committed.file_name, "测试配置.yaml");
  assert.equal(typeof committed.updated_at, "string");
  assert.ok(committed.selected_proxy);
  const status = expectOk(callBackend(backend, "status"));
  assert.equal(status.source.type, "file");
  assert.equal(status.source.file_name, "测试配置.yaml");
  const proxies = expectOk(callBackend(backend, "proxies"));
  const names = proxies.options.map((option) => option.name);
  assert.ok(names.includes("香港测试 01"));
  assert.ok(names.includes("日本测试 02"));
  assert.ok(names.includes("新加坡测试 03"));
  assert.equal(proxies.options.find((option) => option.name === "日本测试 02").type, "Vmess");
  assert.equal(proxies.options.find((option) => option.name === "新加坡测试 03").type, "Trojan");
  // The old current group still exists, so it is kept; its target falls back to the first new node.
  assert.equal(status.selected_proxy, "🚀 节点选择");
  assert.match(proxies.effective, /香港测试 01|日本测试 02|新加坡测试 03/);
  // Commit consumed the temporary upload.
  expectErr(callBackend(backend, "upload-commit", [begin.upload_id, b64("again.yaml")]), "invalid_argument");
});

test("mock: upload rejects invalid YAML, oversized chunks and sanitizes long names", () => {
  const backend = demo.create({ scenario: "running" });
  const before = expectOk(callBackend(backend, "status")).source;

  const invalid = uploadToBackend(backend, "hello: world\n", "bad.yaml");
  expectErr(invalid.result, "validation_failed");
  const afterInvalid = expectOk(callBackend(backend, "status")).source;
  assert.deepEqual(afterInvalid, before, "validation failure keeps the old configuration");

  const begin = expectOk(callBackend(backend, "upload-begin"));
  const tooBig = new Uint8Array(48 * 1024 + 1);
  expectErr(callBackend(backend, "upload-chunk", [begin.upload_id, bytesToBase64(tooBig)]), "invalid_argument");
  expectErr(callBackend(backend, "upload-chunk", ["0".repeat(32), bytesToBase64(new Uint8Array([1]))]), "invalid_argument");
  expectErr(callBackend(backend, "upload-chunk", [begin.upload_id]), "invalid_argument");
  expectErr(callBackend(backend, "upload-chunk", [begin.upload_id, "***"]), "invalid_argument");
  expectOk(callBackend(backend, "upload-abort", [begin.upload_id]));
  expectErr(callBackend(backend, "upload-commit", [begin.upload_id, b64("x.yaml")]), "invalid_argument");

  const longName = "配置".repeat(100) + ".yaml";
  const longUpload = uploadToBackend(backend, "proxies:\n  - name: 长名称节点\n    type: ss\n", longName);
  const committed = expectOk(longUpload.result);
  assert.equal(committed.file_name.length, 128);
  assert.equal(Array.from(committed.file_name).length, 128);
  assert.ok(committed.file_name.startsWith("配置配置"));

  const emptyName = uploadToBackend(backend, "proxies:\n  - name: 无文件名节点\n    type: ss\n", "///");
  assert.equal(expectOk(emptyName.result).file_name, "config.yaml");

  // Abort is idempotent/best effort and does not error for unknown ids.
  const abort = expectOk(callBackend(backend, "upload-abort", ["f".repeat(32)]));
  assert.equal(abort.aborted, false);
});

test("mock: selecting nodes/groups applies live, saves offline, and rejects built-ins", () => {
  const backend = demo.create({ scenario: "running" });
  let proxies = expectOk(callBackend(backend, "proxies"));
  assert.equal(proxies.options[0].kind, "group");
  assert.equal(proxies.options[0].selected, true);
  assert.equal(proxies.source, "live");
  assert.equal(proxies.running, true);
  assert.ok(proxies.exit_chain[0] === "GLOBAL");
  const node = proxies.options.find((option) => option.name === "🇯🇵 日本 东京 02 · 低延迟");

  const selected = expectOk(callBackend(backend, "select", [b64(node.name)]));
  assert.equal(selected.selected_proxy, node.name);
  assert.equal(selected.applied, true);
  assert.equal(selected.running, true);
  proxies = expectOk(callBackend(backend, "proxies"));
  assert.equal(proxies.current, node.name);
  assert.equal(proxies.effective, node.name);
  assert.equal(proxies.options.find((option) => option.name === node.name).selected, true);
  const status = expectOk(callBackend(backend, "status"));
  assert.equal(status.engine.current_proxy, node.name);
  assert.equal(status.engine.effective_proxy, node.name);
  assert.equal(status.selected_proxy, node.name);

  const group = expectOk(callBackend(backend, "select", [b64("♻️ 自动选择")]));
  assert.equal(group.applied, true);
  proxies = expectOk(callBackend(backend, "proxies"));
  assert.equal(proxies.current, "♻️ 自动选择");
  assert.equal(proxies.effective, "🇯🇵 日本 东京 02 · 低延迟");

  expectErr(callBackend(backend, "select", [b64("DIRECT")]), "unknown_proxy");
  expectErr(callBackend(backend, "select", [b64("GLOBAL")]), "unknown_proxy");
  expectErr(callBackend(backend, "select", [b64("不存在的节点")]), "unknown_proxy");
  expectErr(callBackend(backend, "select", [b64("   ")]), "unknown_proxy");
  expectErr(callBackend(backend, "select", []), "invalid_argument");
  assert.equal(expectOk(callBackend(backend, "proxies")).current, "♻️ 自动选择", "failed select does not change the selection");

  const offline = demo.create({ scenario: "waiting" });
  const offlineResult = expectOk(callBackend(offline, "select", [b64(node.name)]));
  assert.equal(offlineResult.applied, false);
  assert.equal(offlineResult.running, false);
  assert.equal(offlineResult.selected_proxy, node.name);
  assert.equal(expectOk(callBackend(offline, "status")).selected_proxy, node.name);
  assert.equal(expectOk(callBackend(offline, "proxies")).source, "config");
  assert.equal(expectOk(callBackend(offline, "status")).engine.current_proxy, "");
});

test("mock: proxies reflects live vs offline sources and starting fallback", () => {
  const running = expectOk(callBackend(demo.create({ scenario: "running" }), "proxies"));
  assert.equal(running.source, "live");
  assert.equal(running.options.every((option) => option.kind === "group" || option.kind === "node"), true);
  assert.equal(running.options.filter((option) => option.kind === "group").length, 2);
  assert.ok(running.options.filter((option) => option.kind === "node").every((option) => typeof option.delay === "number" && option.alive === true));
  assert.equal(running.options.some((option) => ["DIRECT", "REJECT", "GLOBAL"].includes(option.name)), false);

  const waiting = expectOk(callBackend(demo.create({ scenario: "waiting" }), "proxies"));
  assert.equal(waiting.source, "config");
  assert.equal(waiting.running, false);
  assert.ok(waiting.options.length > 0);
  assert.equal(waiting.options.some((option) => "delay" in option), false, "offline options omit live delay data");

  const starting = expectOk(callBackend(demo.create({ scenario: "starting" }), "proxies"));
  assert.equal(starting.running, true);
  assert.equal(starting.source, "config");
  assert.equal(starting.options.find((option) => option.name === "🚀 节点选择").selected, true);

  const unconfigured = expectOk(callBackend(demo.create({ scenario: "unconfigured" }), "proxies"));
  assert.deepEqual(unconfigured, { running: false, current: "", effective: "", exit_chain: [], source: "config", options: [] });
});

test("mock: delay test reports results, zeros/omissions and availability errors", () => {
  const backend = demo.create({ scenario: "running" });
  const result = expectOk(callBackend(backend, "delay"));
  assert.equal(typeof result.tested_at, "string");
  assert.equal(result.delays["美国 洛杉矶 01 · 直连优化"], 0);
  assert.equal(Object.prototype.hasOwnProperty.call(result.delays, "英国 伦敦 01 · 流媒体"), false);
  assert.ok(result.delays["香港 01 · HKG Premium IPLC"] > 0);
  const proxies = expectOk(callBackend(backend, "proxies"));
  assert.equal(proxies.options.find((option) => option.name === "美国 洛杉矶 01 · 直连优化").delay, 0);

  expectErr(callBackend(demo.create({ scenario: "starting" }), "delay"), "delay_failed");
  expectErr(callBackend(demo.create({ scenario: "daemon-down" }), "delay"), "engine_unavailable");
  expectErr(callBackend(demo.create({ scenario: "unconfigured" }), "delay"), "not_configured");
  expectErr(callBackend(demo.create({ scenario: "no-apps" }), "delay"), "no_selected_apps");
});

test("mock: delay auto-starts a temporary probe engine when the engine is stopped", () => {
  const backend = demo.create({ scenario: "waiting" });
  const state = backend.getState();
  assert.equal(state.engine.running, false);
  assert.equal(state.tracked.length, 0);
  const result = expectOk(callBackend(backend, "delay"));
  assert.equal(state.engine.running, true);
  assert.equal(state.tracked.length, 0);
  assert.equal(state.probeActive, true);
  assert.ok(result.delays["香港 01 · HKG Premium IPLC"] > 0);
  const status = expectOk(callBackend(backend, "status"));
  assert.equal(status.engine.running, true);
  assert.deepEqual(status.auto.tracked, []);
  assert.equal(status.auto.probe_active, true);
  assert.equal(typeof status.auto.probe_until, "string");
  assert.ok(Date.parse(status.auto.probe_until) > Date.now());

  // When the probe lease expires, it hands over to the normal shutdown grace.
  state.probeUntil = Date.now() - 1;
  const expired = expectOk(callBackend(backend, "status"));
  assert.equal(expired.auto.probe_active, false);
  assert.equal(expired.auto.shutdown_pending, true);
  state.shutdownAt = Date.now() - 1;
  const stopped = expectOk(callBackend(backend, "status"));
  assert.equal(state.engine.running, false);
  assert.equal(stopped.auto.shutdown_pending, false);
});

test("mock: logs are plain text, include no URLs, and reflect engine state", () => {
  const running = expectOk(callBackend(demo.create({ scenario: "running" }), "logs"));
  assert.match(running.service, /预览模拟数据/);
  assert.match(running.mihomo, /match Global/);
  assert.equal(running.service.includes("http"), false);
  assert.equal(running.mihomo.includes("http"), false);
  assert.match(running.service.trim().split("\n").pop(), /预览模拟数据/, "oldest service line is at the bottom");
  assert.equal(running.service.trim().split("\n")[0].includes("预览模拟数据"), false, "newest service line is on top");
  const waiting = expectOk(callBackend(demo.create({ scenario: "waiting" }), "logs"));
  assert.equal(waiting.mihomo, "");
  assert.match(waiting.service, /等待|选中应用/);
  const errorLogs = expectOk(callBackend(demo.create({ scenario: "error" }), "logs"));
  assert.match(errorLogs.service, /ERROR/);
  assert.match(errorLogs.mihomo, /尚未就绪/);
  const daemonDown = expectOk(callBackend(demo.create({ scenario: "daemon-down" }), "logs"));
  assert.match(daemonDown.service, /daemon 锁文件缺失/);
});

test("mock: export-logs returns a Downloads path and simulates the bundle", () => {
  const backend = demo.create({ scenario: "running" });
  const info = expectOk(callBackend(backend, "export-logs"));
  assert.match(info.path, /^\/sdcard\/Download\/NetLattice-Clash\/NetLattice-Clash-logs-\d{8}-\d{6}\.log$/);
  assert.equal(info.filename.endsWith(".log"), true);
  assert.equal(info.path.endsWith("/" + info.filename), true);
  assert.ok(info.bytes > 0);
  assert.equal(info.mock, true);
  assert.equal(typeof info.timezone, "string");
  assert.match(info.utc_offset, /^[+-]\d{2}:\d{2}$/);
  assert.ok(info.service_lines > 0);
  assert.ok(info.mihomo_lines > 0);
  assert.equal(info.truncated, false);
  backend.failNext("export-logs", "export_failed", "导出失败（模拟）。");
  expectErr(callBackend(backend, "export-logs"), "export_failed");
});

test("mock: force-stop releases tracked apps and stops the engine after the shutdown grace", () => {
  const backend = demo.create({ scenario: "running" });
  const state = backend.getState();
  assert.ok(state.tracked.length >= 2, "running scenario should have tracked apps");
  const pkgs = state.tracked.slice();
  const first = expectOk(callBackend(backend, "force-stop", [b64(pkgs[0])]));
  assert.deepEqual(first, { package: pkgs[0], force_stopped: true });
  assert.equal(state.tracked.includes(pkgs[0]), false);
  assert.equal(state.engine.running, true, "other tracked app keeps engine running");
  assert.equal(state.tracked.length, pkgs.length - 1);

  // Remove the remaining tracked apps; the engine waits for the grace window.
  while (state.tracked.length) {
    expectOk(callBackend(backend, "force-stop", [b64(state.tracked[0])]));
  }
  assert.equal(state.engine.running, true, "the engine stays up for the shutdown grace");
  assert.equal(state.tracked.length, 0);
  assert.equal(state.shutdownPending, true);
  const pending = expectOk(callBackend(backend, "status"));
  assert.equal(pending.auto.shutdown_pending, true);
  assert.equal(typeof pending.auto.shutdown_at, "string");
  assert.ok(Date.parse(pending.auto.shutdown_at) > Date.now() - 1000, "shutdown_at is in the future");

  // A force-stop of a selected-but-untracked app must not extend the grace.
  const scheduledAt = state.shutdownAt;
  expectOk(callBackend(backend, "force-stop", [b64(pkgs[0])]));
  assert.equal(state.shutdownAt, scheduledAt, "repeated force-stop does not reschedule shutdown");

  // Expire the grace; the next status poll lazily stops the preview engine.
  state.shutdownAt = Date.now() - 1;
  const stopped = expectOk(callBackend(backend, "status"));
  assert.equal(state.engine.running, false);
  assert.equal(stopped.auto.shutdown_pending, false);
  assert.equal(stopped.auto.shutdown_at, "");

  expectErr(callBackend(backend, "force-stop", [b64("not a package")]), "invalid_argument");
  expectErr(callBackend(backend, "force-stop", [b64("com.example.notselected")]), "not_selected");
  backend.failNext("force-stop", "force_stop_failed", "模拟强行停止失败。");
  expectErr(callBackend(backend, "force-stop", [b64(pkgs[0])]), "force_stop_failed");
});

test("overview: compact chip menu alignment stays inside the viewport", () => {
  const menu = { width: 128 };
  // Centered under a middle chip: no edge class needed.
  assert.equal(chipMenuAlignment({ left: 150, width: 56 }, menu, 390), "center");
  // Chip at the left edge: align the menu's left edge with the chip.
  assert.equal(chipMenuAlignment({ left: 12, width: 56 }, menu, 390), "left");
  // Chip at the right edge: align the menu's right edge with the chip.
  assert.equal(chipMenuAlignment({ left: 310, width: 68 }, menu, 390), "right");
  // A menu that just fits with the 8 px margin stays centered.
  assert.equal(chipMenuAlignment({ left: 84, width: 56 }, menu, 390), "center");
  // Missing/zero layout data (older engines or the DOM harness) keeps default.
  assert.equal(chipMenuAlignment({ left: 0, width: 0 }, menu, 390), "center");
  assert.equal(chipMenuAlignment({ left: 0, width: 56 }, menu, 0), "center");
});

test("keyboard fields: only text-entry inputs and textareas qualify", () => {
  const input = (type, extra = {}) => ({
    nodeType: 1,
    tagName: "INPUT",
    disabled: false,
    readOnly: false,
    getAttribute: (name) => (name === "type" ? type : null),
    ...extra,
  });
  for (const type of [null, "text", "search", "url", "email", "tel", "number", "password", "SEARCH"]) {
    assert.equal(isKeyboardField(input(type)), true, `type ${type} should summon a keyboard`);
  }
  for (const type of ["checkbox", "radio", "file", "hidden", "submit", "button", "range", "color", "date", "time"]) {
    assert.equal(isKeyboardField(input(type)), false, `type ${type} should not be treated as a text field`);
  }
  assert.equal(isKeyboardField({ nodeType: 1, tagName: "TEXTAREA" }), true);
  assert.equal(isKeyboardField({ nodeType: 1, tagName: "DIV" }), false);
  assert.equal(isKeyboardField({ nodeType: 1, tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isKeyboardField(input("search", { disabled: true })), false);
  assert.equal(isKeyboardField(input("search", { readOnly: true })), false);
  assert.equal(isKeyboardField(null), false);
});

test("keyboard viewport height picks the keyboard-reduced reading", () => {
  assert.equal(keyboardViewportHeight({ innerHeight: 754, visualViewport: { height: 754 } }), 754);
  // Target device after the IME opens: the layout viewport shrinks to 481 while
  // the visual viewport reports 482. One pixel of rounding must not matter.
  assert.equal(keyboardViewportHeight({ innerHeight: 481, visualViewport: { height: 482 } }), 481);
  // WebViews that resize only the visual viewport still yield the smaller height.
  assert.equal(keyboardViewportHeight({ innerHeight: 754, visualViewport: { height: 481 } }), 481);
  assert.equal(keyboardViewportHeight({ innerHeight: 754 }), 754);
  assert.equal(keyboardViewportHeight({ visualViewport: { height: 500 } }), 500);
  assert.equal(keyboardViewportHeight({}), 0);
  assert.equal(keyboardViewportHeight(null), 0);
});

test("keyboard scroll delta centres a covered field between sticky chrome and the IME", () => {
  // Nodes page on the target: topbar 140 px, focused search 492..538, keyboard
  // leaves a 481 px viewport. The old position was entirely behind the IME.
  const delta = keyboardScrollDelta({ fieldTop: 492, fieldBottom: 538, viewportHeight: 481, topInset: 140 });
  assert.ok(delta > 0, "field below the keyboard needs positive (downward) scroll");
  const topAfter = 492 - delta;
  assert.ok(topAfter >= 152 && topAfter + 46 <= 469, "field lands within the unobstructed area");
  // Already clear: no scroll, including when the keyboard is closed.
  assert.equal(keyboardScrollDelta({ fieldTop: 200, fieldBottom: 246, viewportHeight: 481, topInset: 140 }), 0);
  assert.equal(keyboardScrollDelta({ fieldTop: 500, fieldBottom: 546, viewportHeight: 754, topInset: 140 }), 0);
});

test("keyboard scroll delta respects the apps bar, sticky header and tall textareas", () => {
  // Apps page: the sticky save bar owns the bottom strip above the keyboard.
  const withBar = keyboardScrollDelta({
    fieldTop: 492,
    fieldBottom: 538,
    viewportHeight: 481,
    topInset: 140,
    bottomObstruction: 400,
  });
  assert.ok(492 - withBar >= 152);
  assert.ok(538 - withBar <= 388, "field stays above the apps bar");
  // A field scrolled behind the sticky header is pulled back down.
  const upward = keyboardScrollDelta({ fieldTop: 100, fieldBottom: 146, viewportHeight: 481, topInset: 140 });
  assert.ok(upward < 0);
  assert.ok(100 - upward >= 152);
  // A tall YAML textarea cannot fit fully; pin its top below the header so the
  // start/caret remains reachable.
  const tall = keyboardScrollDelta({ fieldTop: 490, fieldBottom: 850, viewportHeight: 481, topInset: 140 });
  assert.equal(tall, 490 - 152);
  assert.equal(keyboardScrollDelta({ fieldTop: 0, fieldBottom: 0, viewportHeight: 481, topInset: 140 }), 0);
});

test("keyboard avoidance re-checks on resize, scrolls once and cleans up", () => {
  let rect = { top: 492, bottom: 538, width: 300, height: 46 };
  let scrollCalls = 0;
  const docListeners = new Map();
  const winListeners = new Map();
  const timers = [];
  const field = {
    nodeType: 1,
    tagName: "INPUT",
    disabled: false,
    readOnly: false,
    isConnected: true,
    getAttribute: (name) => (name === "type" ? "search" : null),
    getBoundingClientRect: () => rect,
  };
  const topbar = { getBoundingClientRect: () => ({ top: 0, bottom: 140, height: 140, width: 360 }) };
  const doc = {
    activeElement: field,
    addEventListener: (type, handler) => docListeners.set(type, handler),
    removeEventListener: (type) => docListeners.delete(type),
    querySelector: (selector) => (selector === ".topbar" ? topbar : null),
  };
  const win = {
    innerHeight: 481,
    scrollX: 0,
    scrollY: 0,
    visualViewport: { height: 482, addEventListener() {}, removeEventListener() {} },
    addEventListener: (type, handler) => winListeners.set(type, handler),
    removeEventListener: (type) => winListeners.delete(type),
    requestAnimationFrame: (callback) => {
      callback();
      return 0;
    },
    cancelAnimationFrame() {},
    setTimeout: (callback) => {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout() {},
    scrollBy: (x, y) => {
      scrollCalls += 1;
      rect = { ...rect, top: rect.top - y, bottom: rect.bottom - y };
    },
  };
  const cleanup = initKeyboardAvoidance({ doc, win });
  const onResize = winListeners.get("resize");
  assert.equal(typeof onResize, "function");
  onResize();
  assert.equal(scrollCalls, 1, "resize scrolls the covered field into view");
  assert.ok(rect.top >= 152 && rect.bottom <= 469);
  for (const timer of timers) timer();
  assert.equal(scrollCalls, 1, "follow-up checks are idempotent once the field is clear");
  cleanup();
  assert.equal(docListeners.has("focusin"), false);
  assert.equal(winListeners.has("resize"), false);
});

test("mock: failNext injects one controller-style error, bad commands are rejected", () => {
  const backend = demo.create({ scenario: "running" });
  backend.failNext("apps-set", "save_failed", "保存设置失败，请重试。");
  const failed = expectErr(callBackend(backend, "apps-set", [b64("com.tencent.mm\n")]), "save_failed");
  assert.equal(failed.message, "保存设置失败，请重试。");
  assert.equal(expectOk(callBackend(backend, "apps-set", [b64("com.tencent.mm\n")])).selected_count, 1);

  expectErr(backend.handle("rm -rf /"), "invalid_argument");
  expectErr(backend.handle(`${demo.prefix} no-such-command`), "invalid_argument");
  expectErr(backend.handle(`${demo.prefix} upload-commit`), "invalid_argument");
  expectErr(backend.handle(`${demo.prefix} upload-chunk ${"a".repeat(32)}`), "invalid_argument");
});

test("mock: upload-begin works on an unconfigured install and importing enables a source", () => {
  const backend = demo.create({ scenario: "unconfigured" });
  const result = uploadToBackend(backend, "proxies:\n  - name: 首次节点\n    type: ss\n", "first.yaml");
  const committed = expectOk(result.result);
  assert.equal(committed.type, "file");
  assert.equal(committed.selected_proxy, "🚀 节点选择");
  const status = expectOk(callBackend(backend, "status"));
  assert.equal(status.source.configured, true);
  assert.equal(status.source.file_name, "first.yaml");
  const imported = expectOk(callBackend(backend, "import-url", [b64("https://example.com/new-sub")]));
  assert.equal(imported.file_name, "");
  assert.equal(imported.host, "example.com");
  assert.equal(imported.selected_proxy, "🚀 节点选择");
  // Importing a URL clears the local file name, as documented.
  assert.equal(expectOk(callBackend(backend, "status")).source.file_name, "");
});

test("mock: status last_change_at is null for idle scenarios and ISO when present", () => {
  const unconfigured = expectOk(callBackend(demo.create({ scenario: "unconfigured" }), "status"));
  assert.equal(unconfigured.auto.last_change_at, null);
  assert.equal(unconfigured.auto.foreground_package, "");
  const running = expectOk(callBackend(demo.create({ scenario: "running" }), "status"));
  assert.ok(Number.isFinite(Date.parse(running.auto.last_change_at)));
  assert.ok(Number.isFinite(Date.parse(running.daemon.started_at)));
  assert.ok(Number.isFinite(Date.parse(running.engine.started_at)));
  assert.ok(Number.isFinite(Date.parse(running.source.updated_at)));
});

test("compat: replaceChildren shim fills the WebView 83 gap without overriding native methods", () => {
  const source = readFileSync(new URL("../../webui/modules/compat.js", import.meta.url), "utf8");
  class FakeNode {}
  class FakeElement extends FakeNode {
    constructor() {
      super();
      this.children = [];
    }
    get firstChild() {
      return this.children.length ? this.children[0] : null;
    }
    removeChild(node) {
      const index = this.children.indexOf(node);
      if (index >= 0) this.children.splice(index, 1);
      return node;
    }
    appendChild(node) {
      this.children.push(node);
      return node;
    }
  }
  class FakeDocument extends FakeNode {}
  class FakeDocumentFragment extends FakeNode {}
  const fakeDocument = {
    createTextNode(text) {
      return { nodeType: 3, text };
    },
  };
  runInNewContext(source, {
    Node: FakeNode,
    Element: FakeElement,
    Document: FakeDocument,
    DocumentFragment: FakeDocumentFragment,
    document: fakeDocument,
  });
  for (const Ctor of [FakeElement, FakeDocument, FakeDocumentFragment]) {
    assert.equal(typeof Ctor.prototype.replaceChildren, "function");
  }
  const host = new FakeElement();
  host.children.push(new FakeNode());
  const first = new FakeElement();
  const second = new FakeElement();
  host.replaceChildren(first, "text", second);
  assert.deepEqual(host.children, [first, { nodeType: 3, text: "text" }, second]);
  host.replaceChildren();
  assert.equal(host.firstChild, null);

  const native = function nativeReplaceChildren() {};
  class ModernElement extends FakeElement {}
  ModernElement.prototype.replaceChildren = native;
  class ModernFragment extends FakeNode {}
  ModernFragment.prototype.replaceChildren = native;
  runInNewContext(source, {
    Node: FakeNode,
    Element: ModernElement,
    Document: FakeDocument,
    DocumentFragment: ModernFragment,
    document: fakeDocument,
  });
  assert.equal(ModernElement.prototype.replaceChildren, native);
  assert.equal(ModernFragment.prototype.replaceChildren, native);
});
