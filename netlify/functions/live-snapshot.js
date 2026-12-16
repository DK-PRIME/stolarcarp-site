"use strict";

const { gunzipSync } = require("node:zlib");

const DOCUMENT_URL =
  "https://firestore.googleapis.com/v1/projects/stolar-carp/databases/(default)/documents/stageResults/__live_public_snapshot_v2" +
  "?mask.fieldPaths=schemaVersion&mask.fieldPaths=generatedAtMs&mask.fieldPaths=stageKey&mask.fieldPaths=encoding&mask.fieldPaths=payload";
const MAX_ENCODED = 980000;
const MAX_JSON = 3 * 1024 * 1024;
const REQUIRED = ["liveStageName", "liveUpdatedAt", "zonesContainer", "finalBigFishBox", "bigFishTable", "bfCount"];
const OPTIONAL = ["threeTablesSection", "threeTablesContainer", "liveError"];
const VISIBILITY = ["threeTablesSection", "finalBigFishBox", "liveContent", "liveError"];

class InvalidFrame extends Error {}
const need = (yes, message) => { if (!yes) throw new InvalidFrame(message); };

function safeMap(input, keys, max, required = false) {
  need(input !== null && typeof input === "object" && !Array.isArray(input), "Invalid map");
  const result = {};
  for (const key of keys) {
    if (!required && !Object.hasOwn(input, key)) continue;
    need(typeof input[key] === "string" && input[key].length <= max, "Invalid map item");
    result[key] = input[key];
  }
  return result;
}

function decodeFrame(doc, nowMs) {
  try {
    const fields = doc.fields || {};
    const time = Number(fields.generatedAtMs?.integerValue);
    const key = fields.stageKey?.stringValue;
    const encoded = fields.payload?.stringValue;
    need(fields.schemaVersion?.integerValue === "2" && fields.encoding?.stringValue === "gzip-base64", "Invalid schema");
    need(Number.isSafeInteger(time) && time > 0 && time <= nowMs + 30000, "Invalid timestamp");
    need(typeof key === "string" && key.length <= 400, "Invalid stage");
    need(typeof encoded === "string" && encoded.length <= MAX_ENCODED && encoded.length > 0 &&
      encoded.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded), "Invalid compressed payload");
    const frame = JSON.parse(gunzipSync(Buffer.from(encoded, "base64"), { maxOutputLength: MAX_JSON }).toString("utf8"));
    need(frame?.schemaVersion === 2 && frame.generatedAtMs === time && frame.stageKey === key, "Metadata mismatch");
    const roundKeys = ["1", "2", "3", "4", "5", "6"];
    const sections = { ...safeMap(frame.sections, REQUIRED, 900000, true), ...safeMap(frame.sections, OPTIONAL, 900000) };
    const rounds = safeMap(frame.rounds, roundKeys, 900000, true);
    const roundTitles = safeMap(frame.roundTitles, roundKeys, 300, true);
    const visibility = {};
    for (const field of VISIBILITY) {
      if (typeof frame.visibility?.[field] === "boolean") visibility[field] = frame.visibility[field];
    }
    const json = JSON.stringify({ schemaVersion: 2, generatedAtMs: time, stageKey: key, sections, rounds, roundTitles, visibility });
    need(Buffer.byteLength(json) <= MAX_JSON, "Oversize JSON");
    return { json, time };
  } catch (error) {
    if (error instanceof InvalidFrame) throw error;
    throw new InvalidFrame("Invalid frame encoding");
  }
}

async function readLimited(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new InvalidFrame("Empty upstream body");
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ENCODED + 30000) {
        await reader.cancel();
        throw new InvalidFrame("Oversize upstream body");
      }
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
  } catch (error) {
    if (error instanceof InvalidFrame || error instanceof SyntaxError) throw new InvalidFrame("Invalid upstream body");
    throw error;
  } finally { reader.releaseLock(); }
}

function createHandler({ fetchImpl = fetch, now = Date.now, upstream = DOCUMENT_URL, cacheMs = 8000,
  staleAfterMs = 75000, maxAgeMs = 12 * 60 * 60 * 1000, retryMs = 4000 } = {}) {
  let cached = null, fetchedAt = -Infinity, retryAt = -Infinity, pending = null, degraded = false;
  const safeHeaders = { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'", "Cache-Control": "no-store" };
  const fail = (statusCode, message) => ({ statusCode, headers: safeHeaders, body: JSON.stringify({ error: message }) });

  function refresh() {
    if (pending) return pending;
    pending = Promise.resolve().then(async () => {
      const response = await fetchImpl(upstream, { redirect: "error", signal: AbortSignal.timeout(3500) });
      if (!response.ok) {
        if (response.status !== 429 && response.status < 500) throw new InvalidFrame("No readable published frame");
        throw Error("Upstream unavailable");
      }
      const frame = decodeFrame(await readLimited(response), now());
      if (!cached || frame.time >= cached.time) cached = frame;
      fetchedAt = now();
      degraded = false;
    }).catch(error => {
      retryAt = now() + retryMs;
      degraded = true;
      if (error instanceof InvalidFrame) cached = null;
    }).finally(() => { pending = null; });
    return pending;
  }

  return async event => {
    const method = event.httpMethod || event.method || "GET";
    if (method !== "GET" && method !== "HEAD") return fail(405, "Method not allowed");
    if (now() - fetchedAt >= cacheMs && now() >= retryAt) await refresh();
    const age = cached ? Math.max(0, now() - cached.time) : Infinity;
    if (!cached || age >= maxAgeMs) return fail(503, "No recent LIVE snapshot");
    const stale = degraded || age >= staleAfterMs;
    const ttl = Math.min(8, Math.floor((staleAfterMs - age) / 1000));
    const headers = { ...safeHeaders, "X-Live-Snapshot-Stale": stale ? "1" : "0",
      "X-Live-Snapshot-Max-Age-Ms": String(maxAgeMs) };
    // Durable edge responses share cache across Netlify nodes. Fresh-only edge cache avoids
    // invisible cache extension past this frame's age; outage fallback has no-store.
    if (!stale && ttl > 0) headers["Netlify-CDN-Cache-Control"] = "public, durable, s-maxage=" + ttl;
    return { statusCode: 200, headers, body: method === "HEAD" ? "" : cached.json };
  };
}

exports.handler = createHandler();
exports.createHandler = createHandler;
exports.decodeFrame = decodeFrame;
exports.DOCUMENT_URL = DOCUMENT_URL;
