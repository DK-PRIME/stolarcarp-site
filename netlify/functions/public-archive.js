"use strict";

const project = "stolar-carp";
const endpoint = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents`;
const ttl = 3600;
const historical2026 = require("../data/season-overview-2026.json");
const sectorRowFields = [
  "lakeId", "lakeSectorNumber", "drawKey", "drawZone", "drawSector", "zone", "sector",
  "teamName", "team", "participantName", "totalCount", "fishCount",
  "totalWeight", "totalWeightKg", "bigFish", "bigFishKg", "zonePlace", "participation",
  "carpCount", "amurCount", "sturgeonCount", "carpWeightKg", "amurWeightKg",
  "sturgeonWeightKg", "carpWeight", "amurWeight", "sturgeonWeight"
];

function projectRetainedSectorRow(row) {
  const result = publicFields(row, sectorRowFields);
  for (let n = 1; n <= 6; n++) {
    const field = "w" + n;
    const slot = row[field];
    if (!slot || typeof slot !== "object") continue;
    const fish = [slot.fish, slot.weights, slot.fishKg].find(items => Array.isArray(items) && items.length);
    if (fish) result[field] = { fish: fish.map(item =>
      item && typeof item === "object"
        ? publicFields(item, ["kg", "fishType", "type", "isAmur", "caughtAt"])
        : item
    ) };
  }
  return result;
}
let cached;
let refresh;

function decode(value) {
  if ("mapValue" in value) return decodeFields(value.mapValue.fields);
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decode);
  if ("integerValue" in value) return Number(value.integerValue);
  if ("nullValue" in value) return null;
  return Object.values(value)[0];
}

function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decode(value)]));
}

async function request(path, options) {
  const response = await fetch(endpoint + path, {
    ...options, signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    const error = new Error(`Firestore ${response.status}: ${path.split("?")[0]}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function publicFields(data, fields) {
  return Object.fromEntries(fields.filter(key => key in data).map(key => [key, data[key]]));
}

