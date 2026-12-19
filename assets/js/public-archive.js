(() => {
  "use strict";

  let ready;
  let lastPayload;
  let lastAdapter;
  const load = (scope = "") => fetch("/.netlify/functions/public-archive" + (scope === "index" ? "?archiveIndex=1" : ""))
      .then(response => {
        if (!response.ok) throw new Error("Публічний архів тимчасово недоступний.");
        return response.json();
      });
  const toAdapter = payload => {
        if (lastPayload === payload && lastAdapter) return lastAdapter;
        const { documents, limited } = payload;
        if (!documents || typeof documents !== "object" || Array.isArray(documents)) {
          throw new Error("Некоректний формат публічного архіву.");
        }
        const entries = Object.entries(documents);
        function snapshot(path) {
          const id = path.split("/").at(-1);
          return {
            id,
            exists: Object.hasOwn(documents, path),
            data: () => Object.hasOwn(documents, path) ? documents[path] : undefined
          };
        }
        const document = path => ({
          get: async () => snapshot(path),
          collection: name => collection(path + "/" + name)
        });
        const collection = (path, filters = []) => ({
          doc: id => document(path + "/" + id),
          where: (field, operator, value) => {
            if (operator !== "==") throw new Error("Unsupported archive filter");
            return collection(path, [...filters, [field, value]]);
          },
          get: async () => {
            const prefix = path + "/";
            const docs = entries
              .filter(([key, data]) => key.startsWith(prefix) &&
                !key.slice(prefix.length).includes("/") &&
                filters.every(([field, value]) => data[field] === value))
              .map(([key]) => snapshot(key));
            return { docs, size: docs.length, empty: !docs.length, forEach: callback => docs.forEach(callback) };
          }
        });
        lastPayload = payload;
        lastAdapter = { doc: document, collection, limited };
        return lastAdapter;
  };

  window.scPublicArchive = (scope = "") => {
    const index = scope === "index";
    if (window.scPublicRead) {
      return window.scPublicRead(index ? "archive-index-v1" : "archive-bundle-v1", () => load(scope), {
        ttlMs: data => index || data?.limited ? 60000 : 15 * 60000,
        persist: true,
        maxStaleMs: 24 * 3600000,
        onStale: data => ({ ...data, limited: true })
      }).then(toAdapter);
    }
    if (index) return load(scope).then(toAdapter);
    if (!ready) ready = load().then(toAdapter).catch(error => {
      ready = null;
      throw error;
    });
    return ready;
  };
})();
