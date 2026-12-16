import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createLiveRelay } from "./live-relay.mjs";

function events(hidden = false) {
  const listeners = new Map();
  return { hidden, addEventListener: (key, fn) => listeners.set(key, fn), hit: key => listeners.get(key)?.() };
}

test("LIVE subscriptions share a channel, pause and resume, reject stale callbacks", async () => {
  const window = events(), document = events(), hooks = [];
  let timer, stopped = 0;
  const query = { onSnapshot(next, error) { hooks.push({ next, error }); return () => { stopped++; }; } };
  vm.runInNewContext(readFileSync(new URL("../assets/js/live-streams.js", import.meta.url), "utf8"), {
    window, document, queueMicrotask, console, setTimeout(fn) { timer = fn; return 1; }, clearTimeout() {}
  });
  const main = [], big = [];
  const stopMain = window.scLiveWatch("w", query, v => main.push(v), () => {});
  hooks[0].next("one");
  const stopBig = window.scLiveWatch("w", query, v => big.push(v), () => {});
  await Promise.resolve();
  assert.equal(hooks.length, 1); assert.deepEqual(big, ["one"]);
  stopBig(); hooks[0].next("two");
  assert.deepEqual(big, ["one"]); assert.deepEqual(main, ["one", "two"]); assert.equal(stopped, 0);
  document.hidden = true; document.hit("visibilitychange"); timer(); assert.equal(stopped, 1);
  hooks[0].next("ignored"); assert.equal(main.length, 2);
  document.hidden = false; document.hit("visibilitychange"); assert.equal(hooks.length, 2);
  hooks.at(-1).next("three"); assert.equal(main.at(-1), "three");
  window.hit("pagehide"); assert.equal(stopped, 2);
  window.hit("pageshow"); assert.equal(hooks.length, 3);
  stopMain(); assert.equal(stopped, 3);
});

test("Round projection uses existing data and issues no query", () => {
  const source = readFileSync(new URL("../assets/js/live_firebase.js", import.meta.url), "utf8");
  const from = source.indexOf("  function weighingMap(");
  const to = source.indexOf("  // ===", from);
  const map = vm.runInNewContext(source.slice(from, to) + ";startWeighingsFor(2);weighByTeam", {
    allWeighDocs: [{ weighNo: 1, weights: [7], id: "first" }, { weighNo: 2, weights: [{ kg: 4, isAmur: true }], id: "second" }],
    entityCandidates: v => [v.id], normalizeFishArray: v => v, renderWeighDebounced() {},
    weighInfoEl: null, weighByTeam: null
  });
  assert.deepEqual(Array.from(map.keys()), ["second"]);
  assert.equal(map.get("second")[0].isAmur, true);
});

test("100 real concurrent requests coalesce, allowlist fields, and cap stale fallback", async () => {
  let calls = 0, time = 100, fail = false;
  const server = createLiveRelay({ now: () => time, loadSnapshot: async () => {
    calls++;
    if (fail) throw Error();
    await new Promise(resolve => setTimeout(resolve, 20));
    return { stageTitle: "Test", updatedAtMs: 100, secret: "private",
      rows: [{ label: "A", sector: "1", totalKg: 2.3, uid: "private", email: "private" }] };
  } });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = "http://127.0.0.1:" + server.address().port + "/live.json";
    const out = await Promise.all(Array.from({ length: 100 }, () => fetch(url)));
    assert(out.every(x => x.ok));
    assert.equal(calls, 1);
    assert(!JSON.stringify(await out[0].json()).includes("private"));
    for (const response of out.slice(1)) await response.body.cancel();
    assert.equal((await fetch(url, { headers: { "If-None-Match": out[0].headers.get("etag") } })).status, 304);
    time = 10101; fail = true;
    const degraded = await fetch(url);
    assert.equal(degraded.headers.get("x-live-relay-stale"), "1");
    await degraded.body.cancel();
    time = 30101;
    assert.equal((await fetch(url)).status, 503);
    assert.equal((await fetch(url, { method: "POST" })).status, 405);
  } finally { server.close(); }
});
