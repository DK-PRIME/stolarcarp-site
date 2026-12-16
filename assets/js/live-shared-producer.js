/* Local-only opt-in to publish exact first-party LIVE panel renderings. */
(function () {
  "use strict";
  const localFixture = location.pathname === "/__live/producer" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) && window.scLiveLocalFixtures === true;
  const save = window.scLiveProductionPublisher?.write;
  if (!localFixture && typeof save !== "function") return;
  const token = localFixture ? new URLSearchParams(location.hash.slice(1)).get("key") : "";
  if (localFixture && (!token || !/^[a-f0-9]{64}$/.test(token))) return;
  if (localFixture) history.replaceState(null, "", location.pathname + location.search);

  let key = "", main = null, bigFish = null, timer, inFlight = false, pending = false;
  let lastSent = 0, lastAttempt = 0;
  let dirty = true, prepared = null;
  const earlyBigFish = new Map();
  function queue(delay = 140) {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void publish().catch(error => console.warn("[LIVE publisher]", error));
    }, delay);
  }

  async function publish() {
    if (inFlight) {
      pending = true;
      return;
    }
    if (!main || !bigFish || (!localFixture && document.hidden)) return;
    if (!localFixture && Date.now() - lastAttempt < 2500) {
      queue(2500 - (Date.now() - lastAttempt));
      return;
    }
    if (dirty || !prepared) {
      const base = main();
      if (!base) return;
      prepared = { ...base, sections: { ...base.sections, ...bigFish() } };
      dirty = false;
    }
    const stamp = Math.max(Date.now(), lastSent + 1);
    const payload = { schemaVersion: 2, stageKey: key, generatedAtMs: stamp, ...prepared };
    inFlight = true;
    lastAttempt = Date.now();
    try {
      if (!localFixture) {
        await save(payload);
      } else {
      const response = await fetch("/__live/snapshot", {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload)
      });
      if (!response.ok) throw Error(`Локальне зведення відхилено (${response.status})`);
      }
      lastSent = stamp;
      document.documentElement.dataset.sharedPublish = "ok";
    } catch (error) {
      document.documentElement.dataset.sharedPublish = "error";
      console.warn("[LIVE publisher]", error);
    } finally {
      inFlight = false;
      if (pending) {
        pending = false;
        queue();
      }
    }
  }

  function begin(stageKey) {
    if (key === stageKey) return;
    key = stageKey;
    main = null;
    const early = earlyBigFish.get(stageKey);
    bigFish = early && Date.now() - early.at < 1000 ? early.capture : null;
    earlyBigFish.clear();
    prepared = null;
    dirty = true;
  }

  const closedContent = () => ({
    sections: { liveStageName: "—", liveUpdatedAt: "—", zonesContainer: "",
      finalBigFishBox: "", threeTablesSection: "", liveError: "Немає активного LIVE." },
    rounds: Object.fromEntries([1, 2, 3, 4, 5, 6].map(i => [i, ""])),
    roundTitles: Object.fromEntries([1, 2, 3, 4, 5, 6].map(i => [i, "Немає активного зважування"])),
    visibility: { liveContent: false, liveError: true, threeTablesSection: false, finalBigFishBox: false }
  });

  window.scLiveSharedProducer = Object.freeze({
    begin,
    main(stageKey, capture) {
      if (key !== stageKey) return;
      main = capture;
      dirty = true;
      queue();
    },
    bigFish(stageKey, capture) {
      if (key !== stageKey) {
        earlyBigFish.clear();
        earlyBigFish.set(stageKey, { capture, at: Date.now() });
        return;
      }
      bigFish = capture;
      dirty = true;
      queue();
    },
    invalidate(stageKey, section = "main") {
      if (section === "bigFish") earlyBigFish.delete(stageKey);
      if (key !== stageKey) return;
      if (section === "bigFish") bigFish = null;
      else main = null;
    },
    closed() {
      begin("closed");
      main = closedContent;
      bigFish = () => ({ bigFishTable: "", bfCount: "Учасників: 0" });
      queue();
    }
  });
  setInterval(() => {
    if (main && bigFish) queue(10);
  }, localFixture ? 10000 : 45000);
})();
