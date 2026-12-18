import { getStore } from "@netlify/blobs";
import { audienceEvent, saveAudience, reportAudience, AUDIENCE_KEY } from "../lib/visit-audience.mjs";

const project = "stolar-carp";
const apiKey = "AIzaSyBU7BSwGl0laDvHGhrvu14nJWpabsjSoNo";
const siteTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit"
});
const pages = new Set([
  "/", "/auth.html", "/cabinet.html", "/email-verified.html", "/entries.html",
  "/events/", "/events/season.html", "/formats.html", "/lakes.html", "/live.html",
  "/participation.html", "/rating.html", "/register.html", "/rules.html",
  "/season_rating.html", "/sponsors.html"
]);
const monthPeriods = new Map([["month", 1], ["quarter", 3], ["half-year", 6], ["year", 12]]);
const privateHeaders = { "Cache-Control": "no-store" };

async function checkAdmin(request) {
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return 401;

  // Firestore checks the Firebase token on both reads. The Identity Toolkit
  // lookup resolves the authenticated UID before selecting its role document.
  const identity = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + apiKey, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken: authorization.slice(7) }),
    signal: AbortSignal.timeout(4000)
  });
  if (!identity.ok) return identity.status >= 500 ? 503 : 401;
  const uid = (await identity.json()).users?.[0]?.localId;
  if (!uid) return 401;

  const profile = await fetch(
    `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/users/${encodeURIComponent(uid)}`,
    { headers: { Authorization: authorization }, signal: AbortSignal.timeout(4000) }
  );
  if (!profile.ok) return profile.status >= 500 ? 503 : 403;
  return (await profile.json()).fields?.role?.stringValue?.toLowerCase() === "admin" ? 200 : 403;
}

function startDate(period, today) {
  const date = new Date(today + "T00:00:00Z");
  if (period === "calendar-month") return today.slice(0, 7) + "-01";
  if (period === "week") {
    date.setUTCDate(date.getUTCDate() - 6);
  } else {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() - monthPeriods.get(period));
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, lastDay));
  }
  return date.toISOString().slice(0, 10);
}

export default async function handler(request) {
  try {
    if (request.method === "POST") {
      if (request.headers.get("Origin") !== new URL(request.url).origin) {
        return new Response(null, { status: 403 });
      }
      const body = await request.text();
      if (body.length > 1024) return new Response(null, { status: 413 });
      let payload = null;
      if (body.startsWith("{")) {
        try { payload = JSON.parse(body); }
        catch (_) { return new Response(null, { status: 400 }); }
      }
      const raw = payload === null ? body : payload.page;
      if (typeof raw !== "string") return new Response(null, { status: 400 });
      const path = raw.replace(/\/$/, "") || "/";
      const audience = audienceEvent(payload, process.env.VISIT_STATS_KEY);
      const page = path === "/events" ? "/events/" : pages.has(path) ? path : path + ".html";
      if (!pages.has(page)) return new Response(null, { status: 400 });

      const store = getStore({ name: "visit-stats", consistency: "strong" });
      const day = siteTime.format(new Date());
      const month = "month/" + day.slice(0, 7);
      for (let attempt = 0; attempt < 8; attempt++) {
        const current = await store.getWithMetadata(month, { type: "json" });
        const dates = current?.data ?? {};
        const views = dates[day] ??= {};
        views[page] = (views[page] ?? 0) + 1;
        saveAudience(views, audience);
        const condition = current ? { onlyIfMatch: current.etag } : { onlyIfNew: true };
        if ((await store.setJSON(month, dates, condition)).modified) {
          return new Response(null, { status: 204 });
        }
        await new Promise(resolve => setTimeout(resolve, 20 + Math.random() * 60));
      }
      return new Response(null, { status: 503 });
    }

    if (request.method !== "GET") return new Response(null, { status: 405 });
    const status = await checkAdmin(request);
    if (status !== 200) return new Response(null, { status, headers: privateHeaders });

    const period = new URL(request.url).searchParams.get("period") ?? "week";
    if (period !== "week" && period !== "all" && period !== "calendar-month" && !monthPeriods.has(period)) {
      return new Response(null, { status: 400, headers: privateHeaders });
    }

    const today = siteTime.format(new Date());
    const start = period === "all" ? "" : startDate(period, today);
    const store = getStore({ name: "visit-stats", consistency: "strong" });
    const { blobs } = await store.list();
    const keys = blobs.map(blob => blob.key).filter(key => {
      if (/^month\/\d{4}-\d{2}$/.test(key)) {
        const month = key.slice(6);
        return month >= start.slice(0, 7) && month <= today.slice(0, 7);
      }
      return /^\d{4}-\d{2}-\d{2}$/.test(key) && key >= start && key <= today;
    });
    const byDate = new Map();
    const audienceByDate = new Map();
    for (let offset = 0; offset < keys.length; offset += 16) {
      const entries = await Promise.all(keys.slice(offset, offset + 16).map(async key => {
        const data = await store.get(key, { type: "json" }) ?? {};
        // Preserve counts saved by the first version under individual day keys.
        return key.startsWith("month/") ? data : { [key]: data };
      }));
      for (const entry of entries) {
        for (const [date, counts] of Object.entries(entry)) {
          if (date < start || date > today) continue;
          const views = byDate.get(date) ?? {};
          for (const [page, count] of Object.entries(counts)) {
            if (page === AUDIENCE_KEY) audienceByDate.set(date, count);
            else if (pages.has(page) && Number.isSafeInteger(count)) views[page] = (views[page] ?? 0) + count;
          }
          byDate.set(date, views);
        }
      }
    }
    const rows = [...byDate].sort(([first], [second]) => second.localeCompare(first))
      .map(([date, views]) => ({ date, views }));
    const result = new URL(request.url).searchParams.get("report") === "audience"
      ? { rows, audience: reportAudience(audienceByDate), enabled: Boolean(process.env.VISIT_STATS_KEY) } : rows;
    return Response.json(result, { headers: privateHeaders });
  } catch (error) {
    console.error("Visit statistics request failed", error.name);
    return new Response(null, { status: 503, headers: privateHeaders });
  }
}
