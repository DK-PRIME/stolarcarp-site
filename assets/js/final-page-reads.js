/* Share initial reads between the two final-registration panels only. */
(function () {
  "use strict";
  const ttl = 3000;
  const reads = new Map();
  let owner = null;

  window.scFinalPageRead = function (ref, uid) {
    const user = window.scAuth?.currentUser;
    if (user !== owner) {
      reads.clear();
      owner = user;
    }
    if (!uid || user?.uid !== uid || !ref?.path) return ref.get();

    const previous = reads.get(ref.path);
    if (previous && (previous.pending || Date.now() < previous.expiresAt)) {
      return previous.promise;
    }
    if (reads.size >= 32) reads.clear();

    const entry = { pending: true, expiresAt: 0, promise: null };
    entry.promise = Promise.resolve().then(() => ref.get()).then(snapshot => {
      entry.pending = false;
      entry.expiresAt = Date.now() + ttl;
      return snapshot;
    }, error => {
      if (reads.get(ref.path) === entry) reads.delete(ref.path);
      throw error;
    });
    reads.set(ref.path, entry);
    return entry.promise;
  };
})();
