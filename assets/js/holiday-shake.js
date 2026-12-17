(function () {
  "use strict";
  const root = document.documentElement;
  const greeting = document.getElementById("scShakeGreeting");
  const permissionButton = document.getElementById("scShakePermission");
  const announcer = document.getElementById("scShakeAnnouncement");
  const motion = window.DeviceMotionEvent;
  if (!greeting || !permissionButton || !announcer || !motion) return;

  const touch = matchMedia("(any-pointer: coarse)");
  const needsPermission = typeof motion.requestPermission === "function";
  const greetingMs = 5000;
  const consecutiveMs = 1000;
  const maxGap = 600;
  const accelerationThreshold = 3.15;
  const gravityTimeConstant = 240;
  const mobile = navigator.maxTouchPoints > 0 || navigator.userAgentData?.mobile === true ||
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  let access = needsPermission ? "prompt" : "granted";
  let listening = false;
  let shownUntil = 0;
  let cooldownUntil = 0;
  let hideTimer;
  let gravityBaseline, gravityAt, lastLinearAt, previousPulse, previousAt, firstAt, count;
  reset();

  function reset() {
    gravityBaseline = previousPulse = null;
    gravityAt = 0;
    lastLinearAt = -Infinity;
    firstAt = previousAt = 0;
    count = 0;
  }
  function active() {
    return root.classList.contains("sc-holiday") && !document.hidden;
  }
  function hide() {
    clearTimeout(hideTimer);
    greeting.hidden = true;
    announcer.textContent = "";
    shownUntil = 0;
  }
  function show(now) {
    if (shownUntil || now < cooldownUntil) return;
    shownUntil = now + greetingMs;
    cooldownUntil = shownUntil + 4500;
    greeting.hidden = false;
    announcer.textContent = "З Різдвом Христовим та Новим роком!";
    hideTimer = setTimeout(hide, greetingMs);
  }
  function vector(sample) {
    if (!sample || ![sample.x, sample.y, sample.z].some(Number.isFinite)) return null;
    return [sample.x, sample.y, sample.z].map(v => Number.isFinite(v) ? v : 0);
  }
  function onMotion(event) {
    if (!active()) return;
    const now = performance.now();
    const gravity = vector(event.accelerationIncludingGravity);
    let compensated = null;
    if (gravity) {
      const elapsed = now - gravityAt;
      if (!gravityBaseline || elapsed > 300) gravityBaseline = [...gravity];
      else {
        // Estimate gravity from a time window, not the delta between two sensor samples.
        // Fast Android/WebView sampling can make consecutive differences very small.
        const blend = 1 - Math.exp(-elapsed / gravityTimeConstant);
        compensated = gravity.map((v, i) => {
          gravityBaseline[i] += (v - gravityBaseline[i]) * blend;
          return v - gravityBaseline[i];
        });
      }
      gravityAt = now;
    }
    if (shownUntil || now < cooldownUntil) return;
    const linear = vector(event.acceleration);
    if (linear && Math.hypot(...linear) > .25) lastLinearAt = now;
    const value = linear && now - lastLinearAt < 700 ? linear : compensated;
    const strength = value ? Math.hypot(...value) : 0;
    if (strength < accelerationThreshold) return;

    const direction = value.map(v => v / strength);
    if (!count || now - previousAt > maxGap) {
      previousPulse = direction;
      firstAt = previousAt = now;
      count = 1;
      return;
    }
    if (now - previousAt < 85) return;
    const reversal = previousPulse.reduce((sum, v, i) => sum + v * direction[i], 0);
    if (reversal > -.15) return;
    previousPulse = direction;
    previousAt = now;
    count++;
    if (count >= 4 && now - firstAt >= consecutiveMs) {
      reset();
      show(now);
    }
  }
  function sync() {
    const eligible = active() && (touch.matches || mobile || needsPermission);
    permissionButton.hidden = !eligible || access !== "prompt";
    const next = eligible && access === "granted";
    if (listening !== next) {
      reset();
      if (next) window.addEventListener("devicemotion", onMotion, {passive: true});
      else window.removeEventListener("devicemotion", onMotion);
      listening = next;
    }
    if (!eligible) hide();
  }
  permissionButton.addEventListener("click", async () => {
    if (access !== "prompt" || !active()) return;
    permissionButton.disabled = true;
    try { access = await motion.requestPermission() === "granted" ? "granted" : "denied"; }
    catch (_) { access = "denied"; }
    permissionButton.disabled = false;
    sync();
  });
  const observer = new MutationObserver(sync);
  observer.observe(root, {attributes: true, attributeFilter: ["class"]});
  document.addEventListener("visibilitychange", sync);
  touch.addEventListener?.("change", sync);
  window.addEventListener("pagehide", () => {
    window.removeEventListener("devicemotion", onMotion);
    listening = false;
    reset();
    hide();
  });
  window.addEventListener("pageshow", sync);
  sync();
})();
