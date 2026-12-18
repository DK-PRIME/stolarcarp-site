(() => {
  const path = location.pathname.replace(/\/index(?:\.html)?$/, "/");
  const page = path === "/events" ? "/events/" : path;
  const endpoint = "/.netlify/functions/visit-stats";
  const key = "sc.visit.";
  const idle = 30 * 60 * 1000;
  const save = (name, value) => { try { localStorage.setItem(key + name, value); } catch (_) {} };
  const read = (name) => { try { return localStorage.getItem(key + name); } catch (_) { return null; } };
  const parse = (name) => { try { return JSON.parse(read(name)); } catch (_) { return null; } };

  function verifiedAuthState() {
    return new Promise(resolve => {
      const auth = window.scAuth;
      if (!auth?.onAuthStateChanged) return resolve({ known: false });
      let unsubscribe;
      const finish = state => { clearTimeout(timeout); resolve(state); queueMicrotask(() => unsubscribe?.()); };
      const timeout = setTimeout(() => finish({ known: false }), 900);
      try { unsubscribe = auth.onAuthStateChanged(user => finish({ known: true, user }), () => finish({ known: false })); }
      catch (_) { finish({ known: false }); }
    });
  }

  async function record() {
    if (read("exclude") === "1" || navigator.globalPrivacyControl === true || navigator.doNotTrack === "1") return;
    let body = page;
    try {
      if (!window.crypto?.randomUUID || !window.crypto.subtle) throw new Error("ID unavailable");
      let browser = read("browser");
      if (!browser) { browser = crypto.randomUUID(); save("browser", browser); }
      if (read("browser") !== browser) throw new Error("Storage unavailable");
      const now = Date.now();
      const auth = await verifiedAuthState();
      let account = parse("account");
      if (auth.known) {
        if (auth.user?.uid) {
          const bytes = new TextEncoder().encode("stolarcarp:audience:v1:" + auth.user.uid);
          const digest = await crypto.subtle.digest("SHA-256", bytes);
          account = { id: Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, "0")).join(""), at: now };
        } else account = null;
        save("account", JSON.stringify(account));
      }
      if (!auth.known && (!account || now - account.at > idle || account.at > now)) account = null;
      const group = account ? "account" : "guest";
      const visitor = account?.id || browser;
      const recent = parse("session");
      const session = recent?.visitor === visitor && now >= recent.at && now - recent.at < idle
        ? recent.id : crypto.randomUUID();
      save("session", JSON.stringify({ id: session, visitor, at: now }));
      if (document.addEventListener) {
        let last = now;
        const extend = () => {
          const at = Date.now();
          if (document.hidden || at - last < 15000) return;
          const current = parse("session");
          if (current?.id !== session || current.visitor !== visitor) return;
          save("session", JSON.stringify({ id: session, visitor, at }));
          last = at;
        };
        for (const action of ["pointerdown", "keydown", "scroll"]) {
          document.addEventListener(action, extend, { passive: true });
        }
      }
      body = JSON.stringify({ page, group, visitor, session });
    } catch (_) {}
    fetch(endpoint, { method: "POST", body, credentials: "omit", keepalive: true }).catch(() => {});
  }

  if (document.prerendering) document.addEventListener("prerenderingchange", record, { once: true });
  else record();
})();
