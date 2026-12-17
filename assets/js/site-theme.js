(function () {
  "use strict";
  const KEY = "sc.homeAppearance.fast.v1";
  function valid(theme) {
    return theme === "standard" || theme === "christmas" || theme === "easter";
  }
  function from(data) {
    if (valid(data?.theme)) return data.theme;
    return data?.holidayMode === true || data?.enabled === true ? "christmas" : "standard";
  }
  function read() {
    try {
      const state = JSON.parse(localStorage.getItem(KEY));
      if (Number.isSafeInteger(state?.at) && (valid(state.theme) || typeof state.enabled === "boolean")) {
        return {theme: from(state), at: state.at};
      }
    } catch (_) {}
    return null;
  }
  function remember(theme) {
    const state = {theme, enabled: theme === "christmas", at: Date.now()};
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (_) {}
    return state;
  }
  window.scSiteTheme = Object.freeze({key:KEY, valid, from, read, remember});
})();
