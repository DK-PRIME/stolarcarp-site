import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createFixturePreview, exampleFixture } from "./live-shared-fixture.mjs";

const require = createRequire(import.meta.url);

test("actual LIVE renderers publish all panels; viewer updates without reading inputs", {
  skip: !process.env.LIVE_TEST_CHROME || !process.env.LIVE_TEST_PLAYWRIGHT,
  timeout: 25000
}, async t => {
  const { chromium } = require(process.env.LIVE_TEST_PLAYWRIGHT);
  const { server, token, setFixture } = createFixturePreview();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.LIVE_TEST_CHROME, args: ["--no-sandbox"] });
  t.after(() => browser.close());
  const producer = await browser.newPage();
  const viewer = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const external = [], errors = [], fetched = [];
  for (const page of [producer, viewer]) {
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = route.request().url();
      if (!url.startsWith(base + "/")) {
        external.push(url);
        return route.abort();
      }
      if (page === viewer) fetched.push(new URL(url).pathname);
      return route.continue();
    });
  }
  await producer.goto(base + "/__live/producer#key=" + token);
  try {
    await producer.waitForFunction(() => document.documentElement.dataset.sharedPublish === "ok", undefined, { timeout: 5000 });
  } catch (error) {
    assert.fail(JSON.stringify({ errors, state: await producer.locator("html").getAttribute("data-shared-publish"),
      title: await producer.locator("#liveStageName").innerText(), count: await producer.locator("#bfCount").innerText() }));
  }
  const current = async () => (await fetch(base + "/__live/snapshot")).json();
  const first = await current();
  assert.equal(first.stageKey, "demo-carp||e1");
  assert.match(first.rounds[1], />5</);
  assert.match(first.sections.zonesContainer, /Команда Альфа/);
  assert.match(first.sections.bigFishTable, /Команда Альфа/);
  assert.ok(!first.rounds[2].includes(">5<"));
  assert.equal(Object.keys(first.rounds).length, 6);
  await viewer.goto(base + "/live.html");
  await viewer.getByText("Локальний турнір").waitFor();
  assert.match(await viewer.locator("#totalTable").innerHTML(), />5</);
  await viewer.locator("#wBtn2").click();
  assert.doesNotMatch(await viewer.locator("#totalTable").innerHTML(), />5</);
  await viewer.locator("#wBtn1").click();
  await viewer.locator("#toggleBigFishBtn").click();
  assert.match(await viewer.locator("#bigFishTable").innerText(), /Команда Альфа/);
  assert.equal(fetched.filter(path => path === "/__live/snapshot").length, 1);
  assert.equal(fetched.some(path => path.startsWith("/__live/producer")), false);
  setFixture(exampleFixture({ fish: 8, format: "3tables" }));
  await producer.waitForFunction(() => document.getElementById("totalTable").innerHTML.includes(">8<"));
  await new Promise(r => setTimeout(r, 350));
  const next = await current();
  assert.match(next.rounds[1], />8</);
  assert.equal(next.visibility.threeTablesSection, true);
  assert.match(next.sections.threeTablesSection, /Команда Альфа/);
  await viewer.waitForFunction(() => document.getElementById("totalTable").innerHTML.includes(">8<"),
    undefined, { timeout: 13000 });
  assert.equal(await viewer.locator("#threeTablesSection").isVisible(), true);
  const closed = exampleFixture();
  closed.settings.app.liveClosed = true;
  setFixture(closed);
  await new Promise(r => setTimeout(r, 550));
  const stopped = await current();
  assert.equal(stopped.stageKey, "closed");
  assert.equal(stopped.visibility.liveContent, false);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});

test("admin Save on the Firestore emulator reaches the viewer through one published projection", {
  skip: !process.env.LIVE_TEST_CHROME || !process.env.LIVE_TEST_PLAYWRIGHT ||
    !process.env.LIVE_EMULATOR_PORT || !process.env.LIVE_FIREBASE_SDK,
  timeout: 25000
}, async t => {
  const port = Number(process.env.LIVE_EMULATOR_PORT);
  const emulator = "http://127.0.0.1:" + port;
  const localDemo = emulator + "/v1/projects/demo-stolarcarp-live/databases/(default)/documents";
  function encode(value) {
    if (typeof value === "boolean") return { booleanValue: value };
    if (typeof value === "string") return { stringValue: value };
    if (Number.isInteger(value)) return { integerValue: String(value) };
    if (typeof value === "number") return { doubleValue: value };
    if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
    return { mapValue: { fields: fields(value) } };
  }
  const fields = value => Object.fromEntries(Object.entries(value).map(([key, child]) => [key, encode(child)]));
  const write = async (path, data) => {
    const result = await fetch(localDemo + "/" + path, { method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: "Bearer owner" },
      body: JSON.stringify({ fields: fields(data) }) });
    assert.ok(result.ok, await result.text());
  };
  const initial = exampleFixture({ fish: 4.123 });
  initial.users = { "demo-local-admin": { role: "admin" } };
  for (const [collection, docs] of Object.entries(initial)) {
    for (const [id, doc] of Object.entries(docs)) await write(collection + "/" + encodeURIComponent(id), doc);
  }
  const { chromium } = require(process.env.LIVE_TEST_PLAYWRIGHT);
  const { server, token } = createFixturePreview({ emulatorPort: port, firebaseSdkDirectory: process.env.LIVE_FIREBASE_SDK, enableAdminFixture: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.LIVE_TEST_CHROME, args: ["--no-sandbox"] });
  t.after(() => browser.close());
  const producer = await browser.newPage();
  const admin = await browser.newPage();
  const viewer = await browser.newPage();
  let emulatorCalls = 0, viewerSnapshots = 0;
  const external = [], errors = [];
  for (const page of [producer, viewer, admin]) {
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (page === producer && message.type() === "error") errors.push(message.text()); });
    await page.route("**/*", route => {
      const url = route.request().url();
      if (page !== viewer && url.startsWith(emulator + "/")) {
        if (page === producer) emulatorCalls++;
        return route.continue();
      }
      if (!url.startsWith(base + "/")) {
        external.push(url);
        return route.abort();
      }
      if (page === viewer && url.endsWith("/__live/snapshot")) viewerSnapshots++;
      return route.continue();
    });
  }
  await producer.goto(base + "/__live/producer#key=" + token);
  try {
    await producer.waitForFunction(() => document.documentElement.dataset.sharedPublish === "ok", undefined, { timeout: 7000 });
  } catch (error) {
    assert.fail(JSON.stringify({ errors, external, emulatorCalls,
      marker: await producer.locator("html").getAttribute("data-shared-publish") }));
  }
  await viewer.goto(base + "/live.html");
  await viewer.getByText("Локальний турнір").waitFor();
  assert.match(await viewer.locator("#totalTable").innerHTML(), /4\.123/);
  assert.equal(viewerSnapshots, 1);
  assert.ok(emulatorCalls > 0);
  await admin.goto(base + "/__live/producer/admin");
  await admin.waitForFunction(() => (document.getElementById("stageSelect")?.value || "").includes("demo-carp"));
  await admin.locator("#btnLoadTables").click();
  await admin.locator('tr[data-entity="alpha"] input[data-fish]').first().fill("8.123");
  await admin.locator('tr[data-entity="alpha"] [data-save]').click();
  await admin.locator('#msg').getByText(/Зважування збережено/).waitFor();
  await viewer.waitForFunction(() => document.getElementById("totalTable").innerHTML.includes("8.123"),
    undefined, { timeout: 13000 });
  assert.equal(viewerSnapshots, 2);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
});
