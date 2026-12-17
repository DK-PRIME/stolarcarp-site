// assets/js/admin.js
// STOLAR CARP • Admin panel (Home)
// ✅ admin.html = login + menu only
// ✅ access by users/{uid}.role === "admin"
// ✅ РЕЖИМ 1: Ввів 1 раз — пускає на всі адмін-сторінки (сесія зберігається)

(function(){
  "use strict";

  const $ = (id) => document.getElementById(id);

  const setStatus = (t) => { const e = $("adminStatus"); if(e) e.textContent = t; };
  const setDebug  = (t) => { const e = $("adminDebug");  if(e) e.textContent = t || ""; };

  function show(el){ el && el.classList.remove("hidden"); }
  function hide(el){ el && el.classList.add("hidden"); }

  // ---- Firebase wait (✅ тільки scAuth/scDb) ----
  async function waitForFirebase(){
    for(let i = 0; i < 140; i++){
      if(window.scAuth && window.scDb) return;
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error("Firebase init не підняв scAuth/scDb. Перевір assets/js/firebase-init.js (або порядок підключення).");
  }

  let auth = null, db = null;

  // ---- UI refs ----
  const adminLogin = $("adminLogin");
  const adminApp   = $("adminApp");

  // ---- Error messages map ----
  const AUTH_ERRORS = {
    'auth/user-not-found': "Користувача не знайдено",
    'auth/wrong-password': "Невірний пароль",
    'auth/invalid-email': "Невірний формат email",
    'auth/invalid-credential': "Невірний email або пароль",
    'auth/network-request-failed': "Немає з'єднання з інтернетом",
    'auth/too-many-requests': "Забагато спроб. Спробуйте пізніше",
    'auth/user-disabled': "Акаунт заблоковано"
  };

  async function requireAdmin(user){
    if(!user) return false;
    try{
      const snap = await db.collection("users").doc(user.uid).get();
      const role = snap.exists ? ((snap.data() || {}).role || "") : "";
      return String(role).toLowerCase() === "admin";
    }catch(_){
      return false;
    }
  }

  // Appearance is independent of settings/app (active stage, LIVE and competitions).
  function setupHolidaySwitch() {
    const select = $("siteThemeSelect");
    const retry = $("siteThemeRetry");
    const status = $("siteThemeStatus");
    const theme = window.scSiteTheme;
    if (!select || !retry || !status || !theme) return () => {};
    const ref = db.collection("settings").doc("homeAppearance");
    let operator = null;
    let saved = null;

    function isCurrent(task) {
      return Boolean(task && operator === task && auth.currentUser?.uid === task.uid);
    }
    function notify(text, busy, retryVisible = false) {
      status.textContent = text;
      select.disabled = busy || saved === null;
      retry.hidden = !retryVisible;
    }
    function ready(value) {
      saved = value;
      select.value = value;
      const state = theme.remember(value);
      window.dispatchEvent(new CustomEvent("sc:home-appearance", {detail: state}));
      notify("", false);
    }
    async function load(task) {
      if (!isCurrent(task)) return;
      notify("Перевіряю тему…", true);
      try {
        const snap = await ref.get({source: "server"});
        if (isCurrent(task)) ready(theme.from(snap.data()));
      } catch (_) {
        if (isCurrent(task)) { saved = null; notify("Не вдалося перевірити тему.", false, true); }
      }
    }
    select.addEventListener("change", async () => {
      const task = operator;
      const next = select.value;
      if (!isCurrent(task) || select.disabled || !theme.valid(next) || next === saved) return;
      const prior = saved;
      notify("Зберігаю…", true);
      try {
        await ref.set({theme: next, holidayMode: next === "christmas"}, {merge: true});
        if (isCurrent(task)) ready(next);
      } catch (_) {
        if (!isCurrent(task)) return;
        select.value = prior;
        saved = null;
        notify("Не вдалося підтвердити збереження.", false, true);
      }
    });
    retry.addEventListener("click", () => load(operator));
    return user => {
      operator = user ? {uid: user.uid} : null;
      saved = null;
      select.value = "";
      notify(operator ? "Перевіряю тему…" : "", true);
      if (operator) load(operator);
    };
  }

  // ✅ Logout (admin -> auth.html + clear team caches)
  async function doLogout(){
    try{
      if(auth) await auth.signOut();
    }catch(_){}

    // чистимо кеші команд, щоб потім зайти як учасник з іншої пошти
    try{
      Object.keys(localStorage).forEach(k => {
        if(k.startsWith("sc_team_cache_")) localStorage.removeItem(k);
      });
    }catch(_){}

    window.location.href = "/auth.html";
  }

  async function init(){
    setStatus("Запуск…");
    setDebug("");

    // Firebase init
    try{
      await waitForFirebase();
      auth = window.scAuth;
      db   = window.scDb;
    }catch(e){
      setStatus("Firebase не запустився ❌");
      setDebug(e.message || String(e));
      // ✅ важливо: показуємо форму, щоб не було “порожньо”
      show(adminLogin);
      hide(adminApp);
      return;
    }

    // ✅ bind logout button (header)
    const btnLogout = $("btnAdminLogout");
    if(btnLogout){
      btnLogout.addEventListener("click", doLogout);
    }

    // UI refs
    const btnLogin = $("btnAdminLogin");
    const inpEmail = $("admEmail");
    const inpPass  = $("admPass");
    const msgEl    = $("adminLoginMsg");

    // Helper: set button loading state
    const setLoading = (loading) => {
      if(!btnLogin) return;
      btnLogin.disabled = loading;
      btnLogin.textContent = loading ? "Вхід…" : "Увійти";
    };

    // Login handler
    const doLogin = async () => {
      const email = (inpEmail?.value || "").trim();
      const pass  = (inpPass?.value || "").trim();

      if(!email || !pass){
        if(msgEl) msgEl.textContent = "Введіть email і пароль";
        return;
      }

      setLoading(true);
      if(msgEl) msgEl.textContent = "";

      try{
        await auth.signInWithEmailAndPassword(email, pass);
        // Успіх — onAuthStateChanged приховає форму і покаже меню
      }catch(e){
        const code = e?.code || "";
        const text = AUTH_ERRORS[code] || e?.message || "Помилка входу";
        if(msgEl) msgEl.textContent = text;
        setLoading(false);
      }
    };

    // Bind click
    if(btnLogin){
      btnLogin.onclick = doLogin;
    }

    // ✅ Bind Enter key on both inputs
    [inpEmail, inpPass].forEach(el => {
      if(el) el.addEventListener("keypress", (e) => {
        if(e.key === "Enter") doLogin();
      });
    });

    const setHolidayOperator = setupHolidaySwitch();
    let authChange = 0;

    // AUTH STATE (by role)
    auth.onAuthStateChanged(async (user) => {
      const change = ++authChange;
      setHolidayOperator(null);
      if(!user){
        setStatus("Потрібен вхід");
        setDebug("");
        show(adminLogin);
        hide(adminApp);
        setLoading(false);
        return;
      }

      const ok = await requireAdmin(user);
      if (change !== authChange || auth.currentUser?.uid !== user.uid) return;
      if(!ok){
        setStatus("Доступ заборонено ❌");
        setDebug("Цей акаунт не має ролі admin (users/{uid}.role).");
        show(adminLogin);
        hide(adminApp);
        setLoading(false);
        return;
      }

      setStatus("Адмін-доступ ✅");
      setDebug("");
      hide(adminLogin);
      show(adminApp);
      setHolidayOperator(user);
    });
  }

  // Global errors
  window.addEventListener("error", (e) => {
    setStatus("Помилка JS ❌");
    setDebug(e?.message || "Помилка");
    // ✅ щоб не було порожньо
    show(adminLogin);
    hide(adminApp);
  });

  window.addEventListener("unhandledrejection", (e) => {
    setStatus("Помилка Promise ❌");
    setDebug(e?.reason?.message || String(e?.reason || "Promise error"));
    show(adminLogin);
    hide(adminApp);
  });

  init();
})();
