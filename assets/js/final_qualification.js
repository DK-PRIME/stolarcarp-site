// assets/js/final_qualification.js
// STOLAR CARP • Автоматичне формування фіналістів
//
// =========================================================
// FIRESTORE STRUCTURE
// =========================================================
//
// ЄДИНЕ ДЖЕРЕЛО ФІНАЛЬНОЇ КВАЛІФІКАЦІЇ:
//
// finalQualifications/{year}
// finalQualifications/{year}/teams/{teamId}
//
// Наприклад:
//
// finalQualifications/2026
// finalQualifications/2026/teams/TEAM_ID
//
// finalQualifications/2027
// finalQualifications/2027/teams/TEAM_ID
//
// finalQualifications/2028
// finalQualifications/2028/teams/TEAM_ID
//
// КОЖЕН СЕЗОН ФІЗИЧНО ВІДОКРЕМЛЕНИЙ.
//
// finalInvites ЦЕЙ ФАЙЛ НЕ ВИКОРИСТОВУЄ.
//
// =========================================================
// ЛОГІКА
// =========================================================
//
// • автоматично знаходить:
//      seasonRating/2026
//      seasonRating/2027
//      seasonRating/2028
//      ...
//
// • фінальний етап НЕ бере участі
//   в рейтингових балах;
//
// • рейтинг:
//
//      1. два найкращі результати;
//      2. менше балів = краще;
//      3. більша загальна вага;
//      4. більший Big Fish;
//
// • ліміті фіналу доступних команд -> invited;
//
// • всі наступні -> reserve;
//
// • declined:
//      - не повертається автоматично;
//      - не займає місце у ліміті фіналу;
//
// • confirmed:
//      - не скидається автоматично;
//      - займає місце у ліміті фіналу;
//
// • якщо finalist declined:
//      наступна команда з рейтингу
//      автоматично отримує invited;
//
// • rank оновлюється відповідно
//   до актуального рейтингу;
//
// • сезони НЕ змішуються.
//
// =========================================================
// ВАЖЛИВО
// =========================================================
//
// WRITE виконується ТІЛЬКИ під ADMIN UID.
//
// Це browser-side automation.
//
// Тобто автоматичний sync працює,
// коли сторінка з цим JS відкрита
// під admin-сесією.
//
// =========================================================

