(function () {
  "use strict";
  const boot = window.scHomeAppearanceBoot;
  if (!boot) return;
  if (!window.scDb) return boot.unavailable();
  const ref = window.scDb.collection("settings").doc("homeAppearance");
  const RETRY_GAP_MS = 10000;
  let lastStart = -Infinity;
  let pending = false;
  let queued = false;
  let scheduledForce = false;
  let resumeTimer;
  let wasHidden = document.hidden;

  async function refresh(force = false) {
    if (document.hidden || navigator.onLine === false) return;
    if (pending) {
      if (force) queued = true;
      return;
    }
    const started = Date.now();
    if (!force && started - lastStart < RETRY_GAP_MS) return;
    lastStart = started;
    pending = true;
    let timeoutId;
    try {
      const setting = await Promise.race([
        ref.get({source: "server"}),
        new Promise(resolve => { timeoutId = setTimeout(() => resolve(null), 7000); })
      ]);
      if (setting) boot.server(window.scSiteTheme.from(setting.data()), started);
      else boot.unavailable();
    } catch (_) {
      boot.unavailable();
    } finally {
      clearTimeout(timeoutId);
      pending = false;
      if (queued) {
        queued = false;
        schedule(true);
      }
    }
  }
  function schedule(force = false) {
    scheduledForce = scheduledForce || force;
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
      const trigger = scheduledForce;
      scheduledForce = false;
      refresh(trigger);
    }, 75);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      wasHidden = true;
      clearTimeout(resumeTimer);
      scheduledForce = false;
    } else if (wasHidden) {
      wasHidden = false;
      schedule(true);
    }
  });
  window.addEventListener("pageshow", event => { if (event.persisted) schedule(true); });
  window.addEventListener("focus", () => schedule());
  window.addEventListener("online", () => schedule(true));
  refresh();
})();
