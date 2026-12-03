(() => {
  const path = location.pathname.replace(/\/index(?:\.html)?$/, "/");
  const page = path === "/events" ? "/events/" : path;
  const record = () => {
    fetch("/.netlify/functions/visit-stats", {
      method: "POST",
      body: page,
      credentials: "omit",
      keepalive: true
    }).catch(() => {});
  };

  if (document.prerendering) {
    document.addEventListener("prerenderingchange", record, { once: true });
  } else {
    record();
  }
})();
