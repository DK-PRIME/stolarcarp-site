(() => {
  "use strict";

  const defaultLake = "lelehivka";
  const knownLakes = new Map([
    ["lelehivka", "Лелехівка"], ["prystan", "Пристань"], ["bounty", "Баунті"],
    ["dobrohostiv", "Доброгостів"], ["trofeina_dolyna", "Трофейна Долина"],
    ["korelychi", "Кореличі"], ["prylbychi", "Прилбичі · Trident Lake"], ["edelveys", "Едельвейс"]
  ]);
  // Розстановка Фіналу 2026 підтверджена картою і протоколом.
  // Команда C5 не з’явилася, фізичний сектор №25 пустував.
  const final2026Sectors = new Map([
    ["A1", 3], ["A2", 4], ["A3", 5], ["A4", 6], ["A5", 7], ["A6", 8],
    ["B1", 10], ["B2", 11], ["B3", 12], ["B4", 13], ["B5", 14], ["B6", 19],
    ["C1", 21], ["C2", 22], ["C3", 23], ["C4", 24], ["C5", 25], ["C6", 26]
  ]);
  const POINTS = [
    [1, 84.54, 13.14], [2, 80.24, 13.58],
    [3, 74.78, 14.03], [4, 70.30, 14.32],
    [5, 65.73, 14.32], [6, 60.98, 14.62],
    [7, 56.32, 14.32], [8, 51.30, 14.77],
    [9, 47.00, 14.62], [10, 42.79, 14.47],
    [11, 38.49, 15.07], [12, 34.54, 15.07],
    [13, 30.06, 14.77], [14, 25.49, 14.32],
    [15, 20.83, 13.88], [16, 16.80, 13.58],
    [17, 16.80, 66.03], [18, 21.19, 71.16],
    [19, 25.40, 77.40], [20, 29.17, 81.78],
    [21, 36.00, 81.70], [22, 63.22, 81.85],
    [23, 67.79, 82.00], [24, 72.36, 81.85],
    [25, 76.93, 82.00], [26, 81.50, 81.85]
  ];

  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);

    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map(key => [key, canonical(value[key])])
      );
    }

    return value ?? null;
  }

  async function fingerprint(value) {
    if (!window.crypto?.subtle) {
      throw new Error(
        "Для перевірки архіву потрібне HTTPS-з'єднання."
      );
    }

    const bytes = new TextEncoder().encode(
      JSON.stringify(canonical(value))
    );

    const hash = await window.crypto.subtle.digest(
      "SHA-256",
      bytes
    );

    return Array.from(
      new Uint8Array(hash),
      byte => byte.toString(16).padStart(2, "0")
    ).join("");
  }

  const clean = value => String(value ?? "").trim();
  const sectorNumber = (value, allowZero = false) => {
    if (typeof value === "boolean" || !clean(value)) return null;
    const number = Number(clean(value));
    return Number.isInteger(number) && number >= (allowZero ? 0 : 1) && number <= 9999
      ? number : null;
  };
  const weightFormat = new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 3 });

  function formatMetric(value, formatter = weightFormat) {
    return value == null ? "—" : formatter.format(value);
  }

  function metric(value) {
    if (typeof value === "boolean" || !clean(value)) return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  }

  function average(values) {
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  }

  function tournamentAverage(rows) {
    const weights = rows.map(row => metric(row?.totalWeight ?? row?.totalWeightKg));
    return weights.includes(null) ? null : average(weights);
  }

  function sectorRating(comparisons) {
    return comparisons.length >= 2
      ? comparisons.reduce((sum, difference) => sum + difference, 0) / (comparisons.length + 2)
      : null;
  }

  function addFishWeightSample(totals, weight, fish) {
    if (Number.isSafeInteger(fish) && fish > 0 && weight > 0) {
      totals.pairedWeight = (totals.pairedWeight || 0) + weight;
      totals.pairedFish = (totals.pairedFish || 0) + fish;
    }
  }

  function averageFishWeight(totals) {
    return totals.pairedFish > 0 ? totals.pairedWeight / totals.pairedFish : null;
  }

  function summarize(entries) {
    const count = entries.length;
    const weights = entries.map(({ row }) => metric(row.totalWeight ?? row.totalWeightKg));
    const comparable = entries.flatMap((entry, index) =>
      entry.average > 0 && weights[index] !== null
        ? [Math.min(2, weights[index] / entry.average - 1)] : []
    );
    const known = values => values.filter(value => value !== null);
    const places = known(entries.map(entry => entry.zonePlace ?? null)).filter(place => place > 0);
    const bigFish = known(entries.map(({ row }) => metric(row.bigFish ?? row.bigFishKg)));
    const prizes = places.filter(place => place <= 3).length;
    const paired = {};
    entries.forEach(({ row }, i) => addFishWeightSample(paired, weights[i], metric(row.totalCount ?? row.fishCount)));
    return {
      count,
      rating: sectorRating(comparable),
      weight: average(known(weights)),
      averageFishWeight: averageFishWeight(paired),
      fish: average(known(entries.map(({ row }) => metric(row.totalCount ?? row.fishCount)))),
      podium: places.length ? prizes / places.length : null,
      prizes,
      knownPlaces: places.length,
      bigFish: bigFish.some(weight => weight > 0) ? Math.max(...bigFish) : null
    };
  }

  function teamPerformance(entries) {
    const teamName = row => clean(row.teamName || row.team);
    const teamId = row => clean(row.teamId);
    const teamKey = row => teamId(row) ? `id:${teamId(row)}` :
      teamName(row) ? `name:${teamName(row).toLocaleLowerCase("uk")}` : "";
    const teams = new Map();
    const starts = entries.flatMap(entry => {
      const weight = metric(entry.row.totalWeight ?? entry.row.totalWeightKg);
      const key = teamKey(entry.row);
      const name = teamName(entry.row);
      if (!key || !name || entry.row.entryType === "solo") return [];
      if (!teams.has(key)) teams.set(key, { name, total: new Set(), hard: [], medium: [], strong: [], overall: [], results: new Map() });
      teams.get(key).total.add(entry.tournament);
      return entry.number != null && weight !== null && entry.average > 0
        ? [{ ...entry, key, name, ratio: weight / entry.average }]
        : [];
    });

    const bySector = new Map();
    for (const start of starts) {
      if (!bySector.has(start.number)) bySector.set(start.number, []);
      bySector.get(start.number).push(start);
    }

    const byYear = new Map();
    for (const entry of entries) {
      if (entry.number == null) continue;
      if (!byYear.has(entry.year)) byYear.set(entry.year, new Map());
      const sectors = byYear.get(entry.year);
      if (!sectors.has(entry.number)) sectors.set(entry.number, []);
      sectors.get(entry.number).push(entry);
    }
    const tiers = new Map();
    for (const [year, sectors] of byYear) {
      const ranked = [...sectors].map(([number, records]) => ({ number, ...summarize(records) }))
        .sort((a, b) => (b.rating ?? -Infinity) - (a.rating ?? -Infinity) || a.number - b.number);
      const edge = Math.floor(ranked.length / 3);
      ranked.forEach((sector, index) => {
        if (sector.rating === null) return;
        tiers.set(`${year}:${sector.number}`, index < edge ? "strong" :
          index >= ranked.length - edge ? "hard" : "medium");
      });
    }

    for (const start of entries) {
      const key = teamKey(start.row);
      const team = teams.get(key);
      if (!team || start.row.entryType === "solo" || team.results.has(start.tournament)) continue;
      const weight = metric(start.row.totalWeight ?? start.row.totalWeightKg);
      const tier = tiers.get(`${start.year}:${start.number}`);
      const reference = (bySector.get(start.number) || []).filter(other =>
        other.tournament !== start.tournament && other.key !== key &&
        other.name.toLocaleLowerCase("uk") !== team.name.toLocaleLowerCase("uk"));
      const baseline = average(reference.map(other => other.ratio));
      const expected = start.average > 0 ? start.average * (baseline > 0 ? baseline : 1) : null;
      const score = expected && weight !== null ? weight / expected - 1 : null;
      const result = { ...start, tier, weight, expected, score, place: start.zonePlace,
        usedFieldAverage: expected !== null && !(baseline > 0) };
      team.results.set(start.tournament, result);
      team.overall.push(result);
      if (tier) team[tier].push(result);
    }

    const summarizeStarts = group => ({
      count: group.length,
      evaluated: group.filter(start => start.score !== null).length,
      score: average(group.flatMap(start => start.score === null ? [] : [start.score])),
      place: average(group.flatMap(start => start.place > 0 ? [start.place] : []))
    });

    return [...teams.values()].map(({ name, total, hard, medium, strong, overall, results }) => ({
      name, total: total.size, hard: summarizeStarts(hard), medium: summarizeStarts(medium),
      strong: summarizeStarts(strong), results: [...results.values()],
      overall: summarizeStarts(overall)
    })).sort((a, b) => Number(b.overall.evaluated > 0) - Number(a.overall.evaluated > 0) ||
      b.overall.score - a.overall.score || a.name.localeCompare(b.name, "uk"));
  }

  function drawKey(row) {
    const latin = value => clean(value).toUpperCase()
      .replace(/[АВС]/g, letter => ({ А: "A", В: "B", С: "C" })[letter]);
    const zone = latin(row.drawZone || row.zone);
    const value = latin(row.drawKey || row.drawSector || row.sector).replace(/[\s_-]/g, "");
    const match = /^([ABC]?)(\d+)$/.exec(value);
    if (!match || (zone && match[1] && zone !== match[1])) return "";
    const prefix = match[1] || zone;
    const number = Number(match[2]);
    return /^[ABC]$/.test(prefix) && number > 0 ? prefix + number : "";
  }

  function zonePlaces(rows) {
    const groups = new Map();
    for (const row of rows) {
      if (!row) continue;
      const zone = drawKey(row)[0];
      if (!zone) continue;
      if (!groups.has(zone)) groups.set(zone, []);
      groups.get(zone).push(row);
    }

    const places = new Map();
    const value = (row, primary, alternate) => metric(row[primary] ?? row[alternate]) ?? 0;
    const name = row => clean(row.team || row.teamName || row.participantName);
    for (const group of groups.values()) {
      group.sort((a, b) =>
        value(b, "totalWeight", "totalWeightKg") - value(a, "totalWeight", "totalWeightKg") ||
        value(b, "bigFish", "bigFishKg") - value(a, "bigFish", "bigFishKg") ||
        value(b, "totalCount", "fishCount") - value(a, "totalCount", "fishCount") ||
        name(a).localeCompare(name(b), "uk")
      );
      group.forEach((row, index) => {
        const saved = metric(row.zonePlace);
        places.set(row, Number.isInteger(saved) && saved > 0 && saved <= group.length ? saved : index + 1);
      });
    }
    return places;
  }

  function resultCells(table, values) {
    const headings = table.tHead.rows[0].cells;
    return values.map((value, index) => {
      const cell = element("td", value);
      cell.dataset.label = headings[index].textContent.trim();
      return cell;
    });
  }

  function element(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const fishTypes = { carp: "Короп", amur: "Амур", sturgeon: "Осетер" };
  const speciesLabel = type => Object.hasOwn(fishTypes, type) ? fishTypes[type] : type;
  const speciesKey = value => {
    const key = clean(value).toLowerCase();
    return key && /^[a-zа-яіїєґ0-9][a-zа-яіїєґ0-9 _-]{0,39}$/u.test(key) &&
      !["unknown", "невідомий", "не визначено"].includes(key) ? key : "";
  };
  const calendar = new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit"
  });
  const clock = new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });
  function asDate(value) {
    if (!value) return null;
    const date = value.toDate ? value.toDate() : new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }

  function stageTitle(item) {
    const { data, id } = item;
    const title = clean(item.title || data.stageName || data.title);
    if (item.isFinal || data.isFinal || /(?:^|__)final$/i.test(id)) return "Фінал";
    const technical = /^(?:.*__)?stage[-_\s]*(\d+)$/i;
    const stage = title.match(technical) || clean(data.stageId).match(technical) || id.match(technical);
    return title && !technical.test(title) ? title : stage ? `Етап ${Number(stage[1])}` : "Змагання";
  }

  function individualFish(row) {
    const fish = [];
    for (let index = 1; index <= 6; index++) {
      const slot = row["w" + index];
      const source = [slot?.fish, slot?.weights, slot?.fishKg].find(items => Array.isArray(items) && items.length) || [];
      for (const item of source) {
        const kg = metric(typeof item === "object" ? item?.kg : item);
        if (!kg) continue;
        const type = speciesKey(item?.fishType || item?.type || (item?.isAmur === true ? "amur" : ""));
        fish.push({ kg, type,
          caughtAt: asDate(item?.caughtAt), slot: "W" + index });
      }
    }
    return fish;
  }

  function fishCount(value) {
    const n = metric(value);
    return Number.isInteger(n) ? n : null;
  }

  // Treat species counts separately from total catch. Missing data are not zeros.
  function speciesObservation(row, fish = individualFish(row), requestedType) {
    const types = [...new Set([...Object.keys(fishTypes), ...fish.map(item => item.type).filter(Boolean), ...(requestedType ? [requestedType] : [])])];
    const total = fishCount(row.totalCount ?? row.fishCount);
    const weights = metric(row.totalWeight ?? row.totalWeightKg);
    const verified = row.verifiedSpecies;
    if (verified && typeof verified === "object") {
      const compactTypes = [...new Set([...types, ...Object.keys(verified.counts || {}).map(speciesKey).filter(Boolean)])];
      const raw = Object.entries(verified.counts || {});
      const observed = compactTypes.map(type => {
        const values = raw.filter(([label]) => speciesKey(label) === type).map(([, value]) => value);
        return [type, values.reduce((sum, value) => sum + (fishCount(value?.count) ?? 0), 0),
          values.reduce((sum, value) => sum + (metric(value?.weight) ?? 0), 0)];
      });
      const identified = observed.reduce((sum, [, count]) => sum + count, 0);
      const exact = verified.complete === true && total !== null && identified === total;
      return { exact: Object.fromEntries(observed.map(([type, count]) => [type, exact ? count : null])),
        exactWeight: Object.fromEntries(observed.map(([type,, kg]) => [type, exact ? kg : null])),
        total, unknown: total != null && total >= identified ? total - identified : null };
    }
    const individual = Object.fromEntries(types.map(type => [type, fish.filter(item => item.type === type).length]));
    const declared = Object.fromEntries(types.map(type => [type,
      row.speciesSourceIncomplete === true ? null : fishCount(row[type + "Count"])]));
    const counts = Object.fromEntries(types.map(type => [type, Math.max(declared[type] ?? 0, individual[type])]));
    const identified = Object.values(counts).reduce((sum, count) => sum + count, 0);
    // Complete explicit fish records take precedence over legacy aggregates that
    // grouped a separately recorded species into another species total.
    if (total !== null && total > 0 && fish.length === total && fish.every(item => item.type)) {
      return { exact: individual, total, unknown: 0,
        exactWeight: Object.fromEntries(types.map(type => [type,
          fish.filter(item => item.type === type).reduce((sum, item) => sum + item.kg, 0)])) };
    }
    const contradictory = types.some(type => declared[type] !== null && declared[type] < individual[type]) ||
      (total !== null && (identified > total || fish.length > total || (total === 0 && weights > 0)));
    const complete = !contradictory && total !== null && total === identified;
    const exact = Object.fromEntries(types.map(type => [type,
      !contradictory && (complete || declared[type] !== null) ? counts[type] : null]));
    const exactWeight = Object.fromEntries(types.map(type => {
      const measured = fish.filter(item => item.type === type).reduce((sum, item) => sum + item.kg, 0);
      const recorded = metric(row[type + "WeightKg"] ?? row[type + "Weight"]);
      const count = exact[type];
      const weight = count === null ? null : count === 0 ? 0 :
        individual[type] === count ? measured : recorded > 0 ? recorded : null;
      return [type, weight];
    }));
    return { exact, exactWeight, total, unknown: contradictory ? null :
      total === null ? fish.filter(item => !item.type).length : total - identified };
  }

  const speciesCache = new WeakMap();
  function cachedObservation(entry, type) {
    if (!speciesCache.has(entry)) speciesCache.set(entry, {
      fish: individualFish(entry.row), observations: new Map()
    });
    const cached = speciesCache.get(entry);
    if (!cached.observations.has(type)) {
      cached.observations.set(type, speciesObservation(entry.row, cached.fish, type));
    }
    return cached.observations.get(type);
  }

  function speciesMetrics(entries, type) {
    const result = { count: 0, starts: 0, catches: 0, weight: 0, weightStarts: 0,
      shareCount: 0, shareTotal: 0, shareStarts: 0 };
    for (const entry of entries) {
      const { exact, exactWeight, total } = cachedObservation(entry, type);
      const count = exact[type];
      if (count === null) continue;
      result.count += count;
      result.starts++;
      result.catches += Number(count > 0);
      if (exactWeight[type] !== null) {
        result.weight += exactWeight[type];
        result.weightStarts++;
      }
      if (total !== null) {
        result.shareCount += count;
        result.shareTotal += total;
        result.shareStarts++;
      }
    }
    return result;
  }

  function sectorSummary(entries) {
    const weights = [];
    const places = [];
    const counts = { carp: 0, amur: 0, sturgeon: 0 };
    const coverage = { carp: 0, amur: 0, sturgeon: 0 };
    let unknown = 0;
    let weighedFish = 0;
    let fishWeight = 0;
    for (const { row, fish, zonePlace } of entries) {
      const weight = metric(row.totalWeight ?? row.totalWeightKg);
      if (weight !== null) weights.push(weight);
      if (zonePlace > 0) places.push(zonePlace);
      const { exact, total, unknown: unidentified } = speciesObservation(row, fish);
      for (const type of Object.keys(counts)) {
        if (exact[type] !== null) {
          counts[type] += exact[type];
          coverage[type]++;
        }
      }
      unknown += unidentified ?? 0;
      if (total > 0 && weight > 0) {
        weighedFish += total;
        fishWeight += weight;
      }
    }
    const place = average(places);
    return { weights, counts, unknown, coverage, averageFishWeight: weighedFish ? fishWeight / weighedFish : null,
      place: place === null ? null : Math.trunc(place * 100) / 100 };
  }

  function calculateSpeciesRanking(entries, type) {
    const sectors = new Map();
    const fieldCounts = new Map();
    const results = [];
    for (const entry of entries) {
      const count = cachedObservation(entry, type).exact[type];
      if (!sectors.has(entry.number)) {
        sectors.set(entry.number, { number: entry.number, used: 0, known: 0, catches: 0, fish: 0, entries: [], comparisons: [] });
      }
      const sector = sectors.get(entry.number);
      sector.used++;
      sector.entries.push(entry);
      if (count === null) continue;
      if (!fieldCounts.has(entry.tournament)) fieldCounts.set(entry.tournament, []);
      fieldCounts.get(entry.tournament).push(count);
      results.push({ sector, tournament: entry.tournament, count });
      sector.known++;
      sector.catches += Number(count > 0);
      sector.fish += count;
    }
    const fieldAverages = new Map([...fieldCounts].map(([tournament, counts]) =>
      [tournament, counts.length >= 2 ? average(counts) : null]));
    for (const { sector, tournament, count } of results) {
      const baseline = fieldAverages.get(tournament);
      if (baseline > 0) sector.comparisons.push(Math.min(2, count / baseline - 1));
    }
    return [...sectors.values()].map(row => ({
      ...row, metrics: speciesMetrics(row.entries, type), rating: sectorRating(row.comparisons)
    })).sort((a, b) => (b.rating ?? -Infinity) - (a.rating ?? -Infinity) ||
      b.known - a.known || b.fish - a.fish || a.number - b.number);

  }

  function preparePeriods(history, tournaments) {
    const years = [...new Set(["", ...tournaments.map(item => item.year)])];
    return Object.fromEntries(years.map(year => {
      const entries = history.filter(entry => !year || entry.year === year);
      const numbers = [...new Set(entries.map(entry => entry.number))].sort((a, b) => a - b);
      const standard = numbers.map(number => ({ number, ...summarize(entries.filter(entry => entry.number === number)) }));
      const ranked = standard.filter(row => row.rating !== null)
        .sort((a, b) => b.rating - a.rating || a.number - b.number);
      ranked.forEach((row, index) => row.rank = row.rating === ranked[index - 1]?.rating
        ? ranked[index - 1].rank : index + 1);
      const types = new Set([...Object.keys(fishTypes),
        ...entries.flatMap(entry => Object.keys(cachedObservation(entry).exact))]);
      const bySpecies = Object.fromEntries([...types].map(type => [type,
        calculateSpeciesRanking(entries, type).map(({ entries, comparisons, ...row }) => row)]));
      return [year || "all", { standard, bySpecies }];
    }));
  }

  function appendLelehivkaArchive(snapshot, event) {
    if (snapshot?.schema !== 1 || snapshot.lake !== defaultLake ||
        !Array.isArray(snapshot.history) || !Array.isArray(snapshot.unlinkedTeamStarts) ||
        !Array.isArray(snapshot.tournaments) || !Array.isArray(event.rows) ||
        !/^(19|20)\d{2}$/.test(event.year) || !event.id || !event.title || event.lake !== defaultLake) {
      return null;
    }
    const entries = event.rows.filter(row => row && !["empty", "absent", "unknown"].includes(row.participation));
    const used = new Set();
    for (const row of entries) {
      const number = sectorNumber(row.lakeSectorNumber);
      if (!number || used.has(number) || (row.lakeId && row.lakeId !== defaultLake)) return null;
      used.add(number);
    }
    const kind = event.seasonal ? "season" : "history";
    const keyId = event.seasonal ? event.id : "live-" + event.id;
    const tournament = kind + ":" + event.year + ":" + keyId;
    const averageWeight = tournamentAverage(entries);
    const places = event.seasonal ? zonePlaces(entries) : null;
    const history = snapshot.history.filter(entry => entry.tournament !== tournament);
    const unlinkedTeamStarts = snapshot.unlinkedTeamStarts.filter(entry => entry.tournament !== tournament);
    const tournaments = snapshot.tournaments.filter(entry => entry.id !== tournament);
    if (snapshot.history.some(entry => entry.tournament === tournament) &&
        !snapshot.tournaments.some(entry => entry.id === tournament)) return null;
    const numericField = /^(?:totalWeight(?:Kg)?|totalCount|fishCount|big(?:Fish|Carp|Amur|Sturgeon)(?:Kg)?|(?:carp|amur|sturgeon)(?:Count|Weight(?:Kg)?))$/;
    const stringFields = ["team", "teamName", "participantName", "teamId", "entryType"];
    const date = asDate(event.date);
    for (const row of entries) {
      const safe = Object.fromEntries(Object.entries(row).filter(([key, value]) =>
        (stringFields.includes(key) && typeof value === "string") ||
        (numericField.test(key) && Number.isFinite(value))));
      if (row.speciesSourceIncomplete === true) safe.speciesSourceIncomplete = true;
      if (row.verifiedSpecies?.counts && typeof row.verifiedSpecies.counts === "object") safe.verifiedSpecies = {
        complete: row.verifiedSpecies.complete === true,
        counts: Object.fromEntries(Object.entries(row.verifiedSpecies.counts)
          .filter(([type, item]) => speciesKey(type) && Number.isInteger(item?.count) &&
            Number.isFinite(item?.weight) && item.count >= 0 && item.weight >= 0)
          .map(([type, item]) => [type, { count: item.count, weight: item.weight,
            ...(item.count > 0 && item.maxKg > 0 && item.maxKg <= item.weight && Number.isFinite(item.maxKg) ? { maxKg: item.maxKg } : {}) }]))
      };
      for (const fish of individualFish(row)) {
        const slot = fish.slot.toLowerCase();
        (safe[slot] ||= { fish: [] }).fish.push({ kg: fish.kg, fishType: fish.type, caughtAt: fish.caughtAt });
      }
      history.push({
        number: sectorNumber(row.lakeSectorNumber), row: safe, key: drawKey(row), tournament,
        year: event.year, title: event.title, date, average: averageWeight,
        zonePlace: event.seasonal ? places.get(row) ?? null : metric(row.zonePlace)
      });
    }
    tournaments.push({ id: tournament, year: event.year, title: event.title });
    return { schema: 1, lake: defaultLake, limited: snapshot.limited === true,
      history, unlinkedTeamStarts, tournaments, periods: preparePeriods(history, tournaments) };
  }

  // A species record needs an individual weight and a recorded species, not
  // a generic Big Fish value, a species total, or a guessed type.
  function addSpeciesMaxima(target, row) {
    function record(type, kg) {
      if (!Object.hasOwn(fishTypes, type)) return;
      const grams = Math.round(kg * 1000);
      if (Number.isSafeInteger(grams) && grams > (target[type] || 0)) target[type] = grams;
    }
    for (const fish of individualFish(row)) record(fish.type, fish.kg);
    if (row.speciesSourceIncomplete !== true) {
      for (const [type, key] of Object.entries({carp: "bigCarp", amur: "bigAmur", sturgeon: "bigSturgeon"})) {
        if (fishCount(row[type + "Count"]) > 0) record(type, metric(row[key] ?? row[key + "Kg"]));
      }
    }
    for (const [type, value] of Object.entries(row.verifiedSpecies?.counts || {})) {
      if (value?.count > 0 && Number.isFinite(value.maxKg) && value.maxKg > 0 && value.maxKg <= value.weight) record(type, value.maxKg);
    }
  }

  function recordLeaders(sectors) {
    const records = {};
    for (const [number, weights] of Object.entries(sectors)) {
      for (const type of Object.keys(fishTypes)) {
        const grams = weights?.[type];
        if (!Number.isSafeInteger(grams) || grams <= 0) continue;
        if (!records[type] || grams > records[type].grams) records[type] = { grams, sectors: [Number(number)] };
        else if (grams === records[type].grams) records[type].sectors.push(Number(number));
      }
    }
    for (const record of Object.values(records)) record.sectors.sort((a, b) => a - b);
    return records;
  }

  function readySectorPeriod(data) {
    return { standard: readySectorRows(data), records: recordLeaders(Object.fromEntries(
      Object.entries(data).map(([number, value]) => [number, value.speciesMaxGrams])
    )) };
  }

  function addSectorContribution(target, entry) {
    const number = sectorNumber(entry.number);
    if (!number) return;
    const row = entry.row || {};
    const value = target[number] ||= {
      count: 0, weightSum: 0, weightN: 0, fishSum: 0, fishN: 0,
      prizes: 0, knownPlaces: 0, maxBigFish: 0, cmpSum: 0, cmpN: 0
    };
    value.count++;
    addSpeciesMaxima(value.speciesMaxGrams ||= {}, row);
    const weight = metric(row.totalWeight ?? row.totalWeightKg);
    const fish = metric(row.totalCount ?? row.fishCount);
    addFishWeightSample(value, weight, fish);
    const big = metric(row.bigFish ?? row.bigFishKg);
    if (weight !== null) {
      value.weightSum += weight;
      value.weightN++;
    }
    if (fish !== null) {
      value.fishSum += fish;
      value.fishN++;
    }
    if (entry.zonePlace > 0) {
      value.knownPlaces++;
      if (entry.zonePlace <= 3) value.prizes++;
    }
    if (big > value.maxBigFish) value.maxBigFish = big;
    if (weight !== null && entry.average > 0) {
      value.cmpSum += Math.min(2, weight / entry.average - 1);
      value.cmpN++;
    }
  }

  function readySectorRows(acc) {
    const rows = Object.entries(acc).map(([number, a]) => ({
      number: Number(number), count: a.count,
      rating: a.cmpN >= 2 ? a.cmpSum / (a.cmpN + 2) : null,
      weight: a.weightN ? a.weightSum / a.weightN : null,
      averageFishWeight: averageFishWeight(a),
      fish: a.fishN ? a.fishSum / a.fishN : null,
      podium: a.knownPlaces ? a.prizes / a.knownPlaces : null,
      prizes: a.prizes, knownPlaces: a.knownPlaces,
      bigFish: a.maxBigFish || null
    }));
    const ranked = rows.filter(row => row.rating !== null)
      .sort((a, b) => b.rating - a.rating || a.number - b.number);
    ranked.forEach((row, i) => row.rank = row.rating === ranked[i - 1]?.rating ? ranked[i - 1].rank : i + 1);
    return rows;
  }

  function compactLakeSnapshot(snapshot) {
    if (snapshot?.schema !== 1 || snapshot.lake !== defaultLake ||
        !Array.isArray(snapshot.history) || !Array.isArray(snapshot.tournaments)) return null;
    const acc = { all: {} };
    for (const entry of snapshot.history) {
      if (!/^(19|20)\d{2}$/.test(entry.year)) return null;
      addSectorContribution(acc.all, entry);
      addSectorContribution(acc[entry.year] ||= {}, entry);
    }
    const tournaments = snapshot.tournaments.map(row => ({ id: row.id, year: row.year, title: row.title }));
    if (tournaments.some(row => !row.id || !/^(19|20)\d{2}$/.test(row.year))) return null;
    return { schema: 2, lake: defaultLake, limited: snapshot.limited === true, acc, tournaments,
      periods: Object.fromEntries(Object.entries(acc).map(([year, data]) => [year, readySectorPeriod(data)])) };
  }

  function appendLelehivkaCompact(snapshot, event) {
    const previous = snapshot?.schema === 1 ? compactLakeSnapshot(snapshot) : snapshot;
    if (previous?.schema !== 2 || previous.lake !== defaultLake || !previous.acc?.all ||
        !Array.isArray(previous.tournaments) || !previous.periods?.all) return null;
    const addition = appendLelehivkaArchive({
      schema: 1, lake: defaultLake, limited: false,
      history: [], unlinkedTeamStarts: [], tournaments: []
    }, event);
    if (!addition) return null;
    const tournament = addition.tournaments[0];
    if (previous.tournaments.some(row => row.id === tournament.id)) return previous;
    const acc = {
      ...previous.acc,
      all: JSON.parse(JSON.stringify(previous.acc.all)),
      [event.year]: JSON.parse(JSON.stringify(previous.acc[event.year] || {}))
    };
    for (const entry of addition.history) {
      addSectorContribution(acc.all, entry);
      addSectorContribution(acc[event.year], entry);
    }
    return { ...previous, acc, tournaments: [...previous.tournaments, tournament],
      periods: { ...previous.periods,
        all: readySectorPeriod(acc.all),
        [event.year]: readySectorPeriod(acc[event.year]) } };
  }

  function create({ root, db, year, preset }) {
    const buttons = new Map();
    const stageSectors = new Map();
    const history = [];
    const unlinkedTeamStarts = [];
    const lakeParam = new URLSearchParams(location.search).get("lake") || "";
    const lake = /^[a-z0-9][a-z0-9_-]{0,79}$/i.test(lakeParam) ? lakeParam : defaultLake;
    const physicalSector = value => sectorNumber(value, lake === "trofeina_dolyna");
    const lakeSelect = root.querySelector("#sectorHistoryLake");
    const lakeTitle = root.querySelector(".sector-view-title");
    const lakeSummary = root.querySelector("#sector-history");
    const lakeNames = new Map(knownLakes);
    const discovered = new Map();
    const mapList = root.querySelector("[data-sector-button-list]");
    const mapNote = root.querySelector("[data-sector-map-note]");
    const mapTitle = root.querySelector("[data-sector-map-title]");
    const tourList = root.querySelector("[data-lake-tournaments]");
    const registerLake = (id, name) => {
      if (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(id)) return;
      if (id !== defaultLake && name && !knownLakes.has(id)) lakeNames.set(id, clean(name));
      else if (!lakeNames.has(id)) lakeNames.set(id, id);
    };
    function refreshLakes() {
      lakeSelect.replaceChildren(...[...lakeNames].map(([id, name]) => {
        const option = element("option", name);
        option.value = id;
        return option;
      }));
      lakeSelect.value = lake;
      const name = lakeNames.get(lake) || lake;
      lakeTitle.textContent = "Статистика секторів · " + name;
      lakeSummary.textContent = "Статистика водойм · " + name;
      root.querySelector("[data-sector-ranking]").setAttribute("aria-label", "Порівняння секторів · " + name);
    }
    registerLake(lake);
    refreshLakes();
    lakeSelect.addEventListener("change", () => {
      const url = new URL(location.href);
      url.searchParams.set("view", "sectors");
      url.searchParams.set("lake", lakeSelect.value);
      url.searchParams.delete("sector");
      url.hash = "";
      location.assign(url);
    });
    const fullLink = root.querySelector(".sector-full-link");
    if (fullLink && lake !== defaultLake) {
      const url = new URL(fullLink.href, location.href);
      url.searchParams.set("lake", lake);
      fullLink.href = url.href;
    }
    let seasonStages;
    const stageLoads = new Map();
    const competitionLoads = new Map();

    async function tournamentDate(data) {
      const start = record => asDate(record?.startAt ?? record?.startDate ?? record?.schedule?.startAt);
      const direct = start(data);
      if (direct || !data.compId || !data.stageId) return direct;
      if (!competitionLoads.has(data.compId)) {
        competitionLoads.set(data.compId, db.collection("competitions").doc(data.compId)
          .get().then(snapshot => snapshot.data()).catch(() => null));
      }
      const competition = await competitionLoads.get(data.compId);
      const events = Array.isArray(competition?.events) ? competition.events : [];
      const event = events.find((item, index) =>
        (item.key || item.stageId || item.id || `stage-${index + 1}`) === data.stageId);
      return start(event) || (events.length <= 1 ? start(competition) : null);
    }
    let selected = physicalSector(new URLSearchParams(location.search).get("sector")) ?? (lake === "trofeina_dolyna" ? 0 : 1);
    let pending = false;
    let started = false;
    let limited = Boolean(preset?.limited ?? db?.limited);
    let selectedYear = year;
    let discovering = false;
    const yearSelect = root.querySelector("#sectorHistoryYear");
    const scopedHistory = () => history.filter(entry => !selectedYear || entry.year === selectedYear);
    const compact = preset?.schema === 2;
    const openDetails = number => {
      const url = new URL(location.href);
      url.searchParams.set("lakeSnapshot", "0");
      if (selectedYear) url.searchParams.set("year", selectedYear);
      else url.searchParams.delete("year");
      if (number != null) url.searchParams.set("sector", number);
      location.assign(url);
    };
    const period = () => selectedYear ? `за ${selectedYear} рік` : "за всі роки";

    const map = root.querySelector(".sector-map");
    if (lake !== defaultLake) {
      map.closest(".sector-map-scroll").hidden = true;
      mapNote.hidden = false;
      mapTitle.textContent = "Сектори водойми";
    }
    const heading = root.querySelector("[data-sector-heading]");
    const status = root.querySelector("[data-sector-status]");
    const table = root.querySelector("[data-sector-results]");
    const results = table.querySelector("tbody");
    const ranking = root.querySelector("[data-sector-ranking]");
    const coverage = root.querySelector("[data-sector-coverage]");
    if (lake === defaultLake) {
      const lastHeader = ranking.querySelector('[data-sort="count"]');
      lastHeader.dataset.sort = "averageFishWeight";
      lastHeader.setAttribute("aria-label", "Середня вага однієї риби, кг");
      lastHeader.querySelector("span").textContent = "Середня вага";
      const compactLabel = lastHeader.querySelector("small");
      compactLabel.textContent = "СЕР/В";
      compactLabel.style.fontSize = "0.8em";
    }
    const sortButtons = [...ranking.querySelectorAll("[data-sort]")];
    const percent = new Intl.NumberFormat("uk-UA", {
      style: "percent", maximumFractionDigits: 0, signDisplay: "exceptZero"
    });
    let sort = "rating";
    let ascending = false;
    let stats = [];
    const mobileSort = root.querySelector("[data-sector-sort]");
    for (const button of sortButtons) {
      const option = element("option", button.querySelector("span").textContent.trim());
      option.value = button.dataset.sort;
      mobileSort.append(option);
    }
    mobileSort.value = sort;
    mobileSort.addEventListener("change", () => {
      sort = mobileSort.value;
      ascending = sort === "number";
      renderRanking();
    });

    for (const button of sortButtons) {
      button.addEventListener("click", () => {
        const next = button.dataset.sort;
        ascending = next === sort ? !ascending : next === "number";
        sort = next;
        mobileSort.value = next;
        renderRanking();
      });
    }

    function renderRanking() {
      for (const button of sortButtons) {
        const header = button.closest("th");
        if (button.dataset.sort === sort) {
          header.setAttribute("aria-sort", ascending ? "ascending" : "descending");
        } else {
          header.removeAttribute("aria-sort");
        }
      }

      const sorted = [...stats].sort((a, b) => {
        if (a[sort] == null) return b[sort] == null ? a.number - b.number : 1;
        if (b[sort] == null) return -1;
        return (ascending ? a[sort] - b[sort] : b[sort] - a[sort]) || a.number - b.number;
      });
      const bestWeight = Math.max(0, ...stats.map(stat => stat.weight ?? 0));
      const bestFish = Math.max(0, ...stats.map(stat => stat.bigFish ?? 0));
      ranking.hidden = !sorted.length;
      ranking.querySelector("tbody").replaceChildren(...sorted.map(stat => {
        const tr = element("tr");
        const sectorCell = element("th");
        sectorCell.scope = "row";
        const button = element("button", stat.number);
        button.type = "button";
        button.setAttribute("aria-label", "Сектор " + stat.number);
        button.addEventListener("click", () => {
          select(stat.number);
          heading.focus();
          heading.scrollIntoView({ block: "nearest" });
        });
        sectorCell.append(button);
        const rankCell = element("td", stat.rank || "—");
        if (stat.rank && stat.rank <= 3) rankCell.dataset.podiumRank = stat.rank;
        tr.append(rankCell, sectorCell);
        const values = [
          formatMetric(stat.rating, percent),
          formatMetric(stat.weight), formatMetric(stat.fish),
          stat.knownPlaces ? `${stat.prizes} / ${stat.knownPlaces}` : "—",
          formatMetric(stat.bigFish), lake === defaultLake ? formatMetric(stat.averageFishWeight) : stat.count
        ];
        const highlights = [
          stat.rank === 1 ? "Лідер рейтингу" : "",
          bestWeight > 0 && stat.weight === bestWeight ? "Найвищий середній улов" : "",
          "", "",
          bestFish > 0 && stat.bigFish === bestFish ? "Найбільша риба" : ""
        ];
        values.forEach((value, index) => {
          const cell = element("td", value);
          if (highlights[index]) {
            cell.className = "sector-record";
            cell.title = highlights[index];
            cell.setAttribute("aria-label", `${highlights[index]}: ${value}`);
          }
          tr.append(cell);
        });
        return tr;
      }));
    }

    function renderTeamPerformance(entries) {
      const table = root.querySelector("[data-team-performance]");
      const teams = teamPerformance(entries);
      const placeFormat = new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 2 });
      const status = root.querySelector("[data-team-performance-status]");
      const rankedCount = teams.filter(team => team.overall.evaluated).length;
      status.textContent = teams.length ? `Команд з оцінкою: ${rankedCount} із ${teams.length}`
        : "Немає командних стартів в архіві.";
      table.hidden = !teams.length;
      let rank = 0;
      table.tBodies[0].replaceChildren(...teams.flatMap((team, index) => {
        const tr = element("tr");
        if (team.overall.score !== teams[index - 1]?.overall.score) rank = index + 1;
        const name = element("th");
        const toggle = element("button", (team.overall.evaluated ? `${rank}. ` : "") + team.name);
        toggle.type = "button";
        toggle.setAttribute("aria-expanded", "false");
        name.append(toggle);
        name.scope = "row";
        tr.append(name);
        for (const [index, group] of [team.overall, team.strong, team.medium, team.hard].entries()) {
          const cell = element("td");
          if (group.count) {
            const score = element("strong", formatMetric(group.score, percent));
            if (group.score > 0) score.className = "team-performance-positive";
            if (group.score < 0) score.className = "team-performance-negative";
            const starts = index === 0 ? `${group.evaluated}/${team.total}` : `${group.count} ст.`;
            cell.append(score, element("small", starts));
          } else {
            cell.textContent = "—";
            if (index === 0) cell.append(element("small", `0/${team.total}`));
          }
          tr.append(cell);
        }
        const details = element("tr");
        details.hidden = true;
        const detailCell = element("td");
        detailCell.colSpan = 5;
        const list = element("ul");
        const tierNames = { strong: "сильний", medium: "середній", hard: "складний" };
        for (const start of team.results) {
          const sector = start.number != null ? `Сектор ${start.number} · ${tierNames[start.tier] || "без групи"}` : "Сектор невідомий";
          const result = element("li", `${start.year} · ${start.title} · ${sector} · Місце в зоні: ${start.place ?? "—"}`);
          const expected = start.usedFieldAverage ? "Середній улов змагання" : "Очікувано";
          result.append(element("small", `Улов: ${formatMetric(start.weight)} кг · ${expected}: ${formatMetric(start.expected)} кг · ${formatMetric(start.score, percent)}`));
          list.append(result);
        }
        const averages = [
          ["Усі старти", team.overall], ["Сильні", team.strong],
          ["Середні", team.medium], ["Складні", team.hard]
        ].flatMap(([label, group]) => group.place === null ? [] : [`${label}: ${placeFormat.format(group.place)}`]);
        if (averages.length) detailCell.append(element("small", `Середнє місце в зоні · ${averages.join(" · ")}`));
        detailCell.append(list);
        details.append(detailCell);
        toggle.addEventListener("click", () => {
          details.hidden = !details.hidden;
          toggle.setAttribute("aria-expanded", String(!details.hidden));
        });
        return [tr, details];
      }));
    }

    const speciesTable = root.querySelector("[data-sector-species]");
    const speciesSwitch = speciesTable.closest(".sector-species").querySelector(".species-switch");
    let activeSpecies = "carp";
    let speciesEntries = [];
    let speciesRankingCache = new Map();
    speciesSwitch.addEventListener("click", event => {
      const button = event.target.closest("button[data-species-type]");
      if (!button) return;
      activeSpecies = button.dataset.speciesType;
      renderSpeciesRanking(speciesEntries);
    });

    function updateSpeciesChoices(entries) {
      speciesEntries = entries;
      speciesRankingCache = new Map();
      const types = new Set(Object.keys(fishTypes));
      for (const entry of entries) {
        for (const type of Object.keys(cachedObservation(entry).exact)) types.add(type);
      }
      if (!types.has(activeSpecies)) activeSpecies = "carp";
      for (const button of [...speciesSwitch.querySelectorAll("[data-dynamic-species]")]) button.remove();
      for (const type of types) {
        if (Object.hasOwn(fishTypes, type)) continue;
        const button = element("button", speciesLabel(type));
        button.type = "button";
        button.dataset.speciesType = type;
        button.dataset.dynamicSpecies = "1";
        speciesSwitch.append(button);
      }
    }

    function renderSpeciesRanking(entries) {
      for (const button of speciesSwitch.querySelectorAll("[data-species-type]")) {
        button.setAttribute("aria-pressed", String(button.dataset.speciesType === activeSpecies));
      }
      if (!speciesRankingCache.has(activeSpecies)) {
        speciesRankingCache.set(activeSpecies,
          preset?.periods?.[selectedYear || "all"]?.bySpecies?.[activeSpecies] ?? calculateSpeciesRanking(entries, activeSpecies));
      }
      const rows = speciesRankingCache.get(activeSpecies);
      const leaders = rows.filter(row => row.known > 0 && row.catches > 0)
        .sort((a,b) => b.catches / b.known - a.catches / a.known || b.known - a.known || a.number - b.number)
        .slice(0, 3);
      root.querySelector("[data-species-leaders]").textContent = leaders.length
        ? "Найчастіше: " + leaders.map(row =>
          `сектор №${row.number} (${row.catches}/${row.known}; ${percent.format(row.catches / row.known)})`).join(", ")
        : "Немає підтверджених стартів з уловом цього виду.";
      speciesTable.hidden = !rows.length;
      root.querySelector("[data-species-empty]").hidden = Boolean(rows.length);
      root.querySelector("[data-species-coverage]").hidden = !rows.some(row => row.known !== row.used);
      speciesTable.tBodies[0].replaceChildren(...rows.map((row, index) => {
        const tr = element("tr");
        const sector = element("th", row.number);
        sector.scope = "row";
        const rating = element("td", formatMetric(row.rating, percent));
        if (index === 0 && row.rating > 0) rating.className = "sector-record";
        tr.append(element("td", row.rating !== null ? index + 1 : "—"), sector, rating,
          element("td", row.known ? `${row.catches}/${row.known}` : "—"),
          element("td", row.known ? row.fish : "—"),
          element("td", formatMetric(row.metrics.weightStarts ? row.metrics.weight : null)),
          element("td", formatMetric(row.metrics.shareTotal > 0 ?
            row.metrics.shareCount / row.metrics.shareTotal : null, percent)),
          element("td", formatMetric(row.known ? row.fish / row.known : null)));
        return tr;
      }));
    }

    function renderSpeciesRecords(entries) {
      const panel = root.querySelector("[data-sector-species-records]");
      if (!panel || lake !== defaultLake) return;
      const period = preset?.periods?.[selectedYear || "all"];
      const sectors = {};
      if (!compact) for (const entry of entries) addSpeciesMaxima(sectors[entry.number] ||= {}, entry.row);
      const records = compact ? (period?.records || {}) : recordLeaders(sectors);
      const labels = { carp: "Найбільший короп", amur: "Найбільший амур", sturgeon: "Найбільший осетер" };
      panel.replaceChildren(...Object.entries(labels).flatMap(([type, label]) => {
        const record = records[type];
        if (!record) return [];
        const sectorLabel = record.sectors.length === 1 ? "сектор" : "сектори";
        return [element("li", `${label}: ${formatMetric(record.grams / 1000)} кг · ${sectorLabel} ${record.sectors.map(number => "№" + number).join(", ")}`)];
      }));
      panel.hidden = !panel.childElementCount;
    }

    function updateRanking() {
      const entries = scopedHistory();
      updateSpeciesChoices(entries);
      renderSpeciesRecords(entries);
      const tournaments = [...discovered.values()].filter(entry => !selectedYear || entry.year === selectedYear)
        .sort((a, b) => b.year.localeCompare(a.year) || a.title.localeCompare(b.title, "uk"));
      const sectorNumbers = (compact ? (preset.periods[selectedYear || "all"]?.standard || []).map(row => row.number) : [...new Set(entries.map(entry => entry.number))]).sort((a, b) => a - b);
      if (lake !== defaultLake) {
        mapList.replaceChildren();
        buttons.clear();
        for (const number of sectorNumbers) addSectorButton(number, mapList);
        mapList.hidden = !sectorNumbers.length;
        if (sectorNumbers.length && !buttons.has(selected)) selected = sectorNumbers[0];
      }
      const savedRanking = preset?.periods?.[selectedYear || "all"]?.standard || (compact ? [] : null);
      stats = savedRanking ? savedRanking.map(row => ({
        ...row,
        averageFishWeight: !compact && !Object.hasOwn(row, "averageFishWeight")
          ? summarize(entries.filter(entry => entry.number === row.number)).averageFishWeight
          : row.averageFishWeight
      })) : sectorNumbers.map(number => ({
        number, ...summarize(entries.filter(entry => entry.number === number))
      })).filter(stat => stat.count > 0);
      coverage.textContent = tournaments.length
        ? `Змагань: ${tournaments.length} · Секторів із підтвердженими результатами: ${stats.length}`
        : `Немає результатів ${period()}.`;
      tourList.hidden = !tournaments.length;
      tourList.querySelector("ul").replaceChildren(...tournaments.map(entry =>
        element("li", `${entry.year} · ${entry.title}`)));
      const ranked = (savedRanking ? [] : stats).filter(stat => stat.rating !== null)
        .sort((a, b) => b.rating - a.rating || a.number - b.number);
      ranked.forEach((stat, index) => {
        stat.rank = stat.rating === ranked[index - 1]?.rating ? ranked[index - 1].rank : index + 1;
      });
      renderRanking();
      if (!compact) renderSpeciesRanking(entries);
    }

    function addSectorButton(number, parent, coordinates) {
      const button = element("button", number);
      button.type = "button";
      if (coordinates) {
        button.style.left = coordinates[0] + "%";
        button.style.top = coordinates[1] + "%";
      }
      button.setAttribute("aria-label", "Сектор №" + number);
      button.addEventListener("click", () => select(number));
      buttons.set(number, button);
      parent.append(button);
    }
    if (lake === defaultLake) for (const [number, x, y] of POINTS) addSectorButton(number, map, [x, y]);

    function renderCatchDetails(entries) {
      const records = entries.map(entry => ({ ...entry, fish: individualFish(entry.row) }));
      const { weights, counts, unknown, coverage, averageFishWeight, place } = sectorSummary(records);
      const summary = root.querySelector("[data-catch-summary]");
      const fishCounts = root.querySelector("[data-species-counts]");
      const metricCell = (label, value) => {
        const cell = element("div");
        cell.append(element("dt", label), element("dd", value));
        return cell;
      };
      summary.replaceChildren(
        metricCell("Середній улов, кг", formatMetric(average(weights))),
        metricCell("Найбільший улов, кг", formatMetric(weights.length ? Math.max(...weights) : null)),
        metricCell("Середня вага риби, кг", formatMetric(averageFishWeight)),
        metricCell("Середнє місце в зоні", formatMetric(place))
      );
      root.querySelector("[data-species-detail-coverage]").hidden =
        lake === defaultLake || Object.values(coverage).every(value => value === entries.length);
      if (lake === defaultLake) {
        const peaks = {};
        const names = { carp: "Найбільший короп", amur: "Найбільший амур", sturgeon: "Найбільший осетер" };
        const addPeak = (type, kg) => {
          const value = metric(kg);
          if (Object.hasOwn(names, type) && value > (peaks[type] || 0)) peaks[type] = value;
        };
        for (const entry of records) {
          const row = entry.row;
          for (const fish of entry.fish) addPeak(fish.type, fish.kg);
          for (const type of Object.keys(names)) {
            const verified = row.verifiedSpecies?.counts?.[type];
            if (verified?.count > 0 && verified.maxKg <= verified.weight) addPeak(type, verified.maxKg);
            const field = { carp: "bigCarp", amur: "bigAmur", sturgeon: "bigSturgeon" }[type];
            if (row.speciesSourceIncomplete !== true && fishCount(row[type + "Count"]) > 0) {
              addPeak(type, row[field] ?? row[field + "Kg"]);
            }
          }
        }
        fishCounts.replaceChildren(...Object.entries(names).flatMap(([type, label]) =>
          peaks[type] ? [metricCell(label, formatMetric(peaks[type]) + " кг")] : []
        ));
        fishCounts.hidden = !fishCounts.childElementCount;
      } else {
      fishCounts.replaceChildren(
        ...[...new Set([...Object.keys(fishTypes), ...entries.flatMap(entry => Object.keys(cachedObservation(entry).exact))])]
          .map(type => {
            const m = speciesMetrics(entries, type);
            return metricCell(speciesLabel(type), m.starts ? [
              `${m.count} шт · ${m.starts}/${entries.length} стартів із даними`,
              `${formatMetric(m.weightStarts ? m.weight : null)} кг (${m.weightStarts}/${entries.length} стартів з вагою)`,
              `${formatMetric(m.shareTotal > 0 ? m.shareCount / m.shareTotal : null, percent)} від улову`,
              `${formatMetric(m.count / m.starts)} шт / старт`,
              `улов у ${m.catches}/${m.starts} стартів із даними`
            ].join(" · ") : "—");
          }),
        ...(unknown ? [metricCell("Вид невідомий", `${unknown} шт`)] : [])
      );
      }

      const target = root.querySelector('[data-catch-table="fish"]');
      const fishTable = target.querySelector("table");
      const rows = records.flatMap(entry => entry.fish.map(fish => {
        const tr = element("tr");
        tr.append(...resultCells(fishTable, [
          entry.title, fish.type ? speciesLabel(fish.type) : "Вид невідомий", formatMetric(fish.kg), fish.slot,
          fish.caughtAt ? `${calendar.format(fish.caughtAt)} ${clock.format(fish.caughtAt)}` : "—"
        ]));
        return tr;
      }));
      target.hidden = lake === defaultLake || !rows.length;
      fishTable.tBodies[0].replaceChildren(...rows);
      root.querySelector("[data-catch-details]").hidden = !records.length;
    }

    function render() {
      const scoped = scopedHistory();
      const entries = scoped.filter(row => row.number === selected)
        .sort((a, b) => b.year.localeCompare(a.year) || a.title.localeCompare(b.title, "uk"));
      heading.textContent = "Сектор №" + selected;
      for (const [number, button] of buttons) {
        button.setAttribute("aria-pressed", String(number === selected));
        button.classList.toggle("has-results", scoped.some(row => row.number === number));
      }

      const fragments = entries.map(entry => {
        const tr = element("tr");
        const row = entry.row;
        const count = metric(row.totalCount ?? row.fishCount);
        const counts = lake === defaultLake && row.speciesCorrection === true ? speciesObservation(row).exact : {};
        const names = { carp: "короп", amur: "амур", sturgeon: "осетер" };
        const details = Object.entries(names).filter(([type]) => counts[type] > 0)
          .map(([type, label]) => label + ": " + counts[type]).join(", ");
        const fishText = formatMetric(count) + (details ? " (" + details + ")" : "");
        tr.append(...resultCells(table, [
          entry.year,
          entry.title,
          entry.date ? calendar.format(entry.date) : "—",
          entry.key || "—",
          row.teamName || row.team || row.participantName || "—",
          formatMetric(metric(row.totalWeight ?? row.totalWeightKg)),
          fishText,
          formatMetric(metric(row.bigFish ?? row.bigFishKg)),
          entry.zonePlace ? `${entry.zonePlace} · зона ${entry.key[0]}` : "—"
        ]));
        return tr;
      });
      results.replaceChildren(...fragments);
      table.hidden = !entries.length;
      renderCatchDetails(entries);
      const count = entries.length ? `Протоколів ${period()}: ${entries.length}.` :
        `Для цього сектора ${period()} результатів немає.`;
      status.textContent = pending ? "Завантажую результати секторів…" :
        count + (limited && lake !== defaultLake ? " Частина джерел архіву зараз недоступна." : "");
    }

    async function loadStage(item, year) {
      const rows = item.data.standings;
      const stageLake = clean(item.data.lakeId);
      registerLake(stageLake, item.data.lakeName);
      if (!Array.isArray(rows)) return;
      for (const row of rows) registerLake(clean(row?.lakeId), row?.lakeName);
      if (stageLake && stageLake !== lake) return;

      const mapping = new Map();
      const empty = new Set();
      if (rows.some(row => row && (physicalSector(row.lakeSectorNumber) === null ||
          !(row.lakeId || stageLake)))) {
        const mapPath = `sectorMaps/${year}/stages/${item.id}`;
        try {
          const snapshot = await db.doc(mapPath).get();
          const data = snapshot.data();
          if (data?.lakeId === lake && data.status === "ready" &&
              data.sourcePath === `seasonResults/${year}/stages/${item.id}` &&
              Array.isArray(data.assignments) &&
              data.sourceSignature === await fingerprint(rows)) {
            for (const number of data.emptyLakeSectors || []) empty.add(physicalSector(number));
            for (const assignment of data.assignments) {
              if (!assignment) continue;
              const key = drawKey(assignment);
              const number = physicalSector(assignment.lakeSectorNumber);
              if (key && number !== null) mapping.set(key, number);
            }
          }
        } catch (error) {
          limited = true;
          console.warn("[Sector history] Map:", error);
        }
      }

      const isFinal2026 = lake === defaultLake && year === "2026" && item.id === "season-2026__final";
      if (isFinal2026) {
        for (const [key, number] of final2026Sectors) {
          if (!mapping.has(key)) mapping.set(key, number);
        }
      }
      const wasAbsent = row => isFinal2026 && row && drawKey(row) === "C5";
      const fieldAverage = tournamentAverage(rows.filter(row =>
        !wasAbsent(row) &&
        !empty.has(physicalSector(row?.lakeSectorNumber) ?? mapping.get(row && drawKey(row)))
      ));
      const places = zonePlaces(rows.filter(row => !wasAbsent(row) &&
        !empty.has(physicalSector(row?.lakeSectorNumber) ?? mapping.get(row && drawKey(row)))));
      const byPhysicalSector = new Map();
      for (const row of rows) {
        if (!row || wasAbsent(row) || (row.lakeId && row.lakeId !== lake)) continue;
        const key = drawKey(row);
        const number = ((row.lakeId || stageLake) === lake ? physicalSector(row.lakeSectorNumber) : null)
          ?? mapping.get(key);
        if (number == null || empty.has(number)) continue;
        if (byPhysicalSector.has(number)) {
          byPhysicalSector.set(number, null);
          continue;
        }
        let correction = null;
        if (lake === defaultLake && key) {
          const raw = item.data["sectorSpeciesCorrection" + key];
          if (typeof raw === "string" && raw.length <= 512) {
            try { correction = JSON.parse(raw); } catch { /* Ignore an invalid supplement. */ }
          }
        }
        const totalCount = fishCount(row.totalCount ?? row.fishCount);
        const totalWeight = metric(row.totalWeight ?? row.totalWeightKg);
        const c = fishCount(correction?.carpCount);
        const a = fishCount(correction?.amurCount);
        const bigCarp = metric(correction?.bigCarp);
        const bigAmur = metric(correction?.bigAmur);
        const verified = correction && correction.number === number &&
          clean(correction.team) === clean(row.teamName || row.team || row.participantName) &&
          Number.isInteger(totalCount) && c !== null && a !== null && c + a === totalCount &&
          correction.totalCount === totalCount && Math.abs(metric(correction.totalWeight) - (totalWeight ?? NaN)) < 0.0005 &&
          bigCarp !== null && bigAmur !== null && bigCarp <= totalWeight && bigAmur <= totalWeight;
        const result = verified ? { ...row, carpCount: c, amurCount: a, bigCarp, bigAmur, speciesCorrection: true } : row;
        byPhysicalSector.set(number, {
          number, row: result, sourceRow: row, key, title: stageTitle(item),
          tournament: `season:${year}:${item.id}`, year, average: fieldAverage,
          zonePlace: places.get(row)
        });
      }

      const date = byPhysicalSector.size ? await tournamentDate(item.data) : null;
      const numbers = new Map();
      const entries = [];
      for (const entry of byPhysicalSector.values()) {
        if (!entry) continue;
        const { sourceRow, ...result } = entry;
        numbers.set(sourceRow, entry.number);
        entries.push({ ...result, date });
      }
      if (stageLake === lake || mapping.size || rows.some(row => row?.lakeId === lake)) {
        discovered.set(`season:${year}:${item.id}`, { year, title: stageTitle(item) });
        for (const row of rows) {
          if (!row || numbers.has(row) || wasAbsent(row) || (row.lakeId && row.lakeId !== lake)) continue;
          const number = physicalSector(row.lakeSectorNumber) ?? mapping.get(drawKey(row));
          if (!empty.has(number)) unlinkedTeamStarts.push({ row, year, title: stageTitle(item), average: fieldAverage, zonePlace: places.get(row), tournament: `season:${year}:${item.id}` });
        }
      }
      stageSectors.set(item.id, numbers);
      return entries;
    }

    async function loadHistorical(year) {
      const snap = await db.collection(`historicalSectorResults/${year}/tournaments`)
        .where("status", "==", "ready").get();
      return snap.docs.flatMap(doc => {
        const data = doc.data();
        registerLake(clean(data.lakeId), data.lakeName);
        if (data.lakeId !== lake || !Array.isArray(data.results)) return [];
        discovered.set(`history:${year}:${doc.id}`, { year, title: data.title || "Історичне змагання" });
        const usedRows = data.results.filter(row => row && !["empty", "absent", "unknown"].includes(row.participation));
        const multiples = new Map();
        for (const row of usedRows) {
          const number = physicalSector(row.lakeSectorNumber);
          if (number !== null) multiples.set(number, (multiples.get(number) || 0) + 1);
        }
        const fieldAverage = tournamentAverage(usedRows);
        return usedRows.flatMap(row => {
          const number = physicalSector(row?.lakeSectorNumber);
          if (row && number === null) unlinkedTeamStarts.push({ row, year, title: data.title || "Історичне змагання", average: fieldAverage, zonePlace: metric(row.zonePlace), tournament: `history:${year}:${doc.id}` });
          return number !== null && multiples.get(number) === 1 ? [{
            number, row, key: drawKey(row),
            tournament: `history:${year}:${doc.id}`, year, average: fieldAverage,
            title: data.title || "Історичне змагання",
            date: asDate(data.startDate),
            zonePlace: metric(row.zonePlace) || null
          }] : [];
        });
      });
    }

    function getStage(item) {
      if (!stageLoads.has(item.id)) stageLoads.set(item.id, loadStage(item, year));
      return stageLoads.get(item.id);
    }

    let historyLoad;
    function load() {
      if (started || discovering) return historyLoad;
      started = true;
      pending = true;
      coverage.textContent = "Завантажую статистику…";
      render();
      historyLoad = Promise.allSettled([
        ...seasonStages.map(getStage),
        loadHistorical(year)
      ]).then(sources => {
        for (const source of sources) {
          if (source.status === "fulfilled") history.push(...(source.value || []));
          else {
            limited = true;
            console.warn("[Sector history] Results:", source.reason);
          }
        }
        pending = false;
        refreshLakes();
        updateRanking();
        render();
      });
      return historyLoad;
    }

    function select(number) {
      if (compact) { openDetails(number); return; }
      selected = number;
      render();
    }

    if (location.hash === "#sector-history") root.open = true;

    root.addEventListener("toggle", () => {
      if (root.open && seasonStages) load();
    });

    function renderFullHistory(initialYear) {
        refreshLakes();
        const available = new Set(["2026", ...[...discovered.values()].map(entry => entry.year)]);
        for (const option of [...yearSelect.options].slice(2)) option.remove();
        for (const entry of [...available].sort().reverse()) {
          if (entry === "2026") continue;
          const option = element("option", entry);
          option.value = entry;
          yearSelect.append(option);
        }
        const chooseYear = value => {
          selectedYear = available.has(value) ? value : "";
          yearSelect.value = selectedYear;
          updateRanking();
          if (!compact) render();
        };
        if (compact) {
          root.querySelector(".sector-species").hidden = true;
          root.querySelector(".team-performance").hidden = true;
          root.querySelector("[data-catch-details]").hidden = true;
          table.hidden = true;
          status.textContent = limited ? "Показано доступні архівні джерела." : "Вибери сектор, щоб відкрити його історію.";
          const details = element("button", "Протоколи й статистика за видами");
          details.type = "button";
          details.addEventListener("click", () => openDetails());
          coverage.after(details);
        } else {
          renderTeamPerformance([...history, ...unlinkedTeamStarts]);
          root.querySelector(".team-performance").hidden = false;
        }
        chooseYear(initialYear);
        yearSelect.disabled = false;
        yearSelect.addEventListener("change", () => {
          chooseYear(yearSelect.value);
          const url = new URL(location.href);
          if (selectedYear) url.searchParams.set("year", selectedYear);
          else url.searchParams.delete("year");
          window.history.replaceState(null, "", url);
        });
    }

    return {
      async loadAllYears(initialYear) {
        discovering = true;
        root.open = true;
        coverage.textContent = "Завантажую статистику…";

        if (preset) {
          const hydrate = entry => ({ ...entry, date: asDate(entry.date) });
          history.push(...(preset.history || []).map(hydrate));
          unlinkedTeamStarts.push(...(preset.unlinkedTeamStarts || []).map(hydrate));
          preset.tournaments.forEach((entry, index) => discovered.set("saved:" + index, entry));
          renderFullHistory(initialYear);
          return;
        }

        const years = new Set(["2026"]);
        if (initialYear) years.add(initialYear);
        const validYear = value => /^(19|20)\d{2}$/.test(value);
        const sources = await Promise.allSettled([
          ...["seasonArchives", "seasonRating", "historicalSectorResults"]
            .map(name => db.collection(name).get())
        ]);
        for (const source of sources) {
          if (source.status !== "fulfilled") continue;
          source.value.forEach(doc => {
            const candidate = doc.id;
            if (validYear(candidate)) years.add(candidate);
          });
        }

        const data = await Promise.allSettled([...years].flatMap(year => [
          db.collection(`seasonResults/${year}/stages`).get().then(snapshot =>
            Promise.allSettled(snapshot.docs.map(doc => {
              const data = doc.data();
              return loadStage({
                id: doc.id, data
              }, year);
            }))
          ).then(entries => entries.flatMap(source => {
            if (source.status === "fulfilled") return source.value || [];
            limited = true;
            return [];
          })),
          loadHistorical(year)
        ]));
        for (const source of data) {
          if (source.status === "fulfilled") history.push(...source.value);
          else limited = true;
        }

        renderFullHistory(initialYear);
      },
      setStages(stages) {
        seasonStages = stages;
        if (root.open) load();
      },
      async getNumbers(id) {
        const item = seasonStages.find(stage => stage.id === id);
        if (item) await getStage(item);
        return stageSectors.get(id);
      },
      open(number) {
        select(number);
        root.open = true;
        load();
        root.scrollIntoView({ block: "start" });
        buttons.get(number)?.focus({ preventScroll: true });
      }
    };
  }

  window.scSectorHistory = { create, sectorNumber, appendLelehivkaArchive, compactLakeSnapshot, appendLelehivkaCompact };
})();