async function build() {
  const documents = Object.create(null);
  let limited = false;
  const store = (doc, project = data => data) => {
    if (!doc) return "";
    const path = doc.name.split("/documents/")[1];
    documents[path] = project(decodeFields(doc.fields));
    return path.split("/").at(-1);
  };
  async function optional(action) {
    try { return await action(); }
    catch (error) {
      if (error.status !== 404) {
        limited = true;
        console.warn(error.message);
      }
      return null;
    }
  }
  async function list(path, project) {
    let pageToken;
    const ids = [];
    do {
      const query = new URLSearchParams({ pageSize: "100" });
      if (pageToken) query.set("pageToken", pageToken);
      const page = await request(`/${path}?${query}`);
      for (const doc of page.documents || []) ids.push(store(doc, project));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return ids;
  }

  const identities = await Promise.all([
    list("seasonRating"),
    optional(() => list("seasonResults", () => ({}))),
    list("seasonArchives"),
    optional(() => list("historicalSectorResults", () => ({})))
  ]);
  const settings = await optional(() => request("/settings/app"));
  store(settings, data => publicFields(data, [
    "activeSeasonYear", "currentSeasonYear", "seasonYear", "year", "activeCompetitionId"
  ]));
  const competitions = new Set([documents["settings/app"]?.activeCompetitionId].filter(Boolean));
  const years = new Set(["2026", ...identities.flatMap(ids => ids || []).filter(id => /^(19|20)\d{2}$/.test(id))]);
  for (const year of years) {
    const stagesPath = `seasonResults/${year}/stages`;
    const stageIds = await list(stagesPath);
    await Promise.all(stageIds.map(async id => {
      const stage = documents[`${stagesPath}/${id}`];
      if (stage.compId) competitions.add(stage.compId);
      if (!Array.isArray(stage.standings)) return;
      if (stage.standings.every(row => {
        const lake = row?.lakeId || stage.lakeId;
        const sector = row?.lakeSectorNumber;
        return Boolean(lake && (sector || (lake === "trofeina_dolyna" && (sector === 0 || sector === "0"))));
      })) return;
      store(await optional(() => request(`/sectorMaps/${year}/stages/${encodeURIComponent(id)}`)), data =>
        publicFields(data, ["lakeId", "status", "sourcePath", "sourceSignature", "emptyLakeSectors", "assignments"]));
    }));
    const history = await optional(() => request(`/historicalSectorResults/${year}:runQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ structuredQuery: {
        from: [{ collectionId: "tournaments" }],
        where: { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL", value: { stringValue: "ready" } } }
      } })
    }));
    for (const result of history || []) store(result.document, data =>
      publicFields(data, ["status", "title", "lakeId", "startDate", "results", "stageDocId", "compId"]));
  }

  // Only one-offs explicitly closed by the new preservation flow are projected.
  // Older missing rows are never reconstructed. The single-field filter does not
  // need a new compound index; projection keeps raw weighing documents out.
  const retained = await optional(() => request(":runQuery", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: "stageResults" }],
      select: { fields: ["competitionType", "archived", "seasonYear", "lakeId",
        "startAt", "stageName", "compId", "teams", "sectorSpecies"].map(fieldPath => ({ fieldPath })) },
      where: { fieldFilter: { field: { fieldPath: "retainedForSectorHistory" },
        op: "EQUAL", value: { booleanValue: true } } }
    } })
  }));
  for (const result of retained || []) {
    const doc = result.document;
    if (!doc) continue;
    const data = decodeFields(doc.fields);
    const year = String(data.seasonYear || "");
    if (data.competitionType !== "oneoff" || data.archived !== true ||
        !/^(19|20)\d{2}$/.test(year) || !data.lakeId || !Array.isArray(data.teams)) continue;
    const stageId = doc.name.split("/").at(-1);
    const key = `historicalSectorResults/${year}`;
    const alreadyImported = Object.entries(documents).some(([path, row]) =>
      path.startsWith(`${key}/tournaments/`) &&
      (row.stageDocId === stageId || (data.compId && row.compId === data.compId)));
    if (alreadyImported) continue;
    documents[key] ||= {};
    documents[`${key}/tournaments/live-${stageId}`] = {
      status: "ready", title: data.stageName || stageId, lakeId: data.lakeId,
      startDate: data.startAt || null,
      stageDocId: stageId, compId: data.compId || "",
      results: data.teams.flatMap((row, index) => {
        if (!row || typeof row !== "object") return [];
        const summary = data.sectorSpecies?.[index];
        const verifiedSpecies = summary && typeof summary === "object" && summary.counts &&
          typeof summary.counts === "object" && !Array.isArray(summary.counts)
          ? { complete: summary.complete === true, counts: Object.fromEntries(
              Object.entries(summary.counts).flatMap(([type, value]) =>
                /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,47}$/u.test(type) &&
                Number.isInteger(value?.count) && value.count >= 0 &&
                Number.isFinite(value?.weight) && value.weight >= 0
                  ? [[type, { count: value.count, weight: value.weight,
                      ...(value.count > 0 && value.maxKg > 0 && value.maxKg <= value.weight && Number.isFinite(value.maxKg) ? { maxKg: value.maxKg } : {}) }]] : []
              )
            ) }
          : null;
        return [{ ...projectRetainedSectorRow(row), ...(verifiedSpecies ? { verifiedSpecies } : {}) }];
      })
    };
  }

  await Promise.all([...competitions].map(async id => {
    const doc = await optional(() => request(`/competitions/${encodeURIComponent(id)}`));
    store(doc, data => {
      const keys = ["startDate", "startAt", "type", "seasonYear", "year"];
      const projectDates = row => ({
        ...publicFields(row, keys),
        ...(row.schedule ? { schedule: publicFields(row.schedule, ["startAt", "startDate"]) } : {})
      });
      return {
        ...projectDates(data),
        events: Array.isArray(data.events) ? data.events.map(event => ({
          ...projectDates(event), ...publicFields(event, ["key", "stageId", "id"])
        })) : []
      };
    });
  }));
  return { generatedAt: new Date().toISOString(), limited, documents };
}

const archiveYear = value => typeof value === "string" && /^(19|20)\d{2}$/.test(value);
const archiveId = value => typeof value === "string" && /^[^/\u0000-\u001f]{1,300}$/.test(value) &&
  !value.startsWith("__") && value !== "." && value !== "..";
function projectOneOff(data, year) {
    const numeric = value => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    const label = value => typeof value === "string" ? value.trim() : "";
    return {
      title: label(data.stageName) || "Разові змагання",
      year, startDate: data.startAt || null, archivedAt: data.archivedAt || null,
      rows: data.teams.flatMap(row => {
        if (!row || typeof row !== "object" || Array.isArray(row)) return [];
        const team = label(row.entryType === "solo" ? row.participantName : row.teamName || row.team);
        const sector = label(row.drawKey) || [row.zone || row.drawZone, row.sector ?? row.drawSector].filter(Boolean).join("");
        if (!team) return [];
        return [{
          team, sector,
          rounds: Array.from({ length: 6 }, (_, i) => {
            const slot = row["w" + (i + 1)];
            const count = numeric(slot?.c ?? slot?.count);
            const weight = numeric(slot?.w ?? slot?.weight);
            return count === null || weight === null ? null : { count, weight };
          }),
          totalCount: numeric(row.totalCount ?? row.total),
          totalWeight: numeric(row.totalWeight ?? row.totalWeightKg),
          bigFish: numeric(row.bigFish ?? row.bigFishKg)
        }];
      })
    };
}

function oneOffResponse(data, statusCode = 200, maxAge = 60) {
  return { statusCode, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": statusCode === 200 ? `public, max-age=${maxAge}` : "no-store",
  }, body: JSON.stringify(data) };
}

async function oneOffArchive(params) {
  const mode = params.oneOff;
  const year = params.year;
  const event = params.event;
  if (!["years", "year", "event"].includes(mode) ||
      (mode !== "years" && !archiveYear(year)) ||
      (mode === "event" && !archiveId(event))) return oneOffResponse({}, 400);
  const id = mode === "years" ? "__oneoff_archive_years_v1" :
    mode === "year" ? `__oneoff_archive_${year}_v1` : event;
  try {
    const doc = await request("/stageResults/" + encodeURIComponent(id));
    const data = decodeFields(doc.fields);
    if (mode === "years" && data.archiveCatalog === "oneoff-years-v1") {
      return oneOffResponse({ years: (Array.isArray(data.years) ? data.years : []).filter(archiveYear) });
    }
    if (mode === "year" && data.archiveCatalog === "oneoff-year-v1" && data.year === year) {
      return oneOffResponse({ events: (Array.isArray(data.events) ? data.events : [])
        .filter(row => archiveId(row?.id))
        .map(row => ({ id: row.id, title: String(row.title || "Разові змагання"), startDate: row.startDate || null })) });
    }
    if (mode === "event" && data.publicOneOffArchive === true && data.archived === true &&
        data.competitionType === "oneoff" && String(data.seasonYear) === year && Array.isArray(data.teams)) {
      return oneOffResponse({ protocol: projectOneOff(data, year) }, 200, 900);
    }
    return oneOffResponse({}, 404);
  } catch (error) {
    if (error.status === 404) {
      if (mode === "years") return oneOffResponse({ years: [] });
      if (mode === "year") return oneOffResponse({ events: [] });
      return oneOffResponse({}, 404);
    }
    console.warn(error.message);
    return oneOffResponse({}, 503);
  }
}

async function seasonPublicArchive(params) {
  const mode = params.seasonArchive;
  const year = params.year;
  if (!archiveYear(year) || !["overview", "stage", "yearStages"].includes(mode) ||
      (mode === "stage" && !archiveId(params.stage))) return oneOffResponse({}, 400);
  if (mode === "yearStages") {
    try {
      const entry = (await readSeasonCatalog())[year];
      if (!Array.isArray(entry?.stages)) return oneOffResponse({}, 404);
      const stages = entry.stages.filter(row => archiveId(row?.id)).map(row =>
        publicFields(row, ["id", "stageId", "title", "isFinal", "teamsCount", "totalWeight", "maxBigFish"]));
      return oneOffResponse({ stages }, 200, 60);
    } catch (error) {
      return oneOffResponse({}, 503);
    }
  }
  if (mode === "overview" && year === "2026") return oneOffResponse({ overview: historical2026 }, 200, 900);
  const path = mode === "overview" ? `/seasonArchives/${year}` :
    `/seasonResults/${year}/stages/${encodeURIComponent(params.stage)}`;
  const cell = row => publicFields(row || {}, ["stageDocId", "stageId", "place", "points", "absent"]);
  const score = row => ({
    ...publicFields(row, ["team", "teamId", "place", "finalPlace", "seasonPoints", "totalWeight", "bigFish", "bigFishStage"]),
    ...(Array.isArray(row.stages) ? { stages: row.stages.map(cell) } : {}),
    ...(Array.isArray(row.regularCells) ? { regularCells: row.regularCells.map(cell) } : {}),
    ...(row.final ? { final: cell(row.final) } : {})
  });
  try {
    const doc = await request(path);
    const data = decodeFields(doc.fields);
    if (mode === "overview") {
      if (data.status !== "archived" || data.publicOverview?.version !== 1 ||
          !Array.isArray(data.ranking) || !Array.isArray(data.outsideFinal) ||
          !Array.isArray(data.stages)) return oneOffResponse({}, 404);
      return oneOffResponse({ overview: {
        ...publicFields(data, ["seasonYear", "status", "hasFinal", "stagesCount", "finalistsCount"]),
        publicOverview: publicFields(data.publicOverview, ["version", "totalWeight", "totalCount", "carpCount", "amurCount"]),
        stages: data.stages.map(row => publicFields(row, ["stageDocId", "stageId", "type", "isFinal", "number", "title", "teamsCount", "totalWeight", "bigFish", "totalCount"])),
        ranking: data.ranking.map(score),
        outsideFinal: data.outsideFinal.map(score),
        podium: (Array.isArray(data.podium) ? data.podium : []).map(row =>
          publicFields(row, ["place", "team", "teamId", "points", "totalWeight", "bigFish"])),
        bigFish: {
          weight: data.bigFish?.weight,
          winners: (Array.isArray(data.bigFish?.winners) ? data.bigFish.winners : []).map(row =>
            publicFields(row, ["team", "teamId", "stage"]))
        },
        allParticipantsBigFish: (Array.isArray(data.allParticipantsBigFish) ? data.allParticipantsBigFish : []).map(score)
      } }, 200, 900);
    }
    if (!Array.isArray(data.standings)) return oneOffResponse({}, 404);
    return oneOffResponse({ stage: {
      ...publicFields(data, ["stageId", "title", "stageName", "isFinal", "lakeId"]),
      standings: data.standings.map(row => ({
        ...publicFields(row, ["team", "teamName", "zone", "sector", "zonePlace", "totalCount",
          "totalWeight", "bigFish", "lakeSectorNumber"]),
        ...Object.fromEntries(Array.from({ length: 6 }, (_, index) => "w" + (index + 1))
          .filter(key => row[key] && typeof row[key] === "object")
          .map(key => [key, publicFields(row[key], ["c", "w", "count", "weight"])]))
      }))
    } }, 200, 900);
  } catch (error) {
    return oneOffResponse({}, error.status === 404 ? 404 : 503);
  }
}

async function readSeasonCatalog() {
  try {
    const doc = await request("/stageResults/__season_archive_catalog_v1");
    const data = decodeFields(doc.fields);
    if (data.kind !== "season-archive-catalog-v1" || !data.years || typeof data.years !== "object") {
      throw new Error("Invalid season catalog");
    }
    return data.years;
  } catch (error) {
    if (error.status === 404) return {};
    throw error;
  }
}

async function archiveIndex() {
  try {
    const years = await readSeasonCatalog();
    const documents = { "seasonArchives/2026": { seasonYear: "2026", status: "archived", publicOverview: { version: 1 } } };
    for (const [year, entry] of Object.entries(years)) {
      if (!archiveYear(year) || year === "2026" || !Array.isArray(entry?.stages) || !entry.stages.length) continue;
      documents[`seasonArchives/${year}`] = {
        seasonYear: year, status: entry.closed ? "archived" : "stages",
        stagesCount: entry.stages.length,
        ...(entry.readyOverview ? { publicOverview: { version: 1 } } : {}),
        ...(!entry.closed ? { publicStageIndex: true } : {})
      };
    }
    return oneOffResponse({ documents, limited: false }, 200, 60);
  } catch (error) {
    return oneOffResponse({}, 503);
  }
}

async function sectorSnapshot(lake) {
  if (lake !== "lelehivka") return oneOffResponse({}, 400);
  try {
    const doc = await request("/stageResults/__sector_snapshot_lelehivka_v1");
    const data = decodeFields(doc.fields);
    if (data.status !== "ready" || typeof data.body !== "string" || data.body.length > 850000) {
      return oneOffResponse({}, 404);
    }
    const body = JSON.parse(data.body);
    const snapshot = body?.seed === "lelehivka-2026-v1"
      ? require("../../assets/data/lelehivka-baseline-2026-v1.json") : body;
    if (snapshot.lake !== lake || !Array.isArray(snapshot.tournaments) || !snapshot.periods?.all) {
      return oneOffResponse({}, 404);
    }
    if (snapshot.schema === 2) {
      return oneOffResponse({ snapshot: {
        schema: 2, lake, limited: snapshot.limited === true, periods: snapshot.periods,
        tournaments: snapshot.tournaments.map(row => publicFields(row, ["year", "title"]))
      } }, 200, 60);
    }
    if (snapshot.schema !== 1 || !Array.isArray(snapshot.history) ||
        !Array.isArray(snapshot.unlinkedTeamStarts)) return oneOffResponse({}, 404);
    return oneOffResponse({ snapshot }, 200, 60);
  } catch (error) {
    return oneOffResponse({}, error.status === 404 ? 404 : 503);
  }
}

exports.handler = async event => {
  if (event.httpMethod !== "GET") return { statusCode: 405, headers: { Allow: "GET" } };
  const params = event.queryStringParameters || {};
  if (Object.hasOwn(params, "sectorSnapshot")) return sectorSnapshot(params.sectorSnapshot);
  if (params.archiveIndex === "1") return archiveIndex();
  if (Object.hasOwn(params, "oneOff")) return oneOffArchive(params);
  if (Object.hasOwn(params, "seasonArchive")) return seasonPublicArchive(params);
  try {
    if (!cached || Date.now() - cached.at >= ttl * 1000) {
      refresh ||= build().then(data => {
        cached = { at: Date.now(), body: JSON.stringify(data) };
      }).finally(() => { refresh = null; });
      await refresh;
    }
    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=900",
        "Netlify-CDN-Cache-Control": `public, max-age=${ttl}, stale-while-revalidate=86400, durable`
      },
      body: cached.body
    };
  } catch (error) {
    console.error(error.message);
    return cached
      ? { statusCode: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" }, body: cached.body }
      : { statusCode: 503, headers: { "Cache-Control": "no-store" }, body: "Archive temporarily unavailable" };
  }
};
