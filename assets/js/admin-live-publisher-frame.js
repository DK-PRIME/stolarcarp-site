/* Shares the existing authenticated admin session with the isolated renderer.
   This never changes the Save button or writes anything from the parent page. */
(function () {
  "use strict";
  if (location.pathname !== "/admin-weigh.html" || !window.scAuth || !window.scDb) return;
  let frame, serial = 0;
  window.scAuth.onAuthStateChanged(async user => {
    const epoch = ++serial;
    frame?.remove();
    frame = null;
    if (!user) return;
    try {
      const own = await window.scDb.collection("users").doc(user.uid).get({ source: "server" });
      if (epoch !== serial || own.data()?.role !== "admin") return;
      frame = document.createElement("iframe");
      frame.src = "/live.html?publish-live=1";
      frame.hidden = true;
      frame.tabIndex = -1;
      frame.setAttribute("aria-hidden", "true");
      frame.title = "Оновлення публічної таблиці LIVE";
      document.body.append(frame);
    } catch (error) {
      console.warn("[LIVE publisher] Cannot verify admin status", error);
    }
  });
})();
