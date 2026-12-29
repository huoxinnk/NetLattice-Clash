/*
 * mock.js — local preview backend for NetLattice Clash WebUI.
 *
 * This file is NOT loaded on a real device: app.js only injects it when the
 * page is opened with `?demo=1` and no real `window.ksu.exec` exists. It
 * simulates the `netlattice-clash ui ...` contract entirely in memory so the UI
 * can be previewed and tested in a plain browser.
 *
 * Classic script (no modules, no network, no storage). Exposes
 * `window.__MN_DEMO__ = { SCENARIOS, create }` in browsers and
 * `module.exports` in Node so tests can drive the same handlers.
 */
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.__MN_DEMO__ = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var PREFIX = "/data/adb/modules/netlattice_clash/bin/netlattice-clash ui";
  var MAX_CHUNK_BYTES = 48 * 1024;
  var MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
  var MAX_APPS = 1024;
  var MAX_URL_LENGTH = 8192;
  var PACKAGE_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$/;
  var BUILTIN_NAMES = ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "PASS-RULE", "COMPATIBLE", "GLOBAL"];
  var VERSION = "v0.1.4";

  var SCENARIOS = [
    { id: "running", label: "运行中 · 代理已连接" },
    { id: "waiting", label: "等待应用打开" },
    { id: "starting", label: "正在启动代理" },
    { id: "daemon-down", label: "后台服务未运行" },
    { id: "unconfigured", label: "未导入配置" },
    { id: "no-apps", label: "未选择应用" },
    { id: "error", label: "启动异常 + 错误提示" },
    { id: "long", label: "长名称与较多数据" },
  ];

  var APP_CATALOG = [
    { packageName: "com.tencent.mm", label: "微信", isSystem: false },
    { packageName: "tv.danmaku.bili", label: "哔哩哔哩", isSystem: false },
    { packageName: "com.autonavi.minimap", label: "高德地图", isSystem: false },
    { packageName: "com.eg.android.AlipayGphone", label: "支付宝", isSystem: false },
    { packageName: "com.netease.cloudmusic", label: "网易云音乐", isSystem: false },
    { packageName: "com.zhihu.android", label: "知乎", isSystem: false },
    { packageName: "com.xingin.xhs", label: "小红书", isSystem: false },
    { packageName: "com.sina.weibo", label: "微博", isSystem: false },
    { packageName: "com.jingdong.app.mall", label: "京东", isSystem: false },
    { packageName: "com.taobao.taobao", label: "淘宝", isSystem: false },
    { packageName: "com.ss.android.ugc.aweme", label: "抖音", isSystem: false },
    { packageName: "com.qiyi.video", label: "爱奇艺", isSystem: false },
    { packageName: "com.google.android.youtube", label: "YouTube", isSystem: false },
    { packageName: "org.telegram.messenger", label: "Telegram", isSystem: false },
    { packageName: "com.spotify.music", label: "Spotify", isSystem: false },
    { packageName: "com.microsoft.office.word", label: "Microsoft Word", isSystem: false },
    { packageName: "com.android.settings", label: "设置", isSystem: true },
    { packageName: "com.android.camera", label: "相机", isSystem: true },
    { packageName: "com.android.deskclock", label: "时钟", isSystem: true },
    { packageName: "com.android.calendar", label: "日历", isSystem: true },
    { packageName: "com.android.gallery3d", label: "图库", isSystem: true },
    { packageName: "com.android.music", label: "音乐", isSystem: true },
    { packageName: "com.android.browser", label: "浏览器", isSystem: true },
    { packageName: "com.android.fileexplorer", label: "文件管理", isSystem: true },
    {
      packageName: "com.example.really.long.application.package.name.for.layout.testing",
      label: "这是一个名字非常长的测试应用，用来验证长名称的换行与整体布局不会被撑破（长名称压力测试）",
      isSystem: false,
    },
  ];

  var GROUPS = [
    { name: "🚀 节点选择", type: "Selector" },
    { name: "♻️ 自动选择", type: "URLTest" },
  ];

  var GROUP_TARGETS = {
    "🚀 节点选择": "香港 01 · HKG Premium IPLC",
    "♻️ 自动选择": "🇯🇵 日本 东京 02 · 低延迟",
  };

  var BASE_NODES = [
    { name: "香港 01 · HKG Premium IPLC", type: "Shadowsocks" },
    { name: "香港 02 · HKG BGP", type: "Vmess" },
    { name: "🇯🇵 日本 东京 02 · 低延迟", type: "Vless" },
    { name: "新加坡 03 · SG Premium", type: "Hysteria2" },
    { name: "台湾 台北 01 · 原生 IP", type: "Shadowsocks" },
    { name: "美国 洛杉矶 01 · 直连优化", type: "Trojan" },
    { name: "英国 伦敦 01 · 流媒体", type: "Vmess" },
    { name: "德国 法兰克福 04 · 欧洲骨干", type: "Shadowsocks" },
  ];

  var LONG_NODES = [
    {
      name: "德国 法兰克福 04 · 这是一个特别特别长的节点名称，用来验证长名称在列表中的换行、延迟徽标与选中状态是否稳定，不会遮挡右侧内容",
      type: "Shadowsocks",
    },
    {
      name: "🇺🇸 美国 洛杉矶 02 · 超长名称测试节点：流媒体解锁 + 低延迟优化 + 游戏专线（备用线路）",
      type: "Vmess",
    },
    { name: "土耳其 伊斯坦布尔 01 · 跨洲中转", type: "Vless" },
    { name: "阿根廷 布宜诺斯艾利斯 01 · 南美节点", type: "Hysteria2" },
  ];

  var TYPE_NAMES = {
    ss: "Shadowsocks",
    shadowsocks: "Shadowsocks",
    vmess: "Vmess",
    vless: "Vless",
    trojan: "Trojan",
    hysteria: "Hysteria",
    hysteria2: "Hysteria2",
    tuic: "Tuic",
    wireguard: "Wireguard",
    socks5: "Socks5",
    http: "Http",
    snell: "Snell",
    anytls: "AnyTLS",
  };

  var LONG_APP = "com.example.really.long.application.package.name.for.layout.testing";

  // ------------------------------------------------------------------ utils
  function ok(data) {
    return { ok: true, data: data };
  }

  function fail(code, message) {
    return { ok: false, error: { code: code, message: message } };
  }

  function iso(milliseconds) {
    return new Date(milliseconds).toISOString();
  }

  function pad2(value) {
    return String(value).padStart(2, "0");
  }

  function fmtLocal(milliseconds) {
    var date = new Date(milliseconds);
    return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate())
      + " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds());
  }

  function fmtFileStamp(date) {
    return date.getFullYear() + pad2(date.getMonth() + 1) + pad2(date.getDate())
      + "-" + pad2(date.getHours()) + pad2(date.getMinutes()) + pad2(date.getSeconds());
  }

  function utcOffsetText(date) {
    var minutes = -date.getTimezoneOffset();
    var sign = minutes >= 0 ? "+" : "-";
    minutes = Math.abs(minutes);
    return sign + pad2(Math.floor(minutes / 60)) + ":" + pad2(minutes % 60);
  }

  function localTimeZone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "Local";
    } catch (error) {
      return "Local";
    }
  }

  function utf8ByteLength(text) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).length;
    return unescape(encodeURIComponent(text)).length;
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function decodeBase64Binary(value) {
    try {
      if (typeof atob === "function") return atob(String(value));
      /* istanbul ignore next — Node < 16 fallback, never used in browsers */
      return Buffer.from(String(value), "base64").toString("binary");
    } catch (error) {
      return null;
    }
  }

  function decodeBytes(value) {
    var raw = decodeBase64Binary(value);
    if (raw === null) return null;
    var bytes = new Uint8Array(raw.length);
    for (var index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
    return bytes;
  }

  function decodeText(value) {
    var bytes = decodeBytes(value);
    if (bytes === null) return null;
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      return null;
    }
  }

  function randomHex32() {
    var bytes = new Uint8Array(16);
    if (typeof crypto !== "undefined" && crypto && typeof crypto.getRandomValues === "function") {
      crypto.getRandomValues(bytes);
    } else {
      for (var index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
    }
    var out = "";
    for (var i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, "0");
    return out;
  }

  function hashString(value) {
    var hash = 2166136261;
    for (var index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return Math.abs(hash);
  }

  function typeDisplay(raw) {
    var value = String(raw == null ? "" : raw).trim();
    var mapped = TYPE_NAMES[value.toLowerCase()];
    if (mapped) return mapped;
    return value || "Shadowsocks";
  }

  function cleanScalar(raw) {
    var value = String(raw == null ? "" : raw).trim();
    value = value.replace(/\s+#.*$/, "").trim();
    value = value.replace(/^["']|["']$/g, "").trim();
    return value;
  }

  function parseProxiesYaml(text) {
    var lines = text.replace(/\t/g, "  ").split(/\r?\n/);
    var result = [];
    var inProxies = false;
    var currentEntry = null;
    for (var index = 0; index < lines.length; index += 1) {
      var line = lines[index];
      if (/^[A-Za-z0-9_-]+\s*:/.test(line)) {
        inProxies = /^proxies\s*:/.test(line);
        currentEntry = null;
        continue;
      }
      if (!inProxies) continue;
      var trimmed = line.trim();
      if (!trimmed || trimmed.charAt(0) === "#") continue;
      if (trimmed.charAt(0) === "-") {
        currentEntry = null;
        if (trimmed.indexOf("- {") === 0) {
          var body = trimmed.slice(2).replace(/\}\s*$/, "");
          var nameMatch = body.match(/(?:^|,)\s*name\s*:\s*([^,}]+)/);
          var typeMatch = body.match(/(?:^|,)\s*type\s*:\s*([^,}]+)/);
          if (nameMatch) {
            var inlineName = cleanScalar(nameMatch[1]);
            if (inlineName) result.push({ name: inlineName, type: typeDisplay(typeMatch ? cleanScalar(typeMatch[1]) : "") });
          }
        } else {
          var dashName = trimmed.match(/^-\s*name\s*:\s*(.+)$/);
          if (dashName) {
            var multiName = cleanScalar(dashName[1]);
            if (multiName) {
              currentEntry = { name: multiName, type: "" };
              result.push(currentEntry);
            }
          }
        }
        continue;
      }
      if (currentEntry && /^type\s*:/.test(trimmed)) {
        currentEntry.type = typeDisplay(cleanScalar(trimmed.replace(/^type\s*:\s*/, "")));
        currentEntry = null;
      }
    }
    for (var i = 0; i < result.length; i += 1) {
      if (!result[i].type) result[i].type = "Shadowsocks";
    }
    return result;
  }

  function sanitizeFileName(raw) {
    var value = String(raw == null ? "" : raw);
    value = value.split(/[\\/]/).pop() || "";
    value = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!value) value = "config.yaml";
    var chars = Array.from(value);
    if (chars.length > 128) chars = chars.slice(0, 128);
    return chars.join("");
  }

  function concatChunks(chunks) {
    var total = 0;
    var index;
    for (index = 0; index < chunks.length; index += 1) total += chunks[index].length;
    var out = new Uint8Array(total);
    var offset = 0;
    for (index = 0; index < chunks.length; index += 1) {
      out.set(chunks[index], offset);
      offset += chunks[index].length;
    }
    return out;
  }

  // ------------------------------------------------------------------ state
  var SCENARIO_SELECTED = {
    running: ["com.tencent.mm", "tv.danmaku.bili", "com.autonavi.minimap"],
    waiting: ["com.tencent.mm", "tv.danmaku.bili", "com.autonavi.minimap"],
    starting: ["com.tencent.mm", "tv.danmaku.bili", "com.autonavi.minimap"],
    "daemon-down": ["com.tencent.mm", "tv.danmaku.bili"],
    unconfigured: [],
    "no-apps": [],
    error: ["com.tencent.mm", "tv.danmaku.bili", "com.autonavi.minimap"],
    long: [
      "com.tencent.mm",
      "tv.danmaku.bili",
      "com.autonavi.minimap",
      "com.eg.android.AlipayGphone",
      "com.google.android.youtube",
      "org.telegram.messenger",
      LONG_APP,
      "com.zhihu.android",
    ],
  };

  var SCENARIO_TRACKED = {
    running: ["com.tencent.mm", "tv.danmaku.bili"],
    waiting: [],
    starting: ["com.tencent.mm"],
    "daemon-down": [],
    unconfigured: [],
    "no-apps": [],
    error: ["tv.danmaku.bili"],
    long: [
      "com.tencent.mm",
      LONG_APP,
      "tv.danmaku.bili",
      "com.google.android.youtube",
      "org.telegram.messenger",
      "com.eg.android.AlipayGphone",
    ],
  };

  function makeState(scenario) {
    var now = Date.now();
    var engine;
    if (scenario === "running" || scenario === "long") {
      engine = { running: true, ready: true, startedAt: now - 8 * 60 * 1000, tunPresent: true, lastError: "", restartCount: 0 };
    } else if (scenario === "starting") {
      engine = { running: true, ready: false, startedAt: now - 1500, tunPresent: false, lastError: "", restartCount: 0 };
    } else if (scenario === "error") {
      engine = {
        running: true,
        ready: false,
        startedAt: now - 7000,
        tunPresent: false,
        lastError: "Mihomo 启动失败：TUN 接口 mnclash0 未就绪（第 2 次重试）",
        restartCount: 2,
      };
    } else {
      engine = { running: false, ready: false, startedAt: null, tunPresent: false, lastError: "", restartCount: 0 };
    }

    var source;
    if (scenario === "unconfigured") {
      source = { configured: false, type: "", label: "", host: "", file_name: "", updated_at: null };
    } else {
      source = {
        configured: true,
        type: "url",
        label: "订阅链接",
        host: "example.com",
        file_name: "",
        updated_at: iso(now - (scenario === "no-apps" ? 10 : 5) * 60 * 1000),
      };
    }

    var foreground = "";
    if (scenario === "running" || scenario === "starting") foreground = "com.tencent.mm";
    if (scenario === "error") foreground = "tv.danmaku.bili";
    if (scenario === "long") foreground = LONG_APP;

    var lastChangeAt = null;
    if (scenario === "running") lastChangeAt = now - 12 * 1000;
    if (scenario === "waiting") lastChangeAt = now - 3 * 60 * 1000;
    if (scenario === "starting") lastChangeAt = now - 2 * 1000;
    if (scenario === "error") lastChangeAt = now - 6 * 1000;
    if (scenario === "long") lastChangeAt = now - 4 * 1000;
    if (scenario === "daemon-down") lastChangeAt = now - 22 * 60 * 1000;

    return {
      scenario: scenario,
      selected: SCENARIO_SELECTED[scenario].slice().sort(),
      tracked: SCENARIO_TRACKED[scenario].slice(),
      foreground: foreground,
      lastChangeAt: lastChangeAt,
      daemonRunning: scenario !== "daemon-down",
      daemonStartedAt: now - 25 * 60 * 1000,
      daemonError: "",
      foregroundError: scenario === "error" ? "无法读取前台应用：ActivityManager 返回空结果" : "",
      current: scenario === "unconfigured" ? "" : "🚀 节点选择",
      nodes: (scenario === "long" ? BASE_NODES.concat(LONG_NODES) : BASE_NODES).map(function (node) {
        return { name: node.name, type: node.type };
      }),
      groupTargets: clone(GROUP_TARGETS),
      lastDelays: null,
      engine: engine,
      shutdownPending: false,
      shutdownAt: null,
      probeActive: false,
      probeUntil: null,
      source: source,
      uploads: new Map(),
      failures: new Map(),
    };
  }

  // ------------------------------------------------------------------ create
  function create(options) {
    options = options || {};
    var validScenarios = SCENARIOS.map(function (item) { return item.id; });
    var initialScenario = validScenarios.indexOf(options.scenario) >= 0 ? options.scenario : "running";
    var state = makeState(initialScenario);

    function optionsList() {
      var list = GROUPS.map(function (group) { return { name: group.name, kind: "group", type: group.type }; });
      for (var index = 0; index < state.nodes.length; index += 1) {
        list.push({ name: state.nodes[index].name, kind: "node", type: state.nodes[index].type || "Shadowsocks" });
      }
      return list;
    }

    function resolveEffective(name) {
      if (!state.source.configured || !name) return "";
      var found = null;
      var list = optionsList();
      for (var index = 0; index < list.length; index += 1) {
        if (list[index].name === name) {
          found = list[index];
          break;
        }
      }
      if (!found) return "";
      if (found.kind === "node") return name;
      var mapped = state.groupTargets[name];
      if (mapped) {
        for (var n = 0; n < state.nodes.length; n += 1) if (state.nodes[n].name === mapped) return mapped;
      }
      return state.nodes.length ? state.nodes[0].name : "";
    }

    function chainFor(current, effective) {
      if (!current) return [];
      var chain = ["GLOBAL", current];
      if (effective && effective !== current) chain.push(effective);
      return chain;
    }

    function ensureCurrentValid() {
      if (!state.source.configured) {
        state.current = "";
        return;
      }
      var list = optionsList();
      if (!list.length) {
        state.current = "";
        return;
      }
      var exists = false;
      for (var index = 0; index < list.length; index += 1) if (list[index].name === state.current) exists = true;
      if (!exists) state.current = list[0].name;
    }

    function publicSource() {
      return {
        configured: state.source.configured,
        type: state.source.type,
        label: state.source.label,
        host: state.source.host,
        file_name: state.source.file_name,
        updated_at: state.source.updated_at,
        selected_proxy: state.current,
      };
    }

    function stopEngine() {
      state.engine.running = false;
      state.engine.ready = false;
      state.engine.tunPresent = false;
      state.engine.lastError = "";
      state.engine.restartCount = 0;
      state.tracked = [];
      clearShutdown();
      clearProbe();
    }

    function clearShutdown() {
      state.shutdownPending = false;
      state.shutdownAt = null;
    }

    function scheduleShutdown() {
      state.shutdownPending = true;
      state.shutdownAt = Date.now() + 20000;
    }

    function clearProbe() {
      state.probeActive = false;
      state.probeUntil = null;
    }

    function extendProbe(ms) {
      state.probeActive = true;
      state.probeUntil = Date.now() + (ms || 120000);
    }

    function delayFor(name) {
      if (state.lastDelays) {
        if (Object.prototype.hasOwnProperty.call(state.lastDelays, name)) return state.lastDelays[name];
        return null;
      }
      return 42 + (hashString(name) % 360);
    }

    function buildStatus() {
      var now = Date.now();
      if (state.probeActive) {
        if (!state.engine.running || state.tracked.length > 0) {
          clearProbe();
        } else if (state.shutdownPending) {
          clearShutdown();
        } else if (!state.probeUntil || now >= state.probeUntil) {
          clearProbe();
          scheduleShutdown();
        }
      }
      if (state.shutdownPending) {
        if (!state.engine.running || state.tracked.length > 0) {
          clearShutdown();
        } else if (state.shutdownAt && now >= state.shutdownAt) {
          stopEngine();
        }
      }
      var current = state.current || "";
      var ready = state.engine.running && state.engine.ready;
      var effective = ready ? resolveEffective(current) : "";
      var tracked = state.tracked.filter(function (pkg) { return state.selected.indexOf(pkg) >= 0; });
      var errors = [];
      if (state.engine.lastError) errors.push(state.engine.lastError);
      if (state.daemonError) errors.push(state.daemonError);
      return {
        version: VERSION,
        module: "netlattice_clash",
        daemon: {
          running: state.daemonRunning,
          pid: state.daemonRunning ? 2345 : null,
          started_at: state.daemonRunning ? iso(state.daemonStartedAt) : null,
          heartbeat_at: state.daemonRunning ? iso(now) : null,
          last_error: state.daemonError || "",
          foreground_error: state.foregroundError || "",
        },
        engine: {
          running: state.engine.running,
          ready: state.engine.ready,
          pid: state.engine.running ? 2399 : null,
          started_at: state.engine.running && state.engine.startedAt ? iso(state.engine.startedAt) : null,
          tun_interface: "mnclash0",
          tun_present: state.engine.running && state.engine.tunPresent === true,
          core_version: state.engine.running ? "v1.19.36" : "",
          mode: "global",
          current_proxy: ready ? current : "",
          effective_proxy: ready ? effective : "",
          exit_chain: ready && current ? chainFor(current, effective) : [],
          last_error: state.engine.lastError || "",
          restart_count: state.engine.restartCount || 0,
        },
        auto: {
          foreground_package: state.foreground || "",
          tracked: tracked,
          selected_count: state.selected.length,
          poll_idle_ms: 1500,
          poll_active_ms: 1000,
          last_change_at: state.lastChangeAt ? iso(state.lastChangeAt) : null,
          shutdown_pending: state.engine.running && state.shutdownPending === true && state.tracked.length === 0,
          shutdown_at: state.engine.running && state.shutdownPending === true && state.tracked.length === 0 && state.shutdownAt ? iso(state.shutdownAt) : "",
          probe_active: state.engine.running && state.probeActive === true && state.tracked.length === 0,
          probe_until: state.engine.running && state.probeActive === true && state.tracked.length === 0 && state.probeUntil ? iso(state.probeUntil) : "",
        },
        source: {
          configured: state.source.configured,
          type: state.source.type,
          label: state.source.label,
          host: state.source.host,
          file_name: state.source.file_name,
          updated_at: state.source.updated_at,
        },
        selected_proxy: current,
        selected_packages: state.selected.slice(),
        last_error: errors.join("；"),
        logs: {
          service: "/data/adb/netlattice-clash/logs/service.log",
          mihomo: "/data/adb/netlattice-clash/logs/mihomo.log",
        },
      };
    }

    function buildApps() {
      return {
        packages: APP_CATALOG.map(function (app) {
          return {
            packageName: app.packageName,
            label: app.label,
            isSystem: app.isSystem,
            selected: state.selected.indexOf(app.packageName) >= 0,
          };
        }),
        selected: state.selected.slice(),
        catalog_source: "bridge",
        catalog_warning: "",
      };
    }

    function buildLogs() {
      var now = Date.now();
      var time = function (secondsAgo) { return fmtLocal(now - secondsAgo * 1000); };
      var service = [];
      service.push(time(920) + " INFO  NetLattice Clash 控制器 " + VERSION + " 已启动（预览模拟数据）");
      if (!state.daemonRunning) {
        service.push(time(890) + " WARN  daemon 锁文件缺失，后台服务未运行");
        service.push(time(889) + " WARN  自动代理不会生效；请重启设备或重新安装模块");
      } else {
        service.push(time(880) + " INFO  daemon 运行中 · pid 2345 · 模式 global");
        if (!state.source.configured) {
          service.push(time(870) + " INFO  尚未导入 Clash 配置，等待导入");
        } else {
          service.push(time(870) + " INFO  基础配置已加载 · " + (state.source.type === "url" ? "订阅链接" : "本地 YAML"));
          service.push(time(868) + " INFO  选中应用 " + state.selected.length + " 个 · 保持连接 " + state.tracked.length + " 个");
        }
        if (state.source.configured && state.selected.length === 0) {
          service.push(time(860) + " INFO  未选择应用，自动代理不会启动");
        }
        if (state.engine.running) service.push(time(300) + " INFO  Mihomo 启动中 · pid 2399");
        if (state.engine.ready) {
          service.push(time(295) + " INFO  Mihomo 已就绪：TUN mnclash0 · 出口 " + (state.current || "未选择") + " → " + (resolveEffective(state.current) || "未知"));
        }
        if (state.tracked.length) service.push(time(120) + " INFO  保持连接的选中应用：" + state.tracked.join(", "));
        if (state.foreground) service.push(time(60) + " INFO  前台应用：" + state.foreground);
        if (state.engine.lastError) service.push(time(8) + " ERROR " + state.engine.lastError);
        if (state.foregroundError) service.push(time(5) + " WARN  " + state.foregroundError);
        if (state.engine.running && !state.engine.ready) {
          service.push(time(2) + " INFO  等待 TUN 与控制器就绪（第 " + Math.max(1, state.engine.restartCount) + " 次重试）");
        }
      }
      var mihomo = [];
      if (state.engine.running) {
        var exitName = resolveEffective(state.current) || state.current || "GLOBAL";
        if (state.engine.ready) {
          mihomo.push(time(290) + " INFO  [TCP] 203.0.113.24:443 --> " + exitName + " match Global using TCP");
          mihomo.push(time(260) + " INFO  [DNS] 查询 example.org 命中 fake-ip 198.18.0.12");
          mihomo.push(time(180) + " INFO  [TCP] 198.18.0.31:443 --> " + exitName + " match Global using TCP");
          mihomo.push(time(95) + " WARN  [DNS] 上游解析超时，已切换备用 DNS（模拟）");
          mihomo.push(time(30) + " INFO  [UDP] 198.18.0.77:443 --> " + exitName + " match Global using UDP");
        } else {
          mihomo.push(time(30) + " WARN  TUN 接口 mnclash0 尚未就绪");
          if (state.engine.lastError) mihomo.push(time(12) + " ERROR " + state.engine.lastError);
          mihomo.push(time(6) + " INFO  正在重试启动内核（模拟）");
        }
      }
      return {
        service: service.length ? service.slice().reverse().join("\n") + "\n" : "",
        mihomo: mihomo.length ? mihomo.slice().reverse().join("\n") + "\n" : "",
        truncated: false,
      };
    }

    function buildExportLogs() {
      var now = new Date();
      var logs = buildLogs();
      var filename = "NetLattice-Clash-logs-" + fmtFileStamp(now) + ".log";
      var serviceChron = logs.service.trim() ? logs.service.trim().split("\n").slice().reverse().join("\n") : "";
      var mihomoChron = logs.mihomo.trim() ? logs.mihomo.trim().split("\n").slice().reverse().join("\n") : "";
      var content = "NetLattice Clash 日志导出（预览模拟数据，按时间顺序）\n"
        + serviceChron + "\n\n" + mihomoChron;
      var serviceLines = logs.service.trim() ? logs.service.trim().split("\n").length : 0;
      var mihomoLines = logs.mihomo.trim() ? logs.mihomo.trim().split("\n").length : 0;
      return {
        path: "/sdcard/Download/NetLattice-Clash/" + filename,
        filename: filename,
        bytes: utf8ByteLength(content),
        exported_at: now.toISOString(),
        timezone: localTimeZone(),
        utc_offset: utcOffsetText(now),
        service_lines: serviceLines,
        mihomo_lines: mihomoLines,
        truncated: false,
        mock: true,
      };
    }

    function buildProxies() {
      if (!state.source.configured) {
        return { running: false, current: "", effective: "", exit_chain: [], source: "config", options: [] };
      }
      var running = state.engine.running;
      var live = running && state.engine.ready;
      var current = state.current || "";
      var effective = resolveEffective(current);
      var list = optionsList().map(function (option) {
        var entry = {
          name: option.name,
          kind: option.kind,
          type: option.type,
          selected: option.name === current,
        };
        if (live && option.kind === "node") {
          entry.alive = true;
          var delay = delayFor(option.name);
          if (delay !== null) entry.delay = delay;
        }
        return entry;
      });
      return {
        running: running,
        current: current,
        effective: effective,
        exit_chain: chainFor(current, effective),
        source: live ? "live" : "config",
        options: list,
      };
    }

    function doImportUrl(args) {
      if (!args.length) return fail("invalid_argument", "缺少订阅链接。");
      var rawUrl = decodeText(args[0]);
      if (rawUrl === null) return fail("invalid_argument", "订阅链接参数不是有效的 Base64 文本。");
      if (args.length > 1) {
        var rawUa = decodeText(args[1]);
        if (rawUa === null) return fail("invalid_argument", "User-Agent 参数不是有效的 Base64 文本。");
      }
      var url = rawUrl.trim();
      if (!url) return fail("invalid_url", "订阅链接不能为空。");
      if (url.length > MAX_URL_LENGTH) return fail("invalid_url", "订阅链接过长（最多 8192 个字符）。");
      var parsed;
      try {
        parsed = new URL(url);
      } catch (error) {
        return fail("invalid_url", "订阅链接格式不正确。");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return fail("invalid_url", "仅支持 http/https 订阅链接。");
      }
      if (parsed.hostname.indexOf("fail") >= 0 || parsed.pathname.indexOf("fail") >= 0) {
        return fail("download_failed", "订阅下载失败：无法连接到订阅服务器。");
      }
      if (url.indexOf("notyaml") >= 0) return fail("not_clash_yaml", "下载内容不是 Clash YAML。");
      if (url.indexOf("huge") >= 0) return fail("download_too_large", "订阅内容超过 8 MiB 上限。");
      state.source = {
        configured: true,
        type: "url",
        label: "订阅链接",
        host: parsed.hostname,
        file_name: "",
        updated_at: iso(Date.now()),
      };
      ensureCurrentValid();
      return ok(publicSource());
    }

    function doSubscriptionUpdate() {
      if (!state.source.configured) return fail("not_configured", "尚未配置订阅。");
      if (state.source.type !== "url") return fail("not_subscription", "当前来源是本地文件，无法更新订阅。");
      if (state.source.host.indexOf("fail") >= 0) return fail("download_failed", "订阅更新失败：无法连接到订阅服务器。");
      state.source.updated_at = iso(Date.now());
      ensureCurrentValid();
      return ok(publicSource());
    }

    function doUploadCommit(args) {
      if (args.length < 2) return fail("invalid_argument", "缺少上传编号或文件名。");
      var upload = state.uploads.get(args[0]);
      if (!upload) return fail("invalid_argument", "上传会话不存在或已过期。");
      var rawName = decodeText(args[1]);
      if (rawName === null) return fail("invalid_argument", "文件名参数不是有效的 Base64 文本。");
      state.uploads.delete(args[0]);
      var fileName = sanitizeFileName(rawName);
      var bytes = concatChunks(upload.chunks);
      var text;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch (error) {
        return fail("validation_failed", "配置校验失败：文件不是有效的 UTF-8 文本。");
      }
      if (!/^\s*(proxies|proxy-providers)\s*:/m.test(text)) {
        return fail("validation_failed", "配置校验失败：仅支持含 proxies 或 proxy-providers 的 Clash YAML。");
      }
      var parsedNodes = parseProxiesYaml(text);
      if (parsedNodes.length > 0) {
        state.nodes = parsedNodes;
        state.groupTargets = {};
        state.lastDelays = null;
      }
      state.source = {
        configured: true,
        type: "file",
        label: "本地 YAML",
        host: "",
        file_name: fileName,
        updated_at: iso(Date.now()),
      };
      ensureCurrentValid();
      return ok(publicSource());
    }

    function doSelect(args) {
      if (!args.length) return fail("invalid_argument", "缺少要选择的节点名称。");
      var name = decodeText(args[0]);
      if (name === null) return fail("invalid_argument", "节点名称参数不是有效的 Base64 文本。");
      var list = optionsList();
      var exists = false;
      for (var index = 0; index < list.length; index += 1) if (list[index].name === name) exists = true;
      if (!exists || BUILTIN_NAMES.indexOf(name) >= 0) {
        return fail("unknown_proxy", "节点或策略组不存在，请刷新后重试。");
      }
      state.current = name;
      return ok({
        selected_proxy: state.current,
        applied: state.engine.running && state.engine.ready,
        running: state.engine.running,
      });
    }

    function doForceStop(args) {
      if (!args.length) return fail("invalid_argument", "缺少应用包名。");
      var pkg = decodeText(args[0]);
      if (pkg === null) return fail("invalid_argument", "应用包名参数不是有效的 Base64 文本。");
      pkg = pkg.trim();
      if (!PACKAGE_RE.test(pkg)) return fail("invalid_argument", "应用包名格式不正确。");
      if (state.selected.indexOf(pkg) < 0) {
        return fail("not_selected", "只能强行停止已选择的应用。");
      }
      var index = state.tracked.indexOf(pkg);
      if (index >= 0) {
        state.tracked.splice(index, 1);
        if (state.foreground === pkg) state.foreground = "";
        if (state.engine.running && state.tracked.length === 0) scheduleShutdown();
      }
      return ok({ package: pkg, force_stopped: true });
    }

    function doDelay() {
      var usingProbe = false;
      if (!state.engine.running) {
        if (!state.daemonRunning) return fail("engine_unavailable", "后台服务未运行，无法启动测速内核。");
        if (!state.source.configured) return fail("not_configured", "尚未导入 Clash 配置，无法测速。");
        if (state.selected.length === 0) return fail("no_selected_apps", "请先选择至少一个应用，再使用测速。");
        state.engine.running = true;
        state.engine.ready = true;
        state.engine.tunPresent = true;
        state.engine.startedAt = Date.now();
        state.engine.lastError = "";
        state.engine.restartCount = (state.engine.restartCount || 0) + 1;
        usingProbe = true;
        extendProbe(120000);
      }
      if (!state.engine.ready) return fail("delay_failed", "内核尚未就绪，无法测速，请稍后重试。");
      if (state.tracked.length === 0) {
        usingProbe = true;
        extendProbe(120000);
      }
      var delays = {};
      for (var index = 0; index < state.nodes.length; index += 1) {
        var name = state.nodes[index].name;
        if (name.indexOf("美国") >= 0) {
          delays[name] = 0;
        } else if (name.indexOf("英国") >= 0) {
          continue;
        } else {
          delays[name] = 38 + (hashString(name) % 300);
        }
      }
      state.lastDelays = delays;
      if (usingProbe && state.engine.running) extendProbe(120000);
      return ok({ delays: delays, tested_at: iso(Date.now()) });
    }

    function handle(command) {
      try {
        var parsed = parseCommand(command);
        if (!parsed) return fail("invalid_argument", "不支持的命令格式。");
        var hook = state.failures.get(parsed.sub);
        if (hook) {
          state.failures.delete(parsed.sub);
          return fail(hook.code, hook.message);
        }
        switch (parsed.sub) {
          case "status":
            return ok(buildStatus());
          case "apps":
          case "apps-refresh":
            return ok(buildApps());
          case "apps-set": {
            var raw = parsed.args.length ? decodeText(parsed.args[0]) : "";
            if (raw === null) return fail("invalid_argument", "应用列表参数不是有效的 Base64 文本。");
            var names = raw.split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
            if (names.length > MAX_APPS) return fail("invalid_argument", "一次最多保存 1024 个应用。");
            for (var index = 0; index < names.length; index += 1) {
              if (!PACKAGE_RE.test(names[index])) return fail("invalid_argument", "应用包名格式不正确，请刷新目录后重试。");
            }
            var unique = Array.from(new Set(names)).sort();
            state.selected = unique;
            state.tracked = state.tracked.filter(function (pkg) { return unique.indexOf(pkg) >= 0; });
            if (state.foreground && unique.indexOf(state.foreground) < 0) state.foreground = "";
            if (state.engine.running && state.tracked.length === 0) stopEngine();
            return ok({ selected: unique, selected_count: unique.length });
          }
          case "import-url":
            return doImportUrl(parsed.args);
          case "subscription-update":
            return doSubscriptionUpdate();
          case "upload-begin": {
            var uploadId = randomHex32();
            while (state.uploads.has(uploadId)) uploadId = randomHex32();
            state.uploads.set(uploadId, { chunks: [], total: 0 });
            return ok({ upload_id: uploadId });
          }
          case "upload-chunk": {
            if (parsed.args.length < 2) return fail("invalid_argument", "缺少上传编号或分块数据。");
            var pending = state.uploads.get(parsed.args[0]);
            if (!pending) return fail("invalid_argument", "上传会话不存在或已过期。");
            var chunk = decodeBytes(parsed.args[1]);
            if (chunk === null) return fail("invalid_argument", "上传分块不是有效的 Base64。");
            if (chunk.length > MAX_CHUNK_BYTES) return fail("invalid_argument", "上传分块超过 48 KiB 上限。");
            if (pending.total + chunk.length > MAX_UPLOAD_BYTES) {
              state.uploads.delete(parsed.args[0]);
              return fail("invalid_argument", "上传内容超过 8 MiB 上限。");
            }
            pending.chunks.push(chunk);
            pending.total += chunk.length;
            return ok({ received_bytes: pending.total });
          }
          case "upload-commit":
            return doUploadCommit(parsed.args);
          case "upload-abort": {
            if (!parsed.args.length) return fail("invalid_argument", "缺少上传编号。");
            return ok({ aborted: state.uploads.delete(parsed.args[0]) });
          }
          case "select":
            return doSelect(parsed.args);
          case "force-stop":
            return doForceStop(parsed.args);
          case "proxies":
            return ok(buildProxies());
          case "delay":
            return doDelay();
          case "logs":
            return ok(buildLogs());
          case "export-logs":
            return ok(buildExportLogs());
          default:
            return fail("invalid_argument", "未知的 ui 子命令。");
        }
      } catch (error) {
        return fail("internal_error", "模拟控制器内部错误。");
      }
    }

    function failNext(subcommand, code, message) {
      state.failures.set(subcommand, {
        code: typeof code === "string" && code ? code : "command_failed",
        message: typeof message === "string" && message ? message : "模拟错误，请稍后重试。",
      });
    }

    function latencyFor(command) {
      var parsed = parseCommand(command);
      var sub = parsed ? parsed.sub : "";
      switch (sub) {
        case "status": return 40;
        case "apps": return 160;
        case "apps-refresh": return 420;
        case "apps-set": return 320;
        case "import-url": return 900;
        case "subscription-update": return 750;
        case "upload-begin": return 90;
        case "upload-chunk": return 28;
        case "upload-commit": return 700;
        case "upload-abort": return 60;
        case "select": return 360;
        case "force-stop": return 120;
        case "proxies": return 140;
        case "delay": return 1200;
        case "logs": return 200;
        case "export-logs": return 420;
        default: return 80;
      }
    }

    function install(win) {
      var target = win || (typeof window !== "undefined" ? window : null);
      if (!target) throw new Error("mock.install requires a window-like object");
      target.ksu = {
        exec: function (command, optionsJson, callbackName) {
          void optionsJson;
          var delay = latencyFor(command);
          setTimeout(function () {
            var result = handle(command);
            var callback = target[callbackName];
            if (typeof callback === "function") {
              try {
                callback(result.ok ? 0 : 1, JSON.stringify(result), result.ok ? "" : "mock diagnostic (not shown)");
              } catch (error) {
                /* the WebUI callback must never break the mock bridge */
              }
            }
          }, delay);
        },
      };
      return target.ksu;
    }

    function setScenario(id) {
      if (validScenarios.indexOf(id) < 0) return false;
      state = makeState(id);
      return true;
    }

    return {
      handle: handle,
      install: install,
      failNext: failNext,
      getScenario: function () { return state.scenario; },
      getState: function () { return state; },
      setScenario: setScenario,
      prefix: PREFIX,
      SCENARIOS: SCENARIOS,
    };
  }

  function parseCommand(command) {
    if (typeof command !== "string") return null;
    var trimmed = command.trim();
    if (trimmed.indexOf(PREFIX) !== 0) return null;
    var rest = trimmed.slice(PREFIX.length).trim();
    if (!rest) return null;
    var parts = rest.split(/\s+/);
    return { sub: parts[0], args: parts.slice(1) };
  }

  return {
    SCENARIOS: SCENARIOS,
    create: create,
    prefix: PREFIX,
    version: VERSION,
  };
});
