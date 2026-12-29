/*
 * compat.js — small shims for older Android System WebView builds.
 *
 * WebView 83 (still shipped on some Android 11 devices) predates
 * Element.prototype.replaceChildren (Chrome 86). The WebUI uses that method
 * to clear and rebuild DOM regions; without this shim boot() throws and the
 * error fallback hits the same missing method, leaving a blank page.
 */
(function () {
  "use strict";

  if (typeof Element === "undefined" || typeof Node === "undefined") return;

  function replaceChildren() {
    while (this.firstChild) this.removeChild(this.firstChild);
    for (var i = 0; i < arguments.length; i += 1) {
      var node = arguments[i];
      this.appendChild(node instanceof Node ? node : document.createTextNode(String(node)));
    }
  }

  var targets = [Element.prototype];
  if (typeof Document !== "undefined") targets.push(Document.prototype);
  if (typeof DocumentFragment !== "undefined") targets.push(DocumentFragment.prototype);
  for (var i = 0; i < targets.length; i += 1) {
    if (typeof targets[i].replaceChildren !== "function") {
      targets[i].replaceChildren = replaceChildren;
    }
  }
})();
