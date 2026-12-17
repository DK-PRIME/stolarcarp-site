(function () {
  "use strict";
  const root = document.documentElement;
  const theme = window.scSiteTheme;
  if (!theme) return;
  const maxAge = 20000;
  let busy = false, lastStart = -Infinity;
  function draw(state) {
    const next = theme.from(state);
    root.classList.toggle("sc-winter-header", next === "christmas");
    root.classList.toggle("sc-easter", next === "easter");
  }
  function fresh(state, now) {
    return state && state.at <= now && now - state.at < maxAge;
  }
  async function refresh(force = false) {
    if (busy || document.hidden || navigator.onLine === false) return;
    const now = Date.now();
    const state = theme.read();
    if (!force && fresh(state, now)) return draw(state);
    if (now - lastStart < 10000) return;
    lastStart = now;
    busy = true;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 5500);
    try {
      const response = await fetch("https://firestore.googleapis.com/v1/projects/stolar-carp/databases/(default)/documents/settings/homeAppearance?mask.fieldPaths=holidayMode&mask.fieldPaths=theme", {
        cache: "no-store", credentials: "omit", signal: abort.signal
      });
      if (!response.ok && response.status !== 404) return;
      const doc = response.ok ? await response.json() : null;
      const latest = theme.read();
      if (latest && latest.at > now) return draw(latest);
      const fields = doc?.fields;
      draw(theme.remember(theme.from({theme: fields?.theme?.stringValue, holidayMode: fields?.holidayMode?.booleanValue})));
    } catch (_) {
      // Keep the current header visible if the device is offline.
    } finally {
      clearTimeout(timer);
      busy = false;
    }
  }
  const state = theme.read();
  if (fresh(state, Date.now())) draw(state);
  window.addEventListener("storage", event => {
    if (event.key === theme.key) draw(theme.read());
  });
  window.addEventListener("sc:home-appearance", event => draw(event.detail));
  window.addEventListener("pageshow", event => { if (event.persisted) refresh(); });
  window.addEventListener("online", () => refresh(true));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => refresh(), {once: true});
  else refresh();
})();
