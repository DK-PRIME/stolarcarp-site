// assets/js/admin-weighings.js
// STOLAR CARP • Адмін зважування + архів + очищення LIVE
//
// VERSION 2026.10.08
//
// TEAM + SOLO
// Фізичні сектори водойми
// Короп + Амур
// LIVE + seasonResults + seasonRating
//
// Фізичний сектор:
//   lakeId
//   lakeSectorNumber
//   lakeSectorId
//
// Турнірний сектор:
//   drawZone
//   drawSector
//   drawKey
//
// Джерела фізичного сектора:
//   1. registrations
//   2. sectorMaps/{year}/stages/{stageDocId}
//
// Фізичні сектори не визначаються за A1/B1/C1 автоматично.

(function () {
  "use strict";

  const auth = window.scAuth;
  const db = window.scDb;
  const fb = window.firebase;

  const $ = id => document.getElementById(id);

  const stageSelect = $("stageSelect");
  const wSelect = $("wSelect");
  const activeWeighStage = $("activeWeighStage");
  const weighRoundPicker = $("weighRoundPicker");
  const weighOpenDraw = $("weighOpenDraw");
  const msgEl = $("msg");
  const dbgEl = $("debug");
  const zonesWrap = $("zonesWrap");
  const archiveSection = $("archiveSection");
  const seasonYearInp = $("seasonYear");
  const btnArchive = $("btnArchive");
  const btnClearLive = $("btnClearLive");
  const archiveMsg = $("archiveMsg");

  const ENTRY_TEAM = "team";
  const ENTRY_SOLO = "solo";

  const DEFAULT_LAKE_ID = "lelehivka";

  let currentTeams = [];
  let currentCompetitionKind = "unknown";
  let currentEntryType = ENTRY_TEAM;
  let currentStageYear = "";

  const competitionInfoCache = new Map();
  const userNameCache = new Map();
  const sectorMapCache = new Map();

  let tableLoadId = 0;
  let operationBusy = false;
  let renderedTable = null;
  let rowSavesInFlight = 0;
  const dirtyWeighingRows = new Set();

  function canReplaceWeighingTable() {
    if (rowSavesInFlight || operationBusy) {
      if (renderedTable && wSelect) wSelect.value = renderedTable.wKey;
      setMsg("Зачекай, поки завершиться поточна дія.", false);
      return false;
    }
    if (dirtyWeighingRows.size &&
        !confirm("Є незбережені ваги. Перейти далі без збереження?")) {
      if (renderedTable && wSelect) wSelect.value = renderedTable.wKey;
      return false;
    }
    return true;
  }

  function setDrawGate(ready, showDraw = false) {
    const loadButton = $("btnLoadTables");
    if (weighRoundPicker) weighRoundPicker.hidden = !ready;
    if (loadButton) loadButton.hidden = !ready;
    if (weighOpenDraw) weighOpenDraw.hidden = !showDraw;
  }

  function clearWeighingTable() {
    ++tableLoadId;
    renderedTable = null;
    dirtyWeighingRows.clear();
    currentTeams = [];
    if (zonesWrap) zonesWrap.innerHTML = "";
    if (archiveSection) archiveSection.style.display = "none";
  }

  // =====================================================
  // HELPERS
  // =====================================================

  function norm(value) {
    return String(value ?? "").trim();
  }

  function normLower(value) {
    return norm(value).toLowerCase();
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, m => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[m]));
  }

  function num(value) {
    const n = Number(
      String(value ?? "").replace(",", ".")
    );

    return Number.isFinite(n) ? n : 0;
  }

  function firstDefined(...values) {
    for (const value of values) {
      if (
        value !== undefined &&
        value !== null &&
        value !== ""
      ) {
        return value;
      }
    }

    return "";
  }

  function timestamp() {
    return fb.firestore.FieldValue.serverTimestamp();
  }

  function currentUid() {
    return auth.currentUser?.uid || "admin";
  }

  function isSoloMode() {
    return currentEntryType === ENTRY_SOLO;
  }

  function isSoloTeam(team) {
    return normLower(team?.entryType) === ENTRY_SOLO;
  }

  function entityLabel() {
    return isSoloMode() ? "Учасник" : "Команда";
  }

  function entityCountLabel(count) {
    return isSoloMode()
      ? `учасників: ${count}`
      : `команд: ${count}`;
  }

  function entityIdOf(team) {
    if (!team) return "";

    if (isSoloTeam(team)) {
      return norm(
        team.entityId ||
        team.uid ||
        team.regId
      );
    }

    return norm(
      team.entityId ||
      team.teamId
    );
  }

  function setMsg(text, ok = true) {
    if (!msgEl) return;

    msgEl.textContent = text || "";
    msgEl.className =
      "muted " + (text ? (ok ? "ok" : "err") : "");
  }

  function setDbg(text) {
    if (dbgEl) {
      dbgEl.textContent = text || "";
    }
  }

  function setArchiveMsg(text, ok = true) {
    if (!archiveMsg) return;

    archiveMsg.textContent = text || "";
    archiveMsg.className =
      "muted " + (text ? (ok ? "ok" : "err") : "");
  }

  // =====================================================
  // FISH
  // =====================================================

  function fishKg(fish) {
    if (
      typeof fish === "number" ||
      typeof fish === "string"
    ) {
      return num(fish);
    }

    return num(
      firstDefined(
        fish?.kg,
        fish?.weight,
        fish?.value
      )
    );
  }

  function fishIsAmur(fish) {
    if (!fish || typeof fish !== "object") {
      return false;
    }

    return (
      fish.isAmur === true ||
      fish.fishType === "amur" ||
      fish.type === "amur"
    );
  }

  function normalizeFishItem(fish) {
    const kg = fishKg(fish);

    if (kg <= 0) return null;

    const isAmur = fishIsAmur(fish);

    return {
      kg,
      fishType: fish?.fishType === "sturgeon" ? "sturgeon" : isAmur ? "amur" : "carp",
      isAmur
    };
  }

  function normalizeFishArray(arr) {
    if (!Array.isArray(arr)) return [];

    return arr
      .map(normalizeFishItem)
      .filter(Boolean);
  }

  function fishStats(arr) {
    const fish = normalizeFishArray(arr);

    const carp = fish.filter(
      f => f.fishType === "carp"
    );

    const amur = fish.filter(
      f => f.fishType === "amur"
    );

    const sum = list =>
      list.reduce((s, f) => s + num(f.kg), 0);

    const max = list =>
      list.length
        ? Math.max(...list.map(f => num(f.kg)))
        : 0;

    return {
      fish,

      total: sum(fish),
      count: fish.length,

      bigFish: max(fish),
      bigCarp: max(carp),
      bigAmur: max(amur),

      carpCount: carp.length,
      amurCount: amur.length,

      carpWeight: sum(carp),
      amurWeight: sum(amur)
    };
  }

  // =====================================================
  // COMPETITION
  // =====================================================

  function detectCompetitionKind(compId, data) {
    const c = data || {};

    if (c.isSeason === true) return "season";
    if (c.isOneoff === true) return "oneoff";

    const raw = normLower(
      c.type ||
      c.competitionType ||
      c.kind ||
      c.mode
    );

    if (
      ["season", "seasonal", "championship"]
        .includes(raw)
    ) {
      return "season";
    }

    if (
      ["oneoff", "one-off", "single", "standalone"]
        .includes(raw)
    ) {
      return "oneoff";
    }

    const id = normLower(compId);

    if (
      id.startsWith("season-") ||
      id.startsWith("season_")
    ) {
      return "season";
    }

    if (
      id.startsWith("oneoff-") ||
      id.startsWith("oneoff_")
    ) {
      return "oneoff";
    }

    return "unknown";
  }

  async function getCompetitionInfo(
    compId,
    force = false
  ) {
    const id = norm(compId);

    if (!id) {
      return {
        exists: false,
        data: {},
        kind: "unknown"
      };
    }

    if (!force && competitionInfoCache.has(id)) {
      return competitionInfoCache.get(id);
    }

    const snap = await db
      .collection("competitions")
      .doc(id)
      .get();

    const data = snap.exists
      ? snap.data() || {}
      : {};

    const info = {
      exists: snap.exists,
      data,
      kind: detectCompetitionKind(id, data)
    };

    competitionInfoCache.set(id, info);

    return info;
  }

  function eventKey(event, index) {
    return norm(
      event?.key ||
      event?.stageId ||
      event?.id ||
      `stage-${index + 1}`
    );
  }

  function eventTitle(event, index) {
    return norm(
      event?.name ||
      event?.title ||
      event?.label ||
      `Етап ${index + 1}`
    );
  }

  function findCompetitionEvent(
    competition,
    stageKey
  ) {
    const events = Array.isArray(competition?.events)
      ? competition.events
      : [];

    return events.find(
      (event, index) =>
        eventKey(event, index) === norm(stageKey)
    ) || null;
  }

  function recordedLake(data) {
    return normalizeLakeId(firstDefined(data?.lakeId, data?.lake?.id, data?.waterbodyId));
  }

  // New seasons explicitly bind the venue to each event. On older seasons
  // retain the venue already recorded for the stage; the season is a fallback.
  function stageVenue(competition, stageKey, stage = {}) {
    const eventLake = recordedLake(findCompetitionEvent(competition, stageKey));
    const savedLake = recordedLake(stage);
    if (eventLake && savedLake && eventLake !== savedLake) {
      throw new Error("Водойма етапу відрізняється від уже записаної у зважуваннях. Дані не змінено.");
    }
    return { configured: eventLake || savedLake, fallback: recordedLake(competition) };
  }

  function checkMapVenue(map, venue) {
    if (!venue.configured || !map?.exists) return;
    const mapLake = recordedLake(map);
    if (mapLake && mapLake !== venue.configured) {
      throw new Error("Карта секторів належить іншій водоймі. Перевір водойму етапу й карту. Дані не змінено.");
    }
  }

  function archiveVenue(rows, venue) {
    const lakes = new Set(rows.map(recordedLake).filter(Boolean));
    if (lakes.size > 1 || (venue.configured && [...lakes].some(lake => lake !== venue.configured))) {
      throw new Error("У результатах етапу різні водойми. Архів не змінено.");
    }
    return venue.configured || [...lakes][0] || venue.fallback;
  }

  function resolveCompetitionEntryType(
    competition,
    stageKey
  ) {
    const c = competition || {};

    const event = findCompetitionEvent(
      c,
      stageKey
    );

    const key = normLower(
      event?.key ||
      event?.stageId ||
      event?.id ||
      stageKey
    );

    const title = normLower(
      event?.title ||
      event?.name ||
      event?.label
    );

    const isFinal =
      event?.isFinal === true ||
      key === "final" ||
      key.includes("фінал") ||
      title.includes("фінал");

    if (isFinal) return ENTRY_TEAM;

    const explicit = normLower(
      event?.entryType ||
      c.entryType
    );

    if (
      explicit === ENTRY_SOLO ||
      explicit === ENTRY_TEAM
    ) {
      return explicit;
    }

    const format = normLower(
      event?.format ||
      event?.engine?.baseFormat ||
      c.format ||
      c.engine?.baseFormat
    )
      .replace(/\s+/g, "")
      .replace(/_/g, "-");

    return format === "stalker-solo"
      ? ENTRY_SOLO
      : ENTRY_TEAM;
  }

  function configureCompetitionModeUI(kind) {
    currentCompetitionKind = kind || "unknown";

    if (btnArchive) {
      btnArchive.style.display =
        kind === "season" ? "" : "none";

      btnArchive.disabled =
        kind !== "season" || operationBusy;
    }

    if (seasonYearInp) {
      seasonYearInp.disabled =
        kind !== "season";
    }

    if (btnClearLive) {
      btnClearLive.disabled =
        kind === "unknown" || operationBusy;
    }
  }

  function showCompetitionModeHint() {
    if (currentCompetitionKind === "oneoff") {
      setArchiveMsg(
        "ℹ️ Одиночне змагання. Після завершення можна очистити LIVE. Сезонний рейтинг не змінюється.",
        true
      );

      return;
    }

    if (currentCompetitionKind === "unknown") {
      setArchiveMsg(
        "⚠️ Тип змагання невідомий. Архів та очищення LIVE заблоковані.",
        false
      );

      return;
    }

    setArchiveMsg("", true);
  }

  // =====================================================
  // PHYSICAL LAKE SECTORS
  // =====================================================

  function validLakeSectorNumber(value, lakeId) {
    if (
      value === null ||
      value === undefined ||
      typeof value === "boolean" ||
      !norm(value)
    ) {
      return null;
    }

    const n = Number(value);

    if (
      !Number.isInteger(n) ||
      n < (lakeId === "trofeina_dolyna" ? 0 : 1) ||
      n > 9999
    ) {
      return null;
    }

    return n;
  }

  function lakeSectorId(number) {
    const n = number === 0 ? 0 : validLakeSectorNumber(number);

    return n === null
      ? null
      : `sector-${n}`;
  }

  function normalizeLakeId(value) {
    return norm(value);
  }

  function normalizeDrawZone(value) {
    return norm(value).toUpperCase();
  }

  function normalizeDrawSector(value) {
    return norm(value);
  }

  function drawKeyOf(zone, sector) {
    const z = normalizeDrawZone(zone);
    const s = normalizeDrawSector(sector);

    if (!z || !s) return "";

    return `${z}${s}`;
  }

  function getStageYear(competition, fallback = "") {
    const value = firstDefined(
      competition?.seasonYear,
      competition?.year,
      fallback
    );

    return norm(value);
  }

  function lakeInfoFromRegistration(
    registration,
    competition
  ) {
    const r = registration || {};
    const c = competition || {};

    const lakeId = normalizeLakeId(
      firstDefined(
        r.lakeId,
        r.waterbodyId,
        r.lake?.id,
        c.lakeId,
        c.waterbodyId
      )
    );

    const number = validLakeSectorNumber(
      firstDefined(
        r.lakeSectorNumber,
        r.physicalSectorNumber,
        r.physicalSector,
        r.lakeSector?.number
      ), lakeId
    );

    return {
      lakeId,
      lakeSectorNumber: number,
      lakeSectorId: lakeSectorId(number)
    };
  }

  function lakeInfoFromMapAssignment(
    assignment,
    fallbackLakeId
  ) {
    const a = assignment || {};

    const number = validLakeSectorNumber(
      firstDefined(
        a.lakeSectorNumber,
        a.physicalSectorNumber,
        a.physicalSector,
        a.lakeSectorId
          ? String(a.lakeSectorId)
              .replace(/^sector-/, "")
          : ""
      ), normalizeLakeId(a.lakeId || fallbackLakeId)
    );

    return {
      lakeId: normalizeLakeId(
        a.lakeId || fallbackLakeId
      ),
      lakeSectorNumber: number,
      lakeSectorId: lakeSectorId(number)
    };
  }

  function normalizeMapAssignments(mapData) {
    const data = mapData || {};

    const assignments = Array.isArray(
      data.assignments
    )
      ? data.assignments
      : [];

    const byDrawKey = new Map();

    assignments.forEach(assignment => {
      const key = norm(
        assignment.drawKey ||
        drawKeyOf(
          assignment.zone,
          assignment.sector
        )
      ).toUpperCase();

      if (!key) return;

      const lake = lakeInfoFromMapAssignment(
        assignment,
        data.lakeId
      );

      if (lake.lakeSectorNumber === null) {
        return;
      }

      byDrawKey.set(key, lake);
    });

    return {
      exists: true,
      status: norm(data.status),
      lakeId: norm(data.lakeId),
      byDrawKey
    };
  }

  async function loadSectorMap(
    seasonYear,
    stageDocId,
    force = false
  ) {
    const year = norm(seasonYear);
    const id = norm(stageDocId);

    if (!year || !id) {
      return {
        exists: false,
        status: "",
        lakeId: "",
        byDrawKey: new Map()
      };
    }

    const cacheKey = `${year}/${id}`;

    if (!force && sectorMapCache.has(cacheKey)) {
      return sectorMapCache.get(cacheKey);
    }

    const snap = await db
      .collection("sectorMaps")
      .doc(year)
      .collection("stages")
      .doc(id)
      .get();

    const result = snap.exists
      ? normalizeMapAssignments(snap.data())
      : {
          exists: false,
          status: "",
          lakeId: "",
          byDrawKey: new Map()
        };

    sectorMapCache.set(cacheKey, result);

    return result;
  }

  function resolveLakeSector(
    registration,
    competition,
    map,
    zone,
    sector,
    venue = {}
  ) {
    checkMapVenue(map, venue);
    const fromRegistration =
      lakeInfoFromRegistration(
        registration,
        competition
      );

    const key = drawKeyOf(zone, sector);

    const fromMap =
      map?.byDrawKey?.get(key) || null;

    const rowLake = recordedLake(registration);
    if (venue.configured && ((rowLake && rowLake !== venue.configured &&
        fromRegistration.lakeSectorNumber !== null) ||
        (recordedLake(fromMap) && recordedLake(fromMap) !== venue.configured))) {
      throw new Error(`Сектор ${key} належить іншій водоймі. Дані не змінено.`);
    }
    if (venue.configured) fromRegistration.lakeId = venue.configured;

    // Якщо сектор указано в реєстрації,
    // перевіряємо відповідність із картою.
    if (
      fromRegistration.lakeSectorNumber !== null
    ) {
      if (
        fromMap &&
        fromMap.lakeSectorNumber !==
          fromRegistration.lakeSectorNumber
      ) {
        throw new Error(
          `Конфлікт секторів ${key}: ` +
          `registrations = №${fromRegistration.lakeSectorNumber}, ` +
          `sectorMaps = №${fromMap.lakeSectorNumber}.`
        );
      }

      return {
        lakeId:
          fromRegistration.lakeId ||
          fromMap?.lakeId ||
          "",

        lakeSectorNumber:
          fromRegistration.lakeSectorNumber,

        lakeSectorId:
          fromRegistration.lakeSectorId,

        lakeSectorSource:
          "registration"
      };
    }

    if (fromMap) {
      return {
        ...fromMap,
        lakeId: venue.configured || fromMap.lakeId || fromRegistration.lakeId,
        lakeSectorSource: "sectorMap"
      };
    }

    return {
      lakeId:
        fromRegistration.lakeId ||
        map?.lakeId ||
        "",

      lakeSectorNumber: null,
      lakeSectorId: null,
      lakeSectorSource: "unknown"
    };
  }

  function lakeFields(entity) {
    const number = validLakeSectorNumber(
      entity?.lakeSectorNumber, norm(entity?.lakeId)
    );

    return {
      lakeId: norm(entity?.lakeId),
      lakeSectorNumber: number,
      lakeSectorId: lakeSectorId(number)
    };
  }

  function lakeSectorLabel(entity) {
    const number = validLakeSectorNumber(
      entity?.lakeSectorNumber, norm(entity?.lakeId)
    );

    return number === null
      ? "Фізичний сектор: не визначено"
      : `Фізичний сектор водойми: №${number}`;
  }

  function checkDuplicatePhysicalSectors(rows) {
    const seen = new Map();

    for (const row of rows) {
      const lakeId = norm(row.lakeId);
      const number = validLakeSectorNumber(
        row.lakeSectorNumber, lakeId
      );

      if (!lakeId || number === null) {
        continue;
      }

      const key = `${lakeId}/${number}`;
      const previous = seen.get(key);

      if (previous) {
        throw new Error(
          `Фізичний сектор №${number} (${lakeId}) ` +
          `призначено двічі: ${previous} і ` +
          `${row.zone}${row.sector}.`
        );
      }

      seen.set(
        key,
        `${row.zone}${row.sector}`
      );
    }
  }

  // =====================================================
  // AUTH
  // =====================================================

  async function requireAdmin(user) {
    const snap = await db
      .collection("users")
      .doc(user.uid)
      .get();

    return (
      snap.exists &&
      normLower(snap.data()?.role) === "admin"
    );
  }

  // =====================================================
  // SOLO NAMES
  // =====================================================

  function isPlaceholderParticipantName(value) {
    const v = normLower(value)
      .replace(/[.!]/g, "")
      .replace(/\s+/g, " ");

    return (
      !v ||
      [
        "учасник",
        "учасник команди",
        "participant",
        "player",
        "команда",
        "team",
        "користувач",
        "user",
        "—",
        "-"
      ].includes(v) ||
      /^учасник\s*\d*$/.test(v) ||
      /^participant\s*\d*$/.test(v)
    );
  }

  function validParticipantName(
    value,
    oldTeamName = ""
  ) {
    const name = norm(value);

    if (
      !name ||
      isPlaceholderParticipantName(name) ||
      name.includes("@")
    ) {
      return "";
    }

    if (
      oldTeamName &&
      normLower(name) === normLower(oldTeamName)
    ) {
      return "";
    }

    return name;
  }

  function canonicalParticipantNameFromObject(
    data,
    oldTeamName = ""
  ) {
    const d = data || {};

    const firstName = validParticipantName(
      d.firstName ||
      d.firstname ||
      d.first_name ||
      d.givenName,
      oldTeamName
    );

    const lastName = validParticipantName(
      d.lastName ||
      d.lastname ||
      d.last_name ||
      d.surname ||
      d.familyName,
      oldTeamName
    );

    return firstName && lastName
      ? `${lastName} ${firstName}`
      : "";
  }

  function legacyParticipantNameFromObject(
    data,
    oldTeamName = ""
  ) {
    const d = data || {};

    const candidates = [
      d.participantName,
      d.fullName,
      d.userName,
      d.name,
      d.displayName,
      d.captain
    ];

    for (const candidate of candidates) {
      const name = validParticipantName(
        candidate,
        oldTeamName
      );

      if (name) return name;
    }

    return "";
  }

  async function getUserNameByUid(uid) {
    const id = norm(uid);

    if (!id) return "";

    if (userNameCache.has(id)) {
      return userNameCache.get(id);
    }

    let name = "";

    try {
      const snap = await db
        .collection("users")
        .doc(id)
        .get();

      if (snap.exists) {
        const user = snap.data() || {};

        name =
          canonicalParticipantNameFromObject(user) ||
          legacyParticipantNameFromObject(user);
      }
    } catch (error) {
      console.warn(
        "[admin-weighings] User:",
        id,
        error
      );
    }

    userNameCache.set(id, name);

    return name;
  }

  async function resolveSoloParticipantName(
    registration,
    uid
  ) {
    const r = registration || {};

    const oldTeamName = norm(
      r.teamName || r.team
    );

    const canonical =
      canonicalParticipantNameFromObject(
        r,
        oldTeamName
      );

    if (canonical) return canonical;

    const profile = validParticipantName(
      await getUserNameByUid(uid),
      oldTeamName
    );

    if (profile) return profile;

    return (
      legacyParticipantNameFromObject(
        r,
        oldTeamName
      ) ||
      "Учасник"
    );
  }

  // =====================================================
  // IDS
  // =====================================================

  function parseStageValue(value) {
    const parts = norm(value).split("||");

    return {
      compId: norm(parts[0]),
      stageKey: norm(parts.slice(1).join("||"))
    };
  }

  function stageResultsId(compId, stageKey) {
    return `${compId}__${stageKey}`;
  }

  function weighingDocId(
    compId,
    stageKey,
    wNo,
    entityId
  ) {
    return (
      `${compId}||${stageKey}||` +
      `W${Number(wNo)}||${entityId}`
    );
  }

  function identityFields(team) {
    const entityId = entityIdOf(team);

    if (isSoloTeam(team)) {
      const participantName =
        validParticipantName(
          team.participantName || team.team
        ) || "Учасник";

      return {
        entryType: ENTRY_SOLO,
        entityId,
        uid: norm(team.uid || entityId),
        participantName,
        displayName: participantName,
        teamId: null,
        teamName: null,
        team: null
      };
    }

    return {
      entryType: ENTRY_TEAM,
      entityId,
      teamId: norm(team.teamId || entityId),
      teamName: norm(team.team) || "—",
      team: norm(team.team) || "—"
    };
  }

  // =====================================================
  // NEXT STAGE
  // =====================================================

  function fallbackNextStageKey(stageKey) {
    const match = norm(stageKey).match(
      /^(.*?)(\d+)$/
    );

    if (!match) return "";

    return `${match[1]}${Number(match[2]) + 1}`;
  }

  function nextStageInfo(data, currentStageKey) {
    const events = Array.isArray(data.events) ? data.events : [];
    if (events.length) {
      const stages = events.map((event, index) => ({
        key: eventKey(event, index),
        title: eventTitle(event, index)
      }));
      const index = stages.findIndex(stage => stage.key === currentStageKey);
      if (index < 0) throw new Error(`Етап ${currentStageKey} відсутній у збереженому календарі.`);
      return stages[index + 1] || null;
    }
    if (isFinalStage(data, currentStageKey)) return null;
    const count = Number(data.stagesCount);
    const index = Number(/(\d+)$/.exec(currentStageKey)?.[1]);
    if (!Number.isInteger(count) || count < 1 || !Number.isInteger(index) || index < 1 || index > count) {
      throw new Error("Немає перевіреного порядку етапів. Перевір календар сезону перед очищенням.");
    }
    if (index === count) return data.hasFinal === true ? { key: "final", title: "Фінал" } : null;
    const key = fallbackNextStageKey(currentStageKey);
    return { key, title: key };
  }

  // =====================================================
  // ACTIVE STAGE
  // =====================================================

  async function loadStages() {
    if (!stageSelect) return;
    setDrawGate(false);
    if (activeWeighStage) activeWeighStage.textContent = "Завантаження…";

    stageSelect.innerHTML =
      `<option value="">— Завантаження… —</option>`;

    try {
      const appSnap = await db
        .collection("settings")
        .doc("app")
        .get({ source: "server" });

      const app = appSnap.exists
        ? appSnap.data() || {}
        : {};

      const compId = norm(
        app.activeCompetitionId
      );

      const stageKey = norm(
        app.activeStageId
      );

      if (!compId || !stageKey || app.liveClosed === true) {
        if (activeWeighStage) activeWeighStage.textContent = "Немає активного етапу";
        stageSelect.innerHTML =
          `<option value="">— Немає активного етапу —</option>`;

        currentTeams = [];
        currentStageYear = "";

        configureCompetitionModeUI("unknown");

        if (zonesWrap) zonesWrap.innerHTML = "";

        if (archiveSection) {
          archiveSection.style.display = "none";
        }

        setMsg(
          "Немає активного етапу для зважування.",
          false
        );

        return;
      }

      const info = await getCompetitionInfo(
        compId,
        true
      );

      if (!info.exists) {
        throw new Error(
          `Турнір competitions/${compId} не знайдено.`
        );
      }

      const c = info.data;

      currentEntryType =
        resolveCompetitionEntryType(
          c,
          stageKey
        );

      currentStageYear = getStageYear(
        c,
        seasonYearInp?.value || ""
      );

      if (
        seasonYearInp &&
        currentStageYear
      ) {
        seasonYearInp.value = currentStageYear;
      }

      configureCompetitionModeUI(info.kind);

      const event = findCompetitionEvent(
        c,
        stageKey
      );

      const title =
        event
          ? eventTitle(
              event,
              c.events.indexOf(event)
            )
          : norm(
              app.activeStageTitle || stageKey
            );

      const compTitle = norm(
        c.name ||
        c.title ||
        compId
      );

      const brand = norm(
        c.brand || "STOLAR CARP"
      );

      const value = `${compId}||${stageKey}`;

      stageSelect.innerHTML = `
        <option value="${esc(value)}" selected>
          ${esc(brand)} · ${esc(compTitle)}
          — ${esc(title)}
        </option>
      `;

      stageSelect.value = value;
      if (activeWeighStage) activeWeighStage.textContent = `${compTitle} — ${title}`;

      const typeText =
        info.kind === "season"
          ? "Сезонний етап"
          : info.kind === "oneoff"
            ? "Одиночне змагання"
            : "Невідомий тип змагання";

      setMsg(
        `${typeText}: ${title} · ` +
        currentEntryType.toUpperCase(),
        info.kind !== "unknown"
      );

    } catch (error) {
      console.error(error);

      configureCompetitionModeUI("unknown");
      if (activeWeighStage) activeWeighStage.textContent = "";

      stageSelect.innerHTML =
        `<option value="">— Помилка —</option>`;

      setMsg(
        "Помилка активного етапу: " +
        error.message,
        false
      );
    }
  }

  // =====================================================
  // REGISTRATIONS
  // =====================================================

  async function assertOpenWeighStage(compId, stageKey) {
    const id = stageResultsId(compId, stageKey);
    const [settings, result] = await Promise.all([
      db.collection("settings").doc("app").get({ source: "server" }),
      db.collection("stageResults").doc(id).get({ source: "server" })
    ]);
    const app = settings.data() || {};
    const stage = result.data() || {};
    if (app.liveClosed === true || norm(app.activeCompetitionId) !== compId ||
        norm(app.activeStageId) !== stageKey || stage.archived === true ||
        stage.isArchived === true || stage.archivePending === true) {
      const error = new Error("Цей етап уже не активний. Натисни «Оновити етап».");
      error.code = "STAGE_INACTIVE";
      throw error;
    }
  }

  async function loadTeamsFromRegistrations(
    compId,
    stageKey,
    { fresh = false } = {}
  ) {
    const info = await getCompetitionInfo(compId);

    const competition = info.data || {};
    const venue = stageVenue(competition, stageKey);

    currentEntryType =
      resolveCompetitionEntryType(
        competition,
        stageKey
      );

    const year = getStageYear(
      competition,
      currentStageYear ||
      seasonYearInp?.value ||
      ""
    );

    const stageDocId = stageResultsId(
      compId,
      stageKey
    );

    let sectorMap;

    try {
      sectorMap = await loadSectorMap(
        year,
        stageDocId,
        true
      );
    } catch (error) {
      console.warn(
        "[admin-weighings] Sector map:",
        error
      );

      sectorMap = {
        exists: false,
        status: "",
        lakeId: "",
        byDrawKey: new Map()
      };
    }

    checkMapVenue(sectorMap, venue);

    let query = db
      .collection("registrations")
      .where("competitionId", "==", compId)
      .where("status", "==", "confirmed");

    const isMain = !stageKey || stageKey === "main";
    if (!isMain) query = query.where("stageId", "==", stageKey);

    const snap = fresh ? await query.get({ source: "server" }) : await query.get();
    // Historical one-offs stored an absent or null stageId; Firestore IN
    // values are not a reliable substitute for that compatibility check.
    const eligible = isMain ? snap.docs.filter(doc => {
      const stage = doc.data()?.stageId;
      return stage == null || stage === "" || stage === "main";
    }) : snap.docs;

    const teams = (
      await Promise.all(
        eligible.map(async doc => {
          const r = doc.data() || {};

          const zone = normalizeDrawZone(
            r.drawZone || r.zone
          );

          const sector = normalizeDrawSector(
            firstDefined(
              r.drawSector,
              r.sector,
              r.place
            )
          );

          if (!zone || !sector) return null;

          const lake = resolveLakeSector(
            r,
            competition,
            sectorMap,
            zone,
            sector,
            venue
          );

          const common = {
            regId: doc.id,
            zone,
            sector,
            drawZone: zone,
            drawSector: sector,
            drawKey: drawKeyOf(zone, sector),
            ...lake
          };

          if (currentEntryType === ENTRY_SOLO) {
            let uid = norm(
              r.uid ||
              r.participantUid ||
              r.userId ||
              r.registeredByUid
            );

            if (
              !uid &&
              doc.id.includes("__solo__")
            ) {
              uid = norm(
                doc.id.split("__solo__").pop()
              );
            }

            const entityId = uid || doc.id;

            const participantName =
              await resolveSoloParticipantName(
                r,
                uid
              );

            return {
              ...common,
              entryType: ENTRY_SOLO,
              entityId,
              uid: uid || entityId,
              participantName,
              legacyTeamId: norm(r.teamId),
              teamId: null,
              team: participantName
            };
          }

          const teamId = norm(r.teamId);

          if (!teamId) return null;

          return {
            ...common,
            entryType: ENTRY_TEAM,
            entityId: teamId,
            teamId,
            uid: norm(r.uid),
            team: norm(
              r.teamName ||
              r.team ||
              r.name ||
              "Команда"
            )
          };
        })
      )
    ).filter(Boolean);

    const zoneOrder = {
      A: 1,
      B: 2,
      C: 3
    };

    teams.sort((a, b) => {
      const za = zoneOrder[a.zone] || 9;
      const zb = zoneOrder[b.zone] || 9;

      if (za !== zb) return za - zb;

      const na = Number(a.sector);
      const nb = Number(b.sector);

      if (
        Number.isFinite(na) &&
        Number.isFinite(nb) &&
        na !== nb
      ) {
        return na - nb;
      }

      return a.sector.localeCompare(
        b.sector,
        "uk"
      );
    });

    checkDuplicatePhysicalSectors(teams);

    return teams;
  }

  // =====================================================
  // LIVE SOLO SYNC
  // =====================================================

  async function syncSoloParticipantsToStageResults(
    compId,
    stageKey,
    participants
  ) {
    if (currentEntryType !== ENTRY_SOLO) {
      return;
    }

    const list = participants.filter(
      p => isSoloTeam(p) && entityIdOf(p)
    );

    if (!list.length) return;

    const stageDocId = stageResultsId(
      compId,
      stageKey
    );

    const stageRef = db
      .collection("stageResults")
      .doc(stageDocId);

    await db.runTransaction(async tx => {
      const snap = await tx.get(stageRef);

      const data = snap.exists
        ? snap.data() || {}
        : {};

      if (data.archived === true || data.archivePending === true) return;

      let changed = false;
      const teams = Array.isArray(data.teams)
        ? data.teams.slice()
        : [];

      list.forEach(participant => {
        const entityId = entityIdOf(
          participant
        );

        const uid = norm(
          participant.uid || entityId
        );

        const legacyTeamId = norm(
          participant.legacyTeamId
        );

        const index = teams.findIndex(row => (
          row &&
          (
            (uid && norm(row.uid) === uid) ||
            (
              norm(row.entityId) === entityId &&
              entityId
            ) ||
            (
              legacyTeamId &&
              norm(row.teamId) === legacyTeamId
            )
          )
        ));

        const patch = {
          ...identityFields(participant),

          zone: participant.zone,
          sector: participant.sector,

          drawZone: participant.zone,
          drawSector: participant.sector,
          drawKey: participant.drawKey,

          ...lakeFields(participant)
        };

        if (index >= 0) {
          if (Object.keys(patch).every(key => Object.is(teams[index][key], patch[key]))) return;
          teams[index] = { ...teams[index], ...patch };
        } else {
          teams.push(patch);
        }
        changed = true;
      });

      if (!changed && snap.exists && data.entryType === ENTRY_SOLO) return;
      const appSnap = await tx.get(db.collection("settings").doc("app"));
      const app = appSnap.data() || {};
      if (norm(app.activeCompetitionId) !== compId || norm(app.activeStageId) !== stageKey ||
          app.liveClosed === true) return;

      tx.set(
        stageRef,
        {
          compId,
          stageId: stageKey,
          competitionType:
            currentCompetitionKind,
          entryType: ENTRY_SOLO,

          stageName:
            data.stageName ||
            data.name ||
            stageDocId,

          teams,

          archived: false,
          isLive: true,
          isActive: true,

          updatedAt: timestamp()
        },
        { merge: true }
      );
    });
  }

  // =====================================================
  // LOAD WEIGHING
  // =====================================================

  function weighingEntityIds(team) {
    return [...new Set([entityIdOf(team), norm(team.legacyTeamId)].filter(Boolean))];
  }

  async function documentsByIds(collection, ids) {
    const unique = [...new Set(ids)];
    const reads = [];
    for (let i = 0; i < unique.length; i += 25) {
      reads.push(collection.where(fb.firestore.FieldPath.documentId(), "in",
        unique.slice(i, i + 25)).get({ source: "server" }));
    }
    return new Map((await Promise.all(reads)).flatMap(snap => snap.docs.map(doc => [doc.id, doc])));
  }

  async function prefetchWeighingRows(compId, stageKey, wNo, participants) {
    const docId = id => weighingDocId(compId, stageKey, wNo, id);
    const ids = participants.map(weighingEntityIds);
    try {
      const weighings = await documentsByIds(db.collection("weighings"),
        ids.flatMap(keys => keys.map(docId)));
      const missing = ids.filter(keys => !keys.some(key => weighings.has(docId(key)))).flat();
      const teams = await documentsByIds(db.collection("stageResults")
        .doc(stageResultsId(compId, stageKey)).collection("teams"), missing);
      return { weighings, teams };
    } catch (error) {
      // Preserve compatibility if an older ruleset permits GET but not LIST.
      console.warn("[admin-weighings] Пакетне читання недоступне:", error.message);
      return null;
    }
  }

  async function loadTeamData(
    compId,
    stageKey,
    team,
    wNo,
    prefetched
  ) {
    const candidateIds = weighingEntityIds(team);

    for (const id of candidateIds) {
      const docId = weighingDocId(
        compId,
        stageKey,
        wNo,
        id
      );

      const snap = prefetched ? prefetched.weighings.get(docId) :
        await db.collection("weighings").doc(docId).get();

      if (!snap?.exists) continue;

      const data = snap.data() || {};

      return {
        source:
          data.source === "admin-weigh"
            ? "admin"
            : "judge",

        weights: normalizeFishArray(
          data.weights ||
          data.fish ||
          data.weightsKg ||
          []
        )
      };
    }

    const stageDocId = stageResultsId(
      compId,
      stageKey
    );

    for (const id of candidateIds) {
      const snap = prefetched ? prefetched.teams.get(id) :
        await db.collection("stageResults").doc(stageDocId).collection("teams").doc(id).get();

      if (!snap?.exists) continue;

      const data = snap.data() || {};

      const slot =
        data.weighings?.[`W${wNo}`] ||
        null;

      if (!slot) continue;

      return {
        source: "admin",
        weights: normalizeFishArray(
          slot.fish ||
          slot.fishKg ||
          []
        )
      };
    }

    return {
      source: "none",
      weights: []
    };
  }

  // =====================================================
  // TABLE HTML
  // =====================================================

  function zoneBlock(zone, html, count) {
    return `
      <div class="card">

        <div class="zoneTitle">
          <h3>Зона ${esc(zone)}</h3>

          <span class="badge">
            ${esc(entityCountLabel(count))}
          </span>
        </div>

        <div class="table-wrap">
          ${html}
        </div>

      </div>
    `;
  }

  function fishInputHTML(value) {
    const fish = normalizeFishItem(value) || {
      kg: "",
      fishType: "carp",
      isAmur: false
    };

    const val = num(fish.kg) > 0
      ? num(fish.kg).toFixed(3)
      : "";

    const checked =
      fish.fishType === "amur"
        ? "checked"
        : "";

    const cls =
      fish.fishType === "amur"
        ? " fishLine-amur"
        : "";

    return `
      <div class="fishLine${cls}" data-fish-line>

        <input
          class="fishInput"
          inputmode="decimal"
          placeholder="0.000"
          value="${esc(val)}"
          data-fish
        >

        <label class="amurCheck">

          <input
            type="checkbox"
            data-amur
            ${checked}
          >

          <span>Амур</span>

        </label>

        <label class="amurCheck">
          <input type="checkbox" data-sturgeon ${fish.fishType === "sturgeon" ? "checked" : ""}>
          <span>Осетер</span>
        </label>

      </div>
    `;
  }

  async function buildTable(
    zone,
    teams,
    wKey,
    compId,
    stageKey,
    prefetched
  ) {
    if (!teams.length) {
      return `
        <div class="muted">
          Немає ${isSoloMode() ? "учасників" : "команд"}
          у зоні ${esc(zone)}.
        </div>
      `;
    }

    const wNo = Number(
      wKey.replace("W", "")
    );

    const rows = await Promise.all(
      teams.map(async team => {
        const data = await loadTeamData(
          compId,
          stageKey,
          team,
          wNo,
          prefetched
        );

        const fish = normalizeFishArray(
          data.weights
        );

        const stats = fishStats(fish);

        const sourceClass =
          data.source === "judge"
            ? "source-judge"
            : data.source === "admin"
              ? "source-admin"
              : "source-none";

        const sourceText =
          data.source === "judge"
            ? "суддя"
            : data.source === "admin"
              ? "адмін"
              : "—";

        const entityId = entityIdOf(team);

        const physicalSector =
          validLakeSectorNumber(
            team.lakeSectorNumber, team.lakeId
          );

        return `
          <tr
            data-entity="${esc(entityId)}"
            data-zone="${esc(team.zone)}"
          >

            <td>

              <div class="pill">
                ${esc(team.sector)}
              </div>

              <div class="small">
                ${
                  physicalSector !== null
                    ? `📍 Озеро №${physicalSector}`
                    : "📍 Не прив'язано"
                }
              </div>

            </td>

            <td>

              <div class="teamName">
                ${esc(team.team)}
              </div>

              <div class="teamMeta">
                ${esc(
                  isSoloTeam(team)
                    ? team.uid || entityId
                    : team.teamId || entityId
                )}
              </div>

            </td>

            <td>

              <div class="fishWrap">

                ${
                  fish.length
                    ? fish.map(fishInputHTML).join("")
                    : `<span class="muted">
                         Немає риби
                       </span>`
                }

                <button
                  class="btnPlus"
                  type="button"
                  data-plus
                >
                  +
                </button>

              </div>

              <div class="small">
                Вага окремо. Галочка — амур.
              </div>

            </td>

            <td style="text-align:right;">

              <div class="sumBox" data-sum>
                ${stats.total.toFixed(3)}
              </div>

              <div class="small" data-fish-stats>
                Короп BF: ${stats.bigCarp.toFixed(3)}
                · Амур BF: ${stats.bigAmur.toFixed(3)}
              </div>

            </td>

            <td style="text-align:center;">

              <span
                class="source-badge ${sourceClass}"
              >
                ${sourceText}
              </span>

            </td>

            <td style="text-align:right;">

              <button
                class="btnSaveMini"
                type="button"
                data-save
              >
                Зберегти
              </button>

              <div class="small" data-status></div>

            </td>

          </tr>
        `;
      })
    );

    return `
      <table>

        <thead>
          <tr>
            <th>Сектор</th>
            <th>${esc(entityLabel())}</th>
            <th>Риба (${esc(wKey)})</th>
            <th>Сума</th>
            <th>Джерело</th>
            <th>Дія</th>
          </tr>
        </thead>

        <tbody>
          ${rows.join("")}
        </tbody>

      </table>
    `;
  }

  // =====================================================
  // FISH ROW EVENTS
  // =====================================================

  function collectFish(tr) {
    const result = [];

    tr.querySelectorAll(
      "[data-fish-line]"
    ).forEach(line => {
      const input = line.querySelector(
        "input[data-fish]"
      );

      const checkbox = line.querySelector(
        "input[data-amur]"
      );

      const kg = num(input?.value);

      if (kg <= 0) return;

      const isSturgeon = !!line.querySelector("input[data-sturgeon]")?.checked;
      const isAmur = !isSturgeon && !!checkbox?.checked;

      result.push({
        kg,
        fishType: isSturgeon ? "sturgeon" : isAmur ? "amur" : "carp",
        isAmur
      });
    });

    return result;
  }

  function recalcRowSum(tr) {
    const stats = fishStats(
      collectFish(tr)
    );

    const sumEl = tr.querySelector(
      "[data-sum]"
    );

    if (sumEl) {
      sumEl.textContent =
        stats.total.toFixed(3);
    }

    const statsEl = tr.querySelector(
      "[data-fish-stats]"
    );

    if (statsEl) {
      statsEl.textContent =
        `Короп BF: ${stats.bigCarp.toFixed(3)} · ` +
        `Амур BF: ${stats.bigAmur.toFixed(3)}`;
    }
  }

  // =====================================================
  // SAVE HELPERS
  // =====================================================

  function stageArrayRowMatches(row, team) {
    if (!row || !team) return false;

    const entityId = entityIdOf(team);

    if (isSoloTeam(team)) {
      const uid = norm(
        team.uid || entityId
      );

      const legacyTeamId = norm(
        team.legacyTeamId
      );

      return (
        (uid && norm(row.uid) === uid) ||
        (
          entityId &&
          norm(row.entityId) === entityId
        ) ||
        (
          legacyTeamId &&
          norm(row.teamId) === legacyTeamId
        )
      );
    }

    return (
      norm(row.teamId) === norm(team.teamId)
    );
  }

  function weighingSlot(stats) {
    return {
      fish: stats.fish,

      fishKg: stats.fish.map(
        f => num(f.kg)
      ),

      total: stats.total,
      count: stats.count,

      big: stats.bigFish,
      bigCarp: stats.bigCarp,
      bigAmur: stats.bigAmur,

      carpCount: stats.carpCount,
      amurCount: stats.amurCount,

      carpWeight: stats.carpWeight,
      amurWeight: stats.amurWeight
    };
  }

  function calculateAllWeighings(weighings) {
    const result = {
      totalWeight: 0,
      bigFish: 0,
      bigCarp: 0,
      bigAmur: 0,

      totalCount: 0,
      carpCount: 0,
      amurCount: 0,

      carpWeight: 0,
      amurWeight: 0,

      sums: {}
    };

    for (let i = 1; i <= 6; i++) {
      const key = `W${i}`;
      const slot = weighings[key] || {};

      result.sums[key] = num(slot.total);

      result.totalWeight += num(slot.total);
      result.totalCount += num(slot.count);

      result.bigFish = Math.max(
        result.bigFish,
        num(slot.big)
      );

      result.bigCarp = Math.max(
        result.bigCarp,
        num(slot.bigCarp)
      );

      result.bigAmur = Math.max(
        result.bigAmur,
        num(slot.bigAmur)
      );

      result.carpCount += num(
        slot.carpCount
      );

      result.amurCount += num(
        slot.amurCount
      );

      result.carpWeight += num(
        slot.carpWeight
      );

      result.amurWeight += num(
        slot.amurWeight
      );
    }

    return result;
  }

  function liveWSlot(slot) {
    const s = slot || {};

    return {
      c: num(s.count),
      w: num(s.total),
      bigCarp: num(s.bigCarp),
      bigAmur: num(s.bigAmur)
    };
  }

  // =====================================================
  // SAVE TEAM / PARTICIPANT
  // =====================================================

  async function saveTeam(
    compId,
    stageKey,
    wKey,
    team,
    fish
  ) {
    const entityId = entityIdOf(team);

    if (!entityId) {
      throw new Error(
        "Немає ID учасника або команди."
      );
    }

    const wNo = Number(
      wKey.replace("W", "")
    );

    if (![1, 2, 3, 4, 5, 6].includes(wNo)) {
      throw new Error(
        "Невірний номер зважування."
      );
    }

    const stageDocId = stageResultsId(
      compId,
      stageKey
    );

    const identity = identityFields(team);
    const rawLake = lakeFields(team);

    const stats = fishStats(fish);

    const wDocId = weighingDocId(
      compId,
      stageKey,
      wNo,
      entityId
    );

    const weighingRef = db
      .collection("weighings")
      .doc(wDocId);

    const stageRef = db
      .collection("stageResults")
      .doc(stageDocId);

    const canonicalTeamRef = stageRef
      .collection("teams")
      .doc(entityId);

    const legacyTeamId = norm(
      team.legacyTeamId
    );

    const legacyTeamRef =
      legacyTeamId &&
      legacyTeamId !== entityId
        ? stageRef
            .collection("teams")
            .doc(legacyTeamId)
        : null;

    // Транзакція не допускає втрати
    // інших зважувань при одночасних записах.
    await db.runTransaction(async tx => {
      const [
        stageSnap,
        canonicalSnap,
        legacySnap,
        settingsSnap,
        competitionSnap
      ] = await Promise.all([
        tx.get(stageRef),
        tx.get(canonicalTeamRef),
        legacyTeamRef
          ? tx.get(legacyTeamRef)
          : Promise.resolve(null),
        tx.get(db.collection("settings").doc("app")),
        tx.get(db.collection("competitions").doc(compId))
      ]);

      const stageData = stageSnap.exists
        ? stageSnap.data() || {}
        : {};

      const settings = settingsSnap.data() || {};
      const explicit = norm(settings.activeKey || settings.activeStageResultsId);
      const currentComp = norm(settings.activeCompetitionId || settings.activeCompetition || settings.competitionId);
      const currentStage = norm(settings.activeStageId || settings.stageId || "stage-1");
      const isActive = explicit ? explicit === stageDocId :
        currentComp === compId && currentStage === stageKey;
      if (!isActive || settings.liveClosed === true || stageData.archived === true ||
          stageData.archivePending === true) {
        throw new Error("Етап уже змінено, закрито або архівується. Онови дані перед збереженням.");
      }

      if (!competitionSnap.exists) throw new Error("Змагання більше не існує. Дані не змінено.");
      const venue = stageVenue(competitionSnap.data() || {}, stageKey, stageData);
      if (venue.configured && rawLake.lakeId && rawLake.lakeId !== venue.configured) {
        throw new Error("Водойму етапу змінено. Онови таблицю перед зважуванням.");
      }
      const lake = { ...rawLake, lakeId: venue.configured || rawLake.lakeId || venue.fallback };

      const oldTeam =
        canonicalSnap.exists
          ? canonicalSnap.data() || {}
          : legacySnap?.exists
            ? legacySnap.data() || {}
            : {};

      const weighings = {
        ...(oldTeam.weighings || {})
      };

      weighings[wKey] = weighingSlot(stats);

      const totals = calculateAllWeighings(
        weighings
      );

      const common = {
        ...identity,

        zone: team.zone,
        sector: team.sector,

        drawZone: team.zone,
        drawSector: team.sector,
        drawKey: team.drawKey,

        ...lake
      };

      const weighingPayload = {
        compId,
        stageId: stageKey,

        competitionType:
          currentCompetitionKind,

        ...common,

        weighNo: wNo,

        weights: stats.fish,

        weightsKg: stats.fish.map(
          f => num(f.kg)
        ),

        fishCount: stats.count,
        totalWeightKg: stats.total,

        bigFishKg: stats.bigFish,
        bigCarpKg: stats.bigCarp,
        bigAmurKg: stats.bigAmur,

        carpCount: stats.carpCount,
        amurCount: stats.amurCount,

        carpWeightKg: stats.carpWeight,
        amurWeightKg: stats.amurWeight,

        status: "submitted",
        source: "admin-weigh",

        updatedAt: timestamp(),
        updatedBy: currentUid()
      };

      tx.set(
        weighingRef,
        weighingPayload,
        { merge: true }
      );

      tx.set(
        canonicalTeamRef,
        {
          compId,
          stageId: stageKey,

          competitionType:
            currentCompetitionKind,

          ...common,

          weighings,
          sums: totals.sums,

          totalWeight: totals.totalWeight,
          bigFish: totals.bigFish,
          bigCarp: totals.bigCarp,
          bigAmur: totals.bigAmur,

          totalCount: totals.totalCount,
          carpCount: totals.carpCount,
          amurCount: totals.amurCount,

          carpWeight: totals.carpWeight,
          amurWeight: totals.amurWeight,

          updatedAt: timestamp(),
          updatedBy: currentUid()
        },
        { merge: true }
      );

      const teamsArr = Array.isArray(
        stageData.teams
      )
        ? stageData.teams.slice()
        : [];

      const index = teamsArr.findIndex(
        row => stageArrayRowMatches(row, team)
      );

      const rowObj = {
        ...common,

        w1: liveWSlot(weighings.W1),
        w2: liveWSlot(weighings.W2),
        w3: liveWSlot(weighings.W3),
        w4: liveWSlot(weighings.W4),
        w5: liveWSlot(weighings.W5),
        w6: liveWSlot(weighings.W6),

        totalWeight: totals.totalWeight,
        bigFish: totals.bigFish,
        bigCarp: totals.bigCarp,
        bigAmur: totals.bigAmur,

        totalCount: totals.totalCount,
        carpCount: totals.carpCount,
        amurCount: totals.amurCount,

        carpWeight: totals.carpWeight,
        amurWeight: totals.amurWeight,

        total: totals.totalCount
      };

      if (index >= 0) {
        teamsArr[index] = {
          ...teamsArr[index],
          ...rowObj
        };
      } else {
        teamsArr.push(rowObj);
      }

      tx.set(
        stageRef,
        {
          compId,
          stageId: stageKey,
          ...(lake.lakeId ? { lakeId: lake.lakeId } : {}),

          competitionType:
            currentCompetitionKind,

          entryType:
            currentEntryType,

          stageName:
            stageData.stageName ||
            stageData.name ||
            stageDocId,

          teams: teamsArr,

          archived: false,
          isLive: true,
          isActive: true,

          updatedAt: timestamp()
        },
        { merge: true }
      );
    });

    return {
      ...stats,
      lakeSectorNumber: rawLake.lakeSectorNumber
    };
  }

  // =====================================================
  // LOAD TABLES
  // =====================================================

  async function loadTables({ syncSolo = false } = {}) {
    if (!stageSelect || !wSelect) return;

    if (!canReplaceWeighingTable()) return;
    clearWeighingTable();
    const requestId = tableLoadId;
    const stageValue = stageSelect.value;
    const { compId, stageKey } = parseStageValue(stageValue);
    const wKey = wSelect.value;
    const isCurrent = () => requestId === tableLoadId &&
      stageSelect.value === stageValue && wSelect.value === wKey;

    if (!compId || !stageKey) {
      setMsg(
        "Немає активного етапу.",
        false
      );
      return;
    }

    setMsg("Завантажую зважування…");
    setDbg("");

    try {
      setDrawGate(false);
      await assertOpenWeighStage(compId, stageKey);
      if (!isCurrent()) return;
      const info = await getCompetitionInfo(
        compId,
        true
      );

      configureCompetitionModeUI(info.kind);

      currentEntryType =
        resolveCompetitionEntryType(
          info.data,
          stageKey
        );

      if (isSoloMode()) {
        userNameCache.clear();
      }

      const teams =
        await loadTeamsFromRegistrations(
          compId,
          stageKey,
          { fresh: true }
        );

      if (!isCurrent()) return;

      currentTeams = teams;

      if (!teams.length) {
        if (zonesWrap) zonesWrap.innerHTML = "";

        if (archiveSection) {
          archiveSection.style.display = "none";
        }

        setDrawGate(false, true);
        setMsg(
          "Поки немає підтверджених учасників із сектором.",
          false
        );

        return;
      }

      if (syncSolo && isSoloMode() && isCurrent()) {
        await syncSoloParticipantsToStageResults(
          compId,
          stageKey,
          teams
        );
      }

      const zones = {
        A: [],
        B: [],
        C: []
      };

      teams.forEach(team => {
        if (zones[team.zone]) {
          zones[team.zone].push(team);
        }
      });

      const prefetched = await prefetchWeighingRows(
        compId, stageKey, Number(wKey.replace("W", "")), teams
      );
      if (!isCurrent()) return;

      const html = await Promise.all(
        ["A", "B", "C"].map(zone =>
          buildTable(
            zone,
            zones[zone],
            wKey,
            compId,
            stageKey,
            prefetched
          )
        )
      );

      if (!isCurrent()) return;

      if (zonesWrap) {
        zonesWrap.innerHTML = ["A", "B", "C"]
          .map((zone, index) =>
            zoneBlock(
              zone,
              html[index],
              zones[zone].length
            )
          )
          .join("");
      }

      renderedTable = { compId, stageKey, stageValue, wKey };
      setDrawGate(true);
      if (archiveSection) {
        archiveSection.style.display = "block";
      }

      const mapped = teams.filter(
        t => t.lakeSectorNumber !== null
      ).length;

      const unmapped = teams.length - mapped;

      setMsg(
        `✅ Таблиці готові. ` +
        `${entityCountLabel(teams.length)}. ` +
        `Фізичних секторів прив'язано: ${mapped}.` +
        (
          unmapped
            ? ` Не прив'язано: ${unmapped}.`
            : ""
        ),
        unmapped === 0
      );

      showCompetitionModeHint();

    } catch (error) {
      if (!isCurrent()) return;
      console.error(error);

      setMsg(
        "Помилка завантаження: " +
        error.message,
        false
      );

      setDbg(String(error));
    }
  }

  // =====================================================
  // TABLE EVENTS
  // =====================================================

  if (zonesWrap) {
    zonesWrap.addEventListener(
      "input",
      event => {
        if (!event.target.matches(
          "input[data-fish]"
        )) {
          return;
        }

        const tr = event.target.closest(
          "tr[data-entity]"
        );

        if (tr) {
          dirtyWeighingRows.add(tr);
          recalcRowSum(tr);
        }
      }
    );

    zonesWrap.addEventListener(
      "change",
      event => {
        if (!event.target.matches(
          "input[data-amur], input[data-sturgeon]"
        )) {
          return;
        }

        const line = event.target.closest(
          "[data-fish-line]"
        );

        const tr = event.target.closest(
          "tr[data-entity]"
        );

        if (line) {
          const amur = line.querySelector("input[data-amur]");
          const sturgeon = line.querySelector("input[data-sturgeon]");
          if (event.target.checked) {
            (event.target === amur ? sturgeon : amur).checked = false;
          }
          line.classList.toggle("fishLine-amur", amur.checked);
        }

        if (tr) {
          dirtyWeighingRows.add(tr);
          recalcRowSum(tr);
        }
      }
    );

    zonesWrap.addEventListener(
      "click",
      async event => {
        const plus = event.target.closest(
          "[data-plus]"
        );

        const save = event.target.closest(
          "[data-save]"
        );

        if (!plus && !save) return;

        const tr = event.target.closest(
          "tr[data-entity]"
        );

        if (!tr) return;

        if (plus) {
          const wrap = tr.querySelector(
            ".fishWrap"
          );

          if (!wrap) return;

          wrap.querySelector(".muted")?.remove();

          const holder = document.createElement(
            "div"
          );

          holder.innerHTML = fishInputHTML(
            null
          ).trim();

          const line = holder.firstElementChild;

          wrap.insertBefore(
            line,
            wrap.querySelector("[data-plus]")
          );

          line.querySelector(
            "input[data-fish]"
          )?.focus();

          dirtyWeighingRows.add(tr);
          recalcRowSum(tr);
          return;
        }

        if (operationBusy || save.disabled) {
          return;
        }

        const table = renderedTable;
        if (!table || !zonesWrap.contains(tr) ||
            stageSelect.value !== table.stageValue || wSelect.value !== table.wKey) {
          setMsg("Для цього номера спершу завантаж таблицю.", false);
          return;
        }
        const { compId, stageKey, wKey } = table;

        const entityId = tr.getAttribute(
          "data-entity"
        );

        const team = currentTeams.find(
          item => entityIdOf(item) === entityId
        );

        const statusEl = tr.querySelector(
          "[data-status]"
        );

        if (!team) {
          if (statusEl) {
            statusEl.textContent =
              "❌ Учасника не знайдено";
          }
          return;
        }

        rowSavesInFlight++;
        const editable = [...tr.querySelectorAll("input, button")].filter(el => !el.disabled);
        for (const el of editable) el.disabled = true;
        save.disabled = true;

        if (statusEl) {
          statusEl.textContent = "Зберігаю…";
        }

        try {
          const result = await saveTeam(
            compId,
            stageKey,
            wKey,
            team,
            collectFish(tr)
          );
          dirtyWeighingRows.delete(tr);

          if (statusEl) {
            statusEl.innerHTML = `
              <span class="ok">✅ Збережено</span><br>
              BF короп: ${result.bigCarp.toFixed(3)}<br>
              BF амур: ${result.bigAmur.toFixed(3)}
            `;
          }

          const badge = tr.querySelector(
            ".source-badge"
          );

          if (badge) {
            badge.className =
              "source-badge source-admin";

            badge.textContent = "адмін";
          }

          setMsg(
            `✅ Зважування збережено. ` +
            lakeSectorLabel(team),
            true
          );

          setDbg(
            weighingDocId(
              compId,
              stageKey,
              Number(wKey.replace("W", "")),
              entityId
            )
          );

        } catch (error) {
          console.error(error);

          if (statusEl) {
            statusEl.textContent =
              "❌ Помилка збереження";
          }

          setMsg(
            error.message,
            false
          );

        } finally {
          rowSavesInFlight--;
          for (const el of editable) el.disabled = false;
          save.disabled = false;
        }
      }
    );
  }

  // =====================================================
  // ARCHIVE HELPERS
  // =====================================================

  function archiveRowFromStageTeam(
    team,
    fallbackId = ""
  ) {
    const t = team || {};

    const entryType = normLower(
      t.entryType
    ) === ENTRY_SOLO
      ? ENTRY_SOLO
      : ENTRY_TEAM;

    const entityId = norm(
      t.entityId ||
      (
        entryType === ENTRY_SOLO
          ? t.uid
          : t.teamId
      ) ||
      fallbackId
    );

    const identity =
      entryType === ENTRY_SOLO
        ? {
            entryType,
            entityId,
            uid: norm(t.uid || entityId),
            participantName: norm(
              t.participantName ||
              t.displayName ||
              "Учасник"
            ),
            teamId: null
          }
        : {
            entryType,
            entityId,
            teamId: norm(t.teamId || entityId)
          };

    const weighings = t.weighings || {};

    const slot = index => {
      const fromWeighings = weighings[
        `W${index}`
      ];

      if (fromWeighings) {
        const fish = fromWeighings.fish ?? fromWeighings.weights;
        return {
          ...liveWSlot(fromWeighings),
          ...(Array.isArray(fish) ? { fish } : {})
        };
      }

      const legacy = t[`w${index}`] || {};

      return {
        c: num(
          firstDefined(
            legacy.c,
            legacy.count
          )
        ),

        w: num(
          firstDefined(
            legacy.w,
            legacy.total
          )
        ),

        bigCarp: num(legacy.bigCarp),
        bigAmur: num(legacy.bigAmur)
      };
    };

    return {
      ...identity,

      team:
        entryType === ENTRY_SOLO
          ? norm(
              t.participantName ||
              t.displayName ||
              "Учасник"
            )
          : norm(
              t.team ||
              t.teamName ||
              "—"
            ),

      zone: norm(
        t.zone || t.drawZone
      ),

      sector: norm(
        firstDefined(
          t.sector,
          t.drawSector
        )
      ),

      drawZone: norm(
        t.drawZone || t.zone
      ),

      drawSector: norm(
        firstDefined(
          t.drawSector,
          t.sector
        )
      ),

      drawKey: norm(
        t.drawKey ||
        drawKeyOf(
          t.drawZone || t.zone,
          firstDefined(
            t.drawSector,
            t.sector
          )
        )
      ),

      ...lakeFields(t),

      w1: slot(1),
      w2: slot(2),
      w3: slot(3),
      w4: slot(4),
      w5: slot(5),
      w6: slot(6),

      totalWeight: num(t.totalWeight),
      bigFish: num(t.bigFish),
      bigCarp: num(t.bigCarp),
      bigAmur: num(t.bigAmur),

      totalCount: num(
        firstDefined(
          t.totalCount,
          t.total
        )
      ),

      carpCount: num(t.carpCount),
      amurCount: num(t.amurCount),

      carpWeight: num(t.carpWeight),
      amurWeight: num(t.amurWeight)
    };
  }

  async function buildArchiveTeamsFromWeighings(
    compId,
    stageKey
  ) {
    const snap = await db
      .collection("weighings")
      .where("compId", "==", compId)
      .where("stageId", "==", stageKey)
      .get();

    const byEntity = new Map();

    snap.forEach(doc => {
      const w = doc.data() || {};

      const entryType =
        normLower(w.entryType) === ENTRY_SOLO
          ? ENTRY_SOLO
          : ENTRY_TEAM;

      const entityId = norm(
        w.entityId ||
        (
          entryType === ENTRY_SOLO
            ? w.uid
            : w.teamId
        )
      );

      if (!entityId) return;

      const weighNo = Number(w.weighNo);

      if (![1, 2, 3, 4, 5, 6].includes(weighNo)) {
        return;
      }

      const old = byEntity.get(entityId) || {
        ...archiveRowFromStageTeam({
          ...w,
          entryType,
          entityId,
          totalWeight: 0,
          totalCount: 0
        }),

        totalWeight: 0,
        bigFish: 0,
        bigCarp: 0,
        bigAmur: 0,

        totalCount: 0,
        carpCount: 0,
        amurCount: 0,

        carpWeight: 0,
        amurWeight: 0
      };

      const rawFish = w.weights || w.fish || w.weightsKg || [];
      const stats = fishStats(rawFish);
      if (rawFish.some(item => !recordedSpecies(item))) old.speciesSourceIncomplete = true;

      old[`w${weighNo}`] = {
        c: stats.count,
        w: stats.total,
        bigCarp: stats.bigCarp,
        bigAmur: stats.bigAmur,
        fish: rawFish.map(item => typeof item === "object" && item ? {
          kg: fishKg(item), fishType: recordedSpecies(item)
        } : fishKg(item))
      };

      old.totalWeight += stats.total;
      old.totalCount += stats.count;

      old.bigFish = Math.max(
        old.bigFish,
        stats.bigFish
      );

      old.bigCarp = Math.max(
        old.bigCarp,
        stats.bigCarp
      );

      old.bigAmur = Math.max(
        old.bigAmur,
        stats.bigAmur
      );

      old.carpCount += stats.carpCount;
      old.amurCount += stats.amurCount;

      old.carpWeight += stats.carpWeight;
      old.amurWeight += stats.amurWeight;

      byEntity.set(entityId, old);
    });

    return [...byEntity.values()];
  }

  async function enrichArchiveWithLakeSectors(
    rows,
    compId,
    stageKey,
    seasonYear,
    competition,
    venue
  ) {

    // Canonical physical-sector data are already stamped at weighing time.
    // A second mapping/registration round trip is needed only for legacy rows.
    if (venue.configured && rows.every(row =>
      recordedLake(row) === venue.configured &&
      validLakeSectorNumber(row?.lakeSectorNumber, venue.configured) !== null)) {
      return rows;
    }

    const stageDocId = stageResultsId(
      compId,
      stageKey
    );

    const map = await loadSectorMap(
      seasonYear,
      stageDocId,
      true
    );

    checkMapVenue(map, venue);

    const registrationRows =
      currentTeams.length
        ? currentTeams
        : await loadTeamsFromRegistrations(
            compId,
            stageKey
          );

    const byEntity = new Map();
    const byDrawKey = new Map();

    registrationRows.forEach(team => {
      byEntity.set(entityIdOf(team), team);
      byDrawKey.set(team.drawKey, team);
    });

    const enriched = rows.map(row => {
      const entityId = norm(
        row.entityId ||
        row.teamId ||
        row.uid
      );

      const drawKey = norm(
        row.drawKey ||
        drawKeyOf(row.zone, row.sector)
      );

      const registration =
        byEntity.get(entityId) ||
        byDrawKey.get(drawKey) ||
        null;

      const source = validLakeSectorNumber(row.lakeSectorNumber, row.lakeId || venue.configured) !== null ? row : (registration || row);
      const lake = resolveLakeSector(
        source,
        competition,
        map,
        row.zone,
        row.sector,
        venue
      );

      return {
        ...row,

        drawZone: row.drawZone || row.zone,
        drawSector: row.drawSector || row.sector,
        drawKey,

        ...lakeFields(lake)
      };
    });

    checkDuplicatePhysicalSectors(enriched);

    return enriched;
  }

  function calculateStandings(rows) {
    const sorted = rows.slice().sort((a, b) => {
      if (b.totalWeight !== a.totalWeight) {
        return b.totalWeight - a.totalWeight;
      }

      if (b.bigFish !== a.bigFish) {
        return b.bigFish - a.bigFish;
      }

      return b.totalCount - a.totalCount;
    });

    // Загальне місце зберігаємо окремо.
    const zoneCounters = new Map();

    sorted.forEach(row => {
      const zone = norm(row.zone);

      if (!zoneCounters.has(zone)) {
        zoneCounters.set(zone, []);
      }

      zoneCounters.get(zone).push(row);
    });

    const zonePlaces = new Map();

    zoneCounters.forEach((zoneRows, zone) => {
      zoneRows
        .slice()
        .sort((a, b) => {
          if (b.totalWeight !== a.totalWeight) {
            return b.totalWeight - a.totalWeight;
          }

          if (b.bigFish !== a.bigFish) {
            return b.bigFish - a.bigFish;
          }

          return b.totalCount - a.totalCount;
        })
        .forEach((row, index) => {
          zonePlaces.set(
            `${zone}/${row.entityId}`,
            index + 1
          );
        });
    });

    return sorted.map((row, index) => {
      const zonePlace = zonePlaces.get(
        `${row.zone}/${row.entityId}`
      ) || index + 1;

      return {
        ...row,

        place: index + 1,
        overallPlace: index + 1,

        zonePlace,

        // Для звичайних етапів бали
        // визначаються місцем у зоні.
        points: zonePlace
      };
    });
  }

  function isFinalStage(
    competition,
    stageKey
  ) {
    const event = findCompetitionEvent(
      competition,
      stageKey
    );

    const text = normLower(
      `${stageKey} ` +
      `${event?.title || ""} ` +
      `${event?.name || ""}`
    );

    return (
      event?.isFinal === true ||
      text.includes("final") ||
      text.includes("фінал")
    );
  }

  // =====================================================
  // SEASON RATING
  // =====================================================

  function archiveRevision(data) {
    const stamp = data?.updatedAt;
    return stamp && Number.isInteger(stamp.seconds)
      ? `${stamp.seconds}:${stamp.nanoseconds ?? 0}`
      : String(stamp ?? "");
  }

  async function rebuildSeasonRatingFromArchive(seasonYear) {
    const yearRef = db.collection("seasonResults").doc(seasonYear);
    for (let attempt = 0; attempt < 4; attempt++) {
      const marker = await yearRef.get({ source: "server" });
      const generation = marker.data()?.archiveGeneration ?? 0;
      const snap = await yearRef.collection("stages").get({ source: "server" });
      const rating = await calculateAndPublishSeasonRating(seasonYear, yearRef, generation, snap, marker.data()?.seasonRankingScope);
      if (rating) return rating;
    }
    throw new Error("Архів змінюється в іншому вікні. Повтори публікацію рейтингу.");
  }

  async function calculateAndPublishSeasonRating(seasonYear, yearRef, generation, snap, scope) {
    const byTeam = new Map();
    const archivedStages = [];

    for (const stageDoc of snap.docs) {
      const stage = stageDoc.data() || {};

      const compId = norm(stage.compId);
      if (scope?.compId && compId !== scope.compId) continue;

      let kind = detectCompetitionKind(
        compId,
        {
          type: stage.competitionType
        }
      );

      if (kind === "unknown" && compId) {
        const info = await getCompetitionInfo(
          compId
        );

        kind = info.kind;
      }

      if (kind !== "season") continue;

      const stageDocId = stageDoc.id;

      archivedStages.push({
        stageDocId,
        compId,
        stageId: stage.stageId || "",
        stageName:
          stage.stageName || stageDocId,

        competitionType: "season",
        isFinal: stage.isFinal === true,

        archivedAt: stage.archivedAt || null
      });

      const rows = Array.isArray(
        stage.standings
      )
        ? stage.standings
        : [];

      rows.forEach(row => {
        const teamId = norm(row.teamId);

        if (!teamId) return;

        const old = byTeam.get(teamId) || {
          teamId,
          team: norm(row.team) || "—",
          stages: {}
        };

        old.team = norm(row.team) || old.team;

        old.stages[stageDocId] = {
          stageDocId,
          isFinal: stage.isFinal === true,

          compId,
          stageId: stage.stageId || "",
          stageName:
            stage.stageName || stageDocId,

          place: num(row.place),

          zonePlace: num(
            firstDefined(
              row.zonePlace,
              row.points,
              row.place
            )
          ),

          overallPlace: num(
            firstDefined(
              row.overallPlace,
              row.place
            )
          ),

          points: num(
            firstDefined(
              scope?.config && stage.isFinal === true ? row.zonePlace : row.points,
              row.points,
              row.place
            )
          ),

          totalWeight: num(row.totalWeight),
          bigFish: num(row.bigFish),
          bigCarp: num(row.bigCarp),
          bigAmur: num(row.bigAmur),

          totalCount: num(row.totalCount)
        };

        byTeam.set(teamId, old);
      });
    }

    const teams = [...byTeam.values()]
      .map(team => {
        const stages = Object.values(
          team.stages
        );

        const qualifyingStages = scope?.config ? stages.filter(s => !s.isFinal) : stages;
        const sortedPoints = qualifyingStages.map(s => num(s.points));
        const bestCount = scope?.config?.qualifyingBestCount ?? 2;
        if (scope?.config) {
          const regularCount = archivedStages.filter(s => !s.isFinal).length;
          while (sortedPoints.length < regularCount) sortedPoints.push(8);
        }
        sortedPoints.sort((a, b) => a - b);
        const best = sortedPoints.slice(0, bestCount);
        const ratingPoints = best.reduce((sum, value) => sum + value, 0) +
          (!scope?.config && best.length === 1 ? 8 : 0);

        return {
          ...team,

          played: stages.length,

          totalPoints: ratingPoints,

          totalWeight: stages.reduce(
            (sum, s) =>
              sum + num(s.totalWeight),
            0
          ),

          bigFish: Math.max(
            0,
            ...stages.map(s => num(s.bigFish))
          ),

          bigCarp: Math.max(
            0,
            ...stages.map(s => num(s.bigCarp))
          ),

          bigAmur: Math.max(
            0,
            ...stages.map(s => num(s.bigAmur))
          ),

          totalCount: stages.reduce(
            (sum, s) =>
              sum + num(s.totalCount),
            0
          )
        };
      })
      .sort((a, b) => {
        if (a.totalPoints !== b.totalPoints) {
          return a.totalPoints - b.totalPoints;
        }

        if (a.totalWeight !== b.totalWeight) {
          return b.totalWeight - a.totalWeight;
        }

        return b.bigFish - a.bigFish;
      })
      .map((team, index) => ({
        ...team,
        seasonPlace: index + 1
      }));

    const ratingRef = db.collection("seasonRating").doc(seasonYear);
    const published = await db.runTransaction(async tx => {
      const [marker, current] = await Promise.all([tx.get(yearRef), tx.get(ratingRef)]);
      if (current.data()?.archived === true) {
        throw new Error("Рейтинг цього сезону вже закрито. Архівний рейтинг не перезаписано.");
      }
      if ((marker.data()?.archiveGeneration ?? 0) !== generation) return false;
      tx.set(ratingRef, {
        seasonYear,
        source: "seasonResults",
        sourceArchiveGeneration: generation,
        ...(scope?.config ? {
          seasonRankingConfig: scope.config,
          competitionId: scope.compId
        } : {}),
        archivedStages,
        teams,
        updatedAt: timestamp()
      }, { merge: true });
      return true;
    });
    if (!published) return null;

    return {
      teamsCount: teams.length,
      stagesCount: archivedStages.length
    };
  }

  // =====================================================
  // ARCHIVE
  // =====================================================

  async function archiveStage() {
    if (operationBusy) return;

    const { compId, stageKey } =
      parseStageValue(stageSelect.value);

    const seasonYear = norm(
      seasonYearInp?.value ||
      currentStageYear
    );

    if (!compId || !stageKey) {
      setArchiveMsg(
        "Немає активного етапу.",
        false
      );
      return;
    }

    if (!seasonYear) {
      setArchiveMsg(
        "Укажи рік сезону.",
        false
      );
      return;
    }

    const info = await getCompetitionInfo(
      compId,
      true
    );

    configureCompetitionModeUI(info.kind);

    if (info.kind !== "season") {
      setArchiveMsg(
        "Архівація дозволена тільки для сезонних змагань.",
        false
      );
      return;
    }

    const competitionYear = norm(info.data.year || info.data.seasonYear);
    if (!/^(19|20)\d{2}$/.test(seasonYear) ||
        (competitionYear && competitionYear !== seasonYear)) {
      setArchiveMsg("Рік архіву має збігатися з роком змагання.", false);
      return;
    }

    const stageDocId = stageResultsId(
      compId,
      stageKey
    );

    if (!confirm(
      `Архівувати ${stageDocId} у сезон ${seasonYear}?`
    )) {
      return;
    }

    operationBusy = true;
    configureCompetitionModeUI(info.kind);

    try {
      const stageRef = db
        .collection("stageResults")
        .doc(stageDocId);

      setArchiveMsg(
        "STEP 1 — Читаю LIVE…"
      );

      const stageSnap = await stageRef.get({ source: "server" });

      const stageData = stageSnap.exists
        ? stageSnap.data() || {}
        : {};

      const venue = stageVenue(info.data, stageKey, stageData);
      const teamsSnap = await stageRef
        .collection("teams")
        .get({ source: "server" });

      let teamsData = [];

      if (!teamsSnap.empty) {
        teamsData = teamsSnap.docs.map(doc =>
          archiveRowFromStageTeam(
            doc.data(),
            doc.id
          )
        );
      } else if (
        Array.isArray(stageData.teams) &&
        stageData.teams.length
      ) {
        teamsData = stageData.teams.map(
          row => archiveRowFromStageTeam(row)
        );
      }

      if (!teamsData.length) {
        teamsData =
          await buildArchiveTeamsFromWeighings(
            compId,
            stageKey
          );
      }

      if (!teamsData.length) {
        throw new Error(
          "Немає результатів для архівації."
        );
      }

      setArchiveMsg(
        "STEP 2 — Перевіряю фізичні сектори…"
      );

      teamsData =
        await enrichArchiveWithLakeSectors(
          teamsData,
          compId,
          stageKey,
          seasonYear,
          info.data,
          venue
        );
      const lakeId = archiveVenue(teamsData, venue);

      const mapped = teamsData.filter(
        row => row.lakeSectorNumber !== null
      ).length;

      setArchiveMsg(
        "STEP 3 — Розраховую місця…"
      );

      const standings = calculateStandings(
        teamsData
      );

      const finalStage = isFinalStage(
        info.data,
        stageKey
      );

      const rawConfig = info.data.seasonRankingConfig;
      const config = rawConfig &&
        Number.isInteger(rawConfig.qualifyingBestCount) && rawConfig.qualifyingBestCount > 0 &&
        Number.isInteger(rawConfig.finalistCount) && rawConfig.finalistCount > 0
        ? { qualifyingBestCount: rawConfig.qualifyingBestCount, finalistCount: rawConfig.finalistCount }
        : null;
      // Old archived standings keep their existing convention. Configured
      // tournaments use zone points; overallPlace remains informational.
      if (finalStage && !config) {
        standings.forEach(row => {
          row.points = row.overallPlace;
        });
      }

      const summary = {
        teamsCount: standings.length,

        mappedLakeSectors: mapped,

        totalWeight: standings.reduce(
          (s, t) => s + num(t.totalWeight),
          0
        ),

        maxBigFish: Math.max(
          0,
          ...standings.map(t => num(t.bigFish))
        ),

        maxBigCarp: Math.max(
          0,
          ...standings.map(t => num(t.bigCarp))
        ),

        maxBigAmur: Math.max(
          0,
          ...standings.map(t => num(t.bigAmur))
        ),

        totalCount: standings.reduce(
          (s, t) => s + num(t.totalCount),
          0
        ),

        carpCount: standings.reduce(
          (s, t) => s + num(t.carpCount),
          0
        ),

        amurCount: standings.reduce(
          (s, t) => s + num(t.amurCount),
          0
        )
      };

      const archiveRef = db
        .collection("seasonResults")
        .doc(seasonYear)
        .collection("stages")
        .doc(stageDocId);

      setArchiveMsg(
        "STEP 4 — Записую архів…"
      );

      const yearRef = db.collection("seasonResults").doc(seasonYear);
      const writeId = yearRef.collection("stages").doc().id;
      await db.runTransaction(async tx => {
        const [latest, settings, marker, competition, previousArchive] = await Promise.all([
          tx.get(stageRef), tx.get(db.collection("settings").doc("app")), tx.get(yearRef),
          tx.get(db.collection("competitions").doc(compId)), tx.get(archiveRef)
        ]);
        if (!competition.exists) throw new Error("Змагання більше не існує. Архів не змінено.");
        const currentVenue = stageVenue(competition.data() || {}, stageKey, latest.data() || {});
        if (currentVenue.configured !== venue.configured ||
            (!venue.configured && currentVenue.fallback !== venue.fallback)) {
          throw new Error("Водойму етапу змінено. Онови дані перед архівуванням.");
        }
        if (previousArchive.exists && (!stageData.archivePending || !stageData.archiveWriteId ||
            stageData.archiveWriteId !== previousArchive.data()?.archiveWriteId)) {
          throw new Error("Етап уже є в архіві. Збережений архів не змінено.");
        }
        const boundId = marker.data()?.seasonRankingScope?.compId;
        if (boundId && boundId !== compId) {
          throw new Error("Цей рік уже прив’язаний до іншого турніру. Результати не змішано.");
        }
        const app = settings.data() || {};
        if (norm(app.activeCompetitionId) !== compId || norm(app.activeStageId) !== stageKey ||
            app.liveClosed === true) throw new Error("Цей етап уже не активний.");
        if (latest.exists !== stageSnap.exists ||
            archiveRevision(latest.data()) !== archiveRevision(stageData) ||
            latest.data()?.archiveWriteId !== stageData.archiveWriteId) {
          throw new Error("Результати етапу змінилися. Онови їх перед архівуванням.");
        }
        tx.set(archiveRef,
        {
          seasonYear,
          compId,
          stageId: stageKey,
          stageDocId,

          competitionType: "season",

          stageName:
            stageData.stageName ||
            stageData.name ||
            stageDocId,

          isFinal: finalStage,

          lakeId,
          lakeName: norm(findCompetitionEvent(info.data, stageKey)?.lake?.name ||
            (lakeId === venue.fallback ? info.data.lake?.name || info.data.lakeName : "")),

          standings,
          summary,

          archivedAt: timestamp(),
          archivedBy: currentUid(),

          isArchived: true,
          isActive: false,
          cleanupReady: false,
          archiveWriteId: writeId
        }, { merge: true });
        tx.set(yearRef, {
          archiveGeneration: fb.firestore.FieldValue.increment(1),
          ...(config ? { seasonRankingScope: { compId, config } } : {})
        }, { merge: true });
        tx.set(stageRef, { compId, stageId: stageKey, archivePending: true, archiveWriteId: writeId }, { merge: true });
      });

      setArchiveMsg(
        "STEP 5 — Перераховую рейтинг…"
      );

      const rating =
        await rebuildSeasonRatingFromArchive(
          seasonYear
        );

      setArchiveMsg(
        "STEP 6 — Закриваю архівований LIVE…"
      );

      await db.runTransaction(async tx => {
        const catalogRef = db.collection("stageResults").doc("__season_archive_catalog_v1");
        const lakeRef = lakeId === "lelehivka"
          ? db.collection("stageResults").doc(lakeArchiveSnapshotId) : null;
        const [archived, latest, catalogSnap, lakeSnap] = await Promise.all([
          tx.get(archiveRef), tx.get(stageRef), tx.get(catalogRef), lakeRef ? tx.get(lakeRef) : null
        ]);
        if (archived.data()?.archiveWriteId !== writeId || latest.data()?.archiveWriteId !== writeId) {
          throw new Error("Інший адміністратор оновив архів цього етапу.");
        }
        const savedStage = archived.data();
        const savedSummary = savedStage.summary || {};
        const years = { ...(catalogSnap.data()?.years || {}) };
        const yearEntry = years[seasonYear] || {};
        const stages = (Array.isArray(yearEntry.stages) ? yearEntry.stages : [])
          .filter(stage => stage?.id && stage.id !== stageDocId);
        stages.push({
          id: stageDocId, stageId: stageKey,
          title: savedStage.stageName || stageDocId,
          isFinal: savedStage.isFinal === true,
          teamsCount: num(savedSummary.teamsCount ?? savedStage.standings?.length),
          totalWeight: num(savedSummary.totalWeight),
          maxBigFish: num(savedSummary.maxBigFish)
        });
        years[seasonYear] = { ...yearEntry, stages };
        tx.set(catalogRef, { kind: "season-archive-catalog-v1", years });
        const eventData = findCompetitionEvent(info.data, stageKey) || {};
        await refreshLelehivkaSnapshot(tx, lakeRef, lakeSnap, {
          id: stageDocId, year: seasonYear, title: savedStage.stageName || stageDocId,
          lake: lakeId, seasonal: true, rows: savedStage.standings,
          date: eventData.startAt ?? eventData.startDate ?? eventData.schedule?.startAt
        });
        tx.set(archiveRef, { cleanupReady: true }, { merge: true });
        tx.set(stageRef, {
          competitionType: "season",
          archivePending: false,
          archived: true,
          isLive: false,
          isActive: false,
          archivedAt: timestamp(),
          archivedTo: `seasonResults/${seasonYear}/stages/${stageDocId}`
        }, { merge: true });
      });

      setArchiveMsg(
        `✅ Архів готовий. ` +
        `Команд: ${standings.length}. ` +
        `Фізичних секторів: ${mapped}. ` +
        `Рейтинг: ${rating.teamsCount} команд. ` +
        `Можна очистити LIVE.`,
        true
      );

      setMsg(
        "✅ Етап архівовано.",
        true
      );

    } catch (error) {
      console.error(error);

      setArchiveMsg(
        `❌ Помилка архівування: ${error.message}`,
        false
      );

    } finally {
      operationBusy = false;
      configureCompetitionModeUI(
        currentCompetitionKind
      );
    }
  }

  // =====================================================
  // DELETE
  // =====================================================

  function recordedSpecies(item) {
    if (!item || typeof item !== "object") return "";
    const type = normLower(item.fishType || item.type || (item.isAmur === true ? "amur" : ""));
    return /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,47}$/u.test(type) ? type : "";
  }

  function precomputeSectorSpecies(stage, weighings) {
    const teams = Array.isArray(stage.teams) ? stage.teams : [];
    const group = new Map();
    for (const doc of weighings) {
      const weighing = doc.data();
      if (weighing.status && weighing.status !== "submitted") continue;
      const entity = norm(weighing.entityId || (normLower(weighing.entryType) === "solo"
        ? weighing.uid : weighing.teamId) || weighing.uid);
      const slot = Number(weighing.weighNo);
      if (!entity || !Number.isInteger(slot) || slot < 1 || slot > 6) continue;
      if (!group.has(entity)) group.set(entity, new Map());
      const bySlot = group.get(entity);
      bySlot.set(slot, bySlot.has(slot) ? null : weighing);
    }

    return teams.map(row => {
      const identity = norm(row.entityId || (normLower(row.entryType) === "solo" ? row.uid : row.teamId));
      const slots = group.get(identity);
      if (!slots?.size) return null;
      const counts = new Map();
      let typed = 0;
      let complete = true;
      for (const w of slots.values()) {
        if (!w) { complete = false; continue; }
        const fish = [w.weights, w.fish, w.weightsKg].find(items => Array.isArray(items) && items.length) || [];
        if (num(w.fishCount) !== fish.length && w.fishCount != null) complete = false;
        for (const item of fish) {
          const type = recordedSpecies(item);
          const kg = fishKg(item);
          if (!type || kg <= 0) { complete = false; continue; }
          const old = counts.get(type) || { count: 0, weight: 0, maxKg: 0 };
          old.count++;
          old.weight += kg;
          old.maxKg = Math.max(old.maxKg, kg);
          counts.set(type, old);
          typed++;
        }
      }
      const total = row.totalCount ?? row.fishCount ?? null;
      return {
        complete: complete && Number.isInteger(total) && total === typed &&
          !(total === 0 && num(row.totalWeight ?? row.totalWeightKg) > 0),
        counts: Object.fromEntries(counts)
      };
    });
  }

  function archiveReady(archive, stage, archivePath) {
    if (normLower(archive.competitionType) !== "season" || stage.archivePending === true) return false;
    const closed = stage.archived === true && stage.isLive === false && stage.isActive === false;
    return closed && (archive.cleanupReady === true ||
      (archive.cleanupReady == null && stage.archivedTo === archivePath));
  }

  async function readOneOffArchiveWeighings(compId, stageKey) {
    const pageSize = 250;
    const maxRecords = 6000;
    const query = db.collection("weighings").where("compId", "==", compId)
      .where("stageId", "==", stageKey)
      .orderBy(fb.firestore.FieldPath.documentId());
    const docs = [];
    let cursor = null;
    while (true) {
      // Use one extra record at the bound to distinguish a complete result
      // from an oversized event. Never publish a knowingly partial summary.
      const limit = Math.min(pageSize, maxRecords + 1 - docs.length);
      const page = await (cursor ? query.startAfter(cursor) : query)
        .limit(limit).get({ source: "server" });
      docs.push(...page.docs);
      if (docs.length > maxRecords) {
        throw new Error("Забагато зважувань для безпечного підсумку. LIVE не змінено.");
      }
      if (page.docs.length < limit) return docs;
      cursor = page.docs[page.docs.length - 1];
    }
  }

  const lakeArchiveSnapshotId = "__sector_snapshot_lelehivka_v1";

  async function refreshLelehivkaSnapshot(tx, ref, snap, event) {
    if (!ref || !snap?.exists || snap.data()?.status !== "ready") return;
    try {
      let before = JSON.parse(snap.data().body);
      if (before?.seed === "lelehivka-2026-v1") {
        const response = await fetch("/assets/data/lelehivka-baseline-2026-v1.json");
        if (!response.ok) throw new Error("Lake baseline unavailable");
        before = await response.json();
      }
      const after = window.scSectorHistory?.appendLelehivkaCompact(before, event);
      const body = after ? JSON.stringify(after) : "";
      if (!body || new TextEncoder().encode(body).length > 850000) throw new Error("Snapshot requires rebuild");
      tx.set(ref, { status: "ready", body, updatedAt: timestamp() }, { merge: true });
    } catch (error) {
      console.warn("[Sector Archive] Snapshot update:", error.message);
      tx.set(ref, { status: "stale", updatedAt: timestamp() }, { merge: true });
    }
  }

  async function closeAndAdvanceStage({ compId, stageKey, stageDocId, seasonYear, isSeason }) {
    const appRef = db.collection("settings").doc("app");
    const compRef = db.collection("competitions").doc(compId);
    const results = db.collection("stageResults");
    const stageRef = results.doc(stageDocId);
    const archiveRef = isSeason ? db.collection("seasonResults").doc(seasonYear)
      .collection("stages").doc(stageDocId) : null;

    // A one-off can leave LIVE without deleting its only recorded catches.
    // A seasonal cleanup removes only the temporary projection after archiving.
    let refs = [];
    let deletedWeighings = 0;
    let deletedTeams = 0;
    let oneoffWeights = [];
    let oneoffRevision = null;
    if (isSeason) {
      const [weighings, teams] = await Promise.all([
        db.collection("weighings").where("compId", "==", compId)
          .where("stageId", "==", stageKey).limit(398).get({ source: "server" }),
        stageRef.collection("teams").limit(398).get({ source: "server" })
      ]);
      deletedWeighings = weighings.size;
      deletedTeams = teams.size;
      refs = [...weighings.docs, ...teams.docs].map(doc => doc.ref);
      if (refs.length > 397) {
        throw new Error("Забагато записів для однієї безпечної транзакції. LIVE не змінено.");
      }
    } else {
      // Only once at finish; viewers use the saved compact summary.
      const preparedStage = await stageRef.get({ source: "server" });
      if (!preparedStage.exists || preparedStage.data()?.archived === true) {
        throw new Error("Етап не активний або вже в архіві. LIVE не змінено.");
      }
      oneoffRevision = archiveRevision(preparedStage.data());
      oneoffWeights = await readOneOffArchiveWeighings(compId, stageKey);
    }

    const activated = await db.runTransaction(async tx => {
      const [settings, competition, stage, archive] = await Promise.all([
        tx.get(appRef), tx.get(compRef), tx.get(stageRef),
        archiveRef ? tx.get(archiveRef) : Promise.resolve(null)
      ]);
      const app = settings.data() || {};
      const stageData = stage.data() || {};
      if (!competition.exists || !stage.exists ||
          norm(app.activeCompetitionId) !== compId || norm(app.activeStageId) !== stageKey ||
          app.liveClosed === true) {
        throw new Error("Активний етап уже змінився. LIVE не змінено.");
      }
      if (!isSeason && (stageData.archived === true || stageData.archivePending === true ||
          archiveRevision(stageData) !== oneoffRevision)) {
        throw new Error("Зважування змінилися під час підготовки архіву. Повтори закриття LIVE.");
      }
      if (isSeason && !archiveReady(archive.data() || {}, stageData, archiveRef.path)) {
        throw new Error("Архів і рейтинг не підтверджені. LIVE не змінено.");
      }

      const next = isSeason ? nextStageInfo(competition.data() || {}, stageKey) : null;
      const nextId = next ? stageResultsId(compId, next.key) : "";
      const nextRef = next ? results.doc(nextId) : null;
      const nextSnap = nextRef ? await tx.get(nextRef) : null;
      if (nextSnap?.data()?.archived === true) {
        throw new Error("Наступний етап уже в архіві. LIVE не змінено.");
      }

      if (isSeason) {
        for (const ref of refs) tx.delete(ref);
        tx.delete(stageRef);
      } else {
        const data = competition.data() || {};
        const startAt = data.startAt || data.schedule?.startAt || stageData.startAt || null;
        const configuredYear = norm(data.year || data.seasonYear);
        const date = typeof startAt?.toDate === "function" ? startAt.toDate() : new Date(startAt || NaN);
        const year = /^(19|20)\d{2}$/.test(configuredYear) ? configuredYear :
          new Intl.DateTimeFormat("en", { year: "numeric", timeZone: "Europe/Kyiv" })
            .format(Number.isFinite(date.getTime()) ? date : new Date());
        const lakeId = norm(data.lakeId || data.lake?.id || stageData.lakeId);
        const title = norm(data.name || data.title || stageData.stageName) || "Разові змагання";
        const startDate = Number.isFinite(date.getTime()) ? date.toISOString() : null;
        const yearsRef = results.doc("__oneoff_archive_years_v1");
        const yearRef = results.doc("__oneoff_archive_" + year + "_v1");
        const lakeRef = lakeId === "lelehivka" ? results.doc(lakeArchiveSnapshotId) : null;
        const [yearsSnap, yearSnap, lakeSnap] = await Promise.all([
          tx.get(yearsRef), tx.get(yearRef), lakeRef ? tx.get(lakeRef) : null
        ]);
        const sectorSpecies = precomputeSectorSpecies(stageData, oneoffWeights);
        const sectorRows = (Array.isArray(stageData.teams) ? stageData.teams : []).map((row, index) =>
          sectorSpecies[index] ? { ...row, verifiedSpecies: sectorSpecies[index] } : row);
        await refreshLelehivkaSnapshot(tx, lakeRef, lakeSnap, {
          id: stageDocId, year, title, date: startDate, lake: lakeId, seasonal: false, rows: sectorRows
        });
        const years = new Set((Array.isArray(yearsSnap.data()?.years) ? yearsSnap.data().years : [])
          .filter(value => /^(19|20)\d{2}$/.test(value)));
        years.add(year);
        const events = (Array.isArray(yearSnap.data()?.events) ? yearSnap.data().events : [])
          .filter(item => item?.id && item.id !== stageDocId);
        events.push({ id: stageDocId, title, startDate });
        tx.set(yearsRef, { archiveCatalog: "oneoff-years-v1", years: [...years].sort().reverse() });
        tx.set(yearRef, { archiveCatalog: "oneoff-year-v1", year, events });
        tx.set(stageRef, {
          compId, stageId: stageKey, lakeId, seasonYear: year, competitionType: "oneoff",
          stageName: title, startAt, archived: true, isLive: false, isActive: false, archivedAt: timestamp(),
          sectorSpecies,
          retainedForSectorHistory: /^(19|20)\d{2}$/.test(configuredYear) && Boolean(lakeId),
          publicOneOffArchive: true
        }, { merge: true });
      }
      if (nextRef) {
        tx.set(nextRef, {
          compId, stageId: next.key, stageName: next.title || next.key,
          competitionType: "season", archived: false, isLive: true, isActive: true,
          preparedAt: timestamp(),
          ...(nextSnap.exists ? {} : { teams: [], zones: { A: [], B: [], C: [] } })
        }, { merge: true });
      }

      tx.set(appRef, {
        activeCompetitionId: next ? compId : "",
        activeCompetition: "", competitionId: "", stageId: "",
        activeStageId: next?.key || "", activeKey: nextId, activeStageResultsId: nextId,
        activeStageTitle: next?.title || next?.key || "",
        liveClosed: !next, liveClosedAt: next ? null : timestamp(),
        liveClosedFrom: stageDocId,
        previousCompetitionId: compId, previousStageId: stageKey,
        previousStageResultsId: stageDocId, updatedAt: timestamp()
      }, { merge: true });
      return next ? { title: next.title || next.key, stageDocId: nextId } : null;
    });

    return { activated, deletedWeighings, deletedTeams };
  }

  async function clearLiveStage() {
    if (operationBusy) return;

    const { compId, stageKey } =
      parseStageValue(stageSelect.value);

    const seasonYear = norm(
      seasonYearInp?.value ||
      currentStageYear
    );

    if (!compId || !stageKey) {
      setArchiveMsg(
        "Немає активного етапу.",
        false
      );
      return;
    }

    const info = await getCompetitionInfo(
      compId,
      true
    );

    configureCompetitionModeUI(info.kind);

    if (info.kind === "unknown") {
      setArchiveMsg(
        "Невідомий тип змагання. Очищення заблоковано.",
        false
      );
      return;
    }

    const isSeason = info.kind === "season";
    const isOneoff = info.kind === "oneoff";

    const stageDocId = stageResultsId(
      compId,
      stageKey
    );

    if (isSeason && !seasonYear) {
      setArchiveMsg("Укажи рік сезону.", false);
      return;
    }

    const confirmText = isSeason
      ? (
          `Очистити LIVE ${stageDocId}?\n\n` +
          `Архів сезону залишиться.\n` +
          `Рейтинг сезону залишиться.\n\n` +
          `Після очищення активується наступний етап.`
        )
      : (
          `Завершити одиночне змагання ${stageDocId}?\n\n` +
          `Публічний LIVE буде закрито, зважування та результати залишаться.\n` +
          `Сезонний рейтинг не зміниться.`
        );

    if (!confirm(confirmText)) return;

    operationBusy = true;
    configureCompetitionModeUI(info.kind);

    try {
      const { activated, deletedWeighings, deletedTeams } =
        await closeAndAdvanceStage({ compId, stageKey, stageDocId, seasonYear, isSeason });

      ++tableLoadId;

      currentTeams = [];

      if (zonesWrap) {
        zonesWrap.innerHTML = "";
      }

      if (archiveSection) {
        archiveSection.style.display = "none";
      }

      await loadStages();

      setArchiveMsg(
        `✅ LIVE очищено. ` +
        `Зважувань: ${deletedWeighings}. ` +
        `Записів команд: ${deletedTeams}. ` +
        (
          isOneoff
            ? "Одиночне змагання закрито. Результати збережено."
            : activated
              ? `Активовано: ${activated.title}.`
              : "Наступного етапу немає."
        ),
        true
      );

      setMsg(
        "✅ Очищення завершено.",
        true
      );

      setDbg("");

    } catch (error) {
      console.error(error);

      setArchiveMsg(
        "❌ Помилка очищення: " +
        error.message,
        false
      );

    } finally {
      operationBusy = false;
      configureCompetitionModeUI(
        currentCompetitionKind
      );
    }
  }

  // =====================================================
  // INIT
  // =====================================================

  async function init() {
    if (!auth || !db || !fb) {
      setMsg(
        "Firebase не ініціалізувався.",
        false
      );
      return;
    }

    auth.onAuthStateChanged(async user => {
      if (!user) {
        setMsg(
          "Увійди як адміністратор.",
          false
        );
        return;
      }

      let allowed = false;

      try {
        allowed = await requireAdmin(user);
      } catch (error) {
        console.error(error);

        setMsg(
          "Помилка перевірки прав адміністратора.",
          false
        );

        return;
      }

      if (!allowed) {
        setMsg(
          "Доступ заборонено.",
          false
        );
        return;
      }

      await loadStages();

      const btnReloadStages = $(
        "btnReloadStages"
      );

      const btnLoadTables = $(
        "btnLoadTables"
      );

      if (btnReloadStages) {
        btnReloadStages.onclick = async () => {
          if (!canReplaceWeighingTable()) return;
          clearWeighingTable();
          competitionInfoCache.clear();
          userNameCache.clear();
          sectorMapCache.clear();

          await loadStages();
          if (stageSelect?.value) await loadTables();
        };
      }

      if (btnLoadTables) {
        btnLoadTables.onclick = () => loadTables({ syncSolo: true });
      }
      if (wSelect) {
        wSelect.onchange = () => loadTables();
      }

      if (btnArchive) {
        btnArchive.onclick = archiveStage;
      }

      if (btnClearLive) {
        btnClearLive.onclick = clearLiveStage;
      }

      // Opening or switching the weighed round only loads its data.
      if (stageSelect?.value && wSelect) await loadTables();
    });
  }

  init();

})();
