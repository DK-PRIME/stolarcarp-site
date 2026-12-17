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

  function rememberHomeAppearance(enabled) {
    try { localStorage.setItem("sc.homeAppearance.fast.v1", JSON.stringify({enabled, at: Date.now()})); } catch (_) {}
  }

  // Settings are separate from settings/app (active competition, stage and LIVE).
  function setupHolidaySwitch() {
    const toggle = $("holidayModeToggle");
    const status = $("holidayModeStatus");
    const retry = $("holidayModeRetry");
    if (!toggle || !status || !retry) return () => {};

    const ref = db.collection("settings").doc("homeAppearance");
    let operator = null;
    let enabled = false;

    function isCurrent(task) {
      return Boolean(task && operator === task && auth.currentUser?.uid === task.uid);
    }
    function ready(message) {
      toggle.checked = enabled;
      toggle.disabled = false;
      retry.hidden = true;
      status.textContent = message || (enabled ? "Увімкнено" : "Вимкнено");
    }
    async function load(task) {
      if (!isCurrent(task)) return;
      toggle.disabled = true;
      retry.hidden = true;
      status.textContent = "Перевіряємо…";
      try {
        const snap = await ref.get({source: "server"});
        if (!isCurrent(task)) return;
        enabled = snap.data()?.holidayMode === true;
        rememberHomeAppearance(enabled);
        ready();
      } catch (_) {
        if (!isCurrent(task)) return;
        retry.hidden = false;
        status.textContent = "Не вдалося прочитати налаштування.";
      }
    }
    retry.addEventListener("click", () => load(operator));
    toggle.addEventListener("change", async () => {
      const task = operator;
      if (!isCurrent(task) || toggle.disabled) return;
      const next = toggle.checked;
      toggle.checked = enabled;
      toggle.disabled = true;
      status.textContent = "Зберігаємо…";
      try {
        await ref.set({holidayMode: next}, {merge: true});
        if (!isCurrent(task)) return;
        enabled = next;
        rememberHomeAppearance(enabled);
        ready(next ? "Святковий режим увімкнено." : "Святковий режим вимкнено.");
      } catch (_) {
        if (!isCurrent(task)) return;
        status.textContent = "Не вдалося підтвердити збереження. Перевірте ще раз.";
        retry.hidden = false;
      }
    });
    return user => {
      operator = user ? {uid: user.uid} : null;
      enabled = false;
      toggle.checked = false;
      toggle.disabled = true;
      retry.hidden = true;
      status.textContent = "";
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
