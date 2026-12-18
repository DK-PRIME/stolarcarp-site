import { createHmac } from "node:crypto";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hash = /^[0-9a-f]{64}$/;
export const AUDIENCE_KEY = "$audience";
export const MAX_DAY_VISITORS = 1500;
export const MAX_VISITS_PER_DAY = 96;
const fresh = () => ({ visitors: 0, visits: 0, returned: 0 });
const groups = () => ({ guest: fresh(), account: fresh() });

export function audienceEvent(payload, secret) {
  if (!secret || !payload || typeof payload !== "object" || typeof payload.session !== "string" || !uuid.test(payload.session)) return null;
  const group = payload.group;
  const identifier = payload.visitor;
  if (typeof identifier !== "string") return null;
  if (group === "guest" ? !uuid.test(identifier) : group !== "account" || !hash.test(identifier)) return null;
  const hmac = (value) => createHmac("sha256", secret).update(value).digest("hex").slice(0, 32);
  return { visitor: (group === "guest" ? "g" : "a") + hmac(group + ":" + identifier), visit: hmac("visit:" + payload.session) };
}

export function saveAudience(day, event) {
  if (!event) return;
  const audience = day[AUDIENCE_KEY] ??= { people: {}, count: 0, limited: false };
  let visits = audience.people[event.visitor];
  if (!visits) {
    if (audience.count >= MAX_DAY_VISITORS) { audience.limited = true; return; }
    visits = audience.people[event.visitor] = [];
    audience.count++;
  }
  if (visits.includes(event.visit)) return;
  if (visits.length >= MAX_VISITS_PER_DAY) { audience.limited = true; return; }
  visits.push(event.visit);
}

export function reportAudience(byDate) {
  const total = groups(), daily = [], periodPeople = new Map();
  let limited = false;
  for (const [date, entry] of [...byDate].sort(([a], [b]) => a.localeCompare(b))) {
    if (!entry) continue;
    const perDay = groups();
    for (const [identifier, visits] of Object.entries(entry.people ?? {})) {
      const group = identifier.startsWith("g") ? "guest" : "account";
      const set = periodPeople.get(identifier) ?? new Set();
      const daySet = new Set(visits);
      perDay[group].visitors++;
      perDay[group].visits += daySet.size;
      if (daySet.size > 1) perDay[group].returned++;
      for (const visit of daySet) set.add(visit);
      periodPeople.set(identifier, set);
    }
    daily.push({ date, ...perDay });
    limited ||= entry.limited === true;
  }
  for (const [identifier, visits] of periodPeople) {
    const group = identifier.startsWith("g") ? "guest" : "account";
    total[group].visitors++;
    total[group].visits += visits.size;
    if (visits.size > 1) total[group].returned++;
  }
  return { total, daily, limited };
}
