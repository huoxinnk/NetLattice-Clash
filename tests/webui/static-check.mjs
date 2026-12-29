/*
 * static-check.mjs — dependency-free static gates for the WebUI.
 *
 * Run from the project root (netlattice-clash/):
 *   node tests/webui/static-check.mjs
 *
 * Checks: required files, strict CSP, no remote resources, no inline
 * scripts/styles/handlers, no HTML-injection APIs, no eval/dynamic import,
 * all API subcommands covered, only the theme key in localStorage, the mock is
 * demo-gated, SVG icons resolve, JS syntax passes `node --check`, and no
 * console output of data. This is not a substitute for a real browser, but it
 * locks down the properties that matter most for a KernelSU WebUI.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "../..");
const webuiRoot = path.join(projectRoot, "webui");

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, ok: !!condition, detail });
}
function read(rel) {
  return fs.readFileSync(path.join(webuiRoot, rel), "utf8");
}
function walk(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).replace(/\\/g, "/"));
  }
  return out.sort();
}

const files = walk(webuiRoot);
const html = read("index.html");
const css = read("styles.css");
const jsFiles = files.filter((file) => file.endsWith(".js"));
const js = Object.fromEntries(jsFiles.map((file) => [file, read(file)]));
const allJs = jsFiles.map((file) => `\n/* ${file} */\n${js[file]}`).join("\n");

// ---------------------------------------------------------------- file set
const required = [
  "index.html",
  "styles.css",
  "app.js",
  "modules/compat.js",
  "theme-init.js",
  "mock.js",
  "icon.png",
  "modules/bytes.js",
  "modules/format.js",
  "modules/dom.js",
  "modules/bridge.js",
  "modules/upload.js",
  "modules/ui.js",
  "modules/keyboard.js",
  "pages/overview.js",
  "pages/apps.js",
  "pages/subscription.js",
  "pages/nodes.js",
  "pages/logs.js",
];
check("required files present", required.every((file) => fs.existsSync(path.join(webuiRoot, file))), required.filter((file) => !fs.existsSync(path.join(webuiRoot, file))).join(", "));
check("icon.png is non-trivial in size", fs.statSync(path.join(webuiRoot, "icon.png")).size > 10000);
check("no package.json / node_modules / build artifacts in webui", files.every((file) => !/(^|\/)(package(-lock)?\.json|node_modules|pnpm-lock\.yaml|dist\/)/.test(file)));

// -------------------------------------------------------------------- CSP
const cspMatch = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i);
const csp = cspMatch ? cspMatch[1] : "";
const directives = new Map(csp.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
  const [name, ...values] = part.split(/\s+/);
  return [name, values.join(" ")];
}));
check("CSP meta present", !!cspMatch);
check("CSP default-src 'none'", directives.get("default-src") === "'none'");
check("CSP script-src 'self' (no inline/eval)", directives.get("script-src") === "'self'");
check("CSP style-src 'self' (no inline)", directives.get("style-src") === "'self'");
check("CSP img-src 'self'", directives.get("img-src") === "'self'");
check("CSP font-src 'self'", directives.get("font-src") === "'self'");
check("CSP connect-src 'none'", directives.get("connect-src") === "'none'");
for (const name of ["object-src", "frame-src", "worker-src", "base-uri", "form-action"]) {
  check(`CSP ${name} 'none'`, directives.get(name) === "'none'", directives.get(name) || "missing");
}
check("CSP has no unsafe-inline / unsafe-eval", !/unsafe-inline|unsafe-eval/.test(csp));
check("CSP meta precedes all scripts, stylesheets and images", (() => {
  const cspIndex = html.indexOf(cspMatch ? cspMatch[0] : "___none___");
  const firstResource = Math.min(
    ...["<script", "<link", "<img"].map((needle) => {
      const index = html.indexOf(needle);
      return index < 0 ? Number.MAX_SAFE_INTEGER : index;
    }),
  );
  return cspIndex >= 0 && cspIndex < firstResource;
})());

// ------------------------------------------------------------------ HTML
const htmlTags = [...html.matchAll(/<([a-zA-Z][\w:-]*)(\s[^<>]*?)?>/g)].map((match) => match[1].toLowerCase());
check("HTML has no inline style attributes", !/(?<![\w-])style\s*=\s*["']/i.test(html));
check("HTML has no inline event-handler attributes", !/(?<![\w-])on[a-z]+\s*=\s*["']/i.test(html));
check("HTML has no inline <style> blocks", !/<style[\s>]/i.test(html));
check("HTML has no inline <script> blocks", !/<script(?![^>]*\bsrc\s*=)[^>]*>/i.test(html));
check("HTML has no <iframe>/<object>/<embed>/<base>", !/<(iframe|object|embed|base)[\s>]/i.test(html));
check("HTML forms have no action attribute", !/<form[^>]*\saction\s*=/i.test(html));
check("HTML has no javascript: URLs", !/javascript:/i.test(html));
check("compat.js loads before theme-init.js and app.js", (() => {
  const compat = html.indexOf('<script src="./modules/compat.js"></script>');
  const theme = html.indexOf('<script src="./theme-init.js"></script>');
  const app = html.indexOf('<script type="module" src="./app.js"></script>');
  return compat > 0 && theme > compat && app > theme;
})());
const remoteAttr = [...html.matchAll(/\b(?:src|href|action)\s*=\s*["'](?:https?:)?\/\//gi)].map((match) => match[0]);
check("HTML loads no remote resources (src/href/action)", remoteAttr.length === 0, remoteAttr.join(", "));
const htmlUrls = [...html.matchAll(/https?:\/\/[^\s"'<>]+/g)].map((match) => match[0]);
const htmlUrlAllow = new Set(["https://example.com/clash.yaml"]);
const unexpectedHtmlUrls = htmlUrls.filter((url) => !htmlUrlAllow.has(url));
check("HTML URL-like strings are placeholders only", unexpectedHtmlUrls.length === 0, unexpectedHtmlUrls.join(", "));
const localRefs = [...html.matchAll(/\b(?:src|href)\s*=\s*["'](\.\/[^"']+)["']/g)].map((match) => match[1]);
check("all relative HTML resources exist", localRefs.every((ref) => fs.existsSync(path.join(webuiRoot, ref.slice(2)))), localRefs.filter((ref) => !fs.existsSync(path.join(webuiRoot, ref.slice(2)))).join(", "));
check("nav has all five pages", ["overview", "apps", "subscription", "nodes", "logs"].every((tab) => html.includes(`id="page-${tab}"`) && html.includes(`id="tab-${tab}"`)));
check("HTML declares zh-CN and a viewport", html.includes('lang="zh-CN"') && /name="viewport"/.test(html));
check("HTML has an aria-live toast region", /id="toast-region"[^>]*role="status"[^>]*aria-live="polite"/.test(html));
check("HTML includes noscript fallback", /<noscript>/.test(html));
check("index.html does not load mock.js", !/mock\.js/.test(html));
check("all HTML ids are unique", (() => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  return new Set(ids).size === ids.length;
})());

// --------------------------------------------------------------- CSS gates
check("CSS has no @import", !/@import\b/i.test(css));
check("CSS has no url() references", !/\burl\s*\(/i.test(css));
check("CSS has no remote URLs", !/https?:\/\//i.test(css));
check("CSS has no expression()", !/expression\s*\(/i.test(css));
check("CSS braces are balanced", (() => {
  let depth = 0;
  for (const char of css) {
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    if (depth < 0) return false;
  }
  return depth === 0;
})());
check("CSS defines light and dark token sets", /html\[data-theme="dark"\]/.test(css) && /html\[data-theme="light"\]/.test(css) && css.includes("--mn-ivory") && css.includes("--mn-signal"));
const usedCssVars = [...css.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]);
const definedCssVars = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
check("every CSS custom property used is defined", usedCssVars.every((name) => definedCssVars.has(name)), [...new Set(usedCssVars.filter((name) => !definedCssVars.has(name)))].join(", "));
check("CSS has mobile, tablet and desktop breakpoints", /max-width:\s*767px/.test(css) && /max-width:\s*520px/.test(css) && /min-width:\s*640px/.test(css) && /min-width:\s*720px/.test(css));

// ---------------------------------------------------------------- JS gates
const forbiddenApis = [
  ["innerHTML", /\binnerHTML\b/],
  ["outerHTML", /\bouterHTML\b/],
  ["insertAdjacentHTML", /\binsertAdjacentHTML\b/],
  ["document.write", /\bdocument\.write(?:ln)?\b/],
  ["createContextualFragment", /\bcreateContextualFragment\b/],
  ["eval", /(?<![\w.])eval\s*\(/],
  ["new Function", /\bnew\s+Function\b/],
  ["dynamic import()", /\bimport\s*\(/],
  ["fetch", /(?<![\w.])fetch\s*\(/],
  ["XMLHttpRequest", /\bXMLHttpRequest\b/],
  ["WebSocket", /\bWebSocket\b/],
  ["EventSource", /\bEventSource\b/],
  ["sendBeacon", /\bsendBeacon\b/],
  ["console.*", /\bconsole\s*\./],
  ["style property", /\.style\b/],
  ["cssText", /\bcssText\b/],
  ["setAttribute('style')", /setAttribute\(\s*["']style["']/],
  ["javascript: URL", /["'`]javascript:/i],
  ["setTimeout(string)", /setTimeout\(\s*["'`]/],
  ["document.cookie", /\bdocument\.cookie\b/],
  ["window.open", /\bwindow\.open\b/],
];
for (const [name, pattern] of forbiddenApis) {
  const hits = [];
  for (const [file, source] of Object.entries(js)) {
    const lines = source.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (pattern.test(line)) hits.push(`${file}:${index + 1}: ${line.trim().slice(0, 110)}`);
    });
  }
  check(`JS forbids ${name}`, hits.length === 0, hits.join(" | "));
}

