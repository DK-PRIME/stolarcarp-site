/* Local-only transport for the precomputed, complete LIVE view. */
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { basename } from "node:path";

export const SECTION_IDS = [
  "liveStageName", "liveUpdatedAt", "zonesContainer", "finalBigFishBox",
  "threeTablesSection", "threeTablesContainer", "bigFishTable", "bfCount", "liveError"
];
const visibilityIds = ["threeTablesSection", "finalBigFishBox", "liveContent", "liveError"];
const MAX_BODY = 3 * 1024 * 1024;

export function cleanEnvelope(input, now = Date.now()) {
  if (!input || input.schemaVersion !== 2 ||
      !Number.isSafeInteger(input.generatedAtMs) || input.generatedAtMs <= 0 ||
      input.generatedAtMs > now + 30000 || typeof input.stageKey !== "string" ||
      input.stageKey.length > 400 || !input.sections || !input.rounds || !input.roundTitles) {
    throw new Error("Invalid LIVE envelope");
  }
  const selectStrings = (src, keys, maxLength, required) => Object.fromEntries(keys.flatMap(k => {
    if (!Object.hasOwn(src, k) && !required) return [];
    if (typeof src[k] !== "string" || src[k].length > maxLength) throw new Error("Invalid field: " + k);
    return [[k, src[k]]];
  }));
  const roundKeys = Array.from({ length: 6 }, (_, i) => String(i + 1));
  const cleaned = {
    schemaVersion: 2, generatedAtMs: input.generatedAtMs, stageKey: input.stageKey,
    sections: selectStrings(input.sections, SECTION_IDS, 900000, false),
    rounds: selectStrings(input.rounds, roundKeys, 900000, true),
    roundTitles: selectStrings(input.roundTitles, roundKeys, 300, true),
    visibility: Object.fromEntries(visibilityIds.flatMap(k =>
      typeof input.visibility?.[k] === "boolean" ? [[k, input.visibility[k]]] : []))
  };
  for (const required of ["liveStageName", "liveUpdatedAt", "zonesContainer", "finalBigFishBox", "bigFishTable", "bfCount"]) {
    if (!Object.hasOwn(cleaned.sections, required)) throw new Error("Missing LIVE section: " + required);
  }
  return cleaned;
}

async function readBody(req) {
  const parts = [];
  let bytes = 0;
  for await (const part of req) {
    bytes += part.length;
    if (bytes > MAX_BODY) throw Error("Request exceeds snapshot size limit");
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

const ROOT = new URL("../", import.meta.url);
async function previewMarkup() {
  const [base, source] = await Promise.all([
    readFile(new URL("live.html", ROOT), "utf8"),
    readFile(new URL("assets/js/live_firebase.js", ROOT), "utf8")
  ]);
  const css = source.match(/style\.textContent\s*=\s*`([\s\S]*?)`;/)?.[1] || "";
  const section = source.match(/threeTablesSection\.innerHTML\s*=\s*`([\s\S]*?)`;/)?.[1] || '<div id="threeTablesContainer"></div>';
  return base.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<link\b[^>]*\bhref\s*=\s*(["'])\s*(?:https?:)?\/\/[^>]*>/gi, "")
    .replace(/<\/head>/i, '<style>' + css + '</style></head>')
    .replace(/<\/body>/i, '<template id="sharedThreeTableTemplate">' + section +
      '</template><script defer src="/__live/viewer.js"></script></body>');
}

const assetTypes = { css:"text/css", svg:"image/svg+xml", png:"image/png", ico:"image/x-icon", webp:"image/webp", jpg:"image/jpeg", jpeg:"image/jpeg", woff2:"font/woff2" };
const CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'";

export function createLiveSharedPreview({ token = randomBytes(32).toString("hex"), now = Date.now,
  freshMs = 20000, maxStaleMs = 120000, renderPreview = previewMarkup, handleProducer } = {}) {
  let latest = null;
  const auth = Buffer.from("Bearer " + token);
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    const json = (status, data) => res.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(data));
    try {
      if (path === "/__live/snapshot" && req.method === "POST") {
        const provided = Buffer.from(req.headers.authorization || "");
        if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress) ||
            provided.length !== auth.length || !timingSafeEqual(provided, auth)) return json(403, { error: "Forbidden" });
        let data;
        try { data = cleanEnvelope(await readBody(req), now()); }
        catch { return json(400, { error: "Invalid snapshot" }); }
        if (latest && data.generatedAtMs <= latest.data.generatedAtMs) return json(409, { error: "Old snapshot" });
        latest = { data, body: JSON.stringify(data) };
        return json(201, { ok: true });
      }
      if (path.startsWith("/__live/producer") && handleProducer && await handleProducer(req, res, path, headers)) return;
      if (req.method !== "GET") return json(405, { error: "Method not allowed" });
      if (path === "/__live/snapshot") {
        const age = latest ? Math.max(0, now() - latest.data.generatedAtMs) : Infinity;
        if (age > maxStaleMs) return json(503, { error: "No recent snapshot" });
        return res.writeHead(200, { ...headers, "Content-Type": "application/json; charset=utf-8",
          "X-Live-Snapshot-Stale": age > freshMs ? "1" : "0", "X-Live-Snapshot-Max-Age-Ms": String(maxStaleMs) }).end(latest.body);
      }
      if (["/", "/live.html", "/__live/preview"].includes(path)) {
        return res.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": CSP }).end(await renderPreview());
      }
      if (path === "/__live/viewer.js") {
        const data = await readFile(new URL("assets/js/live-shared-viewer.js", ROOT));
        return res.writeHead(200, { ...headers, "Content-Type": "application/javascript" }).end(data);
      }
      if (/^\/assets\/(?:[\w-]+\/)*[\w.-]+$/.test(path)) {
        const type = assetTypes[basename(path).split(".").at(-1)];
        if (type) {
          try {
            const data = await readFile(new URL("." + path, ROOT));
            return res.writeHead(200, { ...headers, "Content-Type": type }).end(data);
          } catch { return json(404, { error: "Not found" }); }
        }
      }
      return json(404, { error: "Not found" });
    } catch {
      if (!res.headersSent) return json(500, { error: "Preview unavailable" });
      res.end();
    }
  });
  return { server, token };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.LIVE_PREVIEW_PORT || 8798);
  const { server, token } = createLiveSharedPreview();
  server.listen(port, "127.0.0.1", () => {
    console.log("Local viewer: http://127.0.0.1:" + port + "/__live/preview");
    console.log("Local publisher bearer: " + token);
  });
}
