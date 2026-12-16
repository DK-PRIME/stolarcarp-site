/* Public entry renders prepared panels only. The admin's same-origin frame is the producer. */
(async function () {
  "use strict";
  const sdk = "https://www.gstatic.com/firebasejs/10.12.2/";
  const local = "/assets/js/";
  const load = src => new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = false;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Не вдалося завантажити LIVE."));
    document.head.append(s);
  });

  function requestedByAdmin() {
    try {
      return window.parent !== window &&
        new URLSearchParams(location.search).get("publish-live") === "1" &&
        window.parent.location.origin === location.origin &&
        window.parent.location.pathname === "/admin-weigh.html";
    } catch { return false; }
  }

  try {
    if (!requestedByAdmin()) {
      window.scLiveSnapshotUrl = "/.netlify/functions/live-snapshot";
      await load(local + "live-shared-viewer.js?v=2");
      if (window.parent === window) void load(local + "visit-tracker.js").catch(() => {});
      return;
    }

    for (const name of ["firebase-app-compat.js", "firebase-auth-compat.js", "firebase-firestore-compat.js"]) {
      await load(sdk + name);
    }
    await load(local + "firebase-init.js");
    await window.scReady;
    const user = await new Promise((resolve, reject) => {
      const stop = window.scAuth.onAuthStateChanged(value => { stop(); resolve(value); }, reject);
    });
    if (!user) throw Error("Потрібен вхід адміністратора.");
    const own = await window.scDb.collection("users").doc(user.uid).get({ source: "server" });
    if (own.data()?.role !== "admin") throw Error("Ця сесія не має доступу адміністратора.");

    for (const name of ["live-shared-production-publisher.js", "live-shared-producer.js",
      "live-streams.js", "bigfish_total_live.js", "live-3tables.js", "live_firebase.js"]) {
      await load(local + name + "?v=production-snapshot1");
    }
  } catch (error) {
    document.getElementById("liveLoading").textContent =
      "Готове зведення LIVE поки недоступне.";
    console.warn("[LIVE entry]", error);
  }
})();
