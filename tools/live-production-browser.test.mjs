/* Uses the real public/administration entry points against a loopback demo project.
   No proxy request outside the test server or the local Firestore emulator is allowed. */
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { exampleFixture } from "./live-shared-fixture.mjs";
const require = createRequire(import.meta.url);
const { createHandler } = require("../netlify/functions/live-snapshot.js");
const root = new URL("../", import.meta.url);
const sdkPrefix = "https://www.gstatic.com/firebasejs/10.12.2/";

test("real admin page publishes one emulator document; real LIVE page consumes the cached endpoint", {
  skip: !process.env.LIVE_TEST_CHROME || !process.env.LIVE_TEST_PLAYWRIGHT ||
    !process.env.LIVE_EMULATOR_PORT || !process.env.LIVE_FIREBASE_SDK, timeout: 42000
}, async t => {
  const port = Number(process.env.LIVE_EMULATOR_PORT);
  assert(Number.isSafeInteger(port) && port > 0 && port < 65536);
  const em = `http://127.0.0.1:${port}`;
  const doc = em + "/v1/projects/demo-stolarcarp-live/databases/(default)/documents";
  const fields = input => Object.fromEntries(Object.entries(input).map(([k, v]) => [k, field(v)]));
  const field = v => typeof v === "string" ? { stringValue: v }
    : typeof v === "boolean" ? { booleanValue: v }
    : Number.isInteger(v) ? { integerValue: String(v) }
    : typeof v === "number" ? { doubleValue: v }
    : Array.isArray(v) ? { arrayValue: { values: v.map(field) } }
    : { mapValue: { fields: fields(v) } };
  const fixture = exampleFixture({ fish: 4.125 });
  fixture.users = { "demo-local-admin": { role: "admin" } };
  for (const [collection, docs] of Object.entries(fixture)) for (const [name, data] of Object.entries(docs)) {
    const response = await fetch(doc + "/" + collection + "/" + encodeURIComponent(name), {
      method: "PATCH", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
      body: JSON.stringify({ fields: fields(data) })
    });
    assert.ok(response.ok, await response.text());
  }
  // Each content request uses the real Netlify function implementation but the
  // upstream points to the isolated emulator. No Netlify service is contacted.
  let upstream = 0;
  const endpoint = createHandler({
    upstream: doc + "/stageResults/__live_public_snapshot_v2",
    cacheMs: 400,
    fetchImpl(url, options) { upstream++; return fetch(url, options); }
  });
  const testBootstrap = `
    const app = firebase.initializeApp({projectId:"demo-stolarcarp-live",apiKey:"local",appId:"local"});
    window.scDb = app.firestore();
    const uid = "demo-local-admin";
    window.scDb.useEmulator("127.0.0.1", ${port}, {mockUserToken:{sub:uid,user_id:uid}});
    const user={uid};
    window.scAuth={currentUser:user,onAuthStateChanged(cb){queueMicrotask(()=>cb(user)); return ()=>{};}};
    window.scReady = Promise.resolve();
  `;
  const staticFiles = new Map([
    ["/admin-weigh.html", "text/html"], ["/live.html", "text/html"],
    ["/assets/css/main.css", "text/css"], ["/assets/live-three-tables.css", "text/css"]
  ]);
  const allowedScripts = [
    "admin-weighings.js","admin-live-publisher-frame.js","config.js","live-entry.js","live-shared-viewer.js",
    "live-shared-production-publisher.js","live-shared-producer.js","live-streams.js",
    "bigfish_total_live.js","live-3tables.js","live_firebase.js","visit-tracker.js"
  ];
  for (const item of allowedScripts) staticFiles.set("/assets/js/" + item, "text/javascript");
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    try {
      if (path === "/.netlify/functions/live-snapshot") {
        const r = await endpoint({ httpMethod: req.method });
        res.writeHead(r.statusCode, r.headers).end(r.body);
      } else if (path === "/.netlify/functions/visit-stats") {
        res.writeHead(204).end();
      } else if (path === "/assets/js/firebase-init.js") {
        res.writeHead(200, { "Content-Type": "text/javascript" }).end(testBootstrap);
      } else if (staticFiles.has(path)) {
        res.writeHead(200, { "Content-Type": staticFiles.get(path) + "; charset=utf-8" })
          .end(await readFile(new URL("." + path, root)));
      } else res.writeHead(404).end();
    } catch { res.writeHead(500).end(); }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{ server.closeAllConnections(); server.close(); });
  const base = "http://127.0.0.1:" + server.address().port;
  const { chromium } = require(process.env.LIVE_TEST_PLAYWRIGHT);
  const browser = await chromium.launch({ executablePath:process.env.LIVE_TEST_CHROME, args:["--no-sandbox"] });
  t.after(()=>browser.close());
  const admin = await browser.newPage(), viewer = await browser.newPage();
  const external = [], viewerRequests = [], errors = [];
  for (const page of [admin, viewer]) {
    page.on("pageerror", error => errors.push(error.message));
    if (page === admin) page.on("console", message => {
      if (/\[LIVE (publisher|entry)\]|snapshot error/i.test(message.text())) errors.push(message.text());
    });
    await page.route("**/*", async route => {
      const url = route.request().url();
      if (page === viewer) viewerRequests.push(url);
      if (url.startsWith(base + "/")) return route.continue();
      if (page === admin && url.startsWith(em + "/")) return route.continue();
      if (page === admin && url.startsWith(sdkPrefix)) {
        const file = url.slice(sdkPrefix.length);
        if (file === "firebase-auth-compat.js") return route.fulfill({ contentType:"text/javascript", body:"/* test auth provided locally */" });
        if (["firebase-app-compat.js","firebase-firestore-compat.js"].includes(file)) {
          return route.fulfill({ contentType:"text/javascript", body:await readFile(resolve(process.env.LIVE_FIREBASE_SDK,file)) });
        }
      }
      external.push(url); return route.abort();
    });
  }
  await admin.goto(base + "/admin-weigh.html");
  try {
    await admin.frameLocator('iframe[title="Оновлення публічної таблиці LIVE"]')
      .locator('html[data-shared-publish="ok"]').waitFor({ state:"attached", timeout:9000 });
  } catch { assert.fail(JSON.stringify({ errors, external })); }
  await viewer.goto(base + "/live.html");
  await viewer.getByText("Локальний турнір").waitFor();
  assert.match(await viewer.locator("#totalTable").innerHTML(), /4\.125/);
  assert.equal(await viewer.evaluate(() => window.firebase), undefined);
  assert.equal(viewerRequests.filter(url=>url.endsWith("/.netlify/functions/live-snapshot")).length, 1);
  await admin.locator("#btnLoadTables").click();
  await admin.locator('tr[data-entity="alpha"] input[data-fish]').first().fill("8.125");
  await admin.locator('tr[data-entity="alpha"] [data-save]').click();
  await admin.locator('#msg').getByText(/Зважування збережено/).waitFor();
  await viewer.waitForFunction(() => document.getElementById("totalTable").innerHTML.includes("8.125"),
    undefined, { timeout: 19000 });
  const before = viewerRequests.length;
  await viewer.locator("#wBtn6").click();
  await viewer.locator("#toggleBigFishBtn").click();
  assert.equal(viewerRequests.length, before);
  assert.equal(viewerRequests.some(url => !url.startsWith(base + "/")), false);
  assert.ok(upstream >= 2);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
