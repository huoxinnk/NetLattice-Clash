/*
 * theme-init.js — classic script, runs before first paint.
 * Keeps the theme choice in localStorage (netlattice-clash.theme) and falls back
 * to the system preference. app.js owns the interactive toggle.
 */
(function () {
  "use strict";
  var KEY = "netlattice-clash.theme";
  var pref = "system";
  try {
    var saved = window.localStorage.getItem(KEY);
    if (saved === "light" || saved === "dark" || saved === "system") pref = saved;
  } catch (error) {
    /* localStorage can be unavailable in hardened WebViews; follow system. */
  }
  var dark = false;
  try {
    var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    dark = pref === "dark" || (pref === "system" && !!media && media.matches);
  } catch (error) {
    dark = pref === "dark";
  }
  var root = document.documentElement;
  root.setAttribute("data-theme", dark ? "dark" : "light");
  root.setAttribute("data-theme-pref", pref);
})();
