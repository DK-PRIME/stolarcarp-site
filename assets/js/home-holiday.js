(function () {
  "use strict";
  const boot = window.scHomeAppearanceBoot;
  if (!boot) return;
  if (!window.scDb) return boot.unavailable();
  let timeoutId;
  (async () => {
    try {
      const ref = window.scDb.collection("settings").doc("homeAppearance");
      const setting = await Promise.race([
        ref.get({source: "server"}),
        new Promise(resolve => { timeoutId = setTimeout(() => resolve(null), 5000); })
      ]);
      if (setting) boot.server(setting.data()?.holidayMode === true);
      else boot.unavailable();
    } catch (_) {
      boot.unavailable();
    } finally {
      clearTimeout(timeoutId);
    }
  })();
})();
