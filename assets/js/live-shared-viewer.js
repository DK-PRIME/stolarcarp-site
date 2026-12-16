/* Viewer for a complete prepared LIVE snapshot: no Firestore SDK or ranking. */
(function () {
  "use strict";
  const get = id => document.getElementById(id);
  const snapshotUrl = window.scLiveSnapshotUrl === "/.netlify/functions/live-snapshot"
    ? window.scLiveSnapshotUrl : "/__live/snapshot";
  const tags = new Set("B BR CAPTION COL COLGROUP DIV EM H2 H3 H4 I LI OL P SMALL SPAN STRONG TABLE TBODY TD TFOOT TH THEAD TR UL".split(" "));
  const attrs = new Set("class title rowspan colspan scope aria-label role".split(" "));
  const styleProps = new Set(["margin", "margin-top", "display", "overflow-x", "width", "min-width"]);
  const sectionIds = ["liveStageName", "liveUpdatedAt", "zonesContainer", "finalBigFishBox",
    "threeTablesSection", "threeTablesContainer", "bigFishTable", "bfCount", "liveError"];

  function safeFragment(html) {
    const doc = new DOMParser().parseFromString('<template>' + html + '</template>', "text/html");
    const content = doc.querySelector("template")?.content;
    const out = document.createDocumentFragment();
    function copy(old, parent) {
      if (old.nodeType === 3) { parent.append(document.createTextNode(old.textContent)); return; }
      if (old.nodeType !== 1 || old.namespaceURI !== "http://www.w3.org/1999/xhtml" || !tags.has(old.tagName)) return;
      const el = document.createElement(old.tagName.toLowerCase());
      for (const attr of old.attributes) {
        if (attrs.has(attr.name)) el.setAttribute(attr.name, attr.value);
        else if (attr.name === "id" && attr.value === "threeTablesContainer") el.id = attr.value;
        else if (attr.name === "style" && !/[()\\@]/.test(attr.value)) {
          for (const name of styleProps) {
            const value = old.style.getPropertyValue(name);
            if (value && /^[a-z0-9 .%+-]+$/i.test(value)) el.style.setProperty(name, value);
          }
        }
      }
      parent.append(el);
      for (const child of old.childNodes) copy(child, el);
    }
    for (const node of content?.childNodes || []) copy(node, out);
    return out;
  }

  let round = 1;
  let views = null;
  let lastTime = 0;
  let expireAt = 0;
  let fetching = false;
  const notices = document.createElement("p");
  notices.className = "form__hint";
  notices.setAttribute("role", "status");
  get("liveLoading")?.after(notices);
  function visible(id, show) {
    const item = get(id);
    if (item) item.style.display = show ? "" : "none";
  }

  function ensureThreeTables() {
    if (get("threeTablesSection")) return get("threeTablesSection");
    const template = get("sharedThreeTableTemplate");
    const section = document.createElement("section");
    section.id = "threeTablesSection";
    section.className = "three-tables-section";
    if (template) section.append(template.content.cloneNode(true));
    (get("zonesContainer")?.parentElement || get("liveContent"))?.after(section);
    return section;
  }

  function setRound(n) {
    round = n;
    for (let i = 1; i <= 6; i++) {
      const button = get("wBtn" + i);
      button?.classList.toggle("btn--accent", i === n);
      button?.classList.toggle("btn--ghost", i !== n);
      button?.setAttribute("aria-pressed", String(i === n));
    }
    if (!views) return;
    get("totalTable")?.replaceChildren(views.rounds[n].cloneNode(true));
    if (get("weighInfo")) get("weighInfo").textContent = views.titles[n];
  }

  function accept(data) {
    if (data.schemaVersion !== 2 || !Number.isSafeInteger(data.generatedAtMs) ||
        typeof data.stageKey !== "string" || data.generatedAtMs < lastTime) throw Error("Invalid snapshot version");
    if (data.generatedAtMs === lastTime) return;
    const parsed = Object.create(null);
    const rounds = Object.create(null);
    const titles = Object.create(null);
    for (const id of sectionIds) {
      if (typeof data.sections?.[id] === "string") parsed[id] = safeFragment(data.sections[id]);
    }
    for (const id of ["liveStageName", "liveUpdatedAt", "zonesContainer", "finalBigFishBox", "bigFishTable", "bfCount"]) {
      if (!parsed[id]) throw Error("Missing LIVE panel");
    }
    for (let n = 1; n <= 6; n++) {
      if (typeof data.rounds?.[n] !== "string" || typeof data.roundTitles?.[n] !== "string") throw Error("Missing round");
      rounds[n] = safeFragment(data.rounds[n]);
      titles[n] = data.roundTitles[n];
    }
    const three = ensureThreeTables();
    if (parsed.threeTablesSection) three.replaceChildren(parsed.threeTablesSection);
    for (const id of sectionIds) {
      if (id !== "threeTablesSection" && parsed[id]) get(id)?.replaceChildren(parsed[id]);
    }
    three.classList.toggle("is-visible", data.visibility?.threeTablesSection === true);
    visible("finalBigFishBox", data.visibility?.finalBigFishBox !== false);
    visible("liveContent", data.visibility?.liveContent !== false);
    visible("liveError", data.visibility?.liveError === true);
    visible("liveLoading", false);
    lastTime = data.generatedAtMs;
    views = { rounds, titles };
    setRound(round);
  }

  function expire() {
    views = null;
    lastTime = 0;
    visible("liveContent", false);
    visible("finalBigFishBox", false);
    visible("liveLoading", false);
    const wrap = get("bigFishWrap");
    if (wrap) wrap.hidden = true;
    get("toggleBigFishBtn")?.setAttribute("aria-expanded", "false");
    ensureThreeTables().classList.remove("is-visible");
    if (get("liveStageName")) get("liveStageName").textContent = "—";
    if (get("liveUpdatedAt")) get("liveUpdatedAt").textContent = "Оновлено: —";
  }

  async function refresh() {
    if (fetching || document.hidden) return;
    fetching = true;
    const controller = new AbortController();
    const limit = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(snapshotUrl, { signal: controller.signal });
      if (!res.ok) throw Error("Snapshot unavailable");
      const data = await res.json();
      const maxAge = Number(res.headers.get("X-Live-Snapshot-Max-Age-Ms")) || 120000;
      if (Date.now() - data.generatedAtMs > maxAge) throw Error("Snapshot expired");
      accept(data);
      expireAt = data.generatedAtMs + maxAge;
      notices.textContent = res.headers.get("X-Live-Snapshot-Stale") === "1"
        ? "Показано останні отримані результати. Оновлення затримується." : "";
    } catch {
      if (!views || Date.now() > expireAt) {
        expire();
        notices.textContent = "Поки немає актуальних результатів LIVE.";
      } else notices.textContent = "Показано останні отримані результати. Зв’язок втрачено.";
    } finally { clearTimeout(limit); fetching = false; }
  }

  for (let i = 1; i <= 6; i++) get("wBtn" + i)?.addEventListener("click", () => setRound(i));
  get("toggleBigFishBtn")?.addEventListener("click", () => {
    const box = get("bigFishWrap");
    if (!box || !views) return;
    box.hidden = !box.hidden;
    const button = get("toggleBigFishBtn");
    button.setAttribute("aria-expanded", String(!box.hidden));
    button.textContent = box.hidden ? "BigFish Total" : "Сховати BigFish Total";
  });
  // Keep the existing desktop drag-to-scroll interaction; touch uses native scrolling.
  const weighScroll = get("weighScroll");
  let drag = null;
  weighScroll?.addEventListener("pointerdown", event => {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    drag = { id: event.pointerId, start: event.clientX, scroll: weighScroll.scrollLeft };
    weighScroll.setPointerCapture(event.pointerId);
    weighScroll.classList.add("is-drag");
  });
  weighScroll?.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    weighScroll.scrollLeft = drag.scroll - (event.clientX - drag.start);
  });
  const endDrag = event => {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    weighScroll.classList.remove("is-drag");
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    weighScroll?.addEventListener(type, endDrag);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  const timer = setInterval(refresh, 10000);
  window.addEventListener("pagehide", event => { if (!event.persisted) clearInterval(timer); });
  refresh();
})();
