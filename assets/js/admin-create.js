// assets/js/admin-create.js
// STOLAR CARP • Create / Edit competitions
//
// КАНОНІЧНА ЛОГІКА:
//
// format: stalker-solo -> entryType: solo
// усі інші формати    -> entryType: team
//
// entryType записується:
// • competition.entryType
// • competition.engine.entryType
// • events[].entryType
//
// FINAL завжди team.
//
// ONE-OFF:
// • events = []
// • використовує поля самого competition
//
// Без зайвих дубльованих payment/date полів.

(function () {
  "use strict";

  // =========================================================
  // HELPERS
  // =========================================================

  const $ = id =>
    document.getElementById(id);

  const DRAFT_KEY =
    "sc_admin_create_draft_v2";

  const sleep = ms =>
    new Promise(resolve =>
      setTimeout(resolve, ms)
    );

  const esc = value =>
    String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const normalize = value =>
    String(value ?? "").trim();

  function setStatus(text) {
    const el = $("createStatus");
    if (el) el.textContent = text || "";
  }

  function setDebug(text) {
    const el = $("createDebug");
    if (el) el.textContent = text || "";
  }

  function setMsg(html) {
    const el = $("createMsg");
    if (el) el.innerHTML = html || "";
  }

  function show(el) {
    el?.classList.remove("hidden");
  }

  function hide(el) {
    el?.classList.add("hidden");
  }

  // =========================================================
  // FIREBASE
  // =========================================================

  let auth = null;
  let db = null;
  let fb = null;

  async function waitForFirebase() {
    for (let i = 0; i < 140; i++) {
      if (
        window.scAuth &&
        window.scDb &&
        window.firebase
      ) {
        auth = window.scAuth;
        db = window.scDb;
        fb = window.firebase;
        return;
      }

      await sleep(100);
    }

    throw new Error(
      "Firebase init не завантажився."
    );
  }

  // =========================================================
  // MODE
  // =========================================================

  const url =
    new URL(location.href);

  const isEditMode =
    normalize(
      url.searchParams.get("mode")
    ).toLowerCase() === "edit";

  let currentSavedCompId = "";
  let saveInProgress = false;
  let loadGeneration = 0;
  let loadedRevision = null;

  function competitionRevision(data) {
    const stamp = data.updatedAt;
    const time = stamp && Number.isInteger(stamp.seconds)
      ? `${stamp.seconds}:${stamp.nanoseconds ?? 0}`
      : String(stamp ?? "");
    return `${data.adminEditToken ?? ""}|${time}`;
  }

  // =========================================================
  // DOM
  // =========================================================

  const gate = $("createGate");
  const app = $("createApp");

  const tabCreate = $("tabCreate");
  const tabEdit = $("tabEdit");

  const editPicker = $("editPicker");
  const deleteWrap = $("deleteWrap");

  const inpType = $("inpType");
  const inpYear = $("inpYear");
  const inpName = $("inpName");
  const inpFormat = $("inpFormat");
  const inpLake = $("inpLake");

  const inpStartAt = $("inpStartAt");
  const inpFinishAt = $("inpFinishAt");

  const outDuration = $("outDuration");
  const outDurationHours = $("outDurationHours");
  const outDurationDays = $("outDurationDays");

  const seasonOnly = $("seasonOnly");
  const inpStagesCount = $("inpStagesCount");
  const inpHasFinal = $("inpHasFinal");
  const inpSyncStages = $("inpSyncStages");
  const seasonRankingFields = $("seasonRankingFields");
  const seasonRankingHint = $("seasonRankingHint");
  const inpQualifyingBestCount = $("inpQualifyingBestCount");
  const inpFinalistCount = $("inpFinalistCount");

  const inpRegMode = $("inpRegMode");
  const inpRegOpen = $("inpRegOpen");
  const inpRegClose = $("inpRegClose");

  const inpPayEnabled = $("inpPayEnabled");
  const inpPrice = $("inpPrice");
  const inpCurrency = $("inpCurrency");
  const inpPayDetails = $("inpPayDetails");

  const regPreview = $("regPreview");

  const btnSave = $("btnSave");
  const btnMakeActive = $("btnMakeActive");
  const btnResetDraft = $("btnResetDraft");
  const btnDelete = $("btnDelete");

  const selCompetition = $("selCompetition");
  const btnReloadList = $("btnReloadList");
  const editPickerMsg = $("editPickerMsg");

  const formatFieldsEl = $("formatFields");

  // =========================================================
  // FORMAT REGISTRY
  // =========================================================

  let activeFormat = null;

  function getRegistry() {
    const sc =
      window.SC_FORMATS;

    if (!sc) return null;

    if (typeof sc.get === "function") {
      return sc;
    }

    if (
      sc.registry &&
      typeof sc.registry.get === "function"
    ) {
      return sc.registry;
    }

    return null;
  }

  function getPreset(name) {
    const registry =
      getRegistry();

    if (!registry) return null;

    try {
      return (
        registry.get(
          normalize(name).toLowerCase()
        ) || null
      );
    } catch {
      return null;
    }
  }

  function renderFormatFields(html = "") {
    if (formatFieldsEl) {
      formatFieldsEl.innerHTML = html;
    }
  }

  async function activateFormat(
    formatName,
    deserializeData = null
  ) {
    activeFormat =
      getPreset(formatName);

    renderFormatFields("");

    if (!activeFormat) {
      return;
    }

    if (
      typeof activeFormat.init ===
      "function"
    ) {
      await activeFormat.init({
        render: renderFormatFields,
        $,
        esc
      });
    }

    if (
      deserializeData &&
      typeof activeFormat.deserialize ===
        "function"
    ) {
      await activeFormat.deserialize(
        deserializeData,
        {
          render: renderFormatFields,
          $,
          esc
        }
      );
    }
  }

  // =========================================================
  // ENTRY TYPE
  // =========================================================

  function entryTypeFromFormat(format) {
    return (
      normalize(format)
        .toLowerCase() ===
      "stalker-solo"
    )
      ? "solo"
      : "team";
  }

  // =========================================================
  // DATE
  // =========================================================

  function parseDateTime(value) {
    const match =
      normalize(value).match(
        /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/
      );

    if (!match) return null;

    const date =
      new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
        0,
        0
      );

    return Number.isFinite(
      date.getTime()
    )
      ? date
      : null;
  }

  function pad2(value) {
    return String(value)
      .padStart(2, "0");
  }

  function dateOnly(date) {
    if (!date) return "";

    return (
      `${date.getFullYear()}-` +
      `${pad2(date.getMonth() + 1)}-` +
      `${pad2(date.getDate())}`
    );
  }

  function dateTimeLocal(date) {
    if (!date) return "";

    return (
      `${dateOnly(date)}T` +
      `${pad2(date.getHours())}:` +
      `${pad2(date.getMinutes())}`
    );
  }

  function timestampToDate(value) {
    if (!value) return null;

    try {
      if (value instanceof Date) {
        return value;
      }

      if (
        typeof value.toDate ===
        "function"
      ) {
        return value.toDate();
      }

      if (
        typeof value.seconds ===
        "number"
      ) {
        return new Date(
          value.seconds * 1000
        );
      }

      const date =
        new Date(value);

      return Number.isFinite(
        date.getTime()
      )
        ? date
        : null;
    } catch {
      return null;
    }
  }

  function addDays(dateString, days) {
    if (!dateString) return "";

    const [y, m, d] =
      dateString
        .split("-")
        .map(Number);

    const date =
      new Date(
        Date.UTC(
          y,
          m - 1,
          d,
          12
        )
      );

    date.setUTCDate(
      date.getUTCDate() + days
    );

    return (
      `${date.getUTCFullYear()}-` +
      `${pad2(date.getUTCMonth() + 1)}-` +
      `${pad2(date.getUTCDate())}`
    );
  }

  function registrationDates(
    form
  ) {
    if (
      form.regMode === "manual"
    ) {
      return {
        mode: "manual",
        openDate:
          form.regOpen,
        closeDate:
          form.regClose
      };
    }

    const start =
      dateOnly(form.startDt);

    return {
      mode: "auto",
      openDate:
        addDays(start, -28),
      closeDate:
        addDays(start, -14)
    };
  }

  function registrationStatus(reg) {
    const today =
      dateOnly(new Date());

    if (
      reg.openDate &&
      today < reg.openDate
    ) {
      return "pending";
    }

    if (
      reg.closeDate &&
      today > reg.closeDate
    ) {
      return "closed";
    }

    return "open";
  }

  // =========================================================
  // UI
  // =========================================================

  function setSeasonVisibility() {
    if (!seasonOnly) return;

    if (
      inpType?.value === "season"
    ) {
      show(seasonOnly);
    } else {
      hide(seasonOnly);
    }
    updateSeasonRankingUI();
    renderSeasonPlan();
  }

  function updateSeasonRankingUI() {
    const visible = inpType?.value === "season" && inpHasFinal?.value === "yes";
    const stagesCount = Number(inpStagesCount?.value || 3);
    if (seasonRankingFields) {
      seasonRankingFields.hidden = !visible;
      seasonRankingFields.style.display = visible ? "" : "none";
    }
    if (inpQualifyingBestCount) {
      inpQualifyingBestCount.disabled = !visible;
      inpQualifyingBestCount.max = String(stagesCount);
      inpQualifyingBestCount.placeholder = String(Math.min(2, stagesCount));
    }
    if (inpFinalistCount) {
      inpFinalistCount.disabled = !visible;
      inpFinalistCount.placeholder = "18";
    }
    if (seasonRankingHint) {
      seasonRankingHint.textContent = isEditMode
        ? "Якщо параметри ще не задано, залиш обидва поля порожніми, щоб не змінити чинні правила."
        : "Якщо поля порожні, застосовуються до 2 найкращих етапів і 18 фіналістів.";
    }
  }

  function collectSeasonRankingConfig(form, isCreate) {
    if (form.type !== "season" || !form.hasFinal) return undefined;
    const best = form.rankingBestInput;
    const finalists = form.rankingFinalistsInput;
    if (!isCreate && best === "" && finalists === "") return undefined;
    const qualifyingBestCount = best === "" && isCreate
      ? Math.min(2, form.stagesCount) : Number(best);
    const finalistCount = finalists === "" && isCreate ? 18 : Number(finalists);
    if (!Number.isSafeInteger(qualifyingBestCount) || qualifyingBestCount < 1 ||
        qualifyingBestCount > form.stagesCount) {
      throw new Error(`Кількість найкращих етапів має бути цілим числом від 1 до ${form.stagesCount}.`);
    }
    if (!Number.isSafeInteger(finalistCount) || finalistCount < 1) {
      throw new Error("Кількість фіналістів має бути додатним цілим числом.");
    }
    return { qualifyingBestCount, finalistCount };
  }

  function updateDurationUI() {
    const start =
      parseDateTime(
        inpStartAt?.value
      );

    const finish =
      parseDateTime(
        inpFinishAt?.value
      );

    if (!start || !finish) {
      if (outDuration) {
        outDuration.value = "—";
      }

      if (outDurationHours) {
        outDurationHours.value = "—";
      }

      if (outDurationDays) {
        outDurationDays.value = "—";
      }

      return;
    }

    const hours =
      (
        finish.getTime() -
        start.getTime()
      ) / 3600000;

    if (hours <= 0) {
      if (outDuration) {
        outDuration.value =
          "❌ Фініш після старту";
      }

      return;
    }

    if (outDuration) {
      outDuration.value =
        `${hours.toFixed(0)} год (${(
          hours / 24
        ).toFixed(2)} доби)`;
    }

    if (outDurationHours) {
      outDurationHours.value =
        hours.toFixed(2);
    }

    if (outDurationDays) {
      outDurationDays.value =
        (hours / 24).toFixed(2);
    }
  }

  function updateRegUI() {
    const mode =
      inpRegMode?.value ||
      "auto";

    if (inpRegOpen) {
      inpRegOpen.disabled =
        mode !== "manual";
    }

    if (inpRegClose) {
      inpRegClose.disabled =
        mode !== "manual";
    }

    if (!regPreview) return;

    const startDt =
      parseDateTime(
        inpStartAt?.value
      );

    const reg =
      mode === "manual"
        ? {
            mode,
            openDate:
              normalize(
                inpRegOpen?.value
              ),
            closeDate:
              normalize(
                inpRegClose?.value
              )
          }
        : {
            mode,
            openDate:
              startDt
                ? addDays(
                    dateOnly(startDt),
                    -28
                  )
                : "",
            closeDate:
              startDt
                ? addDays(
                    dateOnly(startDt),
                    -14
                  )
                : ""
          };

    if (
      !reg.openDate &&
      !reg.closeDate
    ) {
      regPreview.textContent =
        "Реєстрація: —";

      return;
    }

    const state =
      registrationStatus(reg);

    const label =
      state === "open"
        ? "✅ ВІДКРИТО"
        : state === "pending"
          ? "⏳ Очікується"
          : "❌ Закрито";

    regPreview.innerHTML =
      `Реєстрація: <b>${esc(
        reg.openDate || "—"
      )}</b> → <b>${esc(
        reg.closeDate || "—"
      )}</b> ${label}`;
  }

  // =========================================================
  // FORM
  // =========================================================

  const stageRows = $("stageRows");
  const bulkStageTargets = $("bulkStageTargets");
  let savedStages = [];
  let stageDraft = new Map();
  let stageEditsLocked = false;

  function seasonPlanSlots() {
    const count = Number(inpStagesCount?.value || 3);
    const regular = savedStages.filter(event => !isFinalEvent(event));
    const final = savedStages.find(isFinalEvent);
    const slots = Array.from({ length: count }, (_, i) => ({
      id: "round-" + (i + 1),
      title: regular[i]?.title || "Етап " + (i + 1),
      saved: regular[i]
    }));
    if (inpHasFinal?.value === "yes") slots.push({ id: "final", title: final?.title || "Фінал", saved: final });
    return slots;
  }

  function collectStageInputs() {
    for (const row of stageRows.querySelectorAll("[data-round]")) {
      const value = key => row.querySelector("[data-field=" + key + "]").value;
      stageDraft.set(row.dataset.round, {
        lakeId: value("lake"), start: value("start"), finish: value("finish"),
        price: value("price"), enabled: value("enabled") === "yes"
      });
    }
  }

  function renderSeasonPlan(keep = true) {
    if (keep) collectStageInputs();
    const season = inpType?.value === "season";
    $("singleCompetitionFields").classList.toggle("hidden", season);
    $("singlePriceField").classList.toggle("hidden", season);
    $("bulkStageFees").classList.toggle("hidden", !season || inpPayEnabled?.value === "no");
    $("regPreview").classList.toggle("hidden", season);
    const previousTargets = new Set([...bulkStageTargets.querySelectorAll("input:checked")].map(i => i.value));
    stageRows.replaceChildren();
    bulkStageTargets.replaceChildren();
    if (!season) return;
    const slots = seasonPlanSlots();
    const count = Number(inpStagesCount.value);
    const final = inpHasFinal.value === "yes";
    $("stageSummary").textContent = `Відбіркових етапів: ${count}${final ? " + фінал" : " · без фіналу"}. Усього змагань: ${slots.length}.`;
    let i = 0;
    for (const slot of slots) {
      const value = stageDraft.get(slot.id) ?? {};
      const row = document.createElement("fieldset");
      row.dataset.round = slot.id;
      row.style.margin = "12px 0";
      row.disabled = stageEditsLocked;
      row.innerHTML = `<legend>${esc(slot.title)}</legend><div class="grid2">
        <label class="field">Водойма<select data-field="lake"></select></label>
        <label class="field">Старт<input data-field="start" type="datetime-local"></label>
        <label class="field">Фініш<input data-field="finish" type="datetime-local"></label>
        <label class="field">Оплата<select data-field="enabled"><option value="yes">Активна</option><option value="no">Неактивна</option></select></label>
        <label class="field">Внесок<input data-field="price" inputmode="decimal" placeholder="Вкажи суму"></label></div>`;
      const field = key => row.querySelector("[data-field=" + key + "]");
      const options = Array.from(inpLake.options).map(option => new Option(option.text, option.value));
      if (value.lakeId && !options.some(option => option.value === value.lakeId)) {
        options.push(new Option(value.lakeName || value.lakeId, value.lakeId));
      }
      field("lake").replaceChildren(...options);
      field("lake").value = value.lakeId || "";
      field("start").value = value.start || "";
      field("finish").value = value.finish || "";
      field("price").value = value.price ?? "";
      field("enabled").value = value.enabled === false ? "no" : "yes";
      stageRows.append(row);
      const label = document.createElement("label");
      label.style.display = "block";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = slot.id;
      box.checked = previousTargets.has(slot.id);
      const lakeName = field("lake").selectedOptions[0]?.value ? field("lake").selectedOptions[0].text : "";
      label.append(box, " " + slot.title + (lakeName ? " · " + lakeName : ""));
      bulkStageTargets.append(label);
    }
    updateStagePaymentUI();
  }

  function updateStagePaymentUI() {
    const pay = inpPayEnabled?.value !== "no";
    for (const row of stageRows.querySelectorAll("[data-round]")) {
      const enabled = row.querySelector("[data-field=enabled]");
      enabled.disabled = !pay;
      row.querySelector("[data-field=price]").disabled = !pay || enabled.value === "no";
    }
  }

  function stagePrice(raw) {
    const value = String(raw ?? "").trim().replace(",", ".");
    return /^[0-9]+(?:\.[0-9]{1,2})?$/.test(value) && Number.isFinite(Number(value)) ? Number(value) : null;
  }

  function validatedStagePlan(form) {
    collectStageInputs();
    const slots = seasonPlanSlots();
    if (savedStages.filter(event => !isFinalEvent(event)).length > form.stagesCount ||
        (!form.hasFinal && savedStages.some(isFinalEvent))) {
      throw new Error("Збережені етапи та фінал не можна видалити цією формою.");
    }
    return slots.map(slot => {
      const input = stageDraft.get(slot.id) || {};
      const startDt = parseDateTime(input.start);
      const finishDt = parseDateTime(input.finish);
      if (!input.lakeId) throw new Error(slot.title + ": вибери водойму.");
      if (!startDt || !finishDt || startDt >= finishDt) throw new Error(slot.title + ": вкажи старт і фініш після старту.");
      const enabled = form.payEnabled && input.enabled !== false;
      const price = enabled ? stagePrice(input.price) : null;
      if (enabled && price === null) throw new Error(slot.title + ": вкажи внесок або вимкни оплату.");
      return {
        ...slot, startDt, finishDt,
        lake: selectedLake(input.lakeId),
        payment: { enabled, price, currency: form.currency, details: form.payDetails }
      };
    });
  }

  function setSavedSeasonPlan(events, competition) {
    savedStages = events;
    stageDraft = new Map();
    if (inpType?.value !== "season") return;
    for (const slot of seasonPlanSlots()) {
      const event = slot.saved || {};
      const lakeId = event.lakeId || event.lake?.id || event.waterbodyId || competition.lakeId || competition.lake?.id || "";
      const lakeName = event.lake?.name || event.lakeName || competition.lake?.name || competition.lakeName || lakeId;
      if (lakeId && !Array.from(inpLake.options).some(o => o.value === lakeId)) {
        inpLake.add(new Option(lakeName, lakeId));
      }
      const readDate = (field, alias) => dateTimeLocal(timestampToDate(
        event[field] || event.schedule?.[field] || event[alias] || competition[field] || competition.schedule?.[field]
      ));
      stageDraft.set(slot.id, {
        lakeId, lakeName, start: readDate("startAt", "startDate"),
        finish: readDate("finishAt", "finishDate"),
        price: String(event.payment?.price ?? event.price ?? competition.payment?.price ?? competition.price ?? ""),
        enabled: (event.payment?.enabled ?? event.payEnabled ?? competition.payment?.enabled ?? competition.payEnabled) !== false
      });
    }
  }

  function collectForm() {
    const format =
      normalize(
        inpFormat?.value ||
        "classic"
      ).toLowerCase();

    return {
      type:
        normalize(
          inpType?.value ||
          "season"
        ).toLowerCase(),

      year:
        normalize(
          inpYear?.value
        ),

      name:
        normalize(
          inpName?.value
        ),

      format,

      /*
       * ВАЖЛИВО:
       * тільки format визначає
       * entryType.
       */
      entryType:
        entryTypeFromFormat(
          format
        ),

      lakeId:
        normalize(
          inpLake?.value
        ),

      startDt:
        parseDateTime(
          inpStartAt?.value
        ),

      finishDt:
        parseDateTime(
          inpFinishAt?.value
        ),

      stagesCount:
        Number(
          inpStagesCount?.value ||
          3
        ),

      hasFinal:
        inpHasFinal?.value !==
        "no",

      rankingBestInput: inpQualifyingBestCount?.validity.badInput
        ? "invalid" : (inpQualifyingBestCount?.value ?? ""),
      rankingFinalistsInput: inpFinalistCount?.validity.badInput
        ? "invalid" : (inpFinalistCount?.value ?? ""),

      regMode:
        normalize(
          inpRegMode?.value ||
          "auto"
        ).toLowerCase(),

      regOpen:
        normalize(
          inpRegOpen?.value
        ),

      regClose:
        normalize(
          inpRegClose?.value
        ),

      payEnabled:
        inpPayEnabled?.value !==
        "no",

      price:
        normalize(
          inpPrice?.value
        )
          ? Number(
              String(
                inpPrice.value
              ).replace(",", ".")
            )
          : null,

      currency:
        normalize(
          inpCurrency?.value ||
          "UAH"
        ).toUpperCase(),

      payDetails:
        normalize(
          inpPayDetails?.value
        )
    };
  }

  function validateForm(form) {
    if (
      !/^\d{4}$/.test(
        form.year
      )
    ) {
      throw new Error(
        "Вкажи рік."
      );
    }

    if (!form.name) {
      throw new Error(
        "Вкажи назву."
      );
    }

    if (!form.startDt) {
      throw new Error(
        "Вкажи старт."
      );
    }

    if (!form.finishDt) {
      throw new Error(
        "Вкажи фініш."
      );
    }

    if (
      form.finishDt <=
      form.startDt
    ) {
      throw new Error(
        "Фініш має бути після старту."
      );
    }

    if (
      form.payEnabled &&
      form.price !== null &&
      !Number.isFinite(form.price)
    ) {
      throw new Error(
        "Внесок має бути числом."
      );
    }

    if (
      form.regMode ===
        "manual" &&
      Boolean(form.regOpen) !==
        Boolean(form.regClose)
    ) {
      throw new Error(
        "Для manual заповни обидві дати."
      );
    }

    if (
      form.regOpen &&
      form.regClose &&
      form.regOpen >
        form.regClose
    ) {
      throw new Error(
        "Дата відкриття більша за дату закриття."
      );
    }
  }

  // =========================================================
  // DRAFT
  // =========================================================

  function saveDraft() {
    if (isEditMode) return;

    try {
      const form =
        collectForm();

      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({
          type:
            form.type,

          year:
            form.year,

          name:
            form.name,

          format:
            form.format,

          lakeId:
            form.lakeId,

          lakeName:
            selectedLake(form.lakeId).name,

          startAt:
            inpStartAt?.value ||
            "",

          finishAt:
            inpFinishAt?.value ||
            "",

          stagesCount:
            form.stagesCount,

          hasFinal:
            form.hasFinal,
          stageDraft: [...stageDraft],

          rankingBestInput: form.rankingBestInput,
          rankingFinalistsInput: form.rankingFinalistsInput,

          regMode:
            form.regMode,

          regOpen:
            form.regOpen,

          regClose:
            form.regClose,

          payEnabled:
            form.payEnabled,

          price:
            form.price,

          currency:
            form.currency,

          payDetails:
            form.payDetails
        })
      );
    } catch {}
  }

  function loadDraft() {
    try {
      return JSON.parse(
        localStorage.getItem(
          DRAFT_KEY
        ) || "null"
      );
    } catch {
      return null;
    }
  }

  function clearDraft() {
    try {
      localStorage.removeItem(
        DRAFT_KEY
      );
    } catch {}
  }

  function applyForm(data) {
    if (!data) return;
    if (Array.isArray(data.stageDraft)) stageDraft = new Map(data.stageDraft);

    if (inpType) {
      inpType.value =
        data.type || "season";
    }

    if (inpYear) {
      inpYear.value =
        data.year || "";
    }

    if (inpName) {
      inpName.value =
        data.name || "";
    }

    if (inpFormat) {
      inpFormat.value =
        data.format || "classic";
    }

    if (inpLake) {
      const lakeId = data.lakeId || "";
      if (lakeId && !Array.from(inpLake.options).some(option => option.value === lakeId)) {
        inpLake.add(new Option(data.lakeName || lakeId, lakeId));
      }
      inpLake.value = lakeId;
    }

    if (inpStartAt) {
      inpStartAt.value =
        data.startAt || "";
    }

    if (inpFinishAt) {
      inpFinishAt.value =
        data.finishAt || "";
    }

    if (inpStagesCount) {
      inpStagesCount.value =
        String(
          data.stagesCount || 3
        );
    }

    if (inpHasFinal) {
      inpHasFinal.value =
        data.hasFinal === false
          ? "no"
          : "yes";
    }

    if (inpQualifyingBestCount) {
      inpQualifyingBestCount.value = data.rankingBestInput ??
        data.seasonRankingConfig?.qualifyingBestCount ?? "";
    }
    if (inpFinalistCount) {
      inpFinalistCount.value = data.rankingFinalistsInput ??
        data.seasonRankingConfig?.finalistCount ?? "";
    }

    if (inpRegMode) {
      inpRegMode.value =
        data.regMode || "auto";
    }

    if (inpRegOpen) {
      inpRegOpen.value =
        data.regOpen || "";
    }

    if (inpRegClose) {
      inpRegClose.value =
        data.regClose || "";
    }

    if (inpPayEnabled) {
      inpPayEnabled.value =
        data.payEnabled === false
          ? "no"
          : "yes";
    }

    if (inpPrice) {
      inpPrice.value =
        data.price === null ||
        data.price === undefined
          ? ""
          : String(data.price);
    }

    if (inpCurrency) {
      inpCurrency.value =
        data.currency || "UAH";
    }

    if (inpPayDetails) {
      inpPayDetails.value =
        data.payDetails || "";
    }
  }

  // =========================================================
  // CACHE
  // =========================================================

  function clearCompetitionCaches() {
    try {
      Object.keys(localStorage)
        .filter(key =>
          key.startsWith(
            "sc_competitions_cache_"
          )
        )
        .forEach(key =>
          localStorage.removeItem(key)
        );
    } catch {}
  }

  // =========================================================
  // IDS
  // =========================================================

  function slugify(value) {
    return normalize(value)
      .toLowerCase()
      .replace(
        /[^a-z0-9а-яіїєґ]+/gi,
        "-"
      )
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 50);
  }

  function makeCompetitionId(
    form
  ) {
    return (
      `${form.type}-` +
      `${form.year}-` +
      `${slugify(form.name) || "event"}-` +
      Math.random()
        .toString(36)
        .slice(2, 6)
    );
  }

  // =========================================================
  // ADMIN
  // =========================================================

  async function isAdminUser(user) {
    if (!user) return false;

    try {
      const snap =
        await db
          .collection("users")
          .doc(user.uid)
          .get();

      return (
        normalize(
          snap.data()?.role
        ).toLowerCase() ===
        "admin"
      );
    } catch {
      return false;
    }
  }

  // =========================================================
  // LAKES
  // =========================================================

  async function loadLakes() {
    if (!inpLake) return;

    try {
      const fetchLakes = async () => (await db.collection("lakes").get()).docs
        .map(doc => ({ id: doc.id, name: normalize(doc.data()?.name) }));
      const rows = window.scPublicRead
        ? await window.scPublicRead("lakes-v1", fetchLakes, { ttlMs: 6 * 3600000, persist: true })
        : await fetchLakes();
      const selected = inpLake.value;
      const lakes = new Map(Array.from(inpLake.options)
        .filter(option => option.value)
        .map(option => [option.value, option.text]));

      for (const lake of rows) {
        lakes.set(lake.id, lake.name || lakes.get(lake.id) || lake.id);
      }

      const sorted = Array.from(lakes).sort((a, b) => a[1].localeCompare(b[1], "uk"));
      inpLake.replaceChildren(
        new Option("— вибери водойму —", ""),
        ...sorted.map(([id, name]) => new Option(name, id))
      );
      inpLake.value = selected;
      renderSeasonPlan();
    } catch (error) {
      console.warn("Не вдалося оновити каталог водойм із Firestore.", error);
    }
  }

  function selectedLake(lakeId) {
    const option = Array.from(inpLake?.options || []).find(item => item.value === lakeId);
    return { id: lakeId, name: lakeId ? (option?.text || lakeId) : "" };
  }

  // =========================================================
  // EVENTS
  // =========================================================

  function makeEvent({
    key,
    title,
    order,
    entryType,
    form,
    reg,
    payment,
    isFinal = false
  }) {
    return {
      key,
      stageId:
        key,

      order,

      title,

      isFinal,

      /*
       * Фінал завжди TEAM.
       */
      entryType:
        isFinal
          ? "team"
          : entryType,

      format:
        form.format,

      startAt:
        fb.firestore.Timestamp
          .fromDate(
            form.startDt
          ),

      finishAt:
        fb.firestore.Timestamp
          .fromDate(
            form.finishDt
          ),

      registration: {
        ...reg
      },

      payment: {
        ...payment
      },

      status:
        registrationStatus(reg),

      isOpen:
        registrationStatus(reg) ===
        "open"
    };
  }

  function isFinalEvent(event) {
    const label = [event.key, event.stageId, event.id, event.title, event.name, event.label]
      .join(" ").toLowerCase();
    return event.isFinal === true || label.includes("final") || label.includes("фінал");
  }

  // Sync fields originally copied from the competition. A stage-specific
  // override (including a legacy alias) takes priority over a season edit.
  function syncInheritedEvent(event, previous, next) {
    let updated = event;
    const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
    const equal = (a, b) => {
      if (a === b) return true;
      if (typeof a?.toMillis === "function" && typeof b?.toMillis === "function") {
        return a.toMillis() === b.toMillis();
      }
      if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
      const keys = Object.keys(a);
      return keys.length === Object.keys(b).length &&
        keys.every(key => own(b, key) && equal(a[key], b[key]));
    };
    const inherit = (key, aliases = [], value = next[key]) => {
      if (own(event, key) && !aliases.some(alias => own(event, alias)) &&
          value !== undefined && equal(event[key], previous[key]) &&
          !equal(event[key], value)) {
        if (updated === event) updated = { ...event };
        updated[key] = value;
      }
    };

    inherit("startAt", ["startDate", "schedule"]);
    inherit("finishAt", ["finishDate", "endAt", "endDate", "schedule"]);
    inherit("registration", ["regOpen", "regClose", "regOpenDate", "regCloseDate",
      "registrationOpenDate", "registrationCloseDate", "regMode"]);
    if (updated.registration !== event.registration) {
      inherit("status", ["registrationStatus"]);
      inherit("isOpen");
    }
    inherit("payment", ["payEnabled", "price", "currency", "payDetails"]);
    inherit("format", ["baseFormat", "engine"]);
    if (isFinalEvent(event)) {
      if (event.entryType !== "team") updated = { ...updated, entryType: "team" };
    } else if (updated.format !== event.format || !own(event, "format")) {
      inherit("entryType", ["engine"]);
    }

    return updated;
  }

  function buildEvents(form, reg, payment, existingEvents) {
    if (form.type !== "season") return existingEvents;

    const regularCount = existingEvents.filter(event => !isFinalEvent(event)).length;
    const hasFinal = existingEvents.some(isFinalEvent);
    const count = Math.max(1, form.stagesCount);

    if (count < regularCount || (hasFinal && !form.hasFinal)) {
      throw new Error("Збережені етапи та фінал не можна видалити цією формою.");
    }


    const newStages = [];
    const usedKeys = existingEvents.flatMap(event => [event.key, event.stageId, event.id]);
    let stageNumber = usedKeys.reduce((max, key) => {
      const match = /^stage-(\d+)$/.exec(key);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0);
    let order = existingEvents.reduce((max, event) => {
      if (isFinalEvent(event)) return max;
      return Math.max(max, Number(event.order) || 0);
    }, regularCount);

    for (let total = regularCount; total < count; total++) {
      const key = `stage-${++stageNumber}`;
      newStages.push(makeEvent({
        key,
        title: `Етап ${stageNumber}`,
        order: ++order,
        entryType: form.entryType,
        form,
        reg,
        payment
      }));
    }

    const result = [...existingEvents];
    const finalIndex = result.findIndex(isFinalEvent);
    if (finalIndex !== -1 && newStages.length) {
      const final = result[finalIndex];
      result.splice(finalIndex, 1, ...newStages, {
        ...final,
        order: Math.max(Number(final.order) || 0, order + 1)
      });
    } else {
      result.push(...newStages);
    }

    if (form.hasFinal && !hasFinal) {
      result.push(makeEvent({
        key: "final",
        title: "Фінал",
        order: order + 1,
        entryType: "team",
        form,
        reg,
        payment,
        isFinal: true
      }));
    }

    return result;
  }

  // =========================================================
  // SAVE
  // =========================================================

  async function saveCompetition(
    editingId = ""
  ) {
    const form =
      collectForm();
    const syncStages = inpSyncStages?.checked === true;
    const expectedRevision = editingId ? loadedRevision : null;

    if (form.type === "season") {
      form.stagePlan = validatedStagePlan(form);
      form.startDt = new Date(Math.min(...form.stagePlan.map(stage => +stage.startDt)));
      form.finishDt = new Date(Math.max(...form.stagePlan.map(stage => +stage.finishDt)));
      form.lakeId = form.stagePlan[0].lake.id;
      form.price = form.stagePlan[0].payment.price;
    }
    validateForm(form);
    const seasonRankingConfig = collectSeasonRankingConfig(form, !editingId);

    /*
     * ЩЕ РАЗ ВИЗНАЧАЄМО ПЕРЕД SAVE.
     *
     * Не довіряємо draft,
     * старому document чи plugin.
     */
    const entryType =
      entryTypeFromFormat(
        form.format
      );

    let formatExtra = {};

    if (
      activeFormat &&
      typeof activeFormat.validate ===
        "function"
    ) {
      await activeFormat.validate({
        $,
        format:
          form.format
      });
    }

    if (
      activeFormat &&
      typeof activeFormat.serialize ===
        "function"
    ) {
      formatExtra =
        (
          await activeFormat.serialize({
            $,
            format:
              form.format
          })
        ) || {};
    }

    const compId =
      editingId ||
      currentSavedCompId ||
      makeCompetitionId(form);

    const ref =
      db
        .collection("competitions")
        .doc(compId);

    const writeToken = db.collection("competitions").doc().id;
    const lake = selectedLake(form.lakeId);

    const reg =
      registrationDates(form);

    const payment = {
      enabled:
        Boolean(
          form.payEnabled
        ),

      price:
        form.payEnabled ? form.price : null,

      currency:
        form.currency ||
        "UAH",

      details:
        form.payDetails ||
        ""
    };

    const status =
      registrationStatus(reg);

    const durationHours =
      (
        form.finishDt.getTime() -
        form.startDt.getTime()
      ) / 3600000;

    /*
     * КРИТИЧНО:
     *
     * formatExtra йде ПЕРШИМ.
     *
     * baseFormat та entryType
     * записуємо ПІСЛЯ нього,
     * щоб plugin їх не затер.
     */
    const engine = {
      ...formatExtra,

      baseFormat:
        form.format,

      entryType
    };

    const data = {
      compId,
      adminEditToken: writeToken,

      type:
        form.type,

      year:
        Number(form.year),

      name:
        form.name,

      title:
        form.name,

      brand:
        "STOLAR CARP",

      format:
        form.format,

      /*
       * ОСНОВНЕ ПОЛЕ.
       */
      entryType,

      engine,

      lake,

      lakeId:
        lake.id,

      startAt:
        fb.firestore.Timestamp
          .fromDate(
            form.startDt
          ),

      finishAt:
        fb.firestore.Timestamp
          .fromDate(
            form.finishDt
          ),

      schedule: {
        startAt:
          fb.firestore.Timestamp
            .fromDate(
              form.startDt
            ),

        finishAt:
          fb.firestore.Timestamp
            .fromDate(
              form.finishDt
            ),

        durationHours:
          Number(
            durationHours.toFixed(2)
          )
      },

      stagesCount:
        form.type === "season"
          ? Math.max(
              1,
              Number(
                form.stagesCount
              )
            )
          : 1,

      hasFinal:
        form.type === "season"
          ? Boolean(
              form.hasFinal
            )
          : false,

      registration: {
        ...reg
      },

      /*
       * Залишаємо тільки потрібні
       * legacy-поля.
       */
      regMode:
        reg.mode,

      regOpen:
        reg.openDate,

      regClose:
        reg.closeDate,

      payment,

      payEnabled:
        payment.enabled,

      price:
        payment.price,

      currency:
        payment.currency,

      payDetails:
        payment.details,

      status,

      registrationStatus:
        status,

      isOpen:
        status === "open",

      updatedAt:
        fb.firestore
          .FieldValue
          .serverTimestamp()
    };

    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      const previous = snapshot.data() || {};

      if (editingId && !snapshot.exists) {
        throw new Error("Змагання більше не існує.");
      }
      if (editingId && (expectedRevision === null ||
          expectedRevision !== competitionRevision(previous))) {
        throw new Error("Змагання вже змінено в іншому вікні. Перевибери його й перевір правки перед збереженням.");
      }
      if (snapshot.exists && (previous.type || "season") !== form.type) {
        throw new Error("Тип збереженого змагання змінити не можна.");
      }

      if (snapshot.exists && (previous.entryType || previous.engine?.entryType ||
          entryTypeFromFormat(previous.format || previous.engine?.baseFormat))
          .toLowerCase() !== entryType) {
        throw new Error("Змінити TEAM/SOLO після збереження не можна: це впливає на облік учасників.");
      }

      const existingEvents = Array.isArray(previous.events) ? previous.events : [];
      const syncedEvents = form.type === "season" && syncStages
        ? existingEvents.map(event => syncInheritedEvent(event, previous, data))
        : existingEvents;
      let events = buildEvents({ ...form, entryType }, reg, payment, syncedEvents);
      if (form.stagePlan) {
        let index = 0;
        events = events.map(event => {
          const stage = isFinalEvent(event) ? form.stagePlan.find(row => row.id === "final") : form.stagePlan[index++];
          if (!stage) throw new Error("Не вдалося зіставити налаштування етапу.");
          const startAt = fb.firestore.Timestamp.fromDate(stage.startDt);
          const finishAt = fb.firestore.Timestamp.fromDate(stage.finishDt);
          const previousStart = timestampToDate(stage.saved?.startAt || stage.saved?.schedule?.startAt || stage.saved?.startDate);
          const startChanged = !previousStart || dateTimeLocal(previousStart) !== dateTimeLocal(stage.startDt);
          const registration = !startChanged && stage.saved?.registration
            ? event.registration : event.registration?.mode === "manual" && stage.saved?.registration?.mode === "manual"
              ? event.registration : registrationDates({ ...form, startDt: stage.startDt });
          const status = registrationStatus(registration);
          const stagePayment = { ...(event.payment ?? {}), ...stage.payment };
          const priorPayment = stage.saved?.payment;
          if (priorPayment && !syncStages) {
            stagePayment.currency = priorPayment.currency || stagePayment.currency;
            stagePayment.details = priorPayment.details ?? stagePayment.details;
          }
          return { ...event, lake: stage.lake, lakeId: stage.lake.id, lakeName: stage.lake.name,
            startAt, finishAt, schedule: { ...(event.schedule ?? {}), startAt, finishAt,
              durationHours: Number(((stage.finishDt - stage.startDt) / 3600000).toFixed(2)) },
            registration, status, isOpen: status === "open",
            payment: stagePayment, price: stagePayment.price, payEnabled: stagePayment.enabled,
            currency: stagePayment.currency, payDetails: stagePayment.details
          };
        });
      }
      const update = { ...data };
      if (seasonRankingConfig) update.seasonRankingConfig = seasonRankingConfig;

      if (!snapshot.exists) {
        update.createdAt = fb.firestore.FieldValue.serverTimestamp();
      }
      if (!snapshot.exists || events.length !== existingEvents.length ||
          events.some((event, index) => event !== existingEvents[index])) {
        update.events = events;
      }

      transaction.set(ref, update, { merge: true });
    });

    if (!isEditMode) {
      currentSavedCompId = compId;
      clearDraft();
    } else if (selCompetition?.value === compId && loadedRevision === expectedRevision) {
      loadedRevision = null;
      try {
        const saved = (await ref.get({ source: "server" })).data() || {};
        if (selCompetition?.value === compId && loadedRevision === null &&
            saved.adminEditToken === writeToken) {
          loadedRevision = competitionRevision(saved);
        }
      } catch (error) {
        console.warn("Збережено, але нову версію форми не вдалося перевірити.", error);
      }
    }

    clearCompetitionCaches();

    return compId;
  }

  // =========================================================
  // LOAD COMPETITION
  // =========================================================

  async function loadCompetition(
    compId
  ) {
    const generation = ++loadGeneration;
    currentSavedCompId = "";
    loadedRevision = null;
    if (inpSyncStages) inpSyncStages.checked = false;
    stageEditsLocked = true;
    if (!compId) { savedStages = []; stageDraft.clear(); renderSeasonPlan(false); return; }

    const snap =
      await db
        .collection("competitions")
        .doc(compId)
        .get();

    if (!snap.exists) {
      throw new Error(
        "Змагання не знайдено."
      );
    }

    if (generation !== loadGeneration || selCompetition?.value !== compId) return;

    const data = snap.data() || {};
    const events = Array.isArray(data.events) ? data.events : [];
    const regularCount = events.filter(event => !isFinalEvent(event)).length;

    if (regularCount && !Array.from(inpStagesCount.options).some(
      option => Number(option.value) === regularCount
    )) {
      inpStagesCount.add(new Option(String(regularCount), String(regularCount)));
    }

    const start =
      timestampToDate(
        data.startAt ||
        data.schedule?.startAt
      );

    const finish =
      timestampToDate(
        data.finishAt ||
        data.schedule?.finishAt
      );

    const reg =
      data.registration || {};

    const payment =
      data.payment || {};

    applyForm({
      type:
        data.type || "season",

      year:
        String(
          data.year || ""
        ),

      name:
        data.name ||
        data.title ||
        "",

      format:
        data.format ||
        data.engine?.baseFormat ||
        "classic",

      lakeId:
        data.lakeId ||
        data.lake?.id ||
        "",

      lakeName:
        data.lake?.name || data.lakeName || "",

      startAt:
        dateTimeLocal(start),

      finishAt:
        dateTimeLocal(finish),

      stagesCount:
        regularCount || data.stagesCount || 3,

      hasFinal:
        events.length ? events.some(isFinalEvent) : data.hasFinal === true,

      seasonRankingConfig: data.seasonRankingConfig,

      regMode:
        reg.mode ||
        data.regMode ||
        "auto",

      regOpen:
        reg.openDate ||
        data.regOpen ||
        "",

      regClose:
        reg.closeDate ||
        data.regClose ||
        "",

      payEnabled:
        (
          payment.enabled ??
          data.payEnabled
        ) !== false,

      price:
        payment.price ??
        data.price ??
        null,

      currency:
        payment.currency ||
        data.currency ||
        "UAH",

      payDetails:
        payment.details ||
        data.payDetails ||
        ""
    });

    stageEditsLocked = false;
    setSavedSeasonPlan(events, data);
    renderSeasonPlan(false);
    await activateFormat(
      data.format ||
      data.engine?.baseFormat ||
      "classic",
      data.engine || {}
    );

    if (generation !== loadGeneration || selCompetition?.value !== compId) return;
    currentSavedCompId = compId;
    loadedRevision = competitionRevision(data);

    setSeasonVisibility();
    updateDurationUI();
    updateRegUI();

    setStatus(
      "Завантажено ✅"
    );
  }

  // =========================================================
  // COMPETITION LIST
  // =========================================================

  async function loadCompetitionsList() {
    if (!selCompetition) return;
    ++loadGeneration;
    currentSavedCompId = "";

    selCompetition.innerHTML =
      '<option value="">Завантаження…</option>';

    const snap =
      await db
        .collection("competitions")
        .get();

    const items =
      snap.docs
        .map(doc => {
          const data =
            doc.data() || {};

          return {
            id:
              doc.id,

            year:
              Number(
                data.year || 0
              ),

            name:
              data.name ||
              data.title ||
              doc.id
          };
        })
        .sort(
          (a, b) =>
            b.year - a.year ||
            a.name.localeCompare(
              b.name,
              "uk"
            )
        );

    selCompetition.innerHTML =
      '<option value="">— вибери —</option>' +
      items
        .map(
          item =>
            `<option value="${esc(
              item.id
            )}">${esc(
              `${item.id} — ${item.name}`
            )}</option>`
        )
        .join("");
  }

  // =========================================================
  // ACTIVE
  // =========================================================

  async function makeActive(
    compId
  ) {
    if (!compId) {
      throw new Error(
        "Спочатку збережи змагання."
      );
    }

    const ref = db.collection("competitions").doc(compId);
    const settingsRef = db.collection("settings").doc("app");

    await db.runTransaction(async tx => {
      const [snap, settings] = await Promise.all([tx.get(ref), tx.get(settingsRef)]);
      if (!snap.exists) throw new Error("Змагання більше не існує.");

      const current = settings.data() || {};
      const currentKey = normalize(current.activeKey || current.activeStageResultsId);
      if (activeCompetitionId(current) === compId &&
          (!currentKey || currentKey.startsWith(`${compId}__`))) return;

      const competition = snap.data() || {};
      const first = (Array.isArray(competition.events) ? competition.events : [])
        .filter(event => !isFinalEvent(event))
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))[0];
      const stageId = first?.key || first?.stageId || first?.id ||
        (competition.type === "oneoff" ? "main" : "stage-1");
      tx.set(settingsRef, {
        ...clearActiveSelection(),
        activeCompetitionId: compId,
        activeStageId: stageId,
        activeStageTitle: first?.title || first?.name || "",
        liveClosed: false,
        updatedAt: fb.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
    });

    clearCompetitionCaches();
  }

  // =========================================================
  // DELETE
  // =========================================================

  function activeCompetitionId(settings) {
    return settings.activeCompetitionId || settings.activeCompetition ||
      settings.competitionId || "";
  }

  function clearActiveSelection() {
    return {
      activeCompetitionId: "", activeCompetition: "", competitionId: "",
      activeStageId: "", stageId: "", activeStageTitle: "",
      activeKey: "", activeStageResultsId: "", liveClosed: true
    };
  }

  function belongsToCompetition(doc, compId) {
    const data = doc.data() || {};
    const ownerIds = [data.competitionId, data.compId].map(normalize).filter(Boolean);
    if (ownerIds.length) return ownerIds.every(id => id === compId);
    return doc.id === compId || doc.id.startsWith(`${compId}__`) ||
      doc.id.startsWith(`${compId}||`);
  }

  async function ownedDocuments(collection, compId) {
    const key = fb.firestore.FieldPath.documentId();
    // The upper bound increments the last ASCII separator. It includes
    // all suffixes, not just those lexically before a Unicode sentinel.
    const queries = [
      collection.where("compId", "==", compId),
      collection.where("competitionId", "==", compId),
      collection.where(key, "==", compId),
      collection.where(key, ">=", `${compId}__`).where(key, "<", `${compId}_${String.fromCharCode(96)}`),
      collection.where(key, ">=", `${compId}||`).where(key, "<", `${compId}|}`)
    ];
    const matches = new Map();
    for (const snap of await Promise.all(queries.map(query =>
      query.limit(399).get({ source: "server" })))) {
      if (snap.size >= 399) {
        throw new Error("Забагато пов’язаних документів для безпечного видалення через адмінпанель.");
      }
      for (const doc of snap.docs) {
        if (belongsToCompetition(doc, compId)) matches.set(doc.id, doc);
      }
    }
    return [...matches.values()];
  }

  async function relatedDocuments(compId) {
    const collections = [
      "registrations", "registrations_deleted", "public_participants", "weighings",
      "judgeTokens", "mealOrders", "mealSettings", "mealPublicOrders",
      "mealPublicOrderEvents", "stages", "stageResults"
    ];
    const groups = await Promise.all([
      db.collection("competitions").doc(compId).collection("stages")
        .get({ source: "server" }).then(snap => snap.docs.map(doc => doc.ref)),
      ...collections.map(async name => {
        const docs = await ownedDocuments(db.collection(name), compId);
        if (name !== "stageResults") return docs.map(doc => doc.ref);
        if (docs.some(doc => doc.data()?.retainedForSectorHistory === true)) {
          throw new Error("Результати цього закритого змагання збережено в історії. Видалення заблоковано.");
        }

        const teams = await Promise.all(docs.map(doc =>
          doc.ref.collection("teams").get({ source: "server" })));
        return [...teams.flatMap(snap => snap.docs.map(doc => doc.ref)),
          ...docs.map(doc => doc.ref)];
      })
    ]);
    return groups.flat();
  }

  async function deleteCompetition(
    compId
  ) {
    const ref =
      db
        .collection("competitions")
        .doc(compId);

    const snap =
      await ref.get();

    if (!snap.exists) {
      throw new Error(
        "Змагання не знайдено."
      );
    }

    const competition =
      snap.data() || {};

    const oneoff =
      competition.type ===
        "oneoff" ||
      compId.startsWith(
        "oneoff-"
      );

    const typed =
      prompt(
        oneoff
          ? (
              `ONE-OFF буде видалено повністю:\n\n` +
              `${compId}\n\n` +
              `Введи DELETE`
            )
          : (
              `Видалити:\n${compId}\n\n` +
              `Введи DELETE`
            )
      );

    if (
      normalize(typed)
        .toUpperCase() !==
      "DELETE"
    ) {
      throw new Error(
        "Видалення скасовано."
      );
    }

    const refs = await relatedDocuments(compId);
    if (!oneoff && refs.length) {
      throw new Error("Сезон має пов’язані дані. Видалення заблоковано, щоб їх зберегти.");
    }
    if (!oneoff) {
      const year = normalize(competition.year);
      if (!/^\d{4}$/.test(year)) {
        throw new Error("Неможливо перевірити архів: у сезону немає коректного року.");
      }
      const archive = await ownedDocuments(
        db.collection("seasonResults").doc(year).collection("stages"), compId);
      if (archive.length) {
        throw new Error("Сезон має архівні результати. Видалення заблоковано.");
      }
    }

    // Keep the parent, related documents and LIVE pointer in one commit.
    // Large deletions need an explicit maintenance workflow, not partial batches.
    if (refs.length > 398) {
      throw new Error("Забагато пов’язаних документів для безпечного видалення через адмінпанель.");
    }
    const settingsRef = db.collection("settings").doc("app");
    await db.runTransaction(async tx => {
      const [current, settings] = await Promise.all([tx.get(ref), tx.get(settingsRef)]);
      if (!current.exists) throw new Error("Змагання більше не існує.");
      const latest = current.data() || {};
      if (competitionRevision(latest) !== competitionRevision(competition) ||
          latest.type !== competition.type) {
        throw new Error("Змагання змінилося. Онови список перед видаленням.");
      }

      for (const related of refs) tx.delete(related);
      tx.delete(ref);
      const selection = settings.data() || {};
      const pointsAtCompetition = [selection.activeKey, selection.activeStageResultsId]
        .some(key => normalize(key).startsWith(`${compId}__`));
      const activeId = activeCompetitionId(selection);
      if (activeId === compId || (!activeId && pointsAtCompetition)) {
        tx.set(settingsRef, {
          ...clearActiveSelection(),
          updatedAt: fb.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      } else if (pointsAtCompetition) {
        tx.set(settingsRef, {
          activeKey: "", activeStageResultsId: "",
          updatedAt: fb.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      }
    });
    const deleted = refs.length + 1;

    clearCompetitionCaches();

    return deleted;
  }

  // =========================================================
  // TABS
  // =========================================================

  function gotoMode(edit) {
    const next =
      new URL(location.href);

    if (edit) {
      next.searchParams.set(
        "mode",
        "edit"
      );
    } else {
      next.searchParams.delete(
        "mode"
      );
      next.searchParams.delete(
        "compId"
      );
    }

    location.href =
      next.toString();
  }

  function setModeUI() {
    tabCreate?.classList.toggle(
      "pill--active",
      !isEditMode
    );

    tabEdit?.classList.toggle(
      "pill--active",
      isEditMode
    );

    if (inpType) inpType.disabled = isEditMode;

    if (isEditMode) {
      show(editPicker);
      show(deleteWrap);
    } else {
      hide(editPicker);
      hide(deleteWrap);
    }
  }

  // =========================================================
  // RESET
  // =========================================================

  async function resetForm() {
    clearDraft();
    stageDraft = new Map();
    savedStages = [];
    stageRows.replaceChildren();

    currentSavedCompId = "";

    if (inpType) {
      inpType.value =
        "season";
    }

    if (inpYear) {
      inpYear.value = "";
    }

    if (inpName) {
      inpName.value = "";
    }

    if (inpFormat) {
      inpFormat.value =
        "classic";
    }

    if (inpLake) {
      inpLake.value = "";
    }

    if (inpStartAt) {
      inpStartAt.value = "";
    }

    if (inpFinishAt) {
      inpFinishAt.value = "";
    }

    if (inpStagesCount) {
      inpStagesCount.value =
        "3";
    }

    if (inpHasFinal) {
      inpHasFinal.value =
        "yes";
    }

    if (inpQualifyingBestCount) inpQualifyingBestCount.value = "";
    if (inpFinalistCount) inpFinalistCount.value = "";

    if (inpRegMode) {
      inpRegMode.value =
        "auto";
    }

    if (inpRegOpen) {
      inpRegOpen.value = "";
    }

    if (inpRegClose) {
      inpRegClose.value = "";
    }

    if (inpPayEnabled) {
      inpPayEnabled.value =
        "yes";
    }

    if (inpPrice) {
      inpPrice.value = "";
    }

    if (inpCurrency) {
      inpCurrency.value =
        "UAH";
    }

    if (inpPayDetails) {
      inpPayDetails.value = "";
    }

    await activateFormat(
      "classic"
    );

    setSeasonVisibility();
    updateDurationUI();
    updateRegUI();

    setMsg(
      '<span class="ok">✅ Чернетку скинуто</span>'
    );
  }

  // =========================================================
  // EVENTS
  // =========================================================

  function bindUI() {
    stageRows.addEventListener("input", () => { collectStageInputs(); updateStagePaymentUI(); saveDraft(); });
    stageRows.addEventListener("change", event => {
      collectStageInputs();
      if (event.target.dataset.field === "lake") {
        const row = event.target.closest("[data-round]");
        const box = [...bulkStageTargets.querySelectorAll("input")].find(i => i.value === row.dataset.round);
        const title = row.querySelector("legend").textContent;
        const name = event.target.value ? " · " + event.target.selectedOptions[0].text : "";
        if (box) box.nextSibling.textContent = " " + title + name;
      }
      updateStagePaymentUI(); saveDraft();
    });
    $("applyStagePrice").addEventListener("click", () => {
      const price = stagePrice($("bulkStagePrice").value);
      const selected = [...bulkStageTargets.querySelectorAll("input:checked")].map(i => i.value);
      const message = $("bulkStageMessage");
      if (price === null || !selected.length) {
        message.textContent = "Вкажи суму та вибери хоча б одне змагання.";
        return;
      }
      collectStageInputs();
      for (const id of selected) stageDraft.set(id, { ...stageDraft.get(id), price: String(price), enabled: true });
      renderSeasonPlan(false);
      message.textContent = "Внесок застосовано до " + selected.length + " із вибраних змагань.";
      saveDraft();
    });
    if (tabCreate) {
      tabCreate.onclick =
        () => gotoMode(false);
    }

    if (tabEdit) {
      tabEdit.onclick =
        () => gotoMode(true);
    }

    inpType?.addEventListener(
      "change",
      () => {
        setSeasonVisibility();
        saveDraft();
      }
    );

    inpFormat?.addEventListener(
      "change",
      async () => {
        await activateFormat(
          inpFormat.value
        );

        saveDraft();
      }
    );

    [
      inpYear,
      inpName,
      inpLake,
      inpStartAt,
      inpFinishAt,
      inpStagesCount,
      inpHasFinal,
      inpQualifyingBestCount,
      inpFinalistCount,
      inpRegMode,
      inpRegOpen,
      inpRegClose,
      inpPayEnabled,
      inpPrice,
      inpCurrency,
      inpPayDetails
    ]
      .filter(Boolean)
      .forEach(el => {
        const handler = () => {
          updateSeasonRankingUI();
          if ([inpStagesCount, inpHasFinal, inpPayEnabled].includes(el)) renderSeasonPlan();
          updateDurationUI();
          updateRegUI();
          saveDraft();
        };

        el.addEventListener(
          "change",
          handler
        );

        el.addEventListener(
          "input",
          handler
        );
      });

    if (btnResetDraft) {
      if (isEditMode) hide(btnResetDraft);
      btnResetDraft.onclick =
        resetForm;
    }

    const showLoadError = error => {
      setStatus("Помилка завантаження ❌");
      setMsg(`<span class="err">❌ ${esc(error.message)}</span>`);
    };

    if (btnReloadList) {
      btnReloadList.onclick = () => {
        if (!saveInProgress) loadCompetitionsList().catch(showLoadError);
      };
    }

    if (selCompetition) {
      selCompetition.onchange = async () => {
        const id = selCompetition.value;
        try {
          await loadCompetition(id);
        } catch (error) {
          if (selCompetition.value === id) showLoadError(error);
        }
      };
    }

    if (btnSave) {
      btnSave.onclick =
        async () => {
          if (saveInProgress) return;
          saveInProgress = true;
          btnSave.disabled = true;

          try {
            setStatus(
              "Збереження…"
            );

            setMsg(
              '<span class="muted">Збереження…</span>'
            );

            const editingId =
              isEditMode
                ? (
                    selCompetition
                      ?.value || ""
                  )
                : "";

            if (isEditMode && (!editingId || editingId !== currentSavedCompId)) {
              throw new Error("Вибери змагання й дочекайся завантаження форми.");
            }

            const id =
              await saveCompetition(
                editingId
              );

            setStatus(
              "Збережено ✅"
            );

            setMsg(
              `<span class="ok">✅ Збережено:</span> ${esc(
                id
              )}`
            );

            setDebug("");

          } catch (error) {
            setStatus(
              "Помилка ❌"
            );

            setMsg(
              `<span class="err">❌ ${esc(
                error.message
              )}</span>`
            );

            setDebug(
              error.message
            );
          } finally {
            saveInProgress = false;
            btnSave.disabled = false;
          }
        };
    }

    if (btnMakeActive) {
      btnMakeActive.onclick =
        async () => {
          if (saveInProgress) return;
          saveInProgress = true;
          btnMakeActive.disabled = true;

          try {
            let id =
              isEditMode
                ? (
                    selCompetition
                      ?.value || ""
                  )
                : currentSavedCompId;

            if (isEditMode && (!id || id !== currentSavedCompId)) {
              throw new Error("Вибери змагання й дочекайся завантаження форми.");
            }

            if (!id) {
              id =
                await saveCompetition();

              currentSavedCompId =
                id;
            }

            await makeActive(id);

            setMsg(
              `<span class="ok">✅ Активне:</span> ${esc(
                id
              )}`
            );

          } catch (error) {
            setMsg(
              `<span class="err">❌ ${esc(
                error.message
              )}</span>`
            );
          } finally {
            saveInProgress = false;
            btnMakeActive.disabled = false;
          }
        };
    }

    if (btnDelete) {
      btnDelete.onclick =
        async () => {
          if (saveInProgress) return;
          saveInProgress = true;
          btnDelete.disabled = true;
          try {
            const id =
              selCompetition?.value;

            if (!id) {
              throw new Error(
                "Вибери змагання."
              );
            }

            setStatus(
              "Видалення…"
            );

            const count =
              await deleteCompetition(
                id
              );

            let refreshFailed = false;
            try {
              await loadCompetitionsList();
            } catch (error) {
              refreshFailed = true;
              console.warn("Змагання видалено, але список не оновився.", error);
            }

            setStatus(
              "Видалено ✅"
            );

            setMsg(
              `<span class="ok">✅ Видалено.</span> Документів: ${count}` +
              (refreshFailed ? " Не вдалося оновити список. Натисни «Оновити»." : "")
            );

          } catch (error) {
            setStatus(
              "Помилка ❌"
            );

            setMsg(
              `<span class="err">❌ ${esc(
                error.message
              )}</span>`
            );
          } finally {
            saveInProgress = false;
            btnDelete.disabled = false;
          }
        };
    }
  }

  // =========================================================
  // INIT
  // =========================================================

  async function init() {
    try {
      await waitForFirebase();

      bindUI();

      auth.onAuthStateChanged(
        async user => {
          if (
            !user ||
            !await isAdminUser(user)
          ) {
            show(gate);
            hide(app);

            setStatus(
              user
                ? "Доступ заборонено ❌"
                : "Нема сесії"
            );

            return;
          }

          hide(gate);
          show(app);

          setModeUI();

          void loadLakes();

          if (isEditMode) {
            try {
              await loadCompetitionsList();
            } catch (error) {
              setStatus("Помилка завантаження ❌");
              setDebug(error.message);
              return;
            }

            const compId =
              url.searchParams.get(
                "compId"
              );

            if (
              compId &&
              selCompetition
            ) {
              selCompetition.value =
                compId;

              try {
                await loadCompetition(compId);
              } catch (error) {
                setStatus("Помилка завантаження ❌");
                setDebug(error.message);
              }
            }

          } else {
            const draft =
              loadDraft();

            if (draft) {
              applyForm(draft);
              renderSeasonPlan(false);

              await activateFormat(
                draft.format ||
                "classic"
              );

              setStatus(
                "Чернетку відновлено ✅"
              );

            } else {
              await activateFormat(
                inpFormat?.value ||
                "classic"
              );

              setStatus(
                "Створення"
              );
            }
          }

          setSeasonVisibility();
          updateDurationUI();
          updateRegUI();
        }
      );

    } catch (error) {
      show(gate);
      hide(app);

      setStatus(
        "Firebase ❌"
      );

      setDebug(
        error.message
      );
    }
  }

  init();

})();
