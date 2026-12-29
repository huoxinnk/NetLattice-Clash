/*
 * dom.js — tiny DOM construction helpers.
 *
 * Dynamic strings are only ever written with textContent / text nodes. There
 * is no HTML string parsing here on purpose (the UI is under a strict CSP and
 * all data from the controller must be treated as text).
 */

export const SVG_NS = "http://www.w3.org/2000/svg";

const PROPERTY_KEYS = new Set([
  "value",
  "checked",
  "disabled",
  "hidden",
  "selected",
  "open",
  "readOnly",
  "indeterminate",
  "tabIndex",
]);

/** Append children (nodes, strings, arrays) to a parent. Strings become text nodes. */
export function append(parent, ...children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === true) continue;
    parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

/**
 * Create an element.
 * Supported props: class, text (textContent), dataset, on (event map), attrs
 * (attribute map), value/checked/disabled/hidden/selected/open/readOnly and
 * any other key as a plain attribute. Strings supplied as children or `text`
 * are always rendered as text, never parsed as HTML.
 */
export function h(tag, props = null, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const key of Object.keys(props)) {
      const value = props[key];
      if (value === null || value === undefined || value === false) continue;
      if (key === "class") {
        node.className = String(value);
      } else if (key === "text") {
        node.textContent = value == null ? "" : String(value);
      } else if (key === "dataset") {
        for (const dataKey of Object.keys(value)) node.dataset[dataKey] = String(value[dataKey]);
      } else if (key === "on") {
        for (const eventName of Object.keys(value)) node.addEventListener(eventName, value[eventName]);
      } else if (key === "attrs") {
        for (const attrName of Object.keys(value)) {
          const attrValue = value[attrName];
          if (attrValue === null || attrValue === undefined || attrValue === false) continue;
          node.setAttribute(attrName, attrValue === true ? "" : String(attrValue));
        }
      } else if (PROPERTY_KEYS.has(key)) {
        node[key] = value;
      } else {
        node.setAttribute(key, value === true ? "" : String(value));
      }
    }
  }
  append(node, ...children);
  return node;
}

/** Remove all children without parsing HTML. */
export function clear(node) {
  if (node) node.replaceChildren();
  return node;
}

/** Update textContent only when it actually changed (avoids needless live-region noise). */
export function setText(node, text) {
  if (!node) return node;
  const value = text == null ? "" : String(text);
  if (node.textContent !== value) node.textContent = value;
  return node;
}

/**
 * Build an icon referencing the static SVG sprite embedded in index.html.
 * The sprite only contains static path data; no dynamic markup is injected.
 */
export function icon(name, size = 18, className = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", `icon${className ? ` ${className}` : ""}`);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.appendChild(use);
  return svg;
}

/** Get an element by id from a root (defaults to document). */
export function byId(id, root = document) {
  return root.getElementById(id);
}
