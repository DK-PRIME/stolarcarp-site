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
  const consecutiveMs = 1900;
  const maxGap = 475;
  let access = needsPermission ? "prompt" : "granted";
  let listening = false;
  let shownUntil = 0;
  let cooldownUntil = 0;
  let hideTimer;
  let previousGravity, previousPulse, previousAt, firstAt, count;
  reset();

  function reset() {
    previousGravity = previousPulse = null;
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
    const delta = gravity && previousGravity ? gravity.map((v, i) => v - previousGravity[i]) : null;
    previousGravity = gravity;
    if (shownUntil || now < cooldownUntil) return;
    const linear = vector(event.acceleration);
    const useLinear = linear && Math.hypot(...linear) >= 5.3;
    const value = useLinear ? linear : delta;
    const strength = value ? Math.hypot(...value) : 0;
    if (strength < (useLinear ? 5.3 : 4.0)) return;

    const direction = value.map(v => v / strength);
    if (!count || now - previousAt > maxGap) {
      previousPulse = direction;
      firstAt = previousAt = now;
      count = 1;
      return;
    }
    if (now - previousAt < 85) return;
    const reversal = previousPulse.reduce((sum, v, i) => sum + v * direction[i], 0);
    if (reversal > -.25) return;
    previousPulse = direction;
    previousAt = now;
    count++;
    if (count >= 6 && now - firstAt >= consecutiveMs) {
      reset();
      show(now);
    }
  }
  function sync() {
    const eligible = active() && (touch.matches || needsPermission);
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