(function () {
  "use strict";

  const LOG =
    "[STOLAR CARP final_qualification]";

  // =========================================================
  // CONFIG
  // =========================================================

  const DEFAULT_FINALIST_COUNT = 18;

  const DEFAULT_BEST_COUNT = 2;

  const ABSENT_POINTS = 8;

  const QUALIFICATIONS_COLLECTION =
    "finalQualifications";

  const RATING_COLLECTION =
    "seasonRating";

  const RESULTS_COLLECTION =
    "seasonResults";

  const COMPETITIONS_COLLECTION =
    "competitions";

  const ADMIN_UID =
    "5Dt6fN64c3aWACYV1WacxV2BHDl2";

  /*
   * Firestore batch максимум 500 writes.
   * Беремо запас.
   */
  const BATCH_LIMIT = 400;

  const COMPETITIONS_CACHE_MS =
    60 * 1000;

  // =========================================================
  // FIREBASE STATE
  // =========================================================

  let auth = null;

  let db = null;

  let fb = null;

  let currentUser = null;

  let unsubscribeRatings = null;

  /*
   * Один listener на кожен сезон:
   *
   * finalQualifications/{year}/teams
   */
  const qualificationListeners =
    new Map();

  /*
   * Захист від паралельного sync
   * одного і того самого сезону.
   */
  const syncStateByYear =
    new Map();

  /*
   * Кеш competitions.
   */
  let competitionsCache =
    null;

  let competitionsCacheAt =
    0;

  // =========================================================
  // HELPERS
  // =========================================================

  function normalize(
    value
  ) {
    return String(
      value ?? ""
    ).trim();
  }

  function clean(
    value
  ) {
    return normalize(
      value
    )
      .toLowerCase()
      .replace(
        /\s+/g,
        " "
      );
  }

  function num(
    value
  ) {
    const number =
      Number(
        value
      );

    return Number.isFinite(
      number
    )
      ? number
      : 0;
  }

  function serverTimestamp() {
    return fb
      .firestore
      .FieldValue
      .serverTimestamp();
  }

  function isValidYear(
    value
  ) {
    return /^\d{4}$/.test(
      normalize(
        value
      )
    );
  }

  function isAdminUser(
    user
  ) {
    return Boolean(
      user &&
      user.uid ===
        ADMIN_UID
    );
  }

  function sleep(
    ms
  ) {
    return new Promise(
      resolve => {
        setTimeout(
          resolve,
          ms
        );
      }
    );
  }

  // =========================================================
  // FIREBASE READY
  // =========================================================

  async function waitFirebase(
    maxMs = 15000
  ) {
    const startedAt =
      Date.now();

    while (
      Date.now() -
        startedAt <
      maxMs
    ) {
      if (
        window.scAuth &&
        window.scDb &&
        window.firebase
      ) {
        return;
      }

      await sleep(
        100
      );
    }

    throw new Error(
      "Firebase не готовий."
    );
  }

  // =========================================================
  // FINAL DETECTOR
  // =========================================================

  function isFinalStage(
    stage
  ) {
    if (!stage) {
      return false;
    }

    const raw =
      clean(
        `${
          stage.stageDocId ||
          ""
        } ${
          stage.stageId ||
          ""
        } ${
          stage.stageName ||
          ""
        } ${
          stage.title ||
          ""
        } ${
          stage.name ||
          ""
        } ${
          stage.type ||
          ""
        } ${
          stage.stageType ||
          ""
        }`
      );

    return (
      stage.isFinal ===
        true ||

      raw.includes(
        "final"
      ) ||

      raw.includes(
        "фінал"
      )
    );
  }

  // =========================================================
  // ARCHIVED REGULAR STAGES
  // =========================================================

  function stageSortValue(
    stage
  ) {
    const raw =
      normalize(
        stage.stageId ||
        stage.stageDocId ||
        stage.id
      );

    const match = raw.match(/(?:stage[-_ ]*)?(\d+)$/i);

    return match
      ? Number(
          match[1]
        )
      : 999999;
  }

  function seasonRankingConfig(rating, finalInfo) {
    const ratingSource = normalize(rating?.competitionId);
    const config = !ratingSource || ratingSource === finalInfo.competitionId
      ? rating?.seasonRankingConfig || finalInfo.seasonRankingConfig
      : finalInfo.seasonRankingConfig;
    const sane = (value, fallback) =>
      Number.isSafeInteger(value) && value > 0 ? value : fallback;
    return {
      qualifyingBestCount: sane(config?.qualifyingBestCount, DEFAULT_BEST_COUNT),
      finalistCount: sane(config?.finalistCount, DEFAULT_FINALIST_COUNT)
    };
  }

  function regularStageSource(item) {
    const id = typeof item === "string" ? item : item?.stageDocId || item?.id;
    const explicit = normalize(item?.compId || item?.competitionId);
    const separator = typeof id === "string" ? id.lastIndexOf("__") : -1;
    return explicit || (separator > 0 ? id.slice(0, separator) : "");
  }

  function getRegularArchivedStages(
    rating, competitionId
  ) {
    const archived =
      Array.isArray(
        rating?.archivedStages
      )
        ? rating.archivedStages
        : [];

    const hasOtherSources = archived.some(item => {
      const source = regularStageSource(item);
      return source && source !== competitionId;
    });
    const unique = new Set();
    return archived
      .filter(item => {
        const source = regularStageSource(item);
        if (competitionId && (source ? source !== competitionId : hasOtherSources)) return false;
        const id = normalize(typeof item === "string" ? item : item?.stageDocId || item?.id);
        if (!id || unique.has(id)) return false;
        unique.add(id);
        return true;
      })
      .map(
        item => {

          if (
            typeof item ===
            "string"
          ) {
            const stage = {
              stageDocId:
                normalize(
                  item
                ),

              stageId:
                normalize(
                  item
                ),

              stageName:
                normalize(
                  item
                ),

              type:
                "",

              stageType:
                "",

              isFinal:
                false,
              allowLegacyKey: !hasOtherSources
            };

            stage.isFinal =
              isFinalStage(
                stage
              );

            return stage;
          }

          const stage = {
            stageDocId:
              normalize(
                item?.stageDocId ||
                item?.id
              ),

            stageId:
              normalize(
                item?.stageId ||
                item?.stageDocId ||
                item?.id
              ),

            stageName:
              normalize(
                item?.stageName ||
                item?.title ||
                item?.name ||
                item?.stageId ||
                item?.stageDocId ||
                item?.id
              ),

            type:
              normalize(
                item?.type
              ),

            stageType:
              normalize(
                item?.stageType
              ),

            isFinal:
              item?.isFinal ===
              true,
            allowLegacyKey: !hasOtherSources
          };

          stage.isFinal =
            isFinalStage(
              stage
            );

          return stage;
        }
      )

      /*
       * Без ID етапу працювати
       * з archive неможливо.
       */
      .filter(
        stage =>
          Boolean(
            stage.stageDocId
          )
      )

      /*
       * ФІНАЛ виключаємо
       * з рейтингового розрахунку.
       */
      .filter(
        stage =>
          !isFinalStage(
            stage
          )
      )

      .sort(
        (
          a,
          b
        ) =>
          stageSortValue(
            a
          ) -
          stageSortValue(
            b
          )
      );
  }

  // =========================================================
  // NORMALIZE STANDING
  // =========================================================

  function normalizeStandingRow(
    row
  ) {
    return {
      teamId:
        normalize(
          row?.teamId
        ),

      team:
        normalize(
          row?.team ||
          row?.teamName
        ),

      zone:
        normalize(
          row?.zone
        ).toUpperCase(),

      overallPlace:
        num(
          row?.overallPlace ||
          row?.finalPlace ||
          row?.place
        ),

      zonePlace:
        num(
          row?.zonePlace
        ),

      points:
        num(
          row?.points ||
          row?.zonePlace
        ),

      totalWeight:
        num(
          row?.totalWeight
        ),

      bigFish:
        num(
          row?.bigFish
        ),

      totalCount:
        num(
          row?.totalCount
        )
    };
  }

  // =========================================================
  // STAGE MAP
  // =========================================================

  function computeStageMap(
    standings
  ) {
    const rows =
      (
        Array.isArray(
          standings
        )
          ? standings
          : []
      )
        .map(
          normalizeStandingRow
        );

    const byTeamId =
      new Map();

    const byTeamName =
      new Map();

    /*
     * Основні зони.
     */
    [
      "A",
      "B",
      "C"
    ].forEach(
      zone => {

        const zoneRows =
          rows
            .filter(
              row =>
                row.zone ===
                zone
            )
            .sort(
              (
                a,
                b
              ) => {

                /*
                 * Вага:
                 * більша = краще.
                 */
                if (
                  b.totalWeight !==
                  a.totalWeight
                ) {
                  return (
                    b.totalWeight -
                    a.totalWeight
                  );
                }

                /*
                 * Big Fish:
                 * більший = краще.
                 */
                if (
                  b.bigFish !==
                  a.bigFish
                ) {
                  return (
                    b.bigFish -
                    a.bigFish
                  );
                }

                /*
                 * Стабільний fallback.
                 */
                return String(
                  a.team
                ).localeCompare(
                  String(
                    b.team
                  ),
                  "uk"
                );
              }
            );

        zoneRows.forEach(
          (
            row,
            index
          ) => {

            const zonePlace =
              row.zonePlace ||
              index + 1;

            const fixed = {
              ...row,

              zonePlace,

              points:
                zonePlace
            };

            if (
              fixed.teamId
            ) {
              byTeamId.set(
                fixed.teamId,
                fixed
              );
            }

            if (
              fixed.team
            ) {
              byTeamName.set(
                clean(
                  fixed.team
                ),
                fixed
              );
            }
          }
        );
      }
    );

    /*
     * Fallback для результатів,
     * у яких немає A/B/C.
     */
    rows
      .filter(
        row =>
          ![
            "A",
            "B",
            "C"
          ].includes(
            row.zone
          )
      )
      .forEach(
        row => {

          const fixed = {
            ...row,

            points:
              row.points ||
              row.zonePlace ||
              row.overallPlace ||
              0
          };

          if (
            fixed.teamId
          ) {
            byTeamId.set(
              fixed.teamId,
              fixed
            );
          }

          if (
            fixed.team
          ) {
            byTeamName.set(
              clean(
                fixed.team
              ),
              fixed
            );
          }
        }
      );

    return {
      byTeamId,
      byTeamName
    };
  }

  // =========================================================
  // LOAD ARCHIVED STAGES
  // =========================================================

  async function loadArchiveStageMaps(
    seasonYear,
    regularStages
  ) {
    const result =
      new Map();

    await Promise.all(
      regularStages.map(
        async stage => {

          try {

            const snapshot =
              await db
                .collection(
                  RESULTS_COLLECTION
                )
                .doc(
                  seasonYear
                )
                .collection(
                  "stages"
                )
                .doc(
                  stage.stageDocId
                )
                .get();

            if (
              !snapshot.exists
            ) {
              console.warn(
                LOG,
                seasonYear,
                "archive stage не знайдено:",
                stage.stageDocId
              );

              return;
            }

            const data =
              snapshot.data() ||
              {};

            result.set(
              stage.stageDocId,
              computeStageMap(
                Array.isArray(
                  data.standings
                )
                  ? data.standings
                  : []
              )
            );

          } catch (
            error
          ) {

            console.warn(
              LOG,
              seasonYear,
              "не вдалося прочитати stage",
              stage.stageDocId,
              error
            );
          }
        }
      )
    );

    return result;
  }

  // =========================================================
  // FIND TEAM IN ARCHIVE
  // =========================================================

  function findArchiveRowForTeam(
    stageMap,
    team
  ) {
    if (
      !stageMap ||
      !team
    ) {
      return null;
    }

    const teamId =
      normalize(
        team.teamId
      );

    const teamName =
      clean(
        team.team ||
        team.teamName
      );

    /*
     * teamId — головний ключ.
     */
    if (
      teamId &&
      stageMap
        .byTeamId
        .has(
          teamId
        )
    ) {
      return stageMap
        .byTeamId
        .get(
          teamId
        );
    }

    /*
     * Назва команди —
     * лише fallback.
     */
    if (
      teamName &&
      stageMap
        .byTeamName
        .has(
          teamName
        )
    ) {
      return stageMap
        .byTeamName
        .get(
          teamName
        );
    }

    return null;
  }

  // =========================================================
  // READ REGULAR STAGE RESULT
  // =========================================================

  function readRegularStageResult(
    team,
    stage,
    archiveMaps
  ) {
    if (
      isFinalStage(
        stage
      )
    ) {
      return null;
    }

    const archiveMap =
      archiveMaps.get(
        stage.stageDocId
      );

    const archiveRow =
      findArchiveRowForTeam(
        archiveMap,
        team
      );

    /*
     * Основне джерело:
     * seasonResults archive.
     */
    if (
      archiveRow
    ) {
      const place =
        num(
          archiveRow.zonePlace ||
          archiveRow.points
        );

      if (
        !place
      ) {
        return null;
      }

      return {
        place,

        points:
          place,

        totalWeight:
          num(
            archiveRow.totalWeight
          ),

        bigFish:
          num(
            archiveRow.bigFish
          )
      };
    }

    /*
     * Fallback:
     * seasonRating.teams[].stages
     */
    const stages =
      team?.stages ||
      {};

    const stageData =
      stages[
        stage.stageDocId
      ] ||
      (stage.allowLegacyKey !== false && stages[stage.stageId]) ||
      null;

    if (
      !stageData
    ) {
      return null;
    }

    const place =
      num(
        stageData.zonePlace ||
        stageData.points ||
        stageData.place
      );

    if (
      !place
    ) {
      return null;
    }

    return {
      place,

      points:
        place,

      totalWeight:
        num(
          stageData.totalWeight
        ),

      bigFish:
        num(
          stageData.bigFish
        )
    };
  }

  // =========================================================
  // TEAM RATING
  // =========================================================

  function calculateTeamRating(
    team,
    regularStages,
    archiveMaps,
    qualifyingBestCount = DEFAULT_BEST_COUNT
  ) {
    /*
     * Результат кожного
     * відбіркового етапу.
     *
     * Якщо команда не брала участі:
     * ABSENT_POINTS.
     */
    const results =
      regularStages.map(
        stage => {

          const result =
            readRegularStageResult(
              team,
              stage,
              archiveMaps
            );

          if (
            result
          ) {
            return {
              stageDocId:
                stage.stageDocId,

              points:
                result.points,

              totalWeight:
                result.totalWeight,

              bigFish:
                result.bigFish
            };
          }

          return {
            stageDocId:
              stage.stageDocId,

            points:
              ABSENT_POINTS,

            totalWeight:
              0,

            bigFish:
              0
          };
        }
      );

    /*
     * Вибираємо найкращі результати.
     *
     * 1. Менше points.
     * 2. Більша вага.
     * 3. Більший Big Fish.
     */
    const sorted =
      results
        .slice()
        .sort(
          (
            a,
            b
          ) => {

            if (
              a.points !==
              b.points
            ) {
              return (
                a.points -
                b.points
              );
            }

            if (
              b.totalWeight !==
              a.totalWeight
            ) {
              return (
                b.totalWeight -
                a.totalWeight
              );
            }

            return (
              b.bigFish -
              a.bigFish
            );
          }
        );

    const counted =
      sorted.slice(
        0,
        qualifyingBestCount
      );

    const ratingPoints =
      counted.reduce(
        (
          sum,
          row
        ) =>
          sum +
          num(
            row.points
          ),
        0
      );

    /*
     * Загальна вага:
     * по всіх регулярних етапах.
     */
    let totalWeight =
      0;

    /*
     * Максимальний Big Fish:
     * по всіх регулярних етапах.
     */
    let bigFish =
      0;

    regularStages.forEach(
      stage => {

        const result =
          readRegularStageResult(
            team,
            stage,
            archiveMaps
          );

        if (
          !result
        ) {
          return;
        }

        totalWeight +=
          num(
            result.totalWeight
          );

        bigFish =
          Math.max(
            bigFish,
            num(
              result.bigFish
            )
          );
      }
    );

    return {
      ratingPoints,
      totalWeight,
      bigFish
    };
  }

  // =========================================================
  // TEAM ACTIVE FILTER
  // =========================================================

  function isActiveRatingTeam(
    team
  ) {
    if (
      !team
    ) {
      return false;
    }

    /*
     * Якщо поля active немає —
     * команда активна.
     */
    if (
      team.active ===
      false
    ) {
      return false;
    }

    if (
      team.disabled ===
      true
    ) {
      return false;
    }

    if (
      team.deleted ===
      true
    ) {
      return false;
    }

    return true;
  }

  // =========================================================
  // BUILD SEASON RANKING
  // =========================================================

  async function buildSeasonRanking(
    seasonYear,
    rating,
    finalInfo,
    config
  ) {
    const regularStages =
      getRegularArchivedStages(
        rating, finalInfo.competitionId
      );

    if (
      !regularStages.length
    ) {
      return [];
    }

    const teams =
      Array.isArray(
        rating?.teams
      )
        ? rating.teams
            .filter(
              isActiveRatingTeam
            )
            .slice()
        : [];

    if (
      !teams.length
    ) {
      return [];
    }

    const archiveMaps =
      await loadArchiveStageMaps(
        seasonYear,
        regularStages
      );

    const uniqueTeamIds =
      new Set();

    const ranked =
      teams
        .map(
          team => {

            const teamId =
              normalize(
                team?.teamId
              );

            const teamName =
              normalize(
                team?.team ||
                team?.teamName
              );

            /*
             * teamId обов'язковий.
             */
            if (
              !teamId
            ) {
              console.warn(
                LOG,
                seasonYear,
                "команда без teamId пропущена:",
                teamName
              );

              return null;
            }

            /*
             * Один teamId =
             * один рядок рейтингу.
             */
            if (
              uniqueTeamIds.has(
                teamId
              )
            ) {
              console.warn(
                LOG,
                seasonYear,
                "duplicate teamId пропущено:",
                teamId
              );

              return null;
            }

            uniqueTeamIds.add(
              teamId
            );

            const ratingInfo =
              calculateTeamRating(
                team,
                regularStages,
                archiveMaps,
                config.qualifyingBestCount
              );

            return {
              teamId,

              teamName:
                teamName ||
                "Команда",

              ratingPoints:
                ratingInfo.ratingPoints,

              totalWeight:
                ratingInfo.totalWeight,

              bigFish:
                ratingInfo.bigFish
            };
          }
        )
        .filter(
          Boolean
        );

    /*
     * Глобальний рейтинг сезону.
     */
    ranked.sort(
      (
        a,
        b
      ) => {

        /*
         * 1.
         * Менше рейтингових балів.
         */
        if (
          a.ratingPoints !==
          b.ratingPoints
        ) {
          return (
            a.ratingPoints -
            b.ratingPoints
          );
        }

        /*
         * 2.
         * Більша загальна вага.
         */
        if (
          b.totalWeight !==
          a.totalWeight
        ) {
          return (
            b.totalWeight -
            a.totalWeight
          );
        }

        /*
         * 3.
         * Більший Big Fish.
         */
        if (
          b.bigFish !==
          a.bigFish
        ) {
          return (
            b.bigFish -
            a.bigFish
          );
        }

        /*
         * 4.
         * Детермінований fallback.
         */
        return String(
          a.teamName
        ).localeCompare(
          String(
            b.teamName
          ),
          "uk"
        );
      }
    );

    return ranked.map(
      (
        team,
        index
      ) => ({
        ...team,

        rank:
          index + 1
      })
    );
  }

  // =========================================================
  // FINAL COMPETITION DISCOVERY
  // =========================================================

  function getFinalEvent(
    competition
  ) {
    const events =
      Array.isArray(
        competition?.events
      )
        ? competition.events
        : [];

    return (
      events.find(
        event => {

          const key =
            normalize(
              event?.key ||
              event?.stageId ||
              event?.id
            );

          const text =
            clean(
              `${
                key
              } ${
                event?.title ||
                ""
              } ${
                event?.name ||
                ""
              } ${
                event?.label ||
                ""
              }`
            );

          return (
            event?.isFinal ===
              true ||

            clean(
              key
            ) ===
              "final" ||

            text.includes(
              "final"
            ) ||

            text.includes(
              "фінал"
            )
          );
        }
      ) ||
      null
    );
  }

  async function loadCompetitions() {
    if (
      competitionsCache &&
      Date.now() -
        competitionsCacheAt <
        COMPETITIONS_CACHE_MS
    ) {
      return competitionsCache;
    }

    const snapshot =
      await db
        .collection(
          COMPETITIONS_COLLECTION
        )
        .get();

    competitionsCache =
      snapshot.docs.map(
        doc => ({
          id:
            doc.id,

          data:
            doc.data() ||
            {}
        })
      );

    competitionsCacheAt =
      Date.now();

    return competitionsCache;
  }

  async function resolveFinalCompetition(
    seasonYear,
    rating
  ) {
    const year =
      String(
        seasonYear
      );

    /*
     * Якщо seasonRating явно
     * зберігає competitionId —
     * це найнадійніший варіант.
     */
    const ratingCompetitionId =
      normalize(
        rating?.finalCompetitionId ||
        rating?.competitionId
      );

    const competitions =
      await loadCompetitions();

    // ---------------------------------------------------------
    // 1. EXPLICIT COMPETITION ID
    // ---------------------------------------------------------

    if (
      ratingCompetitionId
    ) {
      const found =
        competitions.find(
          item =>
            item.id ===
            ratingCompetitionId
        );

      if (
        found &&
        (!normalize(found.data?.seasonYear || found.data?.year) ||
         normalize(found.data?.seasonYear || found.data?.year) === year) &&
        (!clean(found.data?.competitionType || found.data?.type) ||
         clean(found.data?.competitionType || found.data?.type) === "season")
      ) {
        const finalEvent =
          getFinalEvent(
            found.data
          );

        if (
          finalEvent
        ) {
          return {
            competitionId:
              found.id,
            seasonRankingConfig: found.data.seasonRankingConfig,

            finalStageId:
              normalize(
                finalEvent.stageId ||
                finalEvent.key ||
                finalEvent.id
              ) ||
              "final"
          };
        }
      }
      return null;
    }

    // ---------------------------------------------------------
    // 2. AUTO FIND BY YEAR
    // ---------------------------------------------------------

    const candidates =
      competitions.filter(
        item => {

          const competitionYear =
            normalize(
              item.data?.year ||
              item.data?.seasonYear
            );

          if (
            competitionYear !==
            year
          ) {
            return false;
          }

          const type =
            normalize(
              item.data?.competitionType || item.data?.type
            ).toLowerCase();

          /*
           * Якщо type порожній —
           * допускаємо.
           *
           * Якщо заданий —
           * має бути season.
           */
          if (
            type &&
            type !==
              "season"
          ) {
            return false;
          }

          return Boolean(
            getFinalEvent(
              item.data
            )
          );
        }
      );

    if (
      candidates.length ===
      1
    ) {
      const candidate =
        candidates[0];

      const finalEvent =
        getFinalEvent(
          candidate.data
        );

      return {
        competitionId:
          candidate.id,
        seasonRankingConfig: candidate.data.seasonRankingConfig,

        finalStageId:
          normalize(
            finalEvent?.stageId ||
            finalEvent?.key ||
            finalEvent?.id
          ) ||
          "final"
      };
    }

    /*
     * Якщо competitions кілька —
     * не вгадуємо.
     */
    if (
      candidates.length >
      1
    ) {
      console.error(
        LOG,
        year,
        "знайдено кілька season competitions з final:",
        candidates.map(
          item =>
            item.id
        )
      );

      return null;
    }

    // ---------------------------------------------------------
    // 3. FALLBACK season-{year}
    // ---------------------------------------------------------

    const fallbackId =
      `season-${year}`;

    const fallback =
      competitions.find(
        item =>
          item.id ===
          fallbackId
      );

    if (
      fallback
    ) {
      const finalEvent =
        getFinalEvent(
          fallback.data
        );

      if (
        finalEvent
      ) {
        return {
          competitionId:
            fallback.id,

          finalStageId:
            normalize(
              finalEvent.stageId ||
              finalEvent.key ||
              finalEvent.id
            ) ||
            "final"
        };
      }
    }

    console.warn(
      LOG,
      year,
      "не знайдено competition із фінальним етапом."
    );

    return null;
  }

  // =========================================================
  // EXISTING QUALIFICATIONS
  // =========================================================

  async function readExistingQualifications(
    seasonYear
  ) {
    const snapshot =
      await db
        .collection(
          QUALIFICATIONS_COLLECTION
        )
        .doc(
          seasonYear
        )
        .collection(
          "teams"
        )
        .get();

    const map =
      new Map();

    snapshot.forEach(
      doc => {

        map.set(
          doc.id,
          {
            id:
              doc.id,

            ...(
              doc.data() ||
              {}
            )
          }
        );
      }
    );

    return map;
  }

  // =========================================================
  // STATUS CALCULATION
  // =========================================================

  function buildDesiredRows(
    seasonYear,
    ranking,
    existing,
    finalistCount = DEFAULT_FINALIST_COUNT
  ) {
    // Every retained confirmed team takes a seat, even if no longer ranked.
    let occupied = [...existing.values()].filter(row => clean(row?.status) === "confirmed").length;

    const rows =
      [];

    /*
     * Йдемо СУВОРО
     * за актуальним рейтингом.
     */
    ranking.forEach(
      team => {

        const old =
          existing.get(
            team.teamId
          ) ||
          null;

        const oldStatus =
          clean(
            old?.status
          );

        let status =
          "reserve";

        // -----------------------------------------------------
        // DECLINED
        // -----------------------------------------------------

        /*
         * Відмова зберігається.
         *
         * Автоматично назад
         * у invited команда не потрапляє.
         *
         * Місце у ліміті фіналу
         * declined НЕ займає.
         */
        if (
          oldStatus ===
          "declined"
        ) {
          status =
            "declined";
        }

        // -----------------------------------------------------
        // CONFIRMED
        // -----------------------------------------------------

        /*
         * Confirmed зберігається.
         *
         * Місце у ліміті фіналу займає.
         */
        else if (
          oldStatus ===
          "confirmed"
        ) {
          status =
            "confirmed";
        }

        // -----------------------------------------------------
        // INVITED
        // -----------------------------------------------------

        else if (
          occupied <
          finalistCount
        ) {
          status =
            "invited";

          occupied +=
            1;
        }

        // -----------------------------------------------------
        // RESERVE
        // -----------------------------------------------------

        else {
          status =
            "reserve";
        }

        rows.push({
          /*
           * ВАЖЛИВО:
           * seasonYear ЗАВЖДИ STRING.
           */
          seasonYear:
            String(
              seasonYear
            ),

          teamId:
            team.teamId,

          teamName:
            team.teamName,

          rank:
            team.rank,

          ratingPoints:
            team.ratingPoints,

          totalWeight:
            team.totalWeight,

          bigFish:
            team.bigFish,

          status,

          qualifiedForFinal:
            status ===
              "invited" ||
            status ===
              "confirmed"
        });
      }
    );

    return rows;
  }

  // =========================================================
  // COMPARE
  // =========================================================

  function scalarEqual(
    a,
    b
  ) {
    if (
      a === null ||
      a === undefined
    ) {
      return (
        b === null ||
        b === undefined
      );
    }

    return (
      String(
        a
      ) ===
      String(
        b
      )
    );
  }

  function needsUpdate(
    oldData,
    nextData
  ) {
    if (
      !oldData
    ) {
      return true;
    }

    /*
     * updatedAt / createdAt /
     * invitedAt / reservedAt
     * тут спеціально НЕ порівнюємо.
     */
    const fields = [
      "seasonYear",
      "teamId",
      "teamName",
      "rank",
      "ratingPoints",
      "totalWeight",
      "bigFish",
      "status",
      "qualifiedForFinal",
      "competitionId",
      "stageId"
    ];

    return fields.some(
      key =>
        !scalarEqual(
          oldData[key],
          nextData[key]
        )
    );
  }

  // =========================================================
  // BATCH
  // =========================================================

  async function commitOperations(
    operations
  ) {
    if (
      !operations.length
    ) {
      return;
    }

    for (
      let start = 0;
      start <
      operations.length;
      start +=
      BATCH_LIMIT
    ) {
      const chunk =
        operations.slice(
          start,
          start +
            BATCH_LIMIT
        );

      const batch =
        db.batch();

      chunk.forEach(
        operation => {

          if (
            operation.type ===
            "set"
          ) {
            batch.set(
              operation.ref,
              operation.data,
              {
                merge:
                  operation.merge !==
                  false
              }
            );

            return;
          }

          if (
            operation.type ===
            "delete"
          ) {
            batch.delete(
              operation.ref
            );
          }
        }
      );

      await batch.commit();
    }
  }

  // =========================================================
  // SYNC ONE SEASON
  // =========================================================

  async function syncSeason(
    seasonYear,
    rating
  ) {
    const year =
      String(
        seasonYear
      );

    // ---------------------------------------------------------
    // ADMIN ONLY
    // ---------------------------------------------------------

    if (
      !currentUser ||
      !isAdminUser(
        currentUser
      )
    ) {
      return;
    }

    // ---------------------------------------------------------
    // YEAR CHECK
    // ---------------------------------------------------------

    if (
      !isValidYear(
        year
      )
    ) {
      console.warn(
        LOG,
        "некоректний seasonYear:",
        year
      );

      return;
    }

    // ---------------------------------------------------------
    // SYNC LOCK
    // ---------------------------------------------------------

    const state =
      syncStateByYear.get(
        year
      ) || {
        running:
          false,

        queued:
          false
      };

    /*
     * Якщо sync уже працює —
     * ставимо ще один запуск
     * після завершення.
     */
    if (
      state.running
    ) {
      state.queued =
        true;

      syncStateByYear.set(
        year,
        state
      );

      return;
    }

    state.running =
      true;

    state.queued =
      false;

    syncStateByYear.set(
      year,
      state
    );

    try {

      console.info(
        LOG,
        `sync ${year}...`
      );

      // =====================================================
      // FIND FINAL
      // =====================================================

      const finalInfo =
        await resolveFinalCompetition(
          year,
          rating
        );

      if (
        !finalInfo
      ) {
        console.warn(
          LOG,
          year,
          "final competition не визначено. Запис не виконується."
        );

        return;
      }

      const config = seasonRankingConfig(rating, finalInfo);
      const ranking =
        await buildSeasonRanking(
          year,
          rating,
          finalInfo,
          config
        );

      if (
        !ranking.length
      ) {
        console.warn(
          LOG,
          year,
          "рейтинг порожній або ще немає заархівованих відбіркових етапів."
        );

        return;
      }

      // =====================================================
      // CURRENT DATA
      // =====================================================

      const existing =
        await readExistingQualifications(
          year
        );

      if ([...existing.values()].some(row => {
        const storedCompetition = normalize(row?.competitionId);
        return storedCompetition && storedCompetition !== finalInfo.competitionId;
      })) {
        console.warn(LOG, year, "У цьому році вже є запрошення іншого змагання. Синхронізацію пропущено.");
        return;
      }

      // =====================================================
      // CALCULATE STATUS
      // =====================================================

      const desiredRows =
        buildDesiredRows(
          year,
          ranking,
          existing,
          config.finalistCount
        );

      const seasonRef =
        db
          .collection(
            QUALIFICATIONS_COLLECTION
          )
          .doc(
            year
          );

      // =====================================================
      // COUNTS
      // =====================================================

      const activeCount =
        desiredRows.filter(
          row =>
            row.status ===
              "invited" ||
            row.status ===
              "confirmed"
        ).length;

      const reserveCount =
        desiredRows.filter(
          row =>
            row.status ===
            "reserve"
        ).length;

      const declinedCount =
        desiredRows.filter(
          row =>
            row.status ===
            "declined"
        ).length;

      const confirmedCount =
        desiredRows.filter(
          row =>
            row.status ===
            "confirmed"
        ).length;

      const invitedCount =
        desiredRows.filter(
          row =>
            row.status ===
            "invited"
        ).length;

      // =====================================================
      // META SEASON DOCUMENT
      // =====================================================

      await seasonRef.set(
        {
          seasonYear:
            year,

          competitionId:
            finalInfo.competitionId,

          stageId:
            finalInfo.finalStageId,

          topCount:
            config.finalistCount,

          qualifyingBestCount:
            config.qualifyingBestCount,

          teamsCount:
            desiredRows.length,

          activeCount,

          invitedCount,

          confirmedCount,

          reserveCount,

          declinedCount,

          updatedAt:
            serverTimestamp()
        },
        {
          merge:
            true
        }
      );

      // =====================================================
      // TEAM OPERATIONS
      // =====================================================

      const operations =
        [];

      const rankingTeamIds =
        new Set();

      desiredRows.forEach(
        row => {

          rankingTeamIds.add(
            row.teamId
          );

          const old =
            existing.get(
              row.teamId
            ) ||
            null;

          const oldStatus =
            clean(
              old?.status
            );

          const next = {
            ...row,

            competitionId:
              finalInfo.competitionId,

            stageId:
              finalInfo.finalStageId,

            updatedAt:
              serverTimestamp()
          };

          // ---------------------------------------------------
          // CREATED
          // ---------------------------------------------------

          if (
            !old
          ) {
            next.createdAt =
              serverTimestamp();
          }

          // ---------------------------------------------------
          // INVITED AT
          // ---------------------------------------------------

          if (
            row.status ===
              "invited" &&
            oldStatus !==
              "invited"
          ) {
            next.invitedAt =
              serverTimestamp();
          }

          // ---------------------------------------------------
          // RESERVED AT
          // ---------------------------------------------------

          if (
            row.status ===
              "reserve" &&
            oldStatus !==
              "reserve"
          ) {
            next.reservedAt =
              serverTimestamp();
          }

          // ---------------------------------------------------
          // WRITE ONLY IF CHANGED
          // ---------------------------------------------------

          if (
            needsUpdate(
              old,
              next
            )
          ) {
            operations.push({
              type:
                "set",

              ref:
                seasonRef
                  .collection(
                    "teams"
                  )
                  .doc(
                    row.teamId
                  ),

              data:
                next,

              merge:
                true
            });
          }
        }
      );

      // =====================================================
      // REMOVE STALE TEAMS
      // =====================================================

      existing.forEach(
        (
          old,
          teamId
        ) => {

          /*
           * Команда все ще
           * присутня у рейтингу.
           */
          if (
            rankingTeamIds.has(
              teamId
            )
          ) {
            return;
          }

          const status =
            clean(
              old?.status
            );

          /*
           * Історичні confirmed
           * та declined не видаляємо.
           */
          if (
            status ===
              "confirmed" ||
            status ===
              "declined"
          ) {
            return;
          }

          /*
           * Старий invited/reserve,
           * якого вже немає у рейтингу,
           * прибираємо.
           *
           * ТІЛЬКИ в межах цього року.
           */
          operations.push({
            type:
              "delete",

            ref:
              seasonRef
                .collection(
                  "teams"
                )
                .doc(
                  teamId
                )
          });
        }
      );

      // =====================================================
      // WRITE
      // =====================================================

      await commitOperations(
        operations
      );

      console.info(
        LOG,
        `${year} synchronized`,
        {
          seasonYear:
            year,

          competitionId:
            finalInfo.competitionId,

          stageId:
            finalInfo.finalStageId,

          total:
            desiredRows.length,

          activeCount,

          invitedCount,

          confirmedCount,

          reserveCount,

          declinedCount,

          writes:
            operations.length
        }
      );

    } catch (
      error
    ) {

      console.error(
        LOG,
        `sync ${year} error:`,
        error
      );

    } finally {

      const latest =
        syncStateByYear.get(
          year
        );

      if (
        !latest
      ) {
        return;
      }

      const rerun =
        latest.queued ===
        true;

      latest.running =
        false;

      latest.queued =
        false;

      syncStateByYear.set(
        year,
        latest
      );

      // =====================================================
      // QUEUED RERUN
      // =====================================================

      if (
        rerun &&
        currentUser &&
        isAdminUser(
          currentUser
        )
      ) {
        try {

          const fresh =
            await db
              .collection(
                RATING_COLLECTION
              )
              .doc(
                year
              )
              .get();

          if (
            fresh.exists
          ) {
            await syncSeason(
              year,
              fresh.data() ||
                {}
            );
          }

        } catch (
          error
        ) {

          console.error(
            LOG,
            year,
            "rerun error:",
            error
          );
        }
      }
    }
  }

  // =========================================================
  // QUALIFICATION LISTENER
  // =========================================================

  function subscribeQualificationYear(
    seasonYear
  ) {
    const year =
      String(
        seasonYear
      );

    if (
      qualificationListeners.has(
        year
      )
    ) {
      return;
    }

    /*
     * Перший snapshot ігноруємо,
     * бо основний sync запускає
     * seasonRating listener.
     */
    let initialized =
      false;

    const unsubscribe =
      db
        .collection(
          QUALIFICATIONS_COLLECTION
        )
        .doc(
          year
        )
        .collection(
          "teams"
        )
        .onSnapshot(
          async snapshot => {

            if (
              !initialized
            ) {
              initialized =
                true;

              return;
            }

            if (
              !currentUser ||
              !isAdminUser(
                currentUser
              )
            ) {
              return;
            }

            const changes =
              snapshot
                .docChanges();

            if (
              !changes.length
            ) {
              return;
            }

            /*
             * Цей listener потрібний,
             * зокрема, щоб після ручного:
             *
             * invited -> declined
             *
             * автоматично підняти
             * наступний reserve.
             */
            try {

              const ratingSnap =
                await db
                  .collection(
                    RATING_COLLECTION
                  )
                  .doc(
                    year
                  )
                  .get();

              if (
                !ratingSnap.exists
              ) {
                return;
              }

              await syncSeason(
                year,
                ratingSnap.data() ||
                  {}
              );

            } catch (
              error
            ) {

              console.error(
                LOG,
                year,
                "qualification listener:",
                error
              );
            }
          },
          error => {

            console.error(
              LOG,
              year,
              "qualification snapshot error:",
              error
            );
          }
        );

    qualificationListeners.set(
      year,
      unsubscribe
    );
  }

  // =========================================================
  // CLEAR LISTENERS
  // =========================================================

  function clearQualificationListeners() {
    qualificationListeners.forEach(
      unsubscribe => {

        if (
          typeof unsubscribe ===
          "function"
        ) {
          unsubscribe();
        }
      }
    );

    qualificationListeners.clear();
  }

  // =========================================================
  // STOP
  // =========================================================

  function stop() {
    if (
      typeof unsubscribeRatings ===
      "function"
    ) {
      unsubscribeRatings();
    }

    unsubscribeRatings =
      null;

    clearQualificationListeners();

    syncStateByYear.clear();
  }

  // =========================================================
  // SEASON RATINGS LISTENER
  // =========================================================

  function subscribeRatings() {
    if (
      typeof unsubscribeRatings ===
      "function"
    ) {
      unsubscribeRatings();
    }

    unsubscribeRatings =
      db
        .collection(
          RATING_COLLECTION
        )
        .onSnapshot(
          snapshot => {

            /*
             * НІЯКОГО hardcode 2026.
             *
             * Буде:
             *
             * seasonRating/2026
             * seasonRating/2027
             * seasonRating/2028
             * seasonRating/2029
             * ...
             *
             * Кожен документ
             * синхронізується окремо.
             */
            snapshot.docs.forEach(
              doc => {

                const seasonYear =
                  normalize(
                    doc.id
                  );

                if (
                  !isValidYear(
                    seasonYear
                  )
                ) {
                  console.warn(
                    LOG,
                    "seasonRating doc пропущено:",
                    doc.id
                  );

                  return;
                }

                /*
                 * Слухаємо ручні зміни
                 * статусів саме цього року.
                 */
                subscribeQualificationYear(
                  seasonYear
                );

                /*
                 * Будуємо qualification
                 * саме цього року.
                 */
                syncSeason(
                  seasonYear,
                  doc.data() ||
                    {}
                );
              }
            );
          },
          error => {

            console.error(
              LOG,
              "seasonRating listener:",
              error
            );
          }
        );
  }

  // =========================================================
  // DEBUG API
  // =========================================================

  /*
   * Ручний запуск з console:
   *
   * await SC_FINAL_QUALIFICATION.sync("2026")
   *
   * await SC_FINAL_QUALIFICATION.sync("2027")
   */
  window.SC_FINAL_QUALIFICATION = {

    async sync(
      seasonYear
    ) {
      const year =
        normalize(
          seasonYear
        );

      if (
        !isValidYear(
          year
        )
      ) {
        throw new Error(
          "Некоректний рік."
        );
      }

      if (
        !currentUser ||
        !isAdminUser(
          currentUser
        )
      ) {
        throw new Error(
          "Потрібна admin-сесія."
        );
      }

      const snapshot =
        await db
          .collection(
            RATING_COLLECTION
          )
          .doc(
            year
          )
          .get();

      if (
        !snapshot.exists
      ) {
        throw new Error(
          `seasonRating/${year} не існує.`
        );
      }

      await syncSeason(
        year,
        snapshot.data() ||
          {}
      );

      return true;
    },

    stop
  };

  // =========================================================
  // INIT
  // =========================================================

  async function init() {
    try {

      await waitFirebase();

      auth =
        window.scAuth;

      db =
        window.scDb;

      fb =
        window.firebase;

      auth.onAuthStateChanged(
        user => {

          currentUser =
            user ||
            null;

          /*
           * При зміні auth
           * старі listeners прибираємо.
           */
          stop();

          if (
            !user
          ) {
            console.info(
              LOG,
              "no user — disabled"
            );

            return;
          }

          if (
            !isAdminUser(
              user
            )
          ) {
            console.info(
              LOG,
              "non-admin — qualification manager disabled"
            );

            return;
          }

          console.info(
            LOG,
            "admin active — automatic qualification started"
          );

          subscribeRatings();
        }
      );

    } catch (
      error
    ) {

      console.error(
        LOG,
        "init error:",
        error
      );
    }
  }

  init();

})();
