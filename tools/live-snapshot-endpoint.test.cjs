"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { gzipSync } = require("node:zlib");
const { createHandler, decodeFrame, DOCUMENT_URL } = require("../netlify/functions/live-snapshot");

const seed = 1000000;
const event = { httpMethod: "GET" };
const titles = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [String(i + 1), "W" + (i + 1)]));
const frame = (time = seed, overrides = {}) => ({
  schemaVersion: 2, generatedAtMs: time, stageKey: "fixture__stage-1",
  sections: {
    liveStageName: "Fixture", liveUpdatedAt: "now", zonesContainer: "<div>A</div>",
    finalBigFishBox: "", bigFishTable: "", bfCount: "0", leakedRawDocuments: "not public"
  },
  rounds: titles, roundTitles: titles, visibility: { liveContent: true, extra: true }, ...overrides
});
function rest(data = frame(), extraFields = {}) {
  return { fields: {
    schemaVersion: { integerValue: "2" }, encoding: { stringValue: "gzip-base64" },
    generatedAtMs: { integerValue: String(data.generatedAtMs) }, stageKey: { stringValue: data.stageKey },
    payload: { stringValue: gzipSync(JSON.stringify(data)).toString("base64") }, ...extraFields
  } };
}

test("100 concurrent clients require one unauthenticated request for the fixed public document", async () => {
  let upstreamCalls = 0;
  const handler = createHandler({ now: () => seed, fetchImpl: async (url, options) => {
    upstreamCalls++;
    assert.equal(url, DOCUMENT_URL);
    assert.equal(options.headers, undefined);
    assert.equal(options.redirect, "error");
    await new Promise(resolve => setTimeout(resolve, 20));
    return Response.json(rest());
  } });
  const results = await Promise.all(Array.from({ length: 100 }, () => handler(event)));
  assert.equal(upstreamCalls, 1);
  assert(results.every(item => item.statusCode === 200 && item.body === results[0].body));
  const result = results[0];
  assert.match(result.headers["Netlify-CDN-Cache-Control"], /durable, s-maxage=8/);
  assert.deepEqual(Object.keys(JSON.parse(result.body).rounds), ["1", "2", "3", "4", "5", "6"]);
  assert(!result.body.includes("not public"));
  assert.equal((await handler({ httpMethod: "HEAD" })).body, "");
  assert.equal((await handler({ httpMethod: "POST" })).statusCode, 405);
});

test("keeps bounded stale on transient outages, backs off then expires", async () => {
  let time = seed, calls = 0, status = 200;
  const handler = createHandler({ now: () => time, maxAgeMs: 120000, staleAfterMs: 20000, fetchImpl: async () => {
    calls++;
    return status === 200 ? Response.json(rest()) : new Response(null, { status });
  } });
  assert.equal((await handler(event)).headers["X-Live-Snapshot-Stale"], "0");
  time += 8500;
  status = 500;
  const stale = await handler(event);
  assert.equal(stale.statusCode, 200);
  assert.equal(stale.headers["X-Live-Snapshot-Stale"], "1");
  assert(!stale.headers["Netlify-CDN-Cache-Control"]);
  await handler(event);
  assert.equal(calls, 2);
  time += 120000;
  assert.equal((await handler(event)).statusCode, 503);
});

test("a missing document or malformed updated document does not leak cached older data", async () => {
  let time = seed, status = 200, malformed = false;
  const handler = createHandler({ now: () => time, fetchImpl: async () => {
    if (status !== 200) return new Response(null, { status });
    return Response.json(malformed ? rest(frame(seed + 1, { rounds: {} })) : rest());
  } });
  assert.equal((await handler(event)).statusCode, 200);
  time += 9000; status = 404;
  assert.equal((await handler(event)).statusCode, 503);
  time += 9000; status = 200;
  assert.equal((await handler(event)).statusCode, 200);
  time += 9000; malformed = true;
  assert.equal((await handler(event)).statusCode, 503);
});

test("rejects mismatched metadata, invalid base64 and decompression beyond limit", () => {
  assert.throws(() => decodeFrame(rest(frame(), { stageKey: { stringValue: "other" } }), seed));
  assert.throws(() => decodeFrame(rest(frame(), { payload: { stringValue: "bad??" } }), seed));
  const over = frame(seed, { extra: "x".repeat(4 * 1024 * 1024) });
  assert.throws(() => decodeFrame(rest(over), seed));
});
