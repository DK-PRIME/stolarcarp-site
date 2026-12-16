import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createLiveSharedPreview } from "./live-shared-preview.mjs";
const require = createRequire(import.meta.url);

function frame(t) {
  const numbers = ["1", "2", "3", "4", "5", "6"];
  return { schemaVersion: 2, generatedAtMs: t, stageKey: "fixture__stage-1",
    sections: {
      liveStageName: "<strong>Demo fixture</strong>", liveUpdatedAt: "Оновлено: зараз",
      zonesContainer: '<div class="zone" onclick="window.bad=1">Зона А</div><img src="https://invalid.example/leak">',
      finalBigFishBox: "<strong>Big Fish Короп</strong>",
      threeTablesSection: '<div id="threeTablesContainer"><h3>Три таблиці</h3></div>',
      bigFishTable: "<thead><tr><th>Учасник</th></tr></thead><tbody><tr><td>Тест</td></tr></tbody>",
      bfCount: "Учасників: 1", liveError: "", leakedRawDocs: "not a published panel"
    },
    rounds: Object.fromEntries(numbers.map(n => [n, "<thead><tr><th>W" + n + "</th></tr></thead><tbody><tr><td>7.000</td></tr></tbody>"])),
    roundTitles: Object.fromEntries(numbers.map(n => [n, "Раунд " + n])),
    visibility: { liveContent: true, threeTablesSection: true }
  };
}

async function listen(t, options) {
  const { server, token } = createLiveSharedPreview(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { base: "http://127.0.0.1:" + server.address().port, token };
}
const send = (base, token, value) => fetch(base + "/__live/snapshot", {
  method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(value)
});

test("local transport authenticates publisher, returns one full version, rejects stale updates and expires", async t => {
  let current = 100000;
  const { base, token } = await listen(t, { now: () => current });
  const endpoint = base + "/__live/snapshot";
  assert.equal((await fetch(endpoint)).status, 503);
  assert.equal((await send(base, "wrong", frame(current))).status, 403);
  assert.equal((await send(base, token, frame(current))).status, 201);
  assert.equal((await send(base, token, frame(current - 1))).status, 409);
  assert.equal((await send(base, token, { ...frame(current), rounds: {} })).status, 400);
  const consumers = await Promise.all(Array.from({ length: 100 }, () => fetch(endpoint).then(v => v.json())));
  for (const consumer of consumers) {
    assert.equal(consumer.stageKey, "fixture__stage-1");
    assert.equal(Object.keys(consumer.rounds).length, 6);
    assert(!Object.hasOwn(consumer.sections, "leakedRawDocs"));
  }
  current += 25000;
  assert.equal((await fetch(endpoint)).headers.get("X-Live-Snapshot-Stale"), "1");
  current += 100000;
  assert.equal((await fetch(endpoint)).status, 503);
  const page = await (await fetch(base + "/__live/preview")).text();
  assert.match(page, /__live\/viewer.js/);
  assert(!/<script[^>]*src[^>]*(firebase|visit-tracker)/.test(page));
});

test("Chromium uses the prepared table, switches rounds offline, strips dangerous nodes", {
  skip: !process.env.LIVE_TEST_CHROME || !process.env.LIVE_TEST_PLAYWRIGHT
}, async t => {
  const { chromium } = require(process.env.LIVE_TEST_PLAYWRIGHT);
  const { base, token } = await listen(t);
  assert.equal((await send(base, token, frame(Date.now()))).status, 201);
  const browser = await chromium.launch({ executablePath: process.env.LIVE_TEST_CHROME, args: ["--no-sandbox"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const external = [];
  let requests = 0;
  await page.route("**/*", route => {
    const url = route.request().url();
    if (!url.startsWith(base + "/")) {
      external.push(url);
      return route.abort();
    }
    if (url.endsWith("/__live/snapshot")) requests++;
    return route.continue();
  });
  await page.goto(base + "/__live/preview");
  await page.locator("#zonesContainer").getByText("Зона А").waitFor();
  assert.equal(await page.locator("#threeTablesSection").isVisible(), true);
  await page.locator("#wBtn6").click();
  assert.equal(await page.locator("#totalTable th").innerText(), "W6");
  assert.equal(await page.locator("#weighInfo").innerText(), "Раунд 6");
  await page.locator("#toggleBigFishBtn").click();
  assert.equal(await page.locator("#bigFishTable td").innerText(), "Тест");
  assert.equal(await page.locator("#zonesContainer [onclick], #zonesContainer img").count(), 0);
  assert.equal(await page.evaluate(() => window.firebase), undefined);
  assert.deepEqual(external, []);
  assert.equal(requests, 1);
});
