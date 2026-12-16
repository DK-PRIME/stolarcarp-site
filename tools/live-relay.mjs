// Optional standalone preview. Not used by live.html and never contacts Firebase.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const clean = (x, max) => typeof x === "string" ? x.trim().slice(0, max) : "";
const count = x => Number.isInteger(x) && x >= 0 ? x : 0;
const kg = x => typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0;

export function publicSnapshot(raw) {
  if (!raw || !Array.isArray(raw.rows) || raw.rows.length > 1000 ||
      !Number.isSafeInteger(raw.updatedAtMs) || raw.updatedAtMs <= 0) {
    throw new Error("Invalid LIVE projection");
  }
  return {
    schemaVersion: 1,
    stageTitle: clean(raw.stageTitle, 120),
    updatedAtMs: raw.updatedAtMs,
    rows: raw.rows.map(row => {
      if (!row || !clean(row.label, 120)) throw new Error("Invalid LIVE row");
      return {
        rank: count(row.rank), label: clean(row.label, 120), sector: clean(row.sector, 30),
        totalKg: kg(row.totalKg), fishCount: count(row.fishCount), bigFishKg: kg(row.bigFishKg)
      };
    })
  };
}

export function createLiveRelay({ loadSnapshot, now = Date.now, ttlMs = 10000, maxStaleMs = 30000 }) {
  let cached = null;
  let inFlight = null;
  async function resolve() {
    if (cached && now() - cached.at < ttlMs) return { ...cached, stale: false };
    if (!inFlight) {
      inFlight = Promise.resolve().then(loadSnapshot).then(publicSnapshot).then(projection => {
        const json = JSON.stringify(projection);
        const etag = '"' + createHash("sha256").update(json).digest("hex") + '"';
        return (cached = { json, etag, at: now() });
      }).finally(() => { inFlight = null; });
    }
    try {
      return { ...await inFlight, stale: false };
    } catch (error) {
      if (cached && now() - cached.at <= maxStaleMs) return { ...cached, stale: true };
      throw error;
    }
  }
  return createServer(async (req, res) => {
    if (req.url !== "/live.json") { res.writeHead(404).end(); return; }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    try {
      const { json, etag, stale } = await resolve();
      const headers = {
        "Content-Type": "application/json; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": stale ? "no-store" : "public, max-age=5, s-maxage=10",
        "X-Live-Relay-Stale": stale ? "1" : "0",
        ETag: etag
      };
      if (!stale && req.headers["if-none-match"] === etag) { res.writeHead(304, headers).end(); return; }
      res.writeHead(200, headers).end(req.method === "HEAD" ? undefined : json);
    } catch {
      res.writeHead(503, { "Cache-Control": "no-store", "Retry-After": "10" }).end();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture = process.argv[2], port = Number(process.argv[3] || 8799);
  if (!fixture || !Number.isInteger(port)) throw new Error("Usage: node tools/live-relay.mjs projection.json [port]");
  createLiveRelay({ loadSnapshot: async () => JSON.parse(await readFile(fixture, "utf8")) })
    .listen(port, "127.0.0.1", () => console.log("Local LIVE relay: http://127.0.0.1:" + port + "/live.json"));
}