const allowedJsUrls = [
  "http://www.w3.org/2000/svg",
  "http://",
  "https://",
];
const jsUrls = [...allJs.matchAll(/https?:\/\/[^\s"'`)]*/g)].map((match) => match[0]);
const unexpectedJsUrls = jsUrls.filter((url) => !allowedJsUrls.includes(url) && !url.startsWith("http://www.w3.org/2000/svg"));
check("JS contains no remote URL literals", unexpectedJsUrls.length === 0, unexpectedJsUrls.join(", "));

// API command coverage must match docs/ui-api.md exactly.
const expectedCommands = [
  "status", "apps", "apps-refresh", "apps-set", "import-url", "subscription-update",
  "upload-begin", "upload-chunk", "upload-commit", "upload-abort", "select", "proxies", "delay", "logs",
  "export-logs", "force-stop",
].sort();
const bridgeSource = js["modules/bridge.js"];
const rawCalls = [...bridgeSource.matchAll(/rawExec\(\s*"([a-z-]+)"/g)].map((match) => match[1]).sort();
check("bridge maps exactly the 16 contracted ui subcommands", JSON.stringify(rawCalls) === JSON.stringify(expectedCommands), rawCalls.join(","));
check("bridge uses the contracted command prefix", bridgeSource.includes('"/data/adb/modules/netlattice_clash/bin/netlattice-clash ui"'));
check("bridge calls window.ksu.exec with {cwd:'/'} options JSON", bridgeSource.includes('JSON.stringify({ cwd: "/" })') && /ksu\.exec\(command,\s*EXEC_OPTIONS,\s*callbackName\)/.test(bridgeSource));
check("no page/module calls window.ksu directly except bridge", Object.entries(js).filter(([file]) => file !== "modules/bridge.js" && file !== "mock.js" && file !== "app.js").every(([, source]) => !/\bksu\.exec\b|\bwindow\.ksu\b/.test(source)));
check("upload chunk size is 48 KiB", /export const CHUNK_BYTES = 48 \* 1024;/.test(js["modules/bytes.js"]));
check("upload limit is 8 MiB", /export const MAX_UPLOAD_BYTES = 8 \* 1024 \* 1024;/.test(js["modules/bytes.js"]));
check("upload flow is serial (awaited chunks)", /for \(let index = 0; index < chunks\.length; index \+= 1\)[\s\S]{0,420}await api\.uploadChunk/.test(js["modules/upload.js"]));
check("upload flow aborts on failure", /catch \(error\)[\s\S]{0,220}api\.uploadAbort\(uploadId\)/.test(js["modules/upload.js"]));
check("status polling interval is 2 seconds", /const POLL_MS = 2000;/.test(js["app.js"]));
check("polling pauses on document.hidden", /document\.hidden/.test(js["app.js"]) && /visibilitychange/.test(js["app.js"]));
check("logs refresh on every entry into the page", /show\(\)\s*\{[\s\S]{0,260}if \(!s\.loading\) loadLogs\(\);/.test(js["pages/logs.js"]));
check("logs advertise newest-first order", /新日志在上/.test(js["pages/logs.js"]) && /新日志在上/.test(html));
check("logs page has a download action", /id="logs-download"/.test(html) && /getElementById\("logs-download"\)/.test(js["pages/logs.js"]));
check("navigation keeps overview as the history root", /history\.replaceState\(\{ mnTab: "overview", mnRoot: true \}, "", "#overview"\)/.test(js["app.js"]) && /history\.pushState\(\{ mnTab: tab \}, "", `#\$\{tab\}`\)/.test(js["app.js"]) && /history\.replaceState\(\{ mnTab: tab \}, "", `#\$\{tab\}`\)/.test(js["app.js"]) && /history\.back\(\)/.test(js["app.js"]));
check("tracked chips expose a compact force-stop menu", /class: "chip-menu"/.test(js["pages/overview.js"]) && /强行停止/.test(js["pages/overview.js"]) && /force-stop/.test(js["modules/bridge.js"]));
check("compact chip menu has viewport-edge alignment classes", /\.chip-menu--align-left\b/.test(css) && /\.chip-menu--align-right\b/.test(css) && /chipMenuAlignment\(/.test(js["pages/overview.js"]));
check("overview handles the 20s shutdown grace without leaving the session CTA pair", /shutdown_pending/.test(js["pages/overview.js"]) && /等待断开代理/.test(js["pages/overview.js"]) && /const shutdownWaiting = engineRunning && shutdownPending && tracked\.length === 0;/.test(js["pages/overview.js"]) && !/label: "查看日志"/.test(js["pages/overview.js"]));
check("apps page lists selected drafts and marks uninstalled selections", /id="selected-apps-panel"/.test(html) && /id="selected-apps-list"/.test(html) && /id="selected-apps-clean"/.test(html) && /pick-chip--missing/.test(js["pages/apps.js"]) && /pick-chip--missing/.test(css) && /已卸载/.test(js["pages/apps.js"]));
const pickChipsRule = (css.match(/\.pick-chips\s*\{[^}]*\}/) || [""])[0];
const logViewRule = (css.match(/\.log-view\s*\{[^}]*\}/) || [""])[0];
check(
  "selected-app chip tray chains its scroll to the page like the log view",
  /max-height:\s*min\(/.test(pickChipsRule)
    && /overflow-y:\s*auto/.test(pickChipsRule)
    && /-webkit-overflow-scrolling:\s*touch/.test(pickChipsRule)
    && /overscroll-behavior-y:\s*auto/.test(pickChipsRule)
    && !/overscroll-behavior[^;]*:\s*contain/.test(pickChipsRule)
    && !/overscroll-behavior[^;]*:\s*contain/.test(logViewRule),
  pickChipsRule,
);
check("offline node delay offers a temporary probe engine with a lease", /delayStartAllowed\(/.test(js["pages/nodes.js"]) && /启动并测速/.test(js["pages/nodes.js"]) && /probe_active/.test(js["pages/nodes.js"]) && /extendProbe\(/.test(js["mock.js"]) && /probe_active/.test(js["mock.js"]) && /测速模式运行中/.test(js["pages/overview.js"]) && /probe_active/.test(js["pages/overview.js"]));
check(
  "tab strip glides with a shared indicator and pages slide by direction",
  /id="tab-indicator"/.test(html)
    && /class="tab-indicator"/.test(html)
    && /\.tab-indicator\s*\{/.test(css)
    && /\.tabs--indicator\s+\.tab-indicator/.test(css)
    && /@keyframes\s+page-slide-from-right/.test(css)
    && /@keyframes\s+page-slide-from-left/.test(css)
    && /\.page\[data-enter="forward"\]/.test(css)
    && /\.page\[data-enter="back"\]/.test(css)
    && /@keyframes\s+tab-icon-pop/.test(css)
    && /@keyframes\s+tab-underline-in/.test(css)
    && /positionTabIndicator\(/.test(js["app.js"])
    && /indicator\.animate\(/.test(js["app.js"])
    && /data-enter/.test(js["app.js"])
    && /tabs--indicator/.test(js["app.js"]),
);
check(
  "pointer swipes switch pages with axis, threshold and input guards",
  /function initSwipe\(/.test(js["app.js"])
    && /addEventListener\("pointerdown"/.test(js["app.js"])
    && /addEventListener\("pointermove"/.test(js["app.js"])
    && /addEventListener\("pointerup"/.test(js["app.js"])
    && /addEventListener\("pointercancel"/.test(js["app.js"])
    && /SWIPE_MIN_DISTANCE = 48/.test(js["app.js"])
    && /SWIPE_FLICK_VELOCITY = 0\.35/.test(js["app.js"])
    && /SWIPE_IGNORE_TOUCH = "textarea, select/.test(js["app.js"])
    && /target\.closest\("input"\)/.test(js["app.js"])
    && /document\.activeElement === field/.test(js["app.js"])
    && /navigateTo\(next\)/.test(js["app.js"])
    && /suppressSwipeClick/.test(js["app.js"])
    && /touch-action:\s*pan-y pinch-zoom/.test(css)
    && /\.search-input\s*\{[^}]*touch-action:\s*pan-y pinch-zoom/.test(css)
    && /\.subtabs\s*\{[^}]*touch-action:\s*pan-y pinch-zoom/.test(css)
    && /\.logs-toolbar \.subtab-file\s*\{[^}]*display:\s*none/.test(css)
    && /touch-action:\s*pan-y pinch-zoom/.test(pickChipsRule)
    && /touch-action:\s*pan-y pinch-zoom/.test(logViewRule)
    && /html\s*\{[^}]*overflow-x:\s*clip/.test(css),
);
check(
  "focused text fields are scrolled clear of the on-screen keyboard",
  /from "\.\/modules\/keyboard\.js"/.test(js["app.js"])
    && /initKeyboardAvoidance\(\)/.test(js["app.js"])
    && /export function initKeyboardAvoidance/.test(js["modules/keyboard.js"])
    && /export function keyboardScrollDelta/.test(js["modules/keyboard.js"])
    && /addEventListener\("focusin"/.test(js["modules/keyboard.js"])
    && /addEventListener\("resize"/.test(js["modules/keyboard.js"])
    && /visualViewport/.test(js["modules/keyboard.js"])
    && /innerHeight/.test(js["modules/keyboard.js"])
    && /scrollBy\(/.test(js["modules/keyboard.js"])
    && /\.topbar/.test(js["modules/keyboard.js"])
    && /\.apps-bar/.test(js["modules/keyboard.js"])
    && /interactive-widget=resizes-content/.test(html),
);
check("subscription URL is cleared after successful import", /nodes\.urlInput\.value = ""/.test(js["pages/subscription.js"]));
check("URL is never persisted or logged", !/localStorage\.setItem\([^)]*url/i.test(allJs) && !/console\./.test(allJs));
const storageCallFiles = Object.entries(js).filter(([, source]) => /localStorage\./.test(source)).map(([file]) => file).sort();
const storageLiteralKeys = [...allJs.matchAll(/localStorage\.(?:getItem|setItem)\(\s*["']([^"']+)["']/g)].map((match) => match[1]);
check(
  "localStorage only stores the theme preference",
  JSON.stringify(storageCallFiles) === JSON.stringify(["app.js", "theme-init.js"])
    && storageLiteralKeys.length === 0
    && /const THEME_KEY = "netlattice-clash\.theme";/.test(js["app.js"])
    && /var KEY = "netlattice-clash\.theme";/.test(js["theme-init.js"]),
  `${storageCallFiles.join(",")} | literal keys: ${storageLiteralKeys.join(",")}`,
);
check("no sessionStorage usage", !/sessionStorage/.test(allJs));
check("no dynamic import of modules; mock loaded only via demo gate", (() => {
  const app = js["app.js"];
  const gate = /if \(!hasExec\) \{\s*if \(demoRequested\) \{[\s\S]{0,220}setupDemo\(\)/.test(app);
  const load = app.indexOf('loadScript("./mock.js")');
  const setup = app.indexOf("async function setupDemo()");
  const onlyInsideSetup = load > setup && setup >= 0;
  return gate && onlyInsideSetup && /window\.__MN_DEMO__/.test(app);
})());
check("mock.js is self-contained (UMD, no imports, no DOM dependency)", !/^\s*import\s/m.test(js["mock.js"]) && /module\.exports = factory\(\)/.test(js["mock.js"]) && /root\.__MN_DEMO__/.test(js["mock.js"]));
check("sensitive URL inputs are not echoed into toasts/messages", (() => {
  const sub = js["pages/subscription.js"];
  return !/toast\.(?:success|error|info)\([^)]*url\b/i.test(sub) && !/message[^\n]*\burl\b/i.test(sub);
})());

// modules resolve to real files
const missingImports = [];
for (const [file, source] of Object.entries(js)) {
  for (const match of source.matchAll(/\bfrom\s+["'](\.[^"']+)["']/g)) {
    const target = path.resolve(path.dirname(path.join(webuiRoot, file)), match[1]);
    if (!fs.existsSync(target)) missingImports.push(`${file} -> ${match[1]}`);
  }
  for (const match of source.matchAll(/loadScript\(\s*["'](\.[^"']+)["']\s*\)/g)) {
    const target = path.resolve(path.dirname(path.join(webuiRoot, file)), match[1]);
    if (!fs.existsSync(target)) missingImports.push(`${file} -> ${match[1]}`);
  }
}
check("all relative ES-module imports and script loads resolve", missingImports.length === 0, missingImports.join(", "));

// SVG sprite coverage
const symbolIds = new Set([...html.matchAll(/<symbol id="i-([^"]+)"/g)].map((match) => match[1]));
const usedIcons = new Set();
for (const match of html.matchAll(/href="#i-([^"]+)"/g)) usedIcons.add(match[1]);
for (const match of allJs.matchAll(/icon\(\s*["']([^"']+)["']/g)) usedIcons.add(match[1]);
for (const match of allJs.matchAll(/iconName\s*:\s*["']([^"']+)["']/g)) usedIcons.add(match[1]);
for (const name of ["alert", "check", "info", "refresh", "arrow-right", "x", "link", "nodes", "apps", "search", "copy", "upload", "download", "file", "lock", "sun", "moon", "monitor", "overview", "chevron-down", "chip"]) usedIcons.add(name);
const missingIcons = [...usedIcons].filter((name) => !symbolIds.has(name));
check("all referenced SVG icons exist in the static sprite", missingIcons.length === 0, missingIcons.join(", "));

// JS syntax via `node --check` on temp copies (ESM for modules, CJS for classic files).
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mnclash-syntax-"));
const syntaxFailures = [];
try {
  for (const file of jsFiles) {
    const isClassic = file === "mock.js" || file === "theme-init.js" || file === "modules/compat.js";
    const copy = path.join(tempDir, file.replace(/\//g, "_") + (isClassic ? ".cjs" : ".mjs"));
    fs.writeFileSync(copy, js[file]);
    const result = spawnSync(process.execPath, ["--check", copy], { stdio: "ignore" });
    if (result.error || result.status !== 0) syntaxFailures.push(`${file}${result.error ? ` (${result.error.code})` : ` (exit ${result.status})`}`);
  }
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
check("node --check passes for every JS file", syntaxFailures.length === 0, syntaxFailures.join(", "));

// ------------------------------------------------------------------ report
const passed = results.filter((item) => item.ok).length;
const failed = results.filter((item) => !item.ok);
for (const item of results) {
  // eslint-disable-next-line no-console -- this is a test reporter, not WebUI code
  console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.ok || !item.detail ? "" : `\n      ${item.detail}`}`);
}
// eslint-disable-next-line no-console
console.log(`\nstatic-check: ${passed}/${results.length} checks passed`);
if (failed.length) {
  // eslint-disable-next-line no-console
  console.error(`static-check: ${failed.length} FAILED`);
  process.exitCode = 1;
}
