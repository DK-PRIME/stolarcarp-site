// assets/js/auth.js
// STOLAR CARP • AUTH
//
// ✅ Реєстрація + вхід
// ✅ Прізвище та Імʼя окремо
// ✅ canonical:
//    lastName = Прізвище
//    firstName = Імʼя
//    fullName = Прізвище Імʼя
// ✅ captain / member
// ✅ створення команди
// ✅ joinCode
// ✅ password reset
// ✅ старі профілі не ламаємо

(function () {
  "use strict";

  console.log(
    "✅ auth.js LOADED v20260916-structured-name-v2"
  );

  const $ =
    id =>
      document.getElementById(
        id
      );

  const ADMIN_UID =
    "5Dt6fN64c3aWACYV1WacxV2BHDl2";

  const qs =
    new URLSearchParams(
      location.search
    );

  const ADMIN_MODE =
    location.pathname.includes(
      "admin.html"
    ) ||
    (
      qs.get(
        "admin"
      ) === "1" &&
      location.pathname.includes(
        "auth-admin.html"
      )
    );

  // =========================================================
  // UI
  // =========================================================

  function setMsg(
    el,
    text,
    type
  ) {
    if (
      !el
    ) {
      return;
    }

    el.textContent =
      text ||
      "";

    el.classList.remove(
      "ok",
      "err"
    );

    if (
      type
    ) {
      el.classList.add(
        type
      );
    }
  }

  function show(
    el
  ) {
    if (
      el
    ) {
      el.style.display =
        "";
    }
  }

  function hide(
    el
  ) {
    if (
      el
    ) {
      el.style.display =
        "none";
    }
  }

  // =========================================================
  // FIREBASE WAIT
  // =========================================================

  async function waitFirebase(
    maxMs = 8000,
    { authOnly = false } = {}
  ) {
    const t0 =
      Date.now();

    while (
      Date.now() -
        t0 <
      maxMs
    ) {
      if (
        window.scAuth &&
        (authOnly || window.scDb)
      ) {
        return;
      }

      await new Promise(
        resolve =>
          setTimeout(
            resolve,
            50
          )
      );
    }

    throw new Error(
      "Firebase не готовий"
    );
  }

  // =========================================================
  // ERRORS
  // =========================================================

  function friendlyError(
    err,
    fallback =
      "Сталася помилка. Спробуй ще раз."
  ) {
    const code =
      String(
        err?.code ||
        ""
      ).trim();

    const msg =
      String(
        err?.message ||
        ""
      ).trim();

    const map = {
      "team_name_taken": "Така назва команди вже існує. Вибери іншу.",
      "team_not_found": "Команду з таким кодом не знайдено. Перевір код.",
      "auth/email-already-in-use":
        "Цей email вже використовується.",

      "auth/invalid-email":
        "Невірний формат email.",

      "auth/weak-password":
        "Пароль занадто слабкий. Мінімум 6 символів.",

      "auth/wrong-password":
        "Невірний пароль.",

      "auth/user-not-found":
        "Користувача з таким email не знайдено.",

      "auth/too-many-requests":
        "Забагато спроб. Спробуй пізніше.",

      "auth/network-request-failed":
        "Проблема з інтернетом.",

      "auth/user-disabled":
        "Акаунт вимкнено.",

      "permission-denied":
        "Немає доступу.",

      "not-found":
        "Дані не знайдено.",

      "already-exists":
        "Такий запис вже існує."
    };

    if (
      map[
        code
      ]
    ) {
      return map[
        code
      ];
    }

    if (
      msg.includes(
        "team_name_too_short"
      )
    ) {
      return (
        "Назва команди занадто коротка " +
        "(мін. 3 символи)."
      );
    }

    if (
      msg.includes(
        "team_name_taken"
      )
    ) {
      return (
        "Така назва команди вже існує."
      );
    }

    if (
      msg.includes(
        "invalid_join_code"
      )
    ) {
      return (
        "Невірний код команди."
      );
    }

    if (
      msg.includes(
        "team_not_found"
      )
    ) {
      return (
        "Команду з таким кодом не знайдено."
      );
    }

    if (
      msg
    ) {
      return msg;
    }

    return fallback;
  }

  // =========================================================
  // NAME
  // =========================================================

  function cleanNamePart(
    value
  ) {
    return String(
      value ||
      ""
    )
      .replace(
        /\s+/g,
        " "
      )
      .trim()
      .slice(
        0,
        40
      );
  }

  function buildFullName(
    lastName,
    firstName
  ) {
    const last =
      cleanNamePart(
        lastName
      );

    const first =
      cleanNamePart(
        firstName
      );

    if (
      !last ||
      !first
    ) {
      return "";
    }

    /*
     * ЄДИНИЙ canonical порядок:
     *
     * Прізвище Імʼя
     */
    return (
      `${last} ${first}`
    );
  }

  // =========================================================
  // TEAM
  // =========================================================

  function genJoinCode(
    len = 6
  ) {
    const chars =
      "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

    let out =
      "";

    for (
      let i = 0;
      i < len;
      i++
    ) {
      out +=
        chars[
          Math.floor(
            Math.random() *
            chars.length
          )
        ];
    }

    return out;
  }

  function normalizeTeamName(
    name
  ) {
    return String(
      name ||
      ""
    )
      .normalize("NFC")
      .trim()
      .replace(
        /\s+/g,
        " "
      );
  }

  function isValidTeamName(
    name
  ) {
    const normalized =
      normalizeTeamName(
        name
      );

    return (
      normalized.length >= 3 &&
      normalized.length <= 80 &&
      /^[a-zA-Zа-яА-ЯіІїЇєЄґҐ0-9\s\-]+$/.test(
        normalized
      )
    );
  }

  async function isTeamNameTaken(db, name) {
    const normalized = normalizeTeamName(name);
    const teams = db.collection("teams");
    const modern = await teams.where("nameKey", "==", normalized.toLowerCase()).limit(1).get({ source: "server" });
    if (!modern.empty) return true;
    const legacy = await teams.where("name", "==", normalized).limit(1).get({ source: "server" });
    return !legacy.empty;
  }

  async function findTeamByJoinCode(
    db,
    code
  ) {
    const c =
      String(
        code ||
        ""
      )
        .trim()
        .toUpperCase();

    if (
      c.length !==
      6
    ) {
      return null;
    }

    const snap =
      await db
        .collection(
          "teams"
        )
        .where(
          "joinCode",
          "==",
          c
        )
        .limit(
          1
        )
        .get();

    if (
      snap.empty
    ) {
      return null;
    }

    const doc =
      snap.docs[
        0
      ];

    return {
      teamId:
        doc.id,

      ...(
        doc.data() ||
        {}
      )
    };
  }

  // Stable document ID serializes competing creations without renaming old teams.
  async function teamDocIdFor(nameKey) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(nameKey));
    return "name_" + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
  }

  async function createTeam(db, name, ownerUid, profileData) {
    const normName = normalizeTeamName(name);
    const nameKey = normName.toLowerCase();
    if (await isTeamNameTaken(db, normName)) throw new Error("team_name_taken");

    const teams = db.collection("teams");
    const teamRef = teams.doc(await teamDocIdFor(nameKey));
    const ownRef = db.collection("users").doc(ownerUid);
    for (let i = 0; i < 15; i++) {
      const joinCode = genJoinCode(6);
      if (!(await teams.where("joinCode", "==", joinCode).limit(1).get({ source: "server" })).empty) continue;

      await db.runTransaction(async tx => {
        const existing = await tx.get(teamRef);
        if (existing.exists) throw new Error("team_name_taken");
        const now = window.firebase.firestore.FieldValue.serverTimestamp();
        tx.set(teamRef, { name: normName, nameKey, ownerUid, joinCode, createdAt: now, updatedAt: now });
        tx.set(ownRef, { ...profileData, role: "captain", teamId: teamRef.id, createdAt: now, updatedAt: now });
      });

      return { teamId: teamRef.id, joinCode, name: normName };
    }
    throw new Error("Не вдалося згенерувати код команди");
  }

  function saveTeamCache(uid, data) {
    try {
      localStorage.setItem("sc_team_cache_" + uid, JSON.stringify({ ts: Date.now(), ...data }));
    } catch {
      // Storage is only a convenience. The Auth account and Firestore are authoritative.
    }
  }

  // =========================================================
  // USER DOC
  // =========================================================

  async function ensureUserDoc(
    db,
    uid,
    data,
    forceUpdate = false
  ) {
    const ref =
      db
        .collection(
          "users"
        )
        .doc(
          uid
        );

    const snap =
      await ref.get();

    const now =
      window.firebase
        .firestore
        .FieldValue
        .serverTimestamp();

    const firstName =
      cleanNamePart(
        data.firstName
      );

    const lastName =
      cleanNamePart(
        data.lastName
      );

    const fullName =
      buildFullName(
        lastName,
        firstName
      );

    const base = {
      firstName,

      lastName,

      fullName,

      email:
        String(
          data.email ||
          ""
        ).trim(),

      phone:
        String(
          data.phone ||
          ""
        ).trim(),

      city:
        String(
          data.city ||
          ""
        ).trim(),

      role:
        data.role ||
        "member",

      teamId:
        data.teamId ||
        null,

      createdAt:
        now,

      updatedAt:
        now
    };

    /*
     * Новий користувач.
     */
    if (
      !snap.exists
    ) {
      await ref.set(
        base
      );

      return;
    }

    /*
     * Існуючий користувач.
     */
    const cur =
      snap.data() ||
      {};

    const patch =
      {};

    /*
     * Structured name —
     * головна схема.
     */
    if (
      forceUpdate ||
      !cur.lastName
    ) {
      if (
        lastName
      ) {
        patch.lastName =
          lastName;
      }
    }

    if (
      forceUpdate ||
      !cur.firstName
    ) {
      if (
        firstName
      ) {
        patch.firstName =
          firstName;
      }
    }

    if (
      forceUpdate ||
      !cur.fullName
    ) {
      if (
        fullName
      ) {
        patch.fullName =
          fullName;
      }
    }

    if (
      !cur.email &&
      base.email
    ) {
      patch.email =
        base.email;
    }

    if (
      !cur.phone &&
      base.phone
    ) {
      patch.phone =
        base.phone;
    }

    if (
      !cur.city &&
      base.city
    ) {
      patch.city =
        base.city;
    }

    if (
      forceUpdate ||
      cur.teamId ==
        null
    ) {
      patch.teamId =
        base.teamId;
    }

    if (
      !cur.role &&
      base.role
    ) {
      patch.role =
        base.role;
    }

    if (
      Object.keys(
        patch
      ).length
    ) {
      patch.updatedAt =
        now;

      await ref.update(
        patch
      );
    }
  }

  // =========================================================
  // REDIRECT
  // =========================================================

  function goAfterAuth(
    user
  ) {
    if (
      ADMIN_MODE &&
      user?.uid ===
        ADMIN_UID
    ) {
      location.href =
        "admin.html";

      return;
    }

    location.href =
      "cabinet.html";
  }

  // =========================================================
  // DOM
  // =========================================================

  const loggedBox =
    $("loggedBox");

  const authBox =
    $("authBox");

  const btnGoCab =
    $("goCabinetBtn");

  const btnLogout =
    $("logoutBtn");

  const loggedMsg =
    $("loggedMsg");

  const signupForm =
    $("signupForm");

  const loginForm =
    $("loginForm");

  const signupMsg =
    $("signupMsg");

  const loginMsg =
    $("loginMsg");

  const resetPassBtn =
    $("resetPassBtn");

  // =========================================================
  // UI STATE
  // =========================================================

  function showLoggedInUI(
    user
  ) {
    if (
      loggedMsg
    ) {
      loggedMsg.textContent =
        (
          ADMIN_MODE &&
          user?.uid ===
            ADMIN_UID
        )
          ? "Ви увійшли як адміністратор."
          : "Ви вже увійшли у свій акаунт.";
    }

    show(
      loggedBox
    );

    hide(
      authBox
    );
  }

  function showAuthUI() {
    hide(
      loggedBox
    );

    show(
      authBox
    );
  }

  // =========================================================
  // SIGNUP
  // =========================================================

  async function onSignup(e) {
    e.preventDefault();
    const btn = $("signupBtn");
    if (btn?.disabled) return;
    setMsg(signupMsg, "", "");
    const email = String($("signupEmail")?.value || "").trim();
    const pass = $("signupPassword")?.value || "";
    const lastName = cleanNamePart($("signupLastName")?.value || "");
    const firstName = cleanNamePart($("signupFirstName")?.value || "");
    const fullName = buildFullName(lastName, firstName);
    const phone = String($("signupPhone")?.value || "").trim();
    const city = String($("signupCity")?.value || "").trim();
    const role = document.querySelector('input[name="signupRole"]:checked')?.value || "captain";
    const name = normalizeTeamName($("signupTeamName")?.value);
    const code = String($("signupJoinCode")?.value || "").trim().toUpperCase();

    if (!email || pass.length < 6 || !lastName || !firstName || !phone || !city) {
      setMsg(signupMsg, "Заповни всі поля. Пароль має містити щонайменше 6 символів.", "err");
      return;
    }
    if (role === "captain" && !isValidTeamName(name)) {
      setMsg(signupMsg, "Назва команди: від 3 до 80 символів (літери, цифри, пробіл або дефіс).", "err");
      return;
    }
    if (role === "member" && code.length !== 6) {
      setMsg(signupMsg, "Введи код команди (6 символів).", "err");
      return;
    }
    if (role !== "captain" && role !== "member") return;
    if (btn) btn.disabled = true;
    let auth, createdUser, provisioned = false;

    try {
      setMsg(signupMsg, "Перевіряю дані реєстрації…", "");
      await waitFirebase();
      auth = window.scAuth;
      const db = window.scDb;
      // Feedback for normal repeat attempts before creating an Auth account.
      if (role === "captain" && await isTeamNameTaken(db, name)) throw new Error("team_name_taken");
      const existing = role === "member" ? await findTeamByJoinCode(db, code) : null;
      if (role === "member" && !existing) throw new Error("team_not_found");

      const cred = await auth.createUserWithEmailAndPassword(email, pass);
      const user = createdUser = cred.user;
      const profile = { lastName, firstName, fullName, email, phone, city };
      const team = role === "captain"
        ? await createTeam(db, name, user.uid, profile)
        : existing;
      if (role === "member") {
        await ensureUserDoc(db, user.uid, { ...profile, role, teamId: team.teamId }, true);
      }
      provisioned = true;
      saveTeamCache(user.uid, { teamId: team.teamId, name: team.name, role });
      setMsg(signupMsg, role === "captain"
        ? `✅ ${fullName}. Команда «${team.name}» створена! Код: ${team.joinCode}`
        : `✅ ${fullName}. Ти в команді «${team.name}»!`, "ok");
      setTimeout(() => goAfterAuth(user), 500);
    } catch (error) {
      const reason = String(error?.message || "");
      if (createdUser && !provisioned) {
        if (reason === "team_name_taken") {
          // The transaction observed an existing team and committed no writes.
          try { await createdUser.delete(); } catch (cleanup) { console.warn("Signup account cleanup:", cleanup); }
          try { await auth.signOut(); } catch (cleanup) { console.warn("Signup signout:", cleanup); }
        } else {
          // An interrupted network response is not proof that Firestore failed.
          // Keep existing documents intact; the login/session can be recovered.
          setMsg(signupMsg, "Акаунт створено, але не вдалося підтвердити збереження профілю. Не реєструйся повторно. Спробуй увійти або звернися до адміністратора.", "err");
          showAuthUI();
          return;
        }
      }
      showAuthUI();
      setMsg(signupMsg, friendlyError(error, "Не вдалося завершити реєстрацію."), "err");
    } finally {
      if (btn && !provisioned) btn.disabled = false;
    }
  }

  // =========================================================
  // LOGIN
  // =========================================================

  async function onLogin(
    e
  ) {
    e.preventDefault();

    setMsg(
      loginMsg,
      "",
      ""
    );

    const email =
      String(
        $("loginEmail")
          ?.value ||
        ""
      )
        .trim();

    const pass =
      $("loginPassword")
        ?.value ||
      "";

    if (
      !email ||
      !pass
    ) {
      setMsg(
        loginMsg,
        "Введи email і пароль.",
        "err"
      );

      return;
    }

    try {
      const loginBtn =
        $("loginBtn");

      if (
        loginBtn
      ) {
        loginBtn.disabled =
          true;
      }

      setMsg(
        loginMsg,
        "Вхід…",
        ""
      );

      await waitFirebase(8000, { authOnly: true });
      const auth = window.scAuth;
      const db = window.scDb;
      await auth
        .signInWithEmailAndPassword(
          email,
          pass
        );

      const user =
        auth.currentUser;

      try {
      const userDoc =
        await db
          .collection(
            "users"
          )
          .doc(
            user.uid
          )
          .get();

      if (
        userDoc.exists &&
        userDoc.data()
          .teamId
      ) {
        const teamId =
          userDoc.data()
            .teamId;

        const teamDoc =
          await db
            .collection(
              "teams"
            )
            .doc(
              teamId
            )
            .get();

        const teamName =
          teamDoc.exists
            ? teamDoc.data()
                .name
            : "Команда";

        saveTeamCache(user.uid, { teamId, name: teamName });
      }
      } catch (profileError) {
        console.warn("Login profile cache:", profileError);
      }

      setMsg(
        loginMsg,
        "✅ Успішно!",
        "ok"
      );

      setTimeout(
        () =>
          goAfterAuth(
            user
          ),
        300
      );

    } catch (
      err
    ) {
      console.error(
        err
      );

      setMsg(
        loginMsg,
        friendlyError(
          err,
          "Помилка входу"
        ),
        "err"
      );

      const loginBtn =
        $("loginBtn");

      if (
        loginBtn
      ) {
        loginBtn.disabled =
          false;
      }
    }
  }

  // =========================================================
  // PASSWORD RESET
  // =========================================================

  const resetAcceptedMessage =
    "Запит прийнято. Якщо для цієї адреси доступне відновлення, надійде лист. " +
    "Перевірте «Спам» і «Промоакції» та переконайтеся, що ввели адресу, з якою реєструвалися.";

  async function onResetPassword(e) {
    e.preventDefault();
    if (resetPassBtn?.disabled) return;
    setMsg(loginMsg, "", "");

    const field = $("loginEmail");
    const email = String(field?.value || "").trim();

    if (!email || field?.validity?.typeMismatch) {
      setMsg(loginMsg, "Вкажіть коректну електронну адресу в полі входу.", "err");
      field?.focus();
      return;
    }

    if (resetPassBtn) resetPassBtn.disabled = true;
    setMsg(loginMsg, "Перевіряю запит на відновлення…", "");

    try {
      // Відновлення пароля залежить лише від Authentication, а не від Firestore.
      if (!window.scAuth) await waitFirebase(8000, { authOnly: true });
      await window.scAuth.sendPasswordResetEmail(email);
      setMsg(loginMsg, resetAcceptedMessage, "ok");
    } catch (error) {
      const code = String(error?.code || "");
      if (code === "auth/user-not-found" || code === "auth/user-disabled") {
        // Same result for unknown and known addresses; do not reveal membership.
        setMsg(loginMsg, resetAcceptedMessage, "ok");
      } else {
        const safeMessage = {
          "auth/too-many-requests": "Забагато спроб. Спробуйте пізніше.",
          "auth/quota-exceeded": "Тимчасово вичерпано ліміт відновлення паролів. Спробуйте пізніше.",
          "auth/network-request-failed": "Не вдалося з’єднатися. Перевірте інтернет і спробуйте ще раз.",
          "auth/invalid-email": "Перевірте написання електронної адреси."
        }[code];
        setMsg(loginMsg, safeMessage || "Запит на відновлення не прийнято. Спробуйте пізніше.", "err");
      }
    } finally {
      if (resetPassBtn) resetPassBtn.disabled = false;
    }
  }

  // =========================================================
  // EVENTS
  // =========================================================

  if (
    signupForm
  ) {
    signupForm.addEventListener(
      "submit",
      onSignup
    );
  }

  if (
    loginForm
  ) {
    loginForm.addEventListener(
      "submit",
      onLogin
    );
  }

  if (
    resetPassBtn
  ) {
    resetPassBtn.addEventListener(
      "click",
      onResetPassword
    );
  }

  if (
    btnGoCab
  ) {
    btnGoCab.addEventListener(
      "click",
      e => {
        e.preventDefault();

        goAfterAuth(
          window.scAuth
            ?.currentUser
        );
      }
    );
  }

  if (
    btnLogout
  ) {
    btnLogout.addEventListener(
      "click",
      async e => {
        e.preventDefault();

        try {
          await waitFirebase();

          await window.scAuth
            .signOut();

          showAuthUI();

        } catch (
          err
        ) {
          console.warn(
            err
          );
        }
      }
    );
  }

  // =========================================================
  // INIT
  // =========================================================

  (
    async () => {
      try {
        await waitFirebase();

        window.scAuth
          .onAuthStateChanged(
            user => {
              if (
                user
              ) {
                showLoggedInUI(
                  user
                );

              } else {
                showAuthUI();
              }
            }
          );

      } catch (
        error
      ) {
        console.warn(
          error
        );

        showAuthUI();
      }
    }
  )();

})();
