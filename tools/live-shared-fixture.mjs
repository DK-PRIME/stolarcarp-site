/* A local-only preview of both sides of shared LIVE. No Firebase/Netlify calls. */
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createLiveSharedPreview } from "./live-shared-preview.mjs";

const root = new URL("../", import.meta.url);
const publisherScripts = [
  "live-shared-producer.js", "live-streams.js", "bigfish_total_live.js",
  "live-3tables.js", "live_firebase.js"
];
const fixtureAdapter = "/__live/producer/fixture.js";
const adapterSrc = `
(function () {
  "use strict";
  window.scLiveLocalFixtures = true;
  const watches = new Set();
  let loaded, running = false;
  const wrap = (id, data) => ({ id, exists: data != null, data: () => data });
  function notify(watch) {
    const [path, filters, next, isDoc] = watch;
    if (isDoc) {
      const index = path.lastIndexOf("/");
      const id = path.slice(index + 1);
      next(wrap(id, loaded[path.slice(0,index)]?.[id]));
    } else {
      const rows = Object.entries(loaded[path] || {}).filter(([,row]) =>
        filters.every(([key, op, value]) => op === "==" && row[key] === value)
      ).map(([id,row]) => wrap(id,row));
      next({ docs: rows, forEach: callback => rows.forEach(callback) });
    }
  }
  function branch(path, filters = [], isDoc = false) {
    return {
      collection: id => branch(path ? path + "/" + id : id),
      doc: id => branch(path + "/" + id, [], true),
      where: (key, op, value) => branch(path, [...filters,[key,op,value]], isDoc),
      onSnapshot(next, error) {
        const watch = [path, filters,next,isDoc,error];
        watches.add(watch);
        if (loaded) queueMicrotask(() => { if (watches.has(watch)) notify(watch); });
        return () => watches.delete(watch);
      }
    };
  }
  window.scDb = branch("");
  let prior = "";
  async function load() {
    if (running) return;
    running = true;
    try {
      const response = await fetch("/__live/producer/inputs", { cache: "no-store" });
      if (!response.ok) throw new Error("Local inputs unavailable");
      const body = await response.text();
      if (body === prior) return;
      loaded = JSON.parse(body);
      prior = body;
      for (const watch of [...watches]) {
        if (watches.has(watch)) notify(watch);
      }
    } catch (error) {
      prior = "";
      for (const watch of [...watches]) watch[4]?.(error);
    } finally {
      running = false;
    }
  }
  setInterval(load, 250);
  void load();
})();`;

export function exampleFixture({ fish = 5, format = "classic" } = {}) {
  const stageId = "e1", compId = "demo-carp", teamId = "alpha";
  const zone = "A", sector = 1;
  return {
    settings: { app: { activeCompetitionId: compId, activeStageId: stageId, activeKey: compId+"__"+stageId } },
    competitions: { [compId]: { format, type: "season", seasonYear: "2027", entryType: "team" } },
    stageResults: { [compId+"__"+stageId]: {
      stageName: "Локальний турнір", compId, stageId, entryType: "team",
      teams: [{ id: teamId, teamId, team: "Команда Альфа", zone, sector }]
    } },
    registrations: { r1: { teamId, teamName: "Команда Альфа", compId, competitionId: compId,
      stageId, zone, sector, status: "confirmed", entryType:"team", bigFishTotal: true } },
    public_participants: { r1: { teamId, teamName: "Команда Альфа", competitionId: compId,
      stageId, zone, sector, status: "confirmed", entryType:"team" } },
    weighings: { [`${compId}||${stageId}||W1||${teamId}`]: { teamId, teamName: "Команда Альфа", compId, stageId, zone, sector, weighNo: 1,
      source: "admin-weigh", status: "submitted", weights: [{ kg: fish, fishType: "carp" }, { kg: 2, fishType: "amur", isAmur: true }] } }
  };
}

