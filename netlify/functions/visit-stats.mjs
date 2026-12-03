import { getStore } from "@netlify/blobs";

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

export default async function handler(request) {
  try {
    if (request.method === "POST") {
      if (request.headers.get("Origin") !== new URL(request.url).origin) {
        return new Response(null, { status: 403 });
      }
      const path = (await request.text()).replace(/\/$/, "") || "/";
      const page = path === "/events" ? "/events/" : pages.has(path) ? path : path + ".html";
      if (!pages.has(page)) return new Response(null, { status: 400 });

      const store = getStore({ name: "visit-stats", consistency: "strong" });
      const day = siteTime.format(new Date());
      for (let attempt = 0; attempt < 8; attempt++) {
        const current = await store.getWithMetadata(day, { type: "json" });
        const views = current?.data ?? {};
        views[page] = (views[page] ?? 0) + 1;
        const condition = current ? { onlyIfMatch: current.etag } : { onlyIfNew: true };
        if ((await store.setJSON(day, views, condition)).modified) {
          return new Response(null, { status: 204 });
        }
        await new Promise(resolve => setTimeout(resolve, 20 + Math.random() * 60));
      }
      return new Response(null, { status: 503 });
    }

    if (request.method !== "GET") return new Response(null, { status: 405 });
    const status = await checkAdmin(request);
    if (status !== 200) return new Response(null, { status, headers: privateHeaders });

    const days = Number(new URL(request.url).searchParams.get("days") ?? 7);
    if (![7, 30].includes(days)) return new Response(null, { status: 400, headers: privateHeaders });
    const store = getStore({ name: "visit-stats", consistency: "strong" });
    const today = Date.parse(siteTime.format(new Date()) + "T00:00:00Z");
    const dates = Array.from({ length: days }, (_, index) =>
      new Date(today - index * 86400000).toISOString().slice(0, 10)
    );
    const rows = await Promise.all(dates.map(async date => ({
      date,
      views: await store.get(date, { type: "json" }) ?? {}
    })));
    return Response.json(rows, { headers: privateHeaders });
  } catch (error) {
    console.error("Visit statistics request failed", error.name);
    return new Response(null, { status: 503, headers: privateHeaders });
  }
}
