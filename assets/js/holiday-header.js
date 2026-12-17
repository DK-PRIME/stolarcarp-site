(function () {
  "use strict";
  const root = document.documentElement;
  const key = "sc.homeAppearance.fast.v1";
  const maxAge = 20000;
  let busy = false, lastStart = -Infinity;
  const read = () => {
    try {
      const state = JSON.parse(localStorage.getItem(key));
      if (typeof state?.enabled === "boolean" && Number.isSafeInteger(state.at)) return state;
    } catch (_) {}
    return null;
  };
  function draw(state) {
    root.classList.toggle("sc-winter-header", state?.enabled === true);
  }
  function fresh(state, now) {
    return state && state.at <= now && now - state.at < maxAge;
  }
  async function refresh(force = false) {
    if (busy || document.hidden || navigator.onLine === false) return;
    const now = Date.now();
    const state = read();
    if (!force && fresh(state, now)) return draw(state);
    if (now - lastStart < 10000) return;
    lastStart = now;
    busy = true;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 5500);
    try {
      const response = await fetch("https://firestore.googleapis.com/v1/projects/stolar-carp/databases/(default)/documents/settings/homeAppearance?mask.fieldPaths=holidayMode", {
        cache: "no-store", credentials: "omit", signal: abort.signal
      });
      if (!response.ok && response.status !== 404) return;
      const doc = response.ok ? await response.json() : null;
      const latest = read();
      if (latest && latest.at > now) return draw(latest);
      const next = {enabled: doc?.fields?.holidayMode?.booleanValue === true, at: Date.now()};
      try { localStorage.setItem(key, JSON.stringify(next)); } catch (_) {}
      draw(next);
    } catch (_) {
      // Keep the current header visible if the device is offline.
    } finally {
      clearTimeout(timer);
      busy = false;
    }
  }
  const state = read();
  if (fresh(state, Date.now())) draw(state);
  window.addEventListener("storage", event => {
    if (event.key === key) draw(read());
  });
  window.addEventListener("sc:home-appearance", event => draw(event.detail));
  window.addEventListener("pageshow", event => { if (event.persisted) refresh(); });
  window.addEventListener("online", () => refresh(true));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => refresh(), {once: true});
  else refresh();
})();
