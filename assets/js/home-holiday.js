(function () {
  "use strict";
  const hero = document.getElementById("scHomeHero");
  const title = hero?.querySelector(".hero-title");
  if (!title || !window.scDb) return;

  async function applyHoliday() {
    let timeoutId;
    try {
      const ref = window.scDb.collection("settings").doc("homeAppearance");
      const setting = await Promise.race([
        ref.get({source: "server"}),
        new Promise(resolve => { timeoutId = setTimeout(() => resolve(null), 3500); })
      ]);
      if (setting?.data()?.holidayMode !== true) return;

      const image = new Image();
      image.alt = "";
      image.className = "winter-logo-art";
      image.decoding = "async";
      image.src = "/assets/winter/home-title.svg";
      await image.decode();

      const snow = document.getElementById("scHomeSnow");
      if (snow) hero.prepend(snow.content.cloneNode(true));
      title.append(image);
      hero.classList.add("winter-hero");
      document.documentElement.classList.add("sc-holiday");
    } catch (_) {
      // A failed read or unavailable art leaves the normal homepage intact.
    } finally {
      clearTimeout(timeoutId);
    }
  }
  applyHoliday();
})();
