/*
 * dom-e2e.mjs — end-to-end WebUI logic tests against a DOM shim.
 *
 * The unmodified webui/app.js + pages are executed in Node with the real
 * index.html parsed by ./dom-shim.mjs, wired to an in-memory ksu bridge that
 * delegates to the preview backend (webui/mock.js). This exercises the actual
 * UI code paths: bridge commands, polling, routing, modal/toast, apps draft &
 * save, URL import, chunked Chinese YAML upload, node selection/delay, logs,
 * error banners and text rendering of hostile node/error strings.
 *
 * It does NOT verify visual layout/CSS (no layout engine here). A real browser
 * check remains necessary for pixels, overflow and CSP enforcement.
 *
 * Usage (from netlattice-clash/):
 *   node tests/webui/dom-e2e.mjs --mode=full
 *   node tests/webui/dom-e2e.mjs --mode=polling
 *   node tests/webui/dom-e2e.mjs --mode=scenario --scenario=error
 *   node tests/webui/dom-e2e.mjs --mode=scenario --scenario=running --theme=dark
 *   node tests/webui/dom-e2e.mjs --mode=boot-error
 *   node tests/webui/dom-e2e.mjs --mode=demo
 *   node tests/webui/dom-e2e.mjs --mode=unsupported
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createDom, installDom, FakeEvent } from "./dom-shim.mjs";
import { bytesToBase64, base64ToBytes, base64ToText, concatBytes, utf8Bytes, CHUNK_BYTES } from "../../webui/modules/bytes.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "../..");
const webuiRoot = path.join(projectRoot, "webui");
const require = createRequire(import.meta.url);
const demo = require(path.join(webuiRoot, "mock.js"));

function arg(name, fallback) {
  const withEquals = process.argv.find((item) => item.startsWith(`--${name}=`));
  if (withEquals !== undefined) return withEquals.slice(name.length + 3);
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : fallback;
}

const mode = arg("mode", "full");
const scenarioArg = arg("scenario", "running");
const themeArg = arg("theme", "");

const html = fs.readFileSync(path.join(webuiRoot, "index.html"), "utf8");
let search = "";
if (mode === "demo") search = `?demo=1&scenario=${encodeURIComponent(scenarioArg)}`;
const dom = createDom(html, { webuiRoot, search, hash: arg("hash", "") });
installDom(dom);
if (themeArg === "light" || themeArg === "dark" || themeArg === "system") {
  dom.localStorage.setItem("netlattice-clash.theme", themeArg);
}

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fire = (target, type, init = {}) => target.dispatchEvent(new FakeEvent(type, init));
const textOf = (element) => (element ? element.textContent : "").replace(/\s+/g, " ").trim();
const text = (id) => textOf($(id));
const lastHistory = () => {
  const calls = globalThis.history && Array.isArray(globalThis.history.calls) ? globalThis.history.calls : [];
  return calls[calls.length - 1] || {};
};

let passCount = 0;
function section(title) {
  console.log(`\n== ${title} ==`);
}
function check(condition, label) {
  if (!condition) throw new Error(`CHECK FAILED: ${label}`);
  passCount += 1;
  console.log(`  PASS  ${label}`);
}
async function waitFor(label, predicate, timeout = 5000) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(8);
  }
  throw new Error(`TIMEOUT waiting for: ${label}${lastError ? ` (last error: ${lastError.message})` : ""}`);
}
function setValue(input, value) {
  input.value = value;
  fire(input, "input");
}

// --------------------------------------------------------------------------
// fake KSU bridge (only for modes that do not load the demo loader)
// --------------------------------------------------------------------------
let backend = null;
let commandLog = [];
const stats = { maxActiveChunks: 0 };
let setLatency = () => {};

function installFakeKsu(scenario) {
  backend = demo.create({ scenario });
  commandLog = [];
  const latencies = {
    status: 3,
    apps: 6,
    "apps-refresh": 12,
    "apps-set": 18,
    "import-url": 30,
    "subscription-update": 25,
    "upload-begin": 2,
    "upload-chunk": 6,
    "upload-commit": 30,
    "upload-abort": 2,
    select: 18,
    proxies: 6,
    delay: 25,
    logs: 8,
  };
  let activeChunks = 0;
  setLatency = (sub, ms) => { latencies[sub] = ms; };
  globalThis.ksu = {
    exec(command, optionsJson, callbackName) {
      commandLog.push({ command, optionsJson, callbackName });
      const rest = command.startsWith(demo.prefix) ? command.slice(demo.prefix.length + 1) : command;
      const sub = rest.split(" ")[0];
      if (sub === "upload-chunk") {
        activeChunks += 1;
        stats.maxActiveChunks = Math.max(stats.maxActiveChunks, activeChunks);
      }
      const latency = latencies[sub] === undefined ? 5 : latencies[sub];
      setTimeout(() => {
        let result;
        try {
          result = backend.handle(command);
        } catch (error) {
          result = { ok: false, error: { code: "internal_error", message: "harness mock crashed" } };
        }
        if (sub === "upload-chunk") activeChunks -= 1;
        const callback = globalThis[callbackName];
        if (typeof callback === "function") {
          callback(result.ok ? 0 : 1, JSON.stringify(result), result.ok ? "" : "harness-stderr-must-not-be-displayed");
        }
      }, latency);
    },
  };
}

function appRow(packageName) {
  return document.querySelectorAll(".app-row").find((row) => row.getAttribute("data-pkg") === packageName);
}
function selectedChip(packageName) {
  return $("selected-apps-list").querySelectorAll(".pick-chip").find((chip) => chip.getAttribute("data-pkg") === packageName);
}
function missingChips() {
  return $("selected-apps-list").querySelectorAll(".pick-chip--missing");
}
function radioFor(name) {
  return document.querySelectorAll(".proxy-radio-input").find((input) => input.getAttribute("data-proxy-name") === name);
}
function chooseRadio(name) {
  const input = radioFor(name);
  if (!input) throw new Error(`proxy radio not found: ${name}`);
  input.checked = true;
  fire(input, "change");
}
let pointerSeq = 0;
async function pointerSwipe(target, { from = [320, 500], to = [160, 505], steps = 4, hold = 0 } = {}) {
  const pointerId = (pointerSeq += 1);
  const point = (x, y) => ({
    pointerId, pointerType: "touch", isPrimary: true, button: 0,
    clientX: x, clientY: y, bubbles: true, cancelable: true,
  });
  fire(target, "pointerdown", point(from[0], from[1]));
  for (let index = 1; index <= steps; index += 1) {
    const t = index / steps;
    fire(document, "pointermove", point(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t));
  }
  if (hold) await sleep(hold);
  fire(document, "pointerup", point(to[0], to[1]));
  await sleep(10);
}
async function waitModal() {
  await waitFor("confirm modal", () => $("modal-root").hidden === false);
}
function confirmModal() {
  const button = document.querySelector("[data-modal-confirm]");
  if (!button) throw new Error("modal confirm button missing");
  button.click();
}
function commandParts(entry) {
  const rest = entry.command.slice(demo.prefix.length + 1);
  const firstSpace = rest.indexOf(" ");
  if (firstSpace < 0) return { sub: rest, args: [] };
  const tail = rest.slice(firstSpace + 1);
  return { sub: rest.slice(0, firstSpace), args: tail === "" ? [""] : tail.split(" ") };
}
function seedYaml(extraComments, names) {
  const lines = [
    "mixed-port: 7890",
    "mode: rule",
    "proxies:",
  ];
  names.forEach((name, index) => {
    lines.push(`  - name: ${name}`);
    lines.push(index % 2 === 0 ? "    type: ss" : "    type: vmess");
    lines.push(`    server: 198.51.100.${10 + index}`);
    lines.push("    port: 443");
    lines.push(`    password: "测试密码 ${index}"`);
  });
  const comments = [];
  for (let index = 0; index < extraComments; index += 1) {
    comments.push(`# 中文注释行 ${index}：这是一段用于跨分块边界的 UTF-8 文本，包含多字节字符与 English words。`);
  }
  return [...comments, ...lines].join("\n") + "\n";
}

function fail(error) {
  throw error;
}

// ==========================================================================
// FULL
// ==========================================================================
async function runFull() {
  await waitFor("boot: overview hero", () => text("hero-title") === "代理已连接", 6000);

  section("Boot · overview (scenario: running)");
  check(text("hero-signal-text") === "代理已连接", "hero signal text");
  check($("hero-signal").classList.contains("signal--success"), "hero signal uses success tone");
  check($("hero-actions").textContent.includes("切换节点") && $("hero-actions").textContent.includes("管理应用") && !$("hero-actions").textContent.includes("查看日志"), "connected session shows switch-node and manage-app actions");
  check(text("hero-alerts") === "" && $("hero-alerts").hidden === true, "no hero alerts on a clean status");
  check(text("fact-exit") === "香港 01 · HKG Premium IPLC", "fact 01 shows effective exit");
  check(text("fact-exit-sub") === "🚀 节点选择 → 香港 01 · HKG Premium IPLC", "fact 01 explains group → effective");
  check(text("fact-apps") === "3个" && text("fact-apps-sub") === "打开时自动启动代理", "fact 02 counts selected apps");
  check(text("fact-tracked") === "2个" && text("fact-tracked-sub") === "本次会话已打开且仍存活", "fact 03 counts tracked apps");
  check(text("fact-engine") === "运行中" && text("fact-engine-sub").includes("Mihomo v1.19.36") && text("fact-engine-sub").includes("TUN mnclash0 已就绪"), "fact 04 shows engine + TUN");
  check($("tracked-panel").hidden === false && $("tracked-chips").textContent.includes("微信") && $("tracked-chips").textContent.includes("哔哩哔哩"), "tracked chips use app labels");
  check(text("tracked-note").includes("2"), "tracked note count");
  check(text("session-foreground") === "微信" && text("session-foreground-sub") === "com.tencent.mm", "session foreground maps label and package");
  check(text("session-change").includes("秒前") || text("session-change") === "刚刚", "session change shows relative time");
  check(text("session-daemon") === "运行中" && text("session-daemon-sub").includes("PID 2345"), "session shows daemon pid");
  check(text("footer-version") === "v0.1.4", "footer version comes from status");
  check(document.title === "概览 · NetLattice Clash", "document title names the active page");
  check($("tab-overview").getAttribute("aria-selected") === "true" && $("page-overview").hidden === false, "initial tab/panel active");
  check($("global-banners").hidden === true, "no global banners on a clean status");
  check(location.hash === "#overview" && lastHistory().type === "replace" && lastHistory().url === "#overview", "overview is the single root history entry");

  section("Theme cycle + persistence");
  $("theme-toggle").click();
  check(document.documentElement.getAttribute("data-theme-pref") === "light" && document.documentElement.getAttribute("data-theme") === "light", "theme → light");
  check(dom.localStorage.getItem("netlattice-clash.theme") === "light", "theme persisted to localStorage");
  $("theme-toggle").click();
  check(document.documentElement.getAttribute("data-theme") === "dark" && dom.localStorage.getItem("netlattice-clash.theme") === "dark", "theme → dark");
  $("theme-toggle").click();
  check(document.documentElement.getAttribute("data-theme-pref") === "system" && dom.localStorage.getItem("netlattice-clash.theme") === "system", "theme → system");
  check(text("toast-region").includes("外观：跟随系统"), "theme change toast");
  check($("toast-region").getAttribute("aria-live") === "polite", "toast region is aria-live polite");

  section("Apps · catalog, draft, save, errors, search, filters");
  $("tab-apps").click();
  await waitFor("apps list", () => document.querySelectorAll(".app-row").length === 25);
  check($("page-apps").hidden === false && $("page-overview").hidden === true, "apps panel shown");
  check(location.hash === "#apps" && $("tab-apps").getAttribute("aria-selected") === "true" && $("tab-overview").getAttribute("aria-selected") === "false", "hash + tab state");
  check(lastHistory().type === "push" && lastHistory().url === "#apps", "overview → subpage pushes one history entry");
  check(document.title === "应用 · NetLattice Clash", "title follows tab");
  check(text("count-all") === "25" && text("count-user") === "17" && text("count-system") === "8", "category counts");
  check(text("apps-count") === "已选择 3 个" && text("apps-bar-state") === "与已保存一致", "bar reflects saved selection");
  check($("apps-save").disabled === true && $("apps-undo").disabled === true, "save/undo disabled when clean");
  check($("selected-apps-panel").hidden === false && text("selected-apps-count") === "3 个", "selected-apps panel reflects the saved selection");
  check($("selected-apps-list").querySelectorAll(".pick-chip").length === 3 && $("selected-apps-list").textContent.includes("微信"), "selected-apps list shows app labels");
  check($("selected-apps-warning").hidden === true && $("selected-apps-clean").hidden === true, "no missing-app warning for a clean selection");
  const removeGaode = selectedChip("com.autonavi.minimap");
  check(removeGaode !== undefined, "selected-apps chip exposes a remove button");
  removeGaode.querySelector(".pick-chip-remove").click();
  await waitFor("selected chip removal updates catalog", () => appRow("com.autonavi.minimap").getAttribute("aria-checked") === "false" && text("apps-count") === "已选择 2 个", 2000);
  check(text("apps-bar-state") === "有未保存修改" && selectedChip("com.autonavi.minimap") === undefined, "removing a selected chip dirties the draft");
  $("apps-undo").click();
  await waitFor("undo restores selected chip", () => selectedChip("com.autonavi.minimap") !== undefined && appRow("com.autonavi.minimap").getAttribute("aria-checked") === "true" && text("apps-count") === "已选择 3 个", 2000);
  check(text("apps-bar-state") === "与已保存一致", "undo restores the selected-apps list and catalog");
  const wechatRow = appRow("com.tencent.mm");
  check(wechatRow && wechatRow.getAttribute("aria-checked") === "true" && wechatRow.classList.contains("is-selected"), "selected row is marked checked");
  const longRow = appRow("com.example.really.long.application.package.name.for.layout.testing");
  check(longRow && longRow.querySelector(".app-label").textContent.includes("长名称压力测试") && longRow.title.includes("长名称压力测试"), "long app label rendered in full text");
  check(appRow("com.android.settings").querySelector(".tag--system") !== null, "system tag on system apps");
  appRow("com.eg.android.AlipayGphone").click();
  check(appRow("com.eg.android.AlipayGphone").getAttribute("aria-checked") === "true" && text("apps-count") === "已选择 4 个" && text("apps-bar-state") === "有未保存修改", "toggle marks draft dirty");
  check(text("selected-apps-count") === "4 个" && selectedChip("com.eg.android.AlipayGphone") !== undefined, "selected-apps list follows draft changes");
  check($("apps-save").disabled === false && $("apps-undo").disabled === false, "save/undo enabled when dirty");

  backend.failNext("apps-set", "save_failed", "模拟保存失败，请稍后重试。");
  $("apps-save").click();
  await waitFor("save failure notice", () => text("apps-notices").includes("模拟保存失败"));
  check(text("apps-bar-state") === "保存失败，草稿已保留", "bar keeps failure state");
  check(appRow("com.eg.android.AlipayGphone").getAttribute("aria-checked") === "true" && text("apps-count") === "已选择 4 个", "draft kept after save failure");
  check(backend.getState().selected.includes("com.eg.android.AlipayGphone") === false, "controller not changed on failed save");
  check(text("toast-region").includes("保存失败") && text("toast-region").includes("模拟保存失败"), "error toast shown");
  check($("apps-save").disabled === false, "save retry available");
  await waitFor("save button re-enabled after failure", () => $("apps-save").disabled === false);

  $("apps-save").click();
  await waitFor("saved selection", () => backend.getState().selected.includes("com.eg.android.AlipayGphone"));
  await waitFor("bar clean", () => text("apps-bar-state") === "与已保存一致");
  check(backend.getState().selected.length === 4, "controller received 4 apps");
  check(text("toast-region").includes("已保存，代理内核将按新列表重载"), "success toast text");
  check($("apps-save").disabled === true, "save disabled again");
  check(text("apps-notices").includes("模拟保存失败") === false, "save error notice cleared");

  appRow("com.zhihu.android").click();
  check(text("apps-count") === "已选择 5 个", "toggle adds one");
  $("tab-overview").click();
  check(lastHistory().type === "back", "returning to overview pops the subpage history entry");
  $("tab-apps").click();
  await waitFor("apps rows after tab switch", () => document.querySelectorAll(".app-row").length === 25);
  check(appRow("com.zhihu.android").getAttribute("aria-checked") === "true" && text("apps-count") === "已选择 5 个" && text("apps-bar-state") === "有未保存修改", "draft survives tab switch");
  check(selectedChip("com.zhihu.android") !== undefined && text("selected-apps-count") === "5 个", "selected-apps list survives tab switch with unsaved edits");
  $("apps-undo").click();
  await waitFor("undo", () => text("apps-count") === "已选择 4 个" && text("apps-bar-state") === "与已保存一致");
  check(appRow("com.zhihu.android").getAttribute("aria-checked") === "false", "undo reverts draft");
  check(selectedChip("com.zhihu.android") === undefined && text("selected-apps-count") === "4 个", "undo removes the unsaved app from the selected-apps list");

  const search = $("apps-search");
  setValue(search, "微信");
  check($("apps-search-clear").hidden === false, "search clear appears");
  await waitFor("debounced search", () => document.querySelectorAll(".app-row").length === 1, 2500);
  check(appRow("com.tencent.mm") !== undefined, "search matches label");
  check($("selected-apps-list").querySelectorAll(".pick-chip").length === 4, "selected-apps list is independent of catalog search");
  $("apps-search-clear").click();
  await waitFor("search cleared", () => document.querySelectorAll(".app-row").length === 25);
  check(search.value === "" && $("apps-search-clear").hidden === true, "clear search restores list");

  const filterButtons = document.querySelectorAll("[data-app-filter]");
  filterButtons.find((button) => button.getAttribute("data-app-filter") === "system").click();
  await waitFor("system filter", () => document.querySelectorAll(".app-row").length === 8);
  check(document.querySelectorAll(".app-row").every((row) => row.querySelector(".tag--system") !== null), "system filter shows only system apps");
  filterButtons.find((button) => button.getAttribute("data-app-filter") === "user").click();
  await waitFor("user filter", () => document.querySelectorAll(".app-row").length === 17);
  filterButtons.find((button) => button.getAttribute("data-app-filter") === "all").click();
  await waitFor("all filter", () => document.querySelectorAll(".app-row").length === 25);

  backend.failNext("apps-refresh", "save_failed", "模拟刷新失败。");
  await waitFor("refresh button enabled", () => $("apps-refresh").disabled === false);
  $("apps-refresh").click();
  await waitFor("refresh error notice", () => text("apps-notices").includes("模拟刷新失败"));
  check(document.querySelectorAll(".app-row").length === 25 && text("apps-bar-state") === "与已保存一致", "refresh failure keeps list and draft");
  await waitFor("refresh button enabled again", () => $("apps-refresh").disabled === false);
  $("apps-refresh").click();
  await waitFor("refresh error cleared", () => !text("apps-notices").includes("模拟刷新失败"));

  section("Apps · selected list handles uninstalled selections");
  await waitFor("refresh button enabled before uninstalled check", () => $("apps-refresh").disabled === false);
  backend.getState().selected.push("com.example.uninstalled");
  $("apps-refresh").click();
  await waitFor("uninstalled selection appears", () => missingChips().length === 1, 5000);
  check(text("selected-apps-count") === "5 个" && $("selected-apps-list").querySelectorAll(".pick-chip").length === 5, "selected list includes the uninstalled draft app");
  check(missingChips()[0].textContent.includes("com.example.uninstalled") && $("selected-apps-list").querySelector(".tag--missing").textContent === "已卸载", "uninstalled selection is labelled with its package");
  check($("selected-apps-warning").hidden === false && text("selected-apps-warning").includes("可能已卸载"), "missing selection warning explains the state");
  check($("selected-apps-clean").hidden === false && text("selected-apps-clean").includes("1"), "cleanup action becomes available");
  check(document.querySelectorAll(".app-row").length === 25, "uninstalled selection is not injected into the installed-app catalog");
  missingChips()[0].querySelector(".pick-chip-remove").click();
  await waitFor("uninstalled chip removed", () => missingChips().length === 0);
  check(text("selected-apps-count") === "4 个" && text("apps-bar-state") === "有未保存修改", "removing an uninstalled selection dirties the draft");
  check($("selected-apps-warning").hidden === true && $("selected-apps-clean").hidden === true, "missing warning clears after removal");
  check(backend.getState().selected.includes("com.example.uninstalled") === true, "removal is draft-only until save");
  $("apps-save").click();
  await waitFor("saved after removing uninstalled", () => backend.getState().selected.length === 4
    && backend.getState().selected.includes("com.example.uninstalled") === false
    && text("apps-bar-state") === "与已保存一致", 5000);
  check($("selected-apps-panel").hidden === false && text("selected-apps-count") === "4 个", "selected list remains after saving the cleanup");

  backend.getState().selected.push("com.example.uninstalled.two");
  await waitFor("refresh button enabled before cleanup", () => $("apps-refresh").disabled === false);
  $("apps-refresh").click();
  await waitFor("second uninstalled selection appears", () => missingChips().length === 1, 5000);
  $("selected-apps-clean").click();
  await waitFor("bulk cleanup removes uninstalled from draft", () => text("selected-apps-count") === "4 个"
    && text("apps-bar-state") === "有未保存修改"
    && $("selected-apps-clean").hidden === true, 3000);
  check(text("toast-region").includes("已从草稿移除 1 个已卸载应用"), "bulk cleanup reports draft feedback");
  check(backend.getState().selected.includes("com.example.uninstalled.two") === true, "bulk cleanup is draft-only until save");
  $("apps-save").click();
  await waitFor("saved bulk cleanup", () => backend.getState().selected.length === 4
    && backend.getState().selected.includes("com.example.uninstalled.two") === false
    && text("apps-bar-state") === "与已保存一致", 5000);
  check($("selected-apps-warning").hidden === true && $("selected-apps-clean").hidden === true, "selected list is clean after saving");

  section("Nodes · groups, selection, delay, failure + hostile text");
  $("tab-nodes").click();
  await waitFor("proxy rows", () => document.querySelectorAll(".proxy-row").length === 10);
  check(text("exit-name") === "香港 01 · HKG Premium IPLC", "exit shows effective node");
  check(text("exit-meta") === "GLOBAL · 🚀 节点选择 → 香港 01 · HKG Premium IPLC", "exit meta shows GLOBAL + group → node");
  check(text("exit-badges").includes("实时") && text("exit-badges").includes("10 个选项") && text("exit-badges").includes("内核运行中"), "exit badges live/count/kernel");
  check($("nodes-delay").disabled === false, "delay enabled while engine running");
  check(document.querySelectorAll(".proxy-section-title").map((element) => element.textContent).includes("策略组") && document.querySelectorAll(".proxy-section-title").map((element) => element.textContent).includes("节点"), "proxy sections split groups and nodes");
  check(document.querySelectorAll(".proxy-row.is-selected").length === 1 && document.querySelector(".proxy-row.is-selected").textContent.includes("🚀 节点选择"), "current group marked selected");
  check(document.querySelectorAll(".delay-badge").length === 8, "history delays from live proxies are shown before an explicit test");

  setValue($("nodes-search"), "日本");
  await waitFor("node search", () => document.querySelectorAll(".proxy-row").length === 1);
  check(document.querySelectorAll(".proxy-row")[0].textContent.includes("日本 东京 02"), "node search filters by name");
  $("nodes-search-clear").click();
  await waitFor("node search cleared", () => document.querySelectorAll(".proxy-row").length === 10);

  chooseRadio("🇯🇵 日本 东京 02 · 低延迟");
  await waitFor("node selected", () => backend.getState().current === "🇯🇵 日本 东京 02 · 低延迟" && text("exit-name") === "🇯🇵 日本 东京 02 · 低延迟");
  await waitFor("node rows unlocked", () => document.querySelectorAll(".proxy-radio-input").length > 0 && document.querySelectorAll(".proxy-radio-input").every((input) => input.disabled === false));
  check(text("exit-meta") === "GLOBAL · 🇯🇵 日本 东京 02 · 低延迟", "meta updates for a node");
  check(text("toast-region").includes("出口已切换：🇯🇵 日本 东京 02 · 低延迟"), "select success toast");
  const selectCommands = commandLog.filter((entry) => commandParts(entry).sub === "select");
  check(selectCommands.length >= 1 && base64ToText(commandParts(selectCommands[selectCommands.length - 1]).args[0]) === "🇯🇵 日本 东京 02 · 低延迟", "ui select argument is Base64(UTF-8 name)");
  check(selectCommands[selectCommands.length - 1].optionsJson === JSON.stringify({ cwd: "/" }), "exec options JSON is {cwd:'/'}");
  check(radioFor("🇯🇵 日本 东京 02 · 低延迟").checked === true, "selected radio stays checked");

  chooseRadio("♻️ 自动选择");
  await waitFor("group selected", () => backend.getState().current === "♻️ 自动选择" && text("exit-meta") === "GLOBAL · ♻️ 自动选择 → 🇯🇵 日本 东京 02 · 低延迟");
  await waitFor("node rows unlocked 2", () => document.querySelectorAll(".proxy-radio-input").length > 0 && document.querySelectorAll(".proxy-radio-input").every((input) => input.disabled === false));
  check(text("exit-name") === "🇯🇵 日本 东京 02 · 低延迟", "effective node follows selected group");

  backend.failNext("select", "unknown_proxy", '<img src=x onerror="globalThis.__mnXss=1"> 节点不存在。');
  chooseRadio("香港 02 · HKG BGP");
  await waitFor("select failure notice", () => text("nodes-notices").includes("切换出口失败"));
  check(text("nodes-notices").includes("<img src=x"), "hostile error message is rendered as literal text");
  check(document.querySelectorAll("img").length === 1 && globalThis.__mnXss === undefined, "no <img> element was injected and no script ran");
  check(backend.getState().current === "♻️ 自动选择" && radioFor("♻️ 自动选择").checked === true, "failed select keeps the previous selection (reverted radio)");
  check(text("exit-name") === "🇯🇵 日本 东京 02 · 低延迟", "failed select keeps the previous exit display");
  check(text("toast-region").includes("切换失败") && text("toast-region").includes("<img src=x"), "error toast is plain text");
  const noticeClose = $("nodes-notices").querySelector(".notice-close");
  check(noticeClose !== null, "error notice is dismissible");
  noticeClose.click();
  await waitFor("notice dismissed", () => $("nodes-notices").hidden === true);

  $("nodes-delay").click();
  await waitFor("delay finished", () => text("toast-region").includes("测速完成，延迟结果已更新"));
  await waitFor("delay badges", () => document.querySelectorAll(".delay-badge").length === 8);
  check(document.querySelectorAll(".proxy-row").find((row) => row.textContent.includes("美国 洛杉矶 01")).textContent.includes("超时"), "delay 0 renders 超时");
  check(document.querySelectorAll(".proxy-row").find((row) => row.textContent.includes("英国 伦敦 01")).textContent.includes("—"), "missing delay renders —");
  check(text("exit-badges").includes("测速于"), "exit panel notes the delay test time");
  await waitFor("delay button re-enabled after test", () => $("nodes-delay").disabled === false, 4000);
  check($("nodes-delay").disabled === false, "delay button re-enabled after test");

  section("Subscription · URL import, update, error, modal, paste + file upload");
  $("tab-subscription").click();
  await waitFor("source card", () => text("source-body").includes("example.com"));
  check(text("source-body").includes("订阅链接") && text("source-body").includes("♻️ 自动选择"), "source card shows label/host/current selected proxy");
  check(text("source-body").includes("example.com") && !text("source-body").includes("http"), "source card never shows a full URL");
  check($("sub-update") !== null, "update button shown for a URL source");
  check($("import-panel-url").hidden === false && $("import-panel-file").hidden === true, "URL import tab is default");

  // Modal cancel with Escape — no command should be sent.
  const commandsBeforeEscape = commandLog.length;
  setValue($("sub-url"), "https://example.com/escape-test");
  fire($("url-form"), "submit");
  await waitModal();
  check(document.body.classList.contains("modal-open") && text("modal-root").includes("替换当前配置？"), "custom confirm modal opens for an existing config");
  check(document.activeElement === document.querySelector("[data-modal-cancel]"), "modal focuses the safe cancel action first");
  fire(document, "keydown", { key: "Tab" });
  check(document.activeElement === document.querySelector("[data-modal-confirm]"), "Tab traps focus on the confirm action");
  fire(document, "keydown", { key: "Tab", shiftKey: true });
  check(document.activeElement === document.querySelector("[data-modal-cancel]"), "Shift+Tab moves focus back to cancel");
  fire(document, "keydown", { key: "Escape" });
  await waitFor("modal closed by Escape", () => $("modal-root").hidden === true);
  await sleep(20);
  check($("sub-url").value === "https://example.com/escape-test", "cancel keeps the URL in the input");
  check(commandLog.slice(commandsBeforeEscape).every((entry) => commandParts(entry).sub !== "import-url"), "cancel sends no import-ur command");
  check(document.body.classList.contains("modal-open") === false, "body scroll lock removed after modal close");

  // Failed URL import keeps the input and the old source, and never echoes the URL.
  setValue($("sub-url"), "https://fail.example.com/sub");
  fire($("url-form"), "submit");
  await waitModal();
  confirmModal();
  await waitFor("URL import error", () => text("url-error").includes("订阅下载失败"));
  check(backend.getState().source.host === "example.com", "failed URL import keeps the old source");
  check($("sub-url").value === "https://fail.example.com/sub", "failed URL import keeps the user input");
  check(!text("url-error").includes("https://") && !text("url-error").includes("fail.example.com"), "error text does not echo the subscription URL");
  check(text("toast-region").includes("导入失败"), "URL import failure toast");
  await waitFor("URL submit re-enabled", () => $("url-submit").disabled === false);

  // Successful URL import: credentials are cleared from the input and never rendered.
  setValue($("sub-url"), "https://sub.example.com/clash?token=hidden");
  setValue($("sub-ua"), "  TestAgent/1.0  ");
  fire($("url-form"), "submit");
  await waitModal();
  confirmModal();
  await waitFor("URL import persisted", () => backend.getState().source.host === "sub.example.com");
  await waitFor("source card updated", () => text("source-body").includes("sub.example.com"));
  check($("sub-url").value === "" && $("sub-ua").value === "", "successful URL import clears the URL and User-Agent inputs");
  check($("url-error").hidden === true, "URL error block cleared after success");
  check(text("toast-region").includes("订阅已导入并启用"), "URL import success toast");
  check(!text("source-body").includes("token=hidden") && !text("source-body").includes("https://"), "source card never renders the saved URL or token");
  check(text("global-banners") === "" && $("global-banners").hidden === true, "no global banner during normal operation");
  check($("sub-update") !== null, "update button remains available after URL import");
  const urlImportCommands = commandLog.filter((entry) => commandParts(entry).sub === "import-url");
  const lastImport = commandParts(urlImportCommands[urlImportCommands.length - 1]);
  check(base64ToText(lastImport.args[0]) === "https://sub.example.com/clash?token=hidden", "ui import-url passes Base64(URL)");
  check(lastImport.args.length === 2 && base64ToText(lastImport.args[1]) === "TestAgent/1.0", "ui import-url passes optional Base64(User-Agent) trimmed");
  check(!text("url-error").includes("token=hidden"), "no error leaks the token");

  // Update subscription (URL source).
  const oldUpdatedAt = backend.getState().source.updated_at;
  await sleep(25);
  $("sub-update").click();
  await waitFor("subscription updated", () => backend.getState().source.updated_at !== oldUpdatedAt);
  await waitFor("update toast", () => text("toast-region").includes("订阅已更新并启用"));
  await waitFor("update button re-enabled", () => $("sub-update") !== null && $("sub-update").disabled === false);
  check(commandLog.some((entry) => commandParts(entry).sub === "subscription-update"), "ui subscription-update called");

  // Switch to local YAML tab.
  $("import-tab-file").click();
  await waitFor("file panel", () => $("import-panel-file").hidden === false && $("import-panel-url").hidden === true);
  check($("import-tab-file").getAttribute("aria-selected") === "true", "local YAML tab selected");

  // Empty paste is rejected client-side without opening the modal.
  $("paste-submit").click();
  check(text("file-error").includes("请先粘贴 Clash YAML 内容"), "empty pasted YAML is rejected with a clear message");
  check($("modal-root").hidden === true, "empty paste does not open the replace modal");

  // Large Chinese YAML via paste: chunked Base64 upload, progress, validation.
  const pasteYaml = seedYaml(900, ["香港测试 01", "日本测试 02", "新加坡测试 03"]);
  const pasteBytes = utf8Bytes(pasteYaml);
  check(pasteBytes.byteLength > CHUNK_BYTES * 2, "paste fixture spans at least 3 chunks");
  setLatency("upload-chunk", 24);
  setLatency("upload-commit", 60);
  $("paste-details").open = true;
  setValue($("yaml-text"), pasteYaml);
  check(text("yaml-text-meta").includes("字符") && !text("yaml-text-meta").startsWith("0 "), "paste byte/char counter updates");
  $("paste-submit").click();
  await waitModal();
  const pendingUpload = (async () => {
    const stages = new Set();
    const values = [];
    let cancelSeen = false;
    const started = Date.now();
    while (Date.now() - started < 2500) {
      const progress = $("upload-progress");
      if (progress && progress.hidden === false) {
        stages.add(text("upload-stage"));
        values.push(Number($("upload-bar").value));
        if ($("upload-cancel").hidden === false) cancelSeen = true;
      }
      if (backend.getState().source.type === "file" && $("upload-progress").hidden === true) break;
      await sleep(2);
    }
    return { stages, values, cancelSeen };
  })();
  confirmModal();
  await waitFor("paste upload committed", () => backend.getState().source.type === "file" && backend.getState().source.file_name === "pasted-config.yaml", 6000);
  const progressInfo = await pendingUpload;
  await waitFor("source card shows local file", () => text("source-body").includes("pasted-config.yaml"));
  check(progressInfo.stages.has("正在上传 YAML…") || progressInfo.stages.has("正在校验并启用配置…"), "upload progress UI was shown");
  check(progressInfo.values.some((value) => value > 0 && value <= 100), "progress bar advanced");
  check(progressInfo.cancelSeen, "cancel button visible while uploading chunks");
  check(progressInfo.stages.has("正在校验并启用配置…"), "validating stage displayed");
  check($("upload-progress").hidden === true, "progress hidden after completion");
  check($("yaml-text").value === "" && text("yaml-text-meta").startsWith("0 "), "successful paste upload clears the textarea");
  check($("file-selected").hidden === true, "successful paste upload clears any selected file");
  check(text("source-body").includes("本地 YAML") && $("sub-update") === null, "source card switches to local YAML without an update button");
  check(text("source-body").includes("本地配置不会自动更新"), "local source explains that it is not auto-updated");
  check(text("toast-region").includes("粘贴的 YAML 已导入并启用"), "paste upload success toast");
  check(!text("source-body").includes("https://") && !text("source-body").includes("token=hidden"), "source card still does not show the old URL");

  const uploadCommands = commandLog.map((entry) => ({ entry, parts: commandParts(entry) })).filter((item) => item.parts.sub.startsWith("upload-"));
  const uploadSequence = uploadCommands.map((item) => item.parts.sub);
  check(uploadSequence[0] === "upload-begin" && uploadSequence[uploadSequence.length - 1] === "upload-commit", "upload command order: begin → chunks → commit");
  check(!uploadSequence.includes("upload-abort"), "no abort on successful upload");
  const chunkCommands = uploadCommands.filter((item) => item.parts.sub === "upload-chunk");
  const expectedChunks = Math.ceil(pasteBytes.byteLength / CHUNK_BYTES);
  check(chunkCommands.length === expectedChunks, `upload sent ${expectedChunks} chunks (one per <=48 KiB raw block)`);
  const chunkIds = new Set(chunkCommands.map((item) => item.parts.args[0]));
  const beginId = [...chunkIds][0];
  check(chunkIds.size === 1 && /^[0-9a-f]{32}$/.test(beginId), "all chunks use the same 32-hex upload id returned by upload-begin");
  check(uploadCommands[0].parts.args.length === 0, "upload-begin sends no arguments and returns upload_id");
  const chunkBytesList = chunkCommands.map((item) => base64ToBytes(item.parts.args[1]));
  check(chunkBytesList.every((chunk) => chunk.byteLength > 0 && chunk.byteLength <= CHUNK_BYTES), "every raw chunk is <= 48 KiB");
  check(concatBytes(chunkBytesList).every((value, index) => value === pasteBytes[index]) && concatBytes(chunkBytesList).byteLength === pasteBytes.byteLength, "chunks reassemble byte-for-byte to UTF-8 bytes");
  check(new TextDecoder("utf-8", { fatal: true }).decode(concatBytes(chunkBytesList)) === pasteYaml, "reassembled Chinese YAML decodes cleanly (UTF-8 not broken across chunks)");
  check(stats.maxActiveChunks === 1, "upload chunks were sent strictly serially (max concurrency 1)");
  const commitParts = commandParts(uploadCommands[uploadCommands.length - 1].entry);
  check(commitParts.args[0] === beginId && base64ToText(commitParts.args[1]) === "pasted-config.yaml", "commit uses the upload id and Base64(pasted-config.yaml)");

  // Local file selection: size limit, then a real file read + upload.
  const oversize = { name: "too-big.yaml", size: 8 * 1024 * 1024 + 1, arrayBuffer: async () => new ArrayBuffer(0) };
  $("yaml-file").files = [oversize];
  fire($("yaml-file"), "change");
  await waitFor("oversize rejection", () => text("file-error").includes("超过 8 MiB"));
  check($("file-selected").hidden === true && $("file-submit").disabled === true, "oversize file is rejected before any upload");

  const fileYaml = "proxies:\n  - name: 本地文件节点\n    type: ss\n    server: 198.51.100.20\n    port: 443\n    password: \"测试\"\n";
  const fileBytes = utf8Bytes(fileYaml);
  const fakeFile = { name: "我的配置.yaml", size: fileBytes.byteLength, arrayBuffer: async () => fileBytes.buffer.slice(0) };
  $("yaml-file").files = [fakeFile];
  fire($("yaml-file"), "change");
  await waitFor("file selected", () => $("file-selected").hidden === false && text("file-name") === "我的配置.yaml");
  check(text("file-size").includes("B"), "selected file shows its size");
  check($("file-submit").disabled === false, "file import button enabled after choosing a file");
  check($("modal-root").hidden === true, "choosing a file does not auto-import");
  setLatency("upload-chunk", 6);
  setLatency("upload-commit", 40);
  $("file-submit").click();
  await waitModal();
  check(text("modal-root").includes("替换当前配置"), "replace confirmation shown for a local file");
  check(document.querySelector("[data-modal-confirm]").textContent.includes("替换并导入"), "confirm button label");
  confirmModal();
  await waitFor("file upload committed", () => backend.getState().source.file_name === "我的配置.yaml", 5000);
  await waitFor("source card shows file", () => text("source-body").includes("我的配置.yaml"));
  check($("file-selected").hidden === true && $("yaml-file").value === "", "file selection cleared after success");
  check(text("toast-region").includes("本地 YAML 已导入并启用"), "file upload success toast");
  const commitCommands = commandLog.filter((entry) => commandParts(entry).sub === "upload-commit");
  check(base64ToText(commandParts(commitCommands[commitCommands.length - 1]).args[1]) === "我的配置.yaml", "file name is sent as Base64(UTF-8)");

  // Nothing sensitive is persisted client-side (only the theme key exists).
  const storedKeys = [];
  for (let index = 0; index < dom.localStorage.length; index += 1) storedKeys.push(dom.localStorage.key(index));
  check(storedKeys.length === 1 && storedKeys[0] === "netlattice-clash.theme", "localStorage contains only the theme key");
  check(JSON.stringify(dom.localStorage.getItem("netlattice-clash.theme")).includes("token=hidden") === false, "subscription URL/token never reaches localStorage");

  section("Nodes after config replacement + Logs");
  $("tab-nodes").click();
  await waitFor("nodes reloaded after config change", () => document.querySelectorAll(".proxy-row").length === 3);
  check(text("exit-name") === "本地文件节点", "exit follows the newly imported config");
  check(document.querySelectorAll(".proxy-row").some((row) => row.textContent.includes("本地文件节点")), "new node from uploaded YAML appears in the node list");
  check($("nodes-delay").disabled === false, "delay available after config reload");

  $("tab-logs").click();
  await waitFor("logs loaded", () => text("log-service").includes("预览模拟数据"));
  check($("page-logs").hidden === false, "logs panel shown");
  const firstServiceLine = $("log-service").textContent.trim().split("\n")[0];
  const lastServiceLine = $("log-service").textContent.trim().split("\n").pop();
  check(!firstServiceLine.includes("预览模拟数据") && lastServiceLine.includes("预览模拟数据"), "newest service log line is on top");
  check(text("logs-path-service") === "/data/adb/netlattice-clash/logs/service.log", "service log path comes from status.logs");
  check(text("logs-path-mihomo") === "/data/adb/netlattice-clash/logs/mihomo.log", "mihomo log path comes from status.logs");
  check($("log-service").classList.contains("is-empty") === false && $("logs-copy").disabled === false, "service log has content and copy is enabled");
  check($("logs-download").disabled === false, "download is enabled when logs are loaded");
  $("logs-copy").click();
  await waitFor("clipboard copy", () => typeof globalThis.__MN_DOM__.clipboardText === "string" && globalThis.__MN_DOM__.clipboardText.includes("预览模拟数据"));
  check(text("toast-region").includes("已复制当前日志"), "copy success toast");
  const exportCallsBefore = commandLog.filter((entry) => commandParts(entry).sub === "export-logs").length;
  $("logs-download").click();
  await waitFor("logs export", () => text("logs-notices").includes("预览模式：已模拟保存日志"));
  check(commandLog.filter((entry) => commandParts(entry).sub === "export-logs").length === exportCallsBefore + 1, "download calls export-logs once");
  check(text("logs-notices").includes("/sdcard/Download/NetLattice-Clash/NetLattice-Clash-logs-") && text("logs-notices").includes(".log"), "download result shows the saved .log path");
  check(text("toast-region").includes("已模拟保存日志"), "download shows a success toast in preview mode");
  await waitFor("download button re-enabled", () => $("logs-download").disabled === false);
  $("logs-tab-mihomo").click();
  await waitFor("mihomo tab", () => $("logs-panel-mihomo").hidden === false && $("log-mihomo").textContent.includes("match Global"));
  check($("log-mihomo").classList.contains("is-empty") === false, "mihomo log tab renders content");
  check(text("logs-foot").includes("v0.1.4") && text("logs-foot").includes("进入日志页自动刷新") && text("logs-foot").includes("不实时轮询") && text("logs-foot").includes("新日志在上"), "logs footer includes version, auto-refresh and newest-first hints");
  backend.failNext("logs", "internal_error", "模拟日志读取失败。");
  $("logs-refresh").click();
  await waitFor("logs refresh error", () => text("logs-notices").includes("模拟日志读取失败"));
  check($("log-mihomo").textContent.includes("match Global"), "log refresh failure keeps previous content");
  await waitFor("logs refresh re-enabled", () => $("logs-refresh").disabled === false);
  $("logs-refresh").click();
  await waitFor("logs error cleared", () => !text("logs-notices").includes("模拟日志读取失败"));
  const logsCallsBefore = commandLog.filter((entry) => commandParts(entry).sub === "logs").length;
  await sleep(2300);
  check(commandLog.filter((entry) => commandParts(entry).sub === "logs").length === logsCallsBefore, "logs are not polled automatically (no ui logs calls during a 2.3 s idle window)");
  const logsCallsBeforeReentry = commandLog.filter((entry) => commandParts(entry).sub === "logs").length;
  $("tab-overview").click();
  await waitFor("overview shown for re-entry", () => $("page-overview").hidden === false);
  $("tab-logs").click();
  await waitFor("logs refreshed on re-entry", () => commandLog.filter((entry) => commandParts(entry).sub === "logs").length > logsCallsBeforeReentry);
  await waitFor("re-entry logs loaded", () => $("logs-refresh").disabled === false);
  check(commandLog.filter((entry) => commandParts(entry).sub === "logs").length === logsCallsBeforeReentry + 1, "each entry into the logs page refreshes logs once");

  section("Keyboard nav · history · toast Escape");
  $("tab-apps").focus();
  fire($("tab-apps"), "keydown", { key: "ArrowRight" });
  await waitFor("arrow key navigation", () => $("page-subscription").hidden === false && location.hash === "#subscription");
  check(document.activeElement === $("tab-subscription") && $("tab-subscription").getAttribute("aria-selected") === "true", "arrow key focuses and activates the next tab");
  check(lastHistory().type === "replace" && lastHistory().url === "#subscription", "subpage → subpage replaces rather than stacking history");
  location.hash = "#overview";
  globalThis.dispatchEvent(new FakeEvent("popstate"));
  await waitFor("popstate navigation", () => $("page-overview").hidden === false && $("tab-overview").getAttribute("aria-selected") === "true");
  check(document.title === "概览 · NetLattice Clash", "popstate switches the view and title");
  location.hash = "#main";
  globalThis.dispatchEvent(new FakeEvent("hashchange"));
  await sleep(30);
  check($("page-overview").hidden === false && $("tab-overview").getAttribute("aria-selected") === "true", "unknown hash (skip-link #main) does not switch tabs");
  $("theme-toggle").click();
  await waitFor("theme toast", () => text("toast-region").includes("外观："));
  fire(document, "keydown", { key: "Escape" });
  await sleep(20);
  check(text("toast-region") === "", "Escape dismisses the toast");

  section("Swipe navigation · tab indicator · directional animations");
  location.hash = "#overview";
  globalThis.dispatchEvent(new FakeEvent("popstate"));
  await waitFor("overview ready for swipes", () => $("page-overview").hidden === false && $("tab-overview").getAttribute("aria-selected") === "true");
  check($("tab-indicator") !== null && $("tablist").getAttribute("data-active") === "overview", "tab strip exposes the sliding indicator and tracks the active tab");
  const heroPrimary = $("hero-actions").querySelector("button");
  check(heroPrimary !== null, "overview exposes a button as a swipe start target");
  await pointerSwipe(heroPrimary, { from: [320, 480], to: [150, 486] });
  await waitFor("swipe left opens apps", () => $("page-apps").hidden === false && $("tab-apps").getAttribute("aria-selected") === "true");
  check(location.hash === "#apps" && lastHistory().type === "push", "swipe left pushes the next page onto history");
  check($("page-apps").getAttribute("data-enter") === "forward" && $("tablist").getAttribute("data-active") === "apps", "forward swipe marks the page and tab direction");
  heroPrimary.click();
  await sleep(40);
  check($("page-apps").hidden === false && $("tab-apps").getAttribute("aria-selected") === "true", "the click that follows a swipe is swallowed");
  await waitFor("apps rows after swipe", () => document.querySelectorAll(".app-row").length === 25);
  const selectedChipStart = $("selected-apps-list").querySelector(".pick-chip");
  check(selectedChipStart !== null, "selected-apps chips are available as a swipe start target");
  await pointerSwipe(selectedChipStart, { from: [320, 480], to: [150, 486] });
  await waitFor("swipe from the selected-apps tray opens subscription", () => $("page-subscription").hidden === false && $("tab-subscription").getAttribute("aria-selected") === "true");
  check(location.hash === "#subscription" && lastHistory().type === "replace", "subpage swipe replaces rather than stacking history");
  check($("page-subscription").getAttribute("data-enter") === "forward", "moving forward slides the next page in from the right");
  await pointerSwipe($("page-subscription"), { from: [150, 480], to: [320, 486] });
  await waitFor("swipe right returns to apps", () => $("page-apps").hidden === false && $("tab-apps").getAttribute("aria-selected") === "true");
  check(location.hash === "#apps" && lastHistory().type === "replace", "swipe right replaces to the previous page");
  check($("page-apps").getAttribute("data-enter") === "back", "moving backward slides the previous page in from the left");
  await pointerSwipe($("page-apps"), { from: [150, 480], to: [320, 486] });
  await waitFor("swipe right returns to overview", () => $("page-overview").hidden === false && $("tab-overview").getAttribute("aria-selected") === "true");
  check(lastHistory().type === "back" && $("page-overview").getAttribute("data-enter") === "back", "returning to overview pops the entry and animates backward");
  const historyBeforeEdge = lastHistory();
  await pointerSwipe($("page-overview"), { from: [150, 480], to: [320, 486] });
  await sleep(40);
  check($("page-overview").hidden === false && lastHistory() === historyBeforeEdge, "swiping right on the first page is a no-op at the boundary");
  await pointerSwipe($("page-overview"), { from: [220, 500], to: [226, 350] });
  await sleep(40);
  check($("page-overview").hidden === false && $("tab-overview").getAttribute("aria-selected") === "true", "vertical drags keep scrolling instead of switching pages");
  await pointerSwipe($("page-overview"), { from: [220, 500], to: [244, 502], steps: 2, hold: 160 });
  await sleep(40);
  check($("page-overview").hidden === false && $("tab-overview").getAttribute("aria-selected") === "true", "a short slow horizontal drag does not switch pages");
  $("tab-apps").click();
  await waitFor("apps rows for swipe guards", () => $("page-apps").hidden === false && document.querySelectorAll(".app-row").length === 25);
  check($("nodes-search") !== null, "nodes page exposes a search input for swipe tests");
  await pointerSwipe($("apps-search"), { from: [320, 480], to: [150, 486] });
  await waitFor("unfocused apps search swipe opens subscription", () => $("page-subscription").hidden === false && $("tab-subscription").getAttribute("aria-selected") === "true");
  check(location.hash === "#subscription", "an unfocused search box is a swipe surface");
  $("tab-apps").click();
  await waitFor("apps rows for focused search guards", () => $("page-apps").hidden === false && document.querySelectorAll(".app-row").length === 25);
  $("apps-search").focus();
  await pointerSwipe($("apps-search"), { from: [320, 480], to: [150, 486] });
  await sleep(40);
  check($("page-apps").hidden === false && $("tab-apps").getAttribute("aria-selected") === "true", "a focused search field keeps horizontal drags for editing");
  $("apps-search").blur();
  await pointerSwipe(document.querySelector(".app-row"), { from: [320, 480], to: [150, 486] });
  await waitFor("swipe from an app row opens subscription", () => $("page-subscription").hidden === false);
  check($("page-subscription").hidden === false && $("tab-subscription").getAttribute("aria-selected") === "true", "swiping from an app row opens the next page");
  await pointerSwipe($("sub-url"), { from: [320, 480], to: [150, 486] });
  await sleep(40);
  check($("page-subscription").hidden === false && $("tab-subscription").getAttribute("aria-selected") === "true", "swipes that start in a non-search text input are still ignored");
  await pointerSwipe($("import-tab-url"), { from: [320, 480], to: [150, 486] });
  await waitFor("swipe from a subtab opens the next page", () => $("page-nodes").hidden === false && $("tab-nodes").getAttribute("aria-selected") === "true");
  check(location.hash === "#nodes", "a fitting subtab strip is a swipe surface");
  await pointerSwipe($("nodes-search"), { from: [320, 480], to: [150, 486] });
  await waitFor("unfocused nodes search swipe opens logs", () => $("page-logs").hidden === false && $("tab-logs").getAttribute("aria-selected") === "true");
  check(location.hash === "#logs", "the node search box is a swipe surface while unfocused");
  $("tab-nodes").click();
  await waitFor("nodes ready for focused search guards", () => $("page-nodes").hidden === false);
  $("nodes-search").focus();
  await pointerSwipe($("nodes-search"), { from: [320, 480], to: [150, 486] });
  await sleep(40);
  check($("page-nodes").hidden === false && $("tab-nodes").getAttribute("aria-selected") === "true", "a focused node search field keeps horizontal drags for editing");
  $("nodes-search").blur();
  $("tab-logs").click();
  await waitFor("logs ready for tab swipe", () => $("page-logs").hidden === false);
  await pointerSwipe($("logs-tab-service"), { from: [150, 480], to: [320, 486] });
  await waitFor("swipe from the service log tab opens nodes", () => $("page-nodes").hidden === false && $("tab-nodes").getAttribute("aria-selected") === "true");
  check(location.hash === "#nodes", "the first log tab title is a swipe surface");
  $("tab-logs").click();
  await waitFor("logs ready for the second tab swipe", () => $("page-logs").hidden === false);
  await pointerSwipe($("logs-tab-mihomo"), { from: [150, 480], to: [320, 486] });
  await waitFor("swipe from the mihomo log tab opens nodes", () => $("page-nodes").hidden === false && $("tab-nodes").getAttribute("aria-selected") === "true");
  check(location.hash === "#nodes", "the second log tab title is a swipe surface");
  $("tab-logs").click();
  await waitFor("logs ready for the service heading swipe", () => $("page-logs").hidden === false);
  $("logs-tab-service").click();
  await waitFor("service log tab shown", () => $("logs-panel-service").hidden === false);
  await pointerSwipe($("logs-panel-service").querySelector(".logs-title"), { from: [150, 480], to: [320, 486] });
  await waitFor("swipe from the service log heading opens nodes", () => $("page-nodes").hidden === false);
  check(location.hash === "#nodes", "the service log heading is a swipe surface");
  $("tab-logs").click();
  await waitFor("logs ready for the mihomo heading swipe", () => $("page-logs").hidden === false);
  $("logs-tab-mihomo").click();
  await waitFor("mihomo log tab shown", () => $("logs-panel-mihomo").hidden === false);
  await pointerSwipe($("logs-panel-mihomo").querySelector(".logs-title"), { from: [150, 480], to: [320, 486] });
  await waitFor("swipe from the mihomo log heading opens nodes", () => $("page-nodes").hidden === false);
  check(location.hash === "#nodes", "the mihomo log heading is a swipe surface");
  $("tab-logs").click();
  await waitFor("logs ready for boundary swipe", () => $("page-logs").hidden === false);
  await pointerSwipe($("logs-tab-service"), { from: [320, 480], to: [150, 486] });
  await sleep(40);
  check($("page-logs").hidden === false && $("tab-logs").getAttribute("aria-selected") === "true", "swiping left from the last page stays on logs");
  $("tab-overview").click();
  await waitFor("overview after swipe checks", () => $("page-overview").hidden === false);
  location.hash = "#overview";
  globalThis.dispatchEvent(new FakeEvent("popstate"));

  section("Tracked apps · compact force-stop menu");
  const trackedChips = $("tracked-chips");
  await waitFor("tracked chips before force-stop", () => trackedChips.children.length >= 2);
  const targetItem = trackedChips.children[trackedChips.children.length - 1];
  const chipButton = targetItem.querySelector(".chip-button");
  const chipMenu = targetItem.querySelector(".chip-menu");
  const stopItem = targetItem.querySelector(".chip-menu-item");
  check(chipButton !== null && chipMenu !== null && stopItem !== null, "tracked app renders chip + compact menu");
  check(chipMenu.hidden === true && chipButton.getAttribute("aria-expanded") === "false", "compact menu starts closed");
  // Simulate layout: a chip near either viewport edge must keep its menu on screen.
  targetItem.getBoundingClientRect = () => ({ left: 12, top: 100, right: 68, bottom: 134, width: 56, height: 34 });
  chipMenu.getBoundingClientRect = () => ({ left: 0, top: 0, right: 128, bottom: 44, width: 128, height: 44 });
  chipButton.click();
  check(chipMenu.hidden === false && chipMenu.classList.contains("chip-menu--align-left"), "compact menu clamps to the left viewport edge");
  fire(document, "keydown", { key: "Escape" });
  targetItem.getBoundingClientRect = () => ({ left: 310, top: 100, right: 378, bottom: 134, width: 68, height: 34 });
  chipButton.click();
  check(chipMenu.classList.contains("chip-menu--align-right"), "compact menu clamps to the right viewport edge");
  fire(document, "keydown", { key: "Escape" });
  delete targetItem.getBoundingClientRect;
  delete chipMenu.getBoundingClientRect;
  chipButton.click();
  check(chipMenu.hidden === false && chipButton.getAttribute("aria-expanded") === "true", "clicking a tracked app opens the compact menu");
  check(stopItem.textContent.includes("强行停止"), "compact menu offers force-stop");
  check(document.activeElement === stopItem, "menu force-stop item receives focus");
  fire(document, "keydown", { key: "Escape" });
  check(chipMenu.hidden === true && chipButton.getAttribute("aria-expanded") === "false", "Escape closes the compact menu");
  chipButton.click();
  const beforeChips = trackedChips.children.length;
  const beforeTracked = backend.getState().tracked.length;
  const beforeStopCalls = commandLog.filter((entry) => commandParts(entry).sub === "force-stop").length;
  stopItem.click();
  await waitFor("force-stop command", () => commandLog.filter((entry) => commandParts(entry).sub === "force-stop").length === beforeStopCalls + 1);
  await waitFor("tracked chip removed after force-stop", () => trackedChips.children.length === beforeChips - 1, 4000);
  check(backend.getState().tracked.length === beforeTracked - 1, "force-stop removes the selected tracked app");
  check(text("toast-region").includes("已强行停止"), "force-stop shows a success toast");

  section("Shutdown grace · last tracked app");
  const remainingItem = trackedChips.children[0];
  const remainingButton = remainingItem.querySelector(".chip-button");
  const remainingStop = remainingItem.querySelector(".chip-menu-item");
  remainingButton.click();
  check(remainingItem.querySelector(".chip-menu").hidden === false, "last tracked app opens its menu");
  remainingStop.click();
  await waitFor("last tracked chip removed", () => trackedChips.children.length === 0, 4000);
  await waitFor("shutdown grace hero", () => text("hero-title") === "等待断开代理" && text("hero-signal-text") === "等待断开", 5000);
  check(backend.getState().engine.running === true && backend.getState().shutdownPending === true, "engine stays running during the grace window");
  check($("tracked-panel").hidden === true, "tracked panel hides while waiting to disconnect");
  check($("hero-actions").textContent.includes("切换节点") && $("hero-actions").textContent.includes("管理应用") && !$("hero-actions").textContent.includes("查看日志"), "grace session shows the two session actions");
  check(text("fact-tracked") === "0个" && text("fact-tracked-sub") === "所有应用已关闭，等待断开", "grace facts show zero tracked apps");
  check(text("hero-desc").includes("秒后") || text("hero-desc").includes("即将"), "grace hero describes the delayed shutdown");
  check(text("toast-region").includes("已强行停止"), "last force-stop still reports success");
  backend.getState().shutdownAt = Date.now() - 1;
  await waitFor("grace expiry stops the engine", () => backend.getState().engine.running === false && text("hero-title") === "等待选中应用打开", 7000);
  check(text("fact-engine") === "未运行" && $("tracked-panel").hidden === true, "engine stops after the grace expires");

  check(document.querySelectorAll("img").length === 1, "no injected <img> elements anywhere in the shell");
  check(globalThis.__mnXss === undefined, "hostile node/error strings never executed");
}

// ==========================================================================
// POLLING
// ==========================================================================
async function runPolling() {
  await waitFor("boot", () => text("hero-title") === "代理已连接", 6000);
  const countStatus = () => commandLog.filter((entry) => commandParts(entry).sub === "status").length;
  const initial = countStatus();
  section("Polling · every ~2 s while visible");
  await waitFor("second poll", () => countStatus() >= initial + 1, 3500);
  check(countStatus() >= initial + 1, "status polled again while the page is visible");

  section("Polling · paused while hidden, resumed immediately on show");
  document.hidden = true;
  fire(document, "visibilitychange");
  const hiddenCount = countStatus();
  await sleep(2400);
  check(countStatus() === hiddenCount, "no status polls while document.hidden is true (2.4 s window)");

  backend.failNext("status", "internal_error", '<img src=x onerror="globalThis.__mnPollXss=1"> 模拟状态错误。');
  document.hidden = false;
  fire(document, "visibilitychange");
  await waitFor("status error banner", () => text("global-banners").includes("无法读取运行状态"), 2500);
  check(text("global-banners").includes("<img src=x"), "status error message is rendered as literal text");
  check(document.querySelectorAll("img").length === 1 && globalThis.__mnPollXss === undefined, "no <img> injected from status error");
  check(text("hero-title") === "代理已连接", "previous good status is kept when a refresh fails");
  check(countStatus() >= hiddenCount + 1, "visibility resume triggers an immediate status refresh");
  const failedCount = countStatus();
  await waitFor("next poll after error", () => countStatus() >= failedCount + 1, 3500);
  await waitFor("banner cleared on recovery", () => $("global-banners").hidden === true, 2500);
  check(text("global-banners") === "", "status error banner clears after the next successful poll");

  section("Polling · recovery");
  check(text("hero-title") === "代理已连接" && text("hero-signal-text") === "代理已连接", "overview recovers to the connected state after a failed refresh");
}

// ==========================================================================
// SCENARIOS
// ==========================================================================
async function runScenario() {
  section(`Scenario: ${scenarioArg}`);
  if (themeArg === "dark" || themeArg === "light") {
    check(
      document.documentElement.getAttribute("data-theme") === themeArg
        && document.documentElement.getAttribute("data-theme-pref") === themeArg,
      `stored theme "${themeArg}" is applied at boot`,
    );
  }
  if (scenarioArg === "daemon-down") {
    await waitFor("hero", () => text("hero-title") === "后台服务未运行", 6000);
    check(text("hero-signal-text") === "守护服务离线" && $("hero-signal").classList.contains("signal--danger"), "daemon-down hero signal");
    check($("global-banners").hidden === true, "overview relies on the hero instead of duplicating the daemon banner");
    $("tab-apps").click();
    await waitFor("rows", () => document.querySelectorAll(".app-row").length === 25);
    await waitFor("daemon banner on apps", () => text("global-banners").includes("后台服务未运行"));
    check($("global-banners").hidden === false, "other pages show the daemon-down banner");
    check(document.querySelectorAll(".app-row").length === 25, "apps remain readable while the daemon is down");
    const close = $("global-banners").querySelector(".notice-close");
    check(close !== null, "daemon banner is dismissible");
    close.click();
    await waitFor("daemon banner dismissed", () => $("global-banners").hidden === true);
    $("tab-nodes").click();
    await waitFor("offline node rows", () => document.querySelectorAll(".proxy-row").length === 10);
    check(text("exit-badges").includes("离线配置"), "nodes fall back to offline configuration");
    check($("nodes-delay").disabled === true, "delay disabled while engine is not running");
    check(text("nodes-notices").includes("内核未运行"), "offline hint shown on nodes");
    chooseRadio("香港 01 · HKG Premium IPLC");
    await waitFor("offline save toast", () => text("toast-region").includes("已保存，连接后生效"));
    check(backend.getState().current === "香港 01 · HKG Premium IPLC", "offline selection is saved");
    await waitFor("rows unlocked", () => document.querySelectorAll(".proxy-radio-input").every((input) => input.disabled === false));
  } else if (scenarioArg === "unconfigured") {
    await waitFor("hero", () => text("hero-title") === "先导入 Clash 配置", 6000);
    check($("hero-actions").textContent.includes("前往订阅"), "no-config CTA goes to subscription");
    check(text("hero-signal-text") === "尚未配置", "no-config signal");
    $("tab-subscription").click();
    await waitFor("source empty", () => text("source-body").includes("还没有 Clash 配置"));
    check($("sub-update") === null, "no update button without a config");
    $("tab-nodes").click();
    await waitFor("nodes empty", () => text("nodes-body").includes("还没有 Clash 配置"));
    check($("nodes-body").textContent.includes("前往订阅"), "empty nodes state offers a subscription CTA");
    check($("nodes-delay").disabled === true, "delay disabled without config");
    $("tab-overview").click();
    check($("page-overview").hidden === false, "navigation back to overview works");
    // First import on an unconfigured install: no "replace" confirmation, upload works, then hero becomes no-apps.
    $("tab-subscription").click();
    await waitFor("file tab", () => {
      $("import-tab-file").click();
      return $("import-panel-file").hidden === false;
    });
    $("paste-details").open = true;
    setValue($("yaml-text"), "proxies:\n  - name: 首次配置节点\n    type: ss\n    server: 198.51.100.30\n    port: 443\n    password: \"测试\"\n");
    $("paste-submit").click();
    await sleep(25);
    check($("modal-root").hidden === true, "no replace confirmation when no config exists");
    await waitFor("first upload committed", () => backend.getState().source.configured === true && backend.getState().source.file_name === "pasted-config.yaml", 5000);
    await waitFor("first source card", () => text("source-body").includes("pasted-config.yaml"));
    check(text("toast-region").includes("粘贴的 YAML 已导入并启用"), "first-run paste import succeeds without confirmation");
    await waitFor("hero becomes no-apps after first import", () => {
      $("tab-overview").click();
      return text("hero-title") === "等待选择应用";
    }, 5000);
  } else if (scenarioArg === "no-apps") {
    await waitFor("hero", () => text("hero-title") === "等待选择应用", 6000);
    check($("hero-actions").textContent.includes("选择应用"), "no-apps CTA goes to apps");
    check(text("fact-exit") === "🚀 节点选择" && text("fact-exit-sub") === "打开选中应用后生效" && text("fact-apps") === "0个", "facts show the saved exit and zero apps while the engine is off");
    check(text("fact-apps-sub") === "未选择应用，自动代理不会启动", "no-apps explanation");
    $("tab-nodes").click();
    await waitFor("node rows", () => document.querySelectorAll(".proxy-row").length === 10);
    check($("nodes-delay").disabled === true, "delay disabled while engine is not running");
    check(text("nodes-notices").includes("内核未运行"), "offline hint shown for no-apps scenario");
  } else if (scenarioArg === "error") {
    await waitFor("hero", () => text("hero-title") === "正在启动代理", 6000);
    check(text("hero-signal-text") === "启动异常，正在重试" && $("hero-signal").classList.contains("signal--danger") && $("hero-signal").classList.contains("signal--busy"), "error scenario hero signal is a danger spinner");
    check($("hero-actions").textContent.includes("切换节点") && $("hero-actions").textContent.includes("管理应用") && !$("hero-actions").textContent.includes("查看日志"), "starting-error session shows switch-node and manage-app actions");
    await waitFor("hero alerts", () => text("hero-alerts").includes("最近错误"));
    check(text("hero-alerts").includes("Mihomo 启动失败") && text("hero-alerts").includes("TUN 接口 mnclash0 未就绪"), "last_error is shown as danger alert");
    check(text("hero-alerts").includes("前台应用检测异常") && text("hero-alerts").includes("ActivityManager"), "daemon.foreground_error is shown as a warning");
    check(text("fact-engine") === "启动中" && text("fact-engine-sub").includes("TUN 尚未就绪"), "engine fact reflects starting state");
    $("tab-nodes").click();
    await waitFor("node rows", () => document.querySelectorAll(".proxy-row").length === 10);
    check(text("exit-badges").includes("离线回退") && text("exit-badges").includes("内核运行中"), "nodes shows offline fallback while starting");
    await waitFor("delay button enabled", () => $("nodes-delay").disabled === false);
    $("nodes-delay").click();
    await waitFor("delay failure toast", () => text("toast-region").includes("测速失败"));
    check(text("nodes-notices").includes("测速失败"), "delay failure shown as a dismissible warning notice");
    check(backend.getState().current === "🚀 节点选择", "delay failure does not change the selection");
  } else if (scenarioArg === "starting") {
    await waitFor("hero", () => text("hero-title") === "正在启动代理", 6000);
    check(text("hero-signal-text") === "正在启动" && $("hero-signal").classList.contains("signal--busy") && !$("hero-signal").classList.contains("signal--danger"), "starting hero shows a busy spinner");
    check($("hero-actions").textContent.includes("切换节点") && $("hero-actions").textContent.includes("管理应用") && !$("hero-actions").textContent.includes("查看日志"), "starting session shows switch-node and manage-app actions");
    check(text("fact-engine") === "启动中", "engine fact reflects starting state");
    check(text("hero-alerts") === "", "no error alert while starting normally");
    $("tab-nodes").click();
    await waitFor("node rows", () => document.querySelectorAll(".proxy-row").length === 10);
    check(text("exit-badges").includes("离线回退") && text("exit-badges").includes("内核运行中"), "nodes shows offline fallback while starting");
    check($("nodes-delay").disabled === false, "delay button enabled while engine process exists");
    $("nodes-delay").click();
    await waitFor("delay failure toast", () => text("toast-region").includes("内核尚未就绪"));
    check(text("nodes-notices").includes("测速失败"), "not-ready delay failure is surfaced");
  } else if (scenarioArg === "waiting") {
    await waitFor("hero", () => text("hero-title") === "等待选中应用打开", 6000);
    check(text("fact-engine") === "未运行" && text("fact-tracked") === "0个", "waiting heroes facts");
    check($("hero-actions").textContent.includes("切换节点") && $("hero-actions").textContent.includes("管理应用") && !$("hero-actions").textContent.includes("查看日志"), "waiting session shows switch-node and manage-app actions");
    $("tab-nodes").click();
    await waitFor("node rows", () => document.querySelectorAll(".proxy-row").length === 10);
    check($("nodes-delay").disabled === false && text("nodes-delay").includes("启动并测速"), "offline nodes offer to start the engine for a delay test");
    check(text("nodes-notices").includes("内核未运行"), "offline hint shown");
    check(text("nodes-notices").includes("测速"), "offline hint explains the temporary engine start");
    check(text("exit-badges").includes("离线配置"), "exit badges show offline config");
    chooseRadio("香港 01 · HKG Premium IPLC");
    await waitFor("offline save toast", () => text("toast-region").includes("已保存，连接后生效：香港 01 · HKG Premium IPLC"));
    await waitFor("rows unlocked", () => document.querySelectorAll(".proxy-radio-input").every((input) => input.disabled === false));
    check(text("exit-name") === "香港 01 · HKG Premium IPLC" && backend.getState().current === "香港 01 · HKG Premium IPLC", "offline selection updates current exit");
    $("tab-logs").click();
    await waitFor("logs loaded", () => $("log-service").textContent.includes("NetLattice Clash 控制器"));
    $("logs-tab-mihomo").click();
    await waitFor("empty mihomo log", () => text("log-mihomo") === "暂无日志");
    check($("logs-copy").disabled === true, "copy disabled for an empty log");
    check($("log-mihomo").classList.contains("is-empty"), "empty log has the is-empty state");
    // Back to Nodes with no app open: a delay click must start the probe engine.
    $("tab-nodes").click();
    await waitFor("offline nodes for probe", () => document.querySelectorAll(".proxy-row").length === 10 && $("nodes-delay").disabled === false);
    check(backend.getState().engine.running === false, "engine is still stopped before the probe click");
    $("nodes-delay").click();
    await waitFor("probe delay finished", () => text("toast-region").includes("测速完成，延迟结果已更新"), 6000);
    await waitFor("probe engine auto-started", () => backend.getState().engine.running === true && backend.getState().probeActive === true, 4000);
    check(backend.getState().tracked.length === 0, "probe engine runs without any kept-alive app");
    await waitFor("probe notice", () => text("nodes-notices").includes("测速临时内核运行中"), 5000);
    check(text("nodes-notices").includes("当前没有应用保活"), "probe notice explains that no app is keeping the engine alive");
    await waitFor("nodes refresh after probe", () => text("exit-badges").includes("内核运行中") && $("nodes-delay").disabled === false, 5000);
    check(text("exit-badges").includes("内核运行中"), "nodes update to the running state after the probe starts");
    await waitFor("probe delay badges", () => document.querySelectorAll(".delay-badge").length === 8, 4000);
    check(document.querySelectorAll(".delay-badge").find((badge) => badge.textContent.includes("ms")) !== undefined, "probe delay results are rendered");
    check($("nodes-delay").disabled === false && text("nodes-delay").includes("测速"), "probe engine keeps delay available for retesting");
    $("tab-overview").click();
    await waitFor("probe overview state", () => text("hero-title") === "测速模式运行中", 5000);
    check(text("hero-signal-text") === "临时测速" && $("hero-actions").textContent.includes("切换节点") && $("hero-actions").textContent.includes("管理应用"), "probe overview shows temporary mode with session actions");
    check(text("hero-desc").includes("秒后") || text("hero-desc").includes("即将"), "probe overview explains the temporary lease");
    check(text("fact-tracked") === "0个" && text("fact-tracked-sub") === "当前没有应用保活" && text("fact-engine-sub").includes("临时测速"), "probe overview facts show no app is keeping the engine alive");
  } else if (scenarioArg === "long") {
    await waitFor("hero", () => text("hero-title") === "代理已连接", 6000);
    const longPackage = "com.example.really.long.application.package.name.for.layout.testing";
    check($("tracked-chips").textContent.includes("长名称压力测试"), "long app label appears in tracked chips");
    check($("tracked-chips").children.length === 6, "all six tracked chips rendered");
    $("tab-apps").click();
    await waitFor("apps list", () => document.querySelectorAll(".app-row").length === 25);
    const longRow = appRow(longPackage);
    check(longRow && longRow.querySelector(".app-label").textContent.includes("长名称压力测试"), "apps page keeps the full long label text");
    check(longRow.title.length > 30, "long app row exposes the full label as a title");
    $("tab-nodes").click();
    await waitFor("long node rows", () => document.querySelectorAll(".proxy-row").length === 14);
    const longNodeText = "德国 法兰克福 04 · 这是一个特别特别长的节点名称";
    const longNodeRow = document.querySelectorAll(".proxy-row").find((row) => row.textContent.includes(longNodeText));
    check(longNodeRow && longNodeRow.querySelector(".proxy-name").textContent.includes("不会遮挡右侧内容"), "long node name is rendered in full without truncation in DOM");
    check(text("exit-badges").includes("14 个选项"), "long scenario option count");
  } else if (scenarioArg === "running") {
    await waitFor("hero", () => text("hero-title") === "代理已连接", 6000);
    check(true, "default scenario boots");
  } else {
    throw new Error(`unknown scenario: ${scenarioArg}`);
  }
}

// ==========================================================================
// BOOT ERROR (first status command fails)
// ==========================================================================
async function runBootError() {
  section("Boot with a failing first status command");
  await waitFor("error hero", () => text("hero-title") === "无法读取运行状态", 6000);
  check(text("hero-signal-text") === "连接失败" && $("hero-signal").classList.contains("signal--danger"), "error hero signal is a red failure tone");
  check($("hero-actions").textContent.includes("重试"), "error hero offers a retry action");
  check($("fact-exit").textContent === "—", "no fake data is shown when status was never loaded");
  check($("global-banners").hidden === true, "overview suppresses the duplicate global banner when it already shows the error");
  $("tab-apps").click();
  await waitFor("global status banner on other pages", () => text("global-banners").includes("无法读取运行状态"), 3000);
  check(text("global-banners").includes("模拟启动状态失败"), "global banner shows the controller error message");
  await waitFor("apps list still loads", () => document.querySelectorAll(".app-row").length === 25, 5000);
  check(document.querySelectorAll(".app-row").length === 25, "apps page remains usable when status is unavailable");
  document.hidden = true;
  fire(document, "visibilitychange");
  document.hidden = false;
  fire(document, "visibilitychange");
  await waitFor("status recovers via retry-safe refresh", () => $("global-banners").hidden === true, 5000);
  $("tab-overview").click();
  await waitFor("overview recovers", () => text("hero-title") === "代理已连接", 5000);
  check(text("hero-signal-text") === "代理已连接" && $("fact-exit").textContent === "香港 01 · HKG Premium IPLC", "overview shows real data after status recovers");
}

// ==========================================================================
// DEMO
// ==========================================================================
async function runDemo() {
  section("Preview mode (?demo=1, no real bridge)");
  await waitFor("demo boot", () => text("hero-title") === "代理已连接" || text("hero-title") === "正在读取状态", 8000);
  await waitFor("demo loaded", () => text("hero-title") === "代理已连接", 8000);
  check(typeof globalThis.__MN_DEMO__ === "object" && typeof globalThis.__MN_DEMO__.create === "function", "mock.js loaded via same-origin script and exposed __MN_DEMO__");
  check(typeof globalThis.ksu === "object" && typeof globalThis.ksu.exec === "function", "demo bridge installed as window.ksu.exec");
  check($("preview-bar").hidden === false && text("preview-bar").includes("模拟数据"), "preview bar clearly labels simulated data");
  check($("preview-pill").hidden === false && text("preview-pill") === "预览", "header shows the 预览 pill");
  check(document.title.includes("（预览）"), "document title is marked as preview");
  const options = $("demo-scenario").querySelectorAll("option");
  check(options.length === 8 && $("demo-scenario").value === "running", "scenario selector lists all 8 scenarios");
  check(text("hero-signal-text") === "代理已连接" && text("fact-exit") === "香港 01 · HKG Premium IPLC", "demo data renders through the real UI");
  check(document.body.dataset.mode === "demo", "body marks demo mode");
  $("tab-apps").click();
  await waitFor("demo apps", () => document.querySelectorAll(".app-row").length === 25);
  check(document.querySelectorAll(".app-row").filter((row) => row.getAttribute("aria-checked") === "true").length === 3, "demo apps selection");
}

// ==========================================================================
// UNSUPPORTED
// ==========================================================================
async function runUnsupported() {
  section("No bridge, no demo flag");
  await waitFor("unsupported state", () => $("unsupported").hidden === false, 3000);
  check(text("unsupported-title") === "请通过 KernelSU 模块 WebUI 打开", "clear unsupported empty state");
  check(text("unsupported-text").includes("window.ksu.exec"), "explains the missing KernelSU bridge");
  check($("tabs-wrap").hidden === true && $("pages").hidden === true, "navigation and fake pages are hidden");
  check($("unsupported-preview").hidden === false && $("unsupported-preview").querySelector("a") !== null, "local preview link offered in a plain browser");
  check(document.title === "NetLattice Clash", "unsupported title has no tab suffix");
  check($("global-banners").hidden === true, "no banners or fake data in unsupported mode");
  check($("preview-pill").hidden === true && $("preview-bar").hidden === true, "preview markers stay hidden without ?demo=1");
  await sleep(200);
  check($("unsupported").hidden === false, "unsupported state remains stable");
}

// ==========================================================================
async function main() {
  console.log(`dom-e2e: mode=${mode}${mode === "scenario" ? ` scenario=${scenarioArg}` : ""}${themeArg ? ` theme=${themeArg}` : ""}`);
  if (mode === "full" || mode === "polling" || mode === "scenario" || mode === "boot-error") {
    installFakeKsu(scenarioArg);
  }
  if (mode === "boot-error") backend.failNext("status", "internal_error", "模拟启动状态失败。");
  await import("../../webui/app.js");
  if (mode === "full") await runFull();
  else if (mode === "polling") await runPolling();
  else if (mode === "scenario") await runScenario();
  else if (mode === "boot-error") await runBootError();
  else if (mode === "demo") await runDemo();
  else if (mode === "unsupported") await runUnsupported();
  else throw new Error(`unknown mode: ${mode}`);
  console.log(`\ndom-e2e: ${passCount} checks passed`);
}

main().then(() => {
  try {
    document.hidden = true;
    document.dispatchEvent(new FakeEvent("visibilitychange"));
    if (typeof globalThis.__MN_DOM__?.document === "object") globalThis.__MN_DOM__.document.hidden = true;
  } catch (error) {
    /* best effort */
  }
  process.exit(0);
}).catch((error) => {
  try {
    console.error("\nDOM E2E FAILURE:", error && error.message ? error.message : error);
    if (error && error.stack) console.error(error.stack.split("\n").slice(0, 6).join("\n"));
    const hero = document.getElementById("hero-title");
    if (hero) console.error("debug: hero-title =", JSON.stringify(hero.textContent));
    const toast = document.getElementById("toast-region");
    if (toast) console.error("debug: toast =", JSON.stringify(toast.textContent));
  } catch (ignored) {
    /* ignore */
  }
  process.exit(1);
});
