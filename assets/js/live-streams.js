// Public LIVE subscriptions shared by all panels in one tab.
(function (window, document) {
  "use strict";
  const channels = new Map();
  let hiddenTimer = null;
  let suspended = document.hidden === true;

  function stop(channel) {
    channel.generation++;
    if (channel.unsubscribe) channel.unsubscribe();
    channel.unsubscribe = null;
  }

  function deliver(channel, client, type, value) {
    if (!channel.clients.has(client)) return;
    try { client[type](value); }
    catch (error) { console.error("[LIVE streams] panel callback failed", error); }
  }

  function start(channel) {
    if (suspended || channel.unsubscribe || !channel.clients.size) return;
    const generation = ++channel.generation;
    channel.unsubscribe = channel.query.onSnapshot(snapshot => {
      if (generation !== channel.generation) return;
      channel.last = snapshot;
      for (const client of Array.from(channel.clients)) {
        deliver(channel, client, "next", snapshot);
      }
    }, error => {
      if (generation !== channel.generation) return;
      for (const client of Array.from(channel.clients)) {
        deliver(channel, client, "error", error);
      }
      stop(channel);
    });
  }

  function suspend() {
    suspended = true;
    channels.forEach(stop);
  }

  function resume() {
    if (document.hidden) return;
    clearTimeout(hiddenTimer);
    suspended = false;
    channels.forEach(channel => {
      if (channels.get(channel.key) === channel) start(channel);
    });
  }

  window.addEventListener("pagehide", suspend);
  window.addEventListener("pageshow", resume);
  document.addEventListener("visibilitychange", () => {
    clearTimeout(hiddenTimer);
    if (document.hidden) hiddenTimer = setTimeout(suspend, 30000);
    else resume();
  });

  function watch(key, query, next, error) {
    let channel = channels.get(key);
    if (!channel) {
      channel = { key, query, clients: new Set(), generation: 0, last: null, unsubscribe: null };
      channels.set(key, channel);
    }
    const client = { next, error };
    channel.clients.add(client);
    if (channel.last) {
      const cached = channel.last;
      queueMicrotask(() => {
        if (channel.last === cached) deliver(channel, client, "next", cached);
      });
    }
    start(channel);
    return () => {
      channel.clients.delete(client);
      if (!channel.clients.size) {
        stop(channel);
        if (channels.get(key) === channel) channels.delete(key);
      }
    };
  }

  window.scLiveWatch = watch;
})(window, document);
