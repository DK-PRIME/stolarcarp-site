/* Explicit, bounded cache for public display data only. Do not use for auth,
   access checks, registration availability, LIVE controls or write preconditions. */
(() => {
  "use strict";
  if (window.scPublicRead) return;

  const prefix = "sc-public-read-v1:";
  const memory = new Map();
  const pending = new Map();
  const epochs = new Map();
  const MAX_ENTRIES = 24;
  const MAX_PERSISTED_CHARS = 750000;

  function forget(key) {
    memory.delete(key);
    pending.delete(key);
    epochs.set(key, {});
  }

  function remember(key, entry) {
    memory.delete(key);
    memory.set(key, entry);
    if (memory.size > MAX_ENTRIES) memory.delete(memory.keys().next().value);
  }

  function valid(entry) {
    return entry && Number.isFinite(entry.at) && entry.at <= Date.now() &&
      Object.prototype.hasOwnProperty.call(entry, "value");
  }

  function read(key, persist) {
    let entry = memory.get(key);
    if (!entry && persist) {
      try { entry = JSON.parse(window.localStorage.getItem(prefix + key)); }
      catch { /* Blocked, unavailable or corrupt storage. */ }
    }
    if (!valid(entry)) return null;
    remember(key, entry);
    return entry;
  }

  function store(key, entry, persist) {
    remember(key, entry);
    if (!persist) return;
    try {
      const value = JSON.stringify(entry);
      if (value.length <= MAX_PERSISTED_CHARS) {
        window.localStorage.setItem(prefix + key, value);
      } else {
        window.localStorage.removeItem(prefix + key);
      }
    } catch { /* Still available within this page. */ }
  }

  window.scPublicRead = function (key, loader, {
    ttlMs = 60000, persist = false, maxStaleMs = 0, onStale
  } = {}) {
    const cached = read(key, persist);
    const ttl = Math.max(0, Number(typeof ttlMs === "function" ? ttlMs(cached?.value) : ttlMs) || 0);
    if (cached && Date.now() - cached.at < ttl) return Promise.resolve(cached.value);

    let task = pending.get(key);
    if (!task) {
      const epoch = epochs.get(key);
      task = Promise.resolve().then(loader).then(value => {
        if (epochs.get(key) === epoch) store(key, { value, at: Date.now() }, persist);
        return value;
      }).finally(() => {
        if (pending.get(key) === task) pending.delete(key);
      });
      pending.set(key, task);
    }

    return task.catch(error => {
      const stale = read(key, persist);
      if (stale && maxStaleMs > 0 && Date.now() - stale.at <= maxStaleMs) {
        return onStale ? onStale(stale.value, error) : stale.value;
      }
      throw error;
    });
  };

  window.scPublicRead.invalidate = key => {
    forget(key);
    try { window.localStorage.removeItem(prefix + key); }
    catch { /* Other tabs expire their cached value normally. */ }
  };

  window.addEventListener("storage", event => {
    if (event.key?.startsWith(prefix)) forget(event.key.slice(prefix.length));
    else if (event.key === null) {
      for (const key of new Set([...memory.keys(), ...pending.keys()])) forget(key);
    }
  });
})();
