/*
 * dom-shim.mjs — a small DOM implementation used ONLY by the WebUI tests.
 *
 * Why: this sandbox cannot launch a real browser (Edge's Mojo named pipes are
 * blocked, no Playwright/jsdom installed and no network). This shim parses the
 * real index.html and implements the DOM surface the WebUI actually uses, so
 * tests can run the unmodified app.js / page modules end to end against the
 * mock controller. It is not shipped and does not pretend to implement layout,
 * CSS or CSP; visual verification remains a separate manual/Edge step.
 *
 * Supported: element/text/fragment trees, attributes & boolean props, value /
 * checked / disabled / hidden, classList, dataset, ids, textContent, query
 * helpers for simple selectors, bubbling events with capture, focus/click,
 * activeElement, tabIndex, files, localStorage, location/history, matchMedia,
 * navigator.clipboard, and on-demand execution of dynamically appended
 * <script src> (used for ./mock.js in preview mode).
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

// --------------------------------------------------------------------------
// events
// --------------------------------------------------------------------------

export class FakeEvent {
  constructor(type, init = {}) {
    this.type = String(type);
    this.bubbles = init.bubbles !== undefined ? !!init.bubbles : true;
    this.cancelable = init.cancelable !== undefined ? !!init.cancelable : true;
    this.defaultPrevented = false;
    this.target = null;
    this.currentTarget = null;
    this._stopped = false;
    this._immediateStopped = false;
    this.timeStamp = Date.now();
    for (const key of Object.keys(init)) {
      if (key === "bubbles" || key === "cancelable") continue;
      this[key] = init[key];
    }
  }

  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }

  stopPropagation() {
    this._stopped = true;
  }

  stopImmediatePropagation() {
    this._stopped = true;
    this._immediateStopped = true;
  }
}

class FakeTarget {
  constructor() {
    this._listeners = new Map();
  }

  addEventListener(type, handler, options) {
    if (typeof handler !== "function") return;
    const capture = typeof options === "boolean" ? options : !!(options && options.capture);
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push({ handler, capture: !!capture });
  }

  removeEventListener(type, handler, options) {
    const capture = typeof options === "boolean" ? options : !!(options && options.capture);
    const list = this._listeners.get(type);
    if (!list) return;
    const index = list.findIndex((entry) => entry.handler === handler && entry.capture === !!capture);
    if (index >= 0) list.splice(index, 1);
  }
}

function invokeListeners(target, event, phase) {
  const list = target._listeners && target._listeners.get(event.type);
  if (!list || list.length === 0) return;
  event.currentTarget = target;
  for (const entry of [...list]) {
    if (phase === "capture" && !entry.capture) continue;
    if (phase === "bubble" && entry.capture) continue;
    entry.handler.call(target, event);
    if (event._immediateStopped) break;
  }
}

function dispatchOn(target, event) {
  event.target = target;
  event._stopped = false;
  event._immediateStopped = false;
  const path = [];
  let node = target;
  while (node) {
    path.push(node);
    node = node.parentNode || null;
  }
  for (let index = path.length - 1; index >= 0; index -= 1) {
    invokeListeners(path[index], event, "capture");
    if (event._stopped) return !event.defaultPrevented;
  }
  for (let index = 0; index < path.length; index += 1) {
    invokeListeners(path[index], event, "bubble");
    if (event._stopped) break;
    if (index > 0 && !event.bubbles) break;
  }
  return !event.defaultPrevented;
}

// --------------------------------------------------------------------------
// nodes
// --------------------------------------------------------------------------

class FakeNode extends FakeTarget {
  constructor(ownerDocument) {
    super();
    this.ownerDocument = ownerDocument || null;
    this.parentNode = null;
    this.childNodes = [];
  }

  get parentElement() {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  get children() {
    return this.childNodes.filter((node) => node instanceof FakeElement);
  }

  get firstChild() {
    return this.childNodes[0] || null;
  }

  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] || null;
  }

  _doc() {
    if (this.ownerDocument) return this.ownerDocument;
    return this instanceof FakeDocument ? this : null;
  }

  appendChild(child) {
    if (child instanceof FakeDocumentFragment) {
      const moved = [...child.childNodes];
      for (const node of moved) this.appendChild(node);
      return child;
    }
    if (!(child instanceof FakeNode)) throw new TypeError("appendChild expects a node");
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    const doc = this._doc();
    if (doc) {
      if (typeof doc._registerTree === "function") doc._registerTree(child);
      if (typeof doc._onAppend === "function") doc._onAppend(child);
    }
    return child;
  }

  removeChild(child) {
    const index = this.childNodes.indexOf(child);
    if (index < 0) throw new Error("removeChild: node is not a child");
    this.childNodes.splice(index, 1);
    child.parentNode = null;
    const doc = this._doc();
    if (doc && typeof doc._unregisterTree === "function") doc._unregisterTree(child);
    return child;
  }

  replaceChildren(...nodes) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    for (const node of nodes.flat(Infinity)) {
      if (node === null || node === undefined) continue;
      this.appendChild(node instanceof FakeNode ? node : this._doc().createTextNode(String(node)));
    }
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  contains(other) {
    let node = other;
    while (node) {
      if (node === this) return true;
      node = node.parentNode || null;
    }
    return false;
  }

  get textContent() {
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    const text = value === null || value === undefined ? "" : String(value);
    if (text !== "") {
      const owner = this._doc();
      this.appendChild(owner.createTextNode(text));
    }
  }
}

class FakeText extends FakeNode {
  constructor(data, ownerDocument) {
    super(ownerDocument);
    this._data = String(data);
    this.nodeType = 3;
    this.nodeName = "#text";
  }

  get textContent() {
    return this._data;
  }

  set textContent(value) {
    this._data = value === null || value === undefined ? "" : String(value);
  }

  get data() {
    return this._data;
  }

  set data(value) {
    this._data = String(value);
  }
}

class FakeDocumentFragment extends FakeNode {
  constructor(ownerDocument) {
    super(ownerDocument);
    this.nodeType = 11;
    this.nodeName = "#document-fragment";
  }
}

function kebabCase(name) {
  return String(name).replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function decodeEntities(text) {
  return String(text).replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, code) => {
    if (code[0] === "#") {
      const number = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(number) ? String.fromCodePoint(number) : match;
    }
    switch (code) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return '"';
      case "apos": return "'";
      case "nbsp": return "\u00a0";
      default: return match;
    }
  });
}

const BOOLEAN_PROPS = [
  ["hidden", "hidden"],
  ["disabled", "disabled"],
  ["checked", "checked"],
  ["selected", "selected"],
  ["open", "open"],
  ["readOnly", "readonly"],
  ["required", "required"],
  ["multiple", "multiple"],
];

class FakeElement extends FakeNode {
  constructor(tagName, ownerDocument, namespaceURI = null) {
    super(ownerDocument);
    this.namespaceURI = namespaceURI;
    this.localName = String(tagName).toLowerCase();
    this.tagName = namespaceURI ? String(tagName) : String(tagName).toUpperCase();
    this.nodeType = 1;
    this.nodeName = this.tagName;
    this._attributes = new Map();
    this._value = undefined;
    this._files = [];
    this._tabIndex = undefined;
    this._classList = null;
    this._dataset = null;
  }

  // --- attributes ---------------------------------------------------------
  setAttribute(name, value) {
    const key = String(name);
    const stringValue = value === undefined || value === null ? "" : String(value);
    if (key === "id") {
      const old = this._attributes.get("id");
      const doc = this.ownerDocument;
      if (doc && old !== undefined) doc._unregisterId(old, this);
    }
    this._attributes.set(key, stringValue);
    if (key === "id" && stringValue && this.ownerDocument) this.ownerDocument._registerId(stringValue, this);
  }

  getAttribute(name) {
    const key = String(name);
    return this._attributes.has(key) ? this._attributes.get(key) : null;
  }

  hasAttribute(name) {
    return this._attributes.has(String(name));
  }

  removeAttribute(name) {
    const key = String(name);
    if (key === "id") {
      const old = this._attributes.get("id");
      this._attributes.delete(key);
      if (this.ownerDocument && old !== undefined) this.ownerDocument._unregisterId(old, this);
      return;
    }
    this._attributes.delete(key);
  }

  _setBool(attrName, value) {
    if (value) this.setAttribute(attrName, "");
    else this.removeAttribute(attrName);
  }

  get id() { return this.getAttribute("id") || ""; }
  set id(value) {
    const text = value === null || value === undefined ? "" : String(value);
    if (text) this.setAttribute("id", text);
    else this.removeAttribute("id");
  }

  get className() { return this.getAttribute("class") || ""; }
  set className(value) { this.setAttribute("class", value === null || value === undefined ? "" : String(value)); }

  get title() { return this.getAttribute("title") || ""; }
  set title(value) {
    if (value === null || value === undefined || value === "") this.removeAttribute("title");
    else this.setAttribute("title", String(value));
  }

  get type() { return this.getAttribute("type") || (this.localName === "input" ? "text" : ""); }
  set type(value) { this.setAttribute("type", value === null || value === undefined ? "" : String(value)); }

  get name() { return this.getAttribute("name") || ""; }
  set name(value) { this.setAttribute("name", value === null || value === undefined ? "" : String(value)); }

  get href() { return this.getAttribute("href") || ""; }
  set href(value) { this.setAttribute("href", value === null || value === undefined ? "" : String(value)); }

  get src() { return this.getAttribute("src") || ""; }
  set src(value) { this.setAttribute("src", value === null || value === undefined ? "" : String(value)); }

  get value() {
    if (this._value !== undefined) return this._value;
    if (this._attributes.has("value")) return this._attributes.get("value");
    if (this.localName === "option") return this.textContent;
    return "";
  }

  set value(next) {
    this._value = next;
  }

  get files() { return this._files; }
  set files(next) { this._files = Array.isArray(next) ? next.slice() : next ? [next] : []; }

  get tabIndex() {
    if (this._tabIndex !== undefined) return this._tabIndex;
    const attr = this.getAttribute("tabindex");
    if (attr !== null) {
      const parsed = Number(attr);
      return Number.isFinite(parsed) ? parsed : -1;
    }
    return this.localName === "button" || this.localName === "a" || this.localName === "input" ? 0 : -1;
  }

  set tabIndex(value) { this._tabIndex = Number(value); }

  get classList() {
    if (!this._classList) {
      const self = this;
      const read = () => self.className.split(/\s+/).filter(Boolean);
      const write = (list) => { self.className = Array.from(new Set(list)).join(" "); };
      this._classList = {
        add(...names) { write([...read(), ...names.map(String)]); },
        remove(...names) { const drop = new Set(names.map(String)); write(read().filter((name) => !drop.has(name))); },
        contains(name) { return read().includes(String(name)); },
        toggle(name, force) {
          const key = String(name);
          const has = read().includes(key);
          const next = force === undefined ? !has : !!force;
          if (next && !has) write([...read(), key]);
          if (!next && has) write(read().filter((item) => item !== key));
          return next;
        },
      };
    }
    return this._classList;
  }

  get dataset() {
    if (!this._dataset) {
      const self = this;
      this._dataset = new Proxy({}, {
        get(target, prop) {
          if (typeof prop !== "string") return undefined;
          return self.getAttribute(`data-${kebabCase(prop)}`) ?? undefined;
        },
        set(target, prop, value) {
          if (typeof prop !== "string") return true;
          self.setAttribute(`data-${kebabCase(prop)}`, String(value));
          return true;
        },
        deleteProperty(target, prop) {
          if (typeof prop === "string") self.removeAttribute(`data-${kebabCase(prop)}`);
          return true;
        },
      });
    }
    return this._dataset;
  }

  get attributes() {
    return Array.from(this._attributes.entries()).map(([name, value]) => ({ name, value }));
  }

  // --- selectors ----------------------------------------------------------
  matches(selector) {
    return matchesSelector(this, selector);
  }

  closest(selector) {
    let node = this;
    while (node && node instanceof FakeElement) {
      if (node.matches(selector)) return node;
      node = node.parentNode;
    }
    return null;
  }

  querySelector(selector) {
    return walkElements(this, false).find((element) => element.matches(selector)) || null;
  }

  querySelectorAll(selector) {
    return walkElements(this, false).filter((element) => element.matches(selector));
  }

  // --- focus / click ------------------------------------------------------
  focus() {
    if (this.disabled) return;
    const doc = this.ownerDocument;
    if (doc) doc.activeElement = this;
  }

  blur() {
    const doc = this.ownerDocument;
    if (doc && doc.activeElement === this) doc.activeElement = doc.body || doc.documentElement || null;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
  }

  scrollIntoView() {}
  select() {}
  setSelectionRange() {}

  dispatchEvent(event) {
    const ev = event instanceof FakeEvent ? event : new FakeEvent(event && event.type, event);
    return dispatchOn(this, ev);
  }
}

for (const [prop, attr] of BOOLEAN_PROPS) {
  Object.defineProperty(FakeElement.prototype, prop, {
    configurable: true,
    enumerable: true,
    get() { return this.hasAttribute(attr); },
    set(value) { this._setBool(attr, value); },
  });
}

class FakeHTMLElement extends FakeElement {}
class FakeSVGElement extends FakeElement {}

function walkElements(root, includeSelf) {
  const out = [];
  const visit = (node) => {
    if (node instanceof FakeElement) out.push(node);
    for (const child of node.childNodes) visit(child);
  };
  if (includeSelf) visit(root);
  else for (const child of root.childNodes) visit(child);
  return out;
}

function matchesSimple(element, selector) {
  let rest = selector.trim();
  if (!rest) return false;
  if (rest === "*") return true;
  const tagMatch = rest.match(/^[a-zA-Z][\w:-]*/);
  if (tagMatch) {
    if (element.localName !== tagMatch[0].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const attrRe = /\[([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\]/g;
  rest = rest.replace(attrRe, (match, name, doubleQuoted, singleQuoted, bare) => {
    const expected = doubleQuoted !== undefined ? doubleQuoted : singleQuoted !== undefined ? singleQuoted : bare;
    if (!element.hasAttribute(name)) return match; // caller checks below
    if (expected !== undefined && element.getAttribute(name) !== expected) return match;
    return "";
  });
  // If any attribute selector failed, the replace left it in `rest`.
  if (rest.includes("[")) return false;
  for (const match of rest.matchAll(/\.([\w-]+)/g)) {
    if (!element.classList.contains(match[1])) return false;
  }
  for (const match of rest.matchAll(/#([\w-]+)/g)) {
    if (element.id !== match[1]) return false;
  }
  return true;
}

function matchesSelector(element, selector) {
  return String(selector).split(",").some((part) => matchesSimple(element, part.trim()));
}

class FakeDocument extends FakeNode {
  constructor(webuiRoot) {
    super(null);
    this.nodeType = 9;
    this.nodeName = "#document";
    this._webuiRoot = webuiRoot || null;
    this._idMap = new Map();
    this.activeElement = null;
    this.hidden = false;
    this.visibilityState = "visible";
    this.documentElement = null;
    this.head = null;
    this.body = null;
    this.readyState = "complete";
  }

  _registerId(id, element) {
    if (!id) return;
    this._idMap.set(id, element);
  }

  _unregisterId(id, element) {
    if (!id) return;
    if (this._idMap.get(id) === element) this._idMap.delete(id);
  }

  _registerTree(node) {
    if (node instanceof FakeElement) {
      const id = node.getAttribute("id");
      if (id) this._registerId(id, node);
    }
    for (const child of node.childNodes || []) this._registerTree(child);
  }

  _unregisterTree(node) {
    if (node instanceof FakeElement) {
      const id = node.getAttribute("id");
      if (id) this._unregisterId(id, node);
    }
    for (const child of node.childNodes || []) this._unregisterTree(child);
  }

  // Execute dynamically appended <script src> elements that register onload
  // (the demo loader). Static parser-created scripts are deliberately ignored.
  _onAppend(node) {
    if (!(node instanceof FakeElement) || node.localName !== "script") return;
    if (!node.getAttribute("src") || typeof node.onload !== "function") return;
    const src = node.getAttribute("src");
    const root = this._webuiRoot;
    setTimeout(() => {
      try {
        if (!root) throw new Error("dom-shim: no webui root for script execution");
        const target = path.resolve(root, src);
        const code = fs.readFileSync(target, "utf8");
        vm.runInThisContext(code, { filename: target });
        node.onload({ type: "load", target: node });
      } catch (error) {
        if (typeof node.onerror === "function") node.onerror(error);
      }
    }, 0);
  }

  createElement(tagName) {
    return new FakeHTMLElement(tagName, this);
  }

  createElementNS(namespaceURI, qualifiedName) {
    return new FakeSVGElement(qualifiedName, this, namespaceURI);
  }

  createTextNode(data) {
    return new FakeText(data, this);
  }

  createDocumentFragment() {
    return new FakeDocumentFragment(this);
  }

  getElementById(id) {
    return this._idMap.get(String(id)) || null;
  }

  querySelector(selector) {
    return walkElements(this, false).find((element) => element.matches(selector)) || null;
  }

  querySelectorAll(selector) {
    return walkElements(this, false).filter((element) => element.matches(selector));
  }

  get title() {
    const element = this.querySelector("title");
    return element ? element.textContent : "";
  }

  set title(value) {
    let element = this.querySelector("title");
    if (!element) {
      element = this.createElement("title");
      (this.head || this.documentElement || this).appendChild(element);
    }
    element.textContent = String(value);
  }

  dispatchEvent(event) {
    const ev = event instanceof FakeEvent ? event : new FakeEvent(event && event.type, event);
    return dispatchOn(this, ev);
  }
}

// --------------------------------------------------------------------------
// document parsing
// --------------------------------------------------------------------------

export function createDom(html, options = {}) {
  const doc = new FakeDocument(options.webuiRoot || null);
  const stack = [doc];
  const tokenRe = /(<!--[\s\S]*?-->)|(<!doctype[^>]*>)|(<\/\s*([a-zA-Z][\w:-]*)\s*>)|(<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>)|([^<]+)/gi;
  for (const match of html.matchAll(tokenRe)) {
    const [, comment, doctype, closeTag, closeName, openTag, openName, attrText, selfClose, text] = match;
    if (comment || doctype) continue;
    if (closeTag) {
      const lower = closeName.toLowerCase();
      for (let index = stack.length - 1; index >= 1; index -= 1) {
        if (stack[index].localName === lower) {
          stack.length = index;
          break;
        }
      }
      continue;
    }
    if (openTag) {
      const lower = openName.toLowerCase();
      const parent = stack[stack.length - 1];
      const insideSvg = stack.some((node) => node instanceof FakeElement && node.localName === "svg");
      const element = lower === "svg" || insideSvg
        ? doc.createElementNS("http://www.w3.org/2000/svg", openName)
        : doc.createElement(openName);
      const attrRe = /([^\s=\/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      for (const attrMatch of String(attrText || "").matchAll(attrRe)) {
        const attrName = attrMatch[1];
        const attrValue = attrMatch[2] !== undefined ? attrMatch[2] : attrMatch[3] !== undefined ? attrMatch[3] : attrMatch[4] !== undefined ? attrMatch[4] : "";
        element.setAttribute(attrName, decodeEntities(attrValue));
      }
      parent.appendChild(element);
      if (!selfClose && !VOID_TAGS.has(lower)) stack.push(element);
      continue;
    }
    if (text !== undefined) {
      const decoded = decodeEntities(text);
      if (decoded) stack[stack.length - 1].appendChild(doc.createTextNode(decoded));
    }
  }

  doc.documentElement = doc.querySelector("html");
  doc.head = doc.querySelector("head");
  doc.body = doc.querySelector("body");
  doc.activeElement = doc.body || doc.documentElement || doc;

  const base = "https://mui.kernelsu.org/index.html";
  const search = options.search || "";
  const hash = options.hash || "";
  const location = { search, hash, href: base + search + hash };
  const historyCalls = [];
  const history = {
    calls: historyCalls,
    pushState(state, title, url) { historyCalls.push({ type: "push", url: String(url) }); applyUrl(url, false); },
    replaceState(state, title, url) { historyCalls.push({ type: "replace", url: String(url) }); applyUrl(url, true); },
    back() { historyCalls.push({ type: "back" }); },
    forward() { historyCalls.push({ type: "forward" }); },
  };
  function applyUrl(url, replace) {
    if (typeof url !== "string") return;
    let nextHash = "";
    if (url.startsWith("#")) nextHash = url;
    else {
      const hashIndex = url.indexOf("#");
      if (hashIndex >= 0) nextHash = url.slice(hashIndex);
      if (!url.startsWith("#") && !replace) {
        const pathPart = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
        if (/^https?:\/\//.test(pathPart)) {
          // keep the base page; only the hash matters to this app
        }
      }
    }
    location.hash = nextHash;
    location.href = base + location.search + location.hash;
  }

  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(String(key)) ? storage.get(String(key)) : null; },
    setItem(key, value) { storage.set(String(key), String(value)); },
    removeItem(key) { storage.delete(String(key)); },
    clear() { storage.clear(); },
    key(index) { return Array.from(storage.keys())[index] ?? null; },
    get length() { return storage.size; },
  };

  function matchMedia(query) {
    return {
      media: String(query),
      matches: false,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    };
  }

  const windowTarget = new FakeTarget();
  const dom = {
    document: doc,
    location,
    history,
    localStorage,
    matchMedia,
    windowTarget,
    clipboardText: null,
  };
  dom.navigator = {
    userAgent: "NetLatticeClash-DomHarness/1.0",
    clipboard: {
      writeText: async (text) => {
        dom.clipboardText = String(text);
      },
    },
  };
  return dom;
}

function defineGlobal(key, value) {
  try {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true, enumerable: true });
  } catch (error) {
    try {
      globalThis[key] = value;
    } catch (ignored) {
      /* some Node globals are read-only; tests avoid relying on those */
    }
  }
}

export function installDom(dom) {
  const g = globalThis;
  g.window = g;
  defineGlobal("document", dom.document);
  defineGlobal("location", dom.location);
  defineGlobal("history", dom.history);
  defineGlobal("localStorage", dom.localStorage);
  defineGlobal("matchMedia", dom.matchMedia);
  defineGlobal("scrollTo", () => {});
  defineGlobal("innerWidth", 390);
  defineGlobal("innerHeight", 844);
  defineGlobal("Node", FakeNode);
  defineGlobal("Element", FakeElement);
  defineGlobal("HTMLElement", FakeHTMLElement);
  defineGlobal("SVGElement", FakeSVGElement);
  defineGlobal("DocumentFragment", FakeDocumentFragment);
  defineGlobal("Text", FakeText);
  defineGlobal("addEventListener", dom.windowTarget.addEventListener.bind(dom.windowTarget));
  defineGlobal("removeEventListener", dom.windowTarget.removeEventListener.bind(dom.windowTarget));
  defineGlobal("dispatchEvent", (event) => {
    const ev = event instanceof FakeEvent ? event : new FakeEvent(event && event.type, event);
    return dispatchOn(dom.windowTarget, ev);
  });
  defineGlobal("navigator", dom.navigator);
  g.__MN_DOM__ = dom;
  return dom;
}

export { FakeNode, FakeElement, FakeHTMLElement, FakeSVGElement, FakeDocument, FakeDocumentFragment, FakeText };
