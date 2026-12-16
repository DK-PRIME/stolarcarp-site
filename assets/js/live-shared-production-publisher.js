/* Existing admin session only. The public document contains prepared display, not raw records. */
(function () {
  "use strict";

  const UINT_LIMIT = 3 * 1024 * 1024;
  const BASE64_LIMIT = 700000; // Leave substantial room below Firestore's 1 MiB document limit.
  const SNAPSHOT_DOC = "__live_public_snapshot_v2";
  const roundIds = [1, 2, 3, 4, 5, 6];
  const sectionIds = ["liveStageName", "liveUpdatedAt", "zonesContainer", "finalBigFishBox",
    "threeTablesSection", "threeTablesContainer", "bigFishTable", "bfCount", "liveError"];
  const required = ["liveStageName", "liveUpdatedAt", "zonesContainer", "finalBigFishBox", "bigFishTable", "bfCount"];
  const show = ["liveContent", "liveError", "threeTablesSection", "finalBigFishBox"];
  const tags = new Set("B BR CAPTION COL COLGROUP DIV EM H2 H3 H4 I LI OL P SMALL SPAN STRONG TABLE TBODY TD TFOOT TH THEAD TR UL".split(" "));
  const attrs = new Set("class title rowspan colspan scope aria-label role".split(" "));
  const styleProps = ["margin", "margin-top", "display", "overflow-x", "width", "min-width"];

  function allowedFrame() {
    try {
      return location.pathname === "/live.html" &&
        new URLSearchParams(location.search).get("publish-live") === "1" &&
        window.parent !== window &&
        window.parent.location.origin === location.origin &&
        window.parent.location.pathname === "/admin-weigh.html" &&
        window.frameElement?.tagName === "IFRAME" &&
        window.frameElement.ownerDocument === window.parent.document;
    } catch {
      return false;
    }
  }

  function denied(code) {
    const error = new Error(code);
    error.code = code;
    return error;
  }

  function safeHTML(html) {
    const incoming = document.createElement("template");
    const result = document.createElement("template");
    incoming.innerHTML = html;
    function copy(node, parent) {
      if (node.nodeType === 3) {
        parent.append(document.createTextNode(node.textContent));
        return;
      }
      if (node.nodeType !== 1 || node.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
          !tags.has(node.tagName)) return;
      const el = document.createElement(node.tagName.toLowerCase());
      for (const attr of node.attributes) {
        if (attrs.has(attr.name)) el.setAttribute(attr.name, attr.value);
        else if (attr.name === "id" && attr.value === "threeTablesContainer") el.id = attr.value;
        else if (attr.name === "style" && !/[()\\@]/.test(attr.value)) {
          for (const name of styleProps) {
            const value = node.style.getPropertyValue(name);
            if (value && /^[a-z0-9 .%+-]+$/i.test(value)) el.style.setProperty(name, value);
          }
        }
      }
      parent.append(el);
      for (const child of node.childNodes) copy(child, el);
    }
    for (const child of incoming.content.childNodes) copy(child, result.content);
    return result.innerHTML;
  }

  function publicEnvelope(input) {
    if (input?.schemaVersion !== 2 || !Number.isSafeInteger(input.generatedAtMs) ||
        input.generatedAtMs <= 0 || input.generatedAtMs > Date.now() + 10000 ||
        typeof input.stageKey !== "string" || input.stageKey.length > 400 ||
        !/^(?:closed|[^|\x00-\x1f]+\|\|[^|\x00-\x1f]+)$/.test(input.stageKey)) {
      throw denied("live-snapshot-invalid");
    }
    for (const id of required) {
      if (typeof input.sections?.[id] !== "string") throw denied("live-section-missing");
    }
    let rawChars = 0;
    function fragment(value) {
      rawChars += value.length;
      if (rawChars > UINT_LIMIT) throw denied("live-snapshot-too-large");
      return safeHTML(value);
    }
    const sections = {}, rounds = {}, roundTitles = {}, visibility = {};
    for (const id of sectionIds) {
      if (typeof input.sections?.[id] === "string") sections[id] = fragment(input.sections[id]);
    }
    for (const id of roundIds) {
      if (typeof input.rounds?.[id] !== "string" || typeof input.roundTitles?.[id] !== "string" ||
          input.roundTitles[id].length > 500) throw denied("live-round-invalid");
      rounds[id] = fragment(input.rounds[id]);
      roundTitles[id] = input.roundTitles[id];
    }
    for (const id of show) {
      if (typeof input.visibility?.[id] === "boolean") visibility[id] = input.visibility[id];
    }
    return { schemaVersion: 2, generatedAtMs: input.generatedAtMs, stageKey: input.stageKey,
      sections, rounds, roundTitles, visibility };
  }

  async function compressedDocument(input) {
    const envelope = publicEnvelope(input);
    const bytes = new TextEncoder().encode(JSON.stringify(envelope));
    if (bytes.length > UINT_LIMIT) throw denied("live-snapshot-too-large");
    if (!window.CompressionStream) throw denied("live-gzip-unavailable");
    const zipped = new Uint8Array(await new Response(
      new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))
    ).arrayBuffer());
    if (Math.ceil(zipped.length / 3) * 4 > BASE64_LIMIT) throw denied("live-snapshot-too-large");
    let binary = "";
    for (let i = 0; i < zipped.length; i += 8192) {
      binary += String.fromCharCode(...zipped.subarray(i, i + 8192));
    }
    return { schemaVersion: 2, generatedAtMs: envelope.generatedAtMs, stageKey: envelope.stageKey,
      encoding: "gzip-base64", payload: btoa(binary) };
  }

  function appStage(app) {
    const comp = app?.activeCompetitionId || app?.activeCompetition || app?.competitionId || "";
    const stage = app?.activeStageId || app?.stageId || "stage-1";
    const doc = app?.activeKey || app?.activeStageResultsId || (comp && stage ? `${comp}__${stage}` : "");
    return app?.liveClosed === true || !comp || !doc ? "closed" : `${comp}||${stage}`;
  }

  function authUser(auth) {
    if (!auth) return Promise.reject(denied("live-admin-auth-required"));
    if (auth.currentUser) return Promise.resolve(auth.currentUser);
    return new Promise((resolve, reject) => {
      let off;
      const timer = setTimeout(() => { off?.(); reject(denied("live-admin-auth-required")); }, 5000);
      off = auth.onAuthStateChanged(user => {
        clearTimeout(timer);
        off?.();
        if (user) resolve(user);
        else reject(denied("live-admin-auth-required"));
      }, err => { clearTimeout(timer); off?.(); reject(err); });
    });
  }

  async function write(input) {
    if (!allowedFrame()) throw denied("live-admin-frame-required");
    await Promise.all([window.scReady, window.parent.scReady]);
    const auth = window.scAuth, parentAuth = window.parent.scAuth, db = window.scDb;
    const [user, parentUser] = await Promise.all([authUser(auth), authUser(parentAuth)]);
    if (!db || !user.uid || user.uid !== parentUser.uid) throw denied("live-admin-auth-required");
    const uid = user.uid, packed = await compressedDocument(input);
    const role = db.collection("users").doc(uid);
    const settings = db.collection("settings").doc("app");
    const target = db.collection("stageResults").doc(SNAPSHOT_DOC);
    return db.runTransaction(async tx => {
      const profile = await tx.get(role), app = await tx.get(settings);
      if (auth.currentUser?.uid !== uid || parentAuth.currentUser?.uid !== uid ||
          !profile.exists || profile.data()?.role !== "admin") throw denied("live-admin-role-required");
      if (!app.exists || appStage(app.data()) !== packed.stageKey) throw denied("live-stage-changed");
      const current = await tx.get(target);
      const storedTime = current.exists ? current.data()?.generatedAtMs : null;
      if (Number.isSafeInteger(storedTime) && packed.generatedAtMs <= storedTime) {
        return { published: false };
      }
      tx.set(target, packed);
      return { published: true };
    });
  }

  if (allowedFrame()) window.scLiveProductionPublisher = Object.freeze({ write });
})();