export function createFixturePreview({ fixture = exampleFixture(), emulatorPort, firebaseSdkDirectory, enableAdminFixture = false, ...options } = {}) {
  let current = JSON.stringify(fixture);
  const demoMode = emulatorPort !== undefined;
  if (demoMode && (!Number.isInteger(emulatorPort) || emulatorPort < 1 || emulatorPort > 65535 || !firebaseSdkDirectory)) {
    throw Error("This preview needs an explicit local emulator port and local Firebase SDK directory");
  }
  const emulatorOrigin = demoMode ? "http://127.0.0.1:" + emulatorPort : "";
  const producerCsp = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'self'; connect-src 'self' " + emulatorOrigin +
    "; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'";
  const sdkFiles = ["firebase-app-compat.js", "firebase-firestore-compat.js"];
  const emulatorAdapter = `(function () {
    const projectId = "demo-stolarcarp-live";
    firebase.initializeApp({ projectId, apiKey: "local-demo-no-billing", appId: "local-demo" });
    window.scDb = firebase.firestore();
    window.scDb.settings({ host: "127.0.0.1:${emulatorPort}", ssl: false, experimentalForceLongPolling: true });
    window.scLiveLocalFixtures = true;
  })();`;
  const fixtureAdmin = `(function () {
    const app = firebase.initializeApp({
      projectId: "demo-stolarcarp-live", apiKey: "local-demo-no-billing", appId: "local-demo"
    });
    window.scDb = app.firestore();
    const uid = "demo-local-admin";
    window.scDb.useEmulator("127.0.0.1", ${emulatorPort}, { mockUserToken: { sub: uid, user_id: uid } });
    const user = { uid };
    window.scAuth = { currentUser: user, onAuthStateChanged: cb => queueMicrotask(() => cb(user)) };
  })();`;
  const relay = createLiveSharedPreview({
    ...options,
    async handleProducer(req, res, path, headers) {
      const write = (type, body) => {
        res.writeHead(200, { ...headers, "Content-Type": type, "Content-Security-Policy": producerCsp }).end(body);
        return true;
      };
      if (req.method !== "GET") return false;
      if (path === "/__live/producer") {
        const html = await readFile(new URL("live.html", root), "utf8");
        const scripts = [
          ...(demoMode ? sdkFiles.map(file => "/__live/producer/" + file) : []),
          fixtureAdapter,
          ...publisherScripts.map(file => "/__live/producer/" + file)
        ];
        return write("text/html; charset=utf-8", html.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
          .replace(/<\/body>/i, scripts.map(src => `<script src="${src}"></script>`).join("") + "</body>"));
      }
      if (demoMode && enableAdminFixture && path === "/__live/producer/admin") {
        const html = await readFile(new URL("admin-weigh.html", root), "utf8");
        const scripts = [...sdkFiles, "demo-admin-auth.js", "demo-admin-weighings.js"]
          .map(file => "/__live/producer/" + file);
        return write("text/html; charset=utf-8", html.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
          .replace(/<\/body>/i, scripts.map(src => `<script src="${src}"></script>`).join("") + "</body>"));
      }
      if (demoMode && enableAdminFixture && path === "/__live/producer/demo-admin-auth.js") {
        return write("text/javascript; charset=utf-8", fixtureAdmin);
      }
      if (demoMode && enableAdminFixture && path === "/__live/producer/demo-admin-weighings.js") {
        return write("text/javascript; charset=utf-8", await readFile(new URL("assets/js/admin-weighings.js", root)));
      }
      if (path === fixtureAdapter) return write("text/javascript; charset=utf-8", demoMode ? emulatorAdapter : adapterSrc);
      if (!demoMode && path === "/__live/producer/inputs") return write("application/json; charset=utf-8", current);
      const file = path.replace("/__live/producer/", "");
      if (demoMode && sdkFiles.includes(file)) {
        return write("text/javascript; charset=utf-8", await readFile(resolve(firebaseSdkDirectory, file)));
      }
      if (publisherScripts.includes(file)) {
        return write("text/javascript; charset=utf-8", await readFile(new URL("assets/js/"+file, root)));
      }
      return false;
    }
  });
  return { ...relay, setFixture(value) { current = JSON.stringify(value); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] || 8799);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Expected a local TCP port");
  const { server, token } = createFixturePreview(process.env.LIVE_EMULATOR_PORT ? {
    emulatorPort: Number(process.env.LIVE_EMULATOR_PORT),
    firebaseSdkDirectory: process.env.LIVE_FIREBASE_SDK
  } : {});
  server.listen(port, "127.0.0.1", () => {
    const base = "http://127.0.0.1:" + port;
    console.log("Open in the local producer browser: " + base + "/__live/producer#key=" + token);
    console.log("Open in the local viewer browser: " + base + "/live.html");
  });
}
