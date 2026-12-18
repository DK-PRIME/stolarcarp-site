(() => {
  const panel = document.getElementById("visitStats");
  const period = document.getElementById("visitStatsPeriod");
  const status = document.getElementById("visitStatsStatus");
  const results = document.getElementById("visitStatsResults");
  const format = new Intl.NumberFormat("uk-UA");
  let requestNumber = 0;

  function table(title, label, rows) {
    const element = document.createElement("table");
    element.createCaption().textContent = title;
    const header = element.createTHead().insertRow();
    for (const name of [label, "Перегляди"]) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = name;
      header.append(cell);
    }
    const body = element.createTBody();
    for (const [name, views] of rows) {
      const row = body.insertRow();
      row.insertCell().textContent = name;
      row.insertCell().textContent = format.format(views);
    }
    return element;
  }

  const exclude = document.getElementById("visitStatsExclude");
  if (exclude) {
    try { exclude.checked = localStorage.getItem("sc.visit.exclude") === "1"; }
    catch (_) { exclude.disabled = true; }
    exclude.addEventListener("change", () => {
      try { localStorage.setItem("sc.visit.exclude", exclude.checked ? "1" : "0"); }
      catch (_) { exclude.disabled = true; }
    });
  }

  function renderAudience(report) {
    if (!report || !report.daily.length) {
      const p = document.createElement("p");
      p.textContent = "За цей період ще немає даних про відвідувачів. Старі перегляди показано нижче.";
      results.append(p);
      return;
    }
    const heading = document.createElement("h3");
    heading.textContent = "Відвідувачі за період";
    results.append(heading);
    for (const [group, label] of [["guest", "Гості"], ["account", "З акаунтом"]]) {
      const stats = report.total[group];
      const p = document.createElement("p");
      p.textContent = `${label}: ${format.format(stats.visitors)} різних · ${format.format(stats.visits)} візитів · ${format.format(stats.returned)} зайшли повторно`;
      results.append(p);
    }
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Відвідувачі за днями (час Києва)";
    details.append(summary);
    const list = document.createElement("ul");
    for (const row of [...report.daily].reverse()) {
      const item = document.createElement("li");
      item.textContent = `${row.date}: гості — ${format.format(row.guest.visitors)}, з акаунтом — ${format.format(row.account.visitors)}`;
      list.append(item);
    }
    details.append(list);
    results.append(details);
    const tip = document.createElement("p");
    tip.textContent = report.limited
      ? "Частина візитів не врахована через ліміт збору. Гості рахуються за браузером."
      : "Гості рахуються приблизно, за браузером. Після 30 хвилин без активності починається новий візит.";
    results.append(tip);
  }

  async function load() {
    if (!panel.open) return;
    const number = ++requestNumber;
    results.replaceChildren();
    status.textContent = "Завантаження…";
    try {
      const user = window.scAuth?.currentUser;
      if (!user) throw new Error("Missing session");
      const response = await fetch("/.netlify/functions/visit-stats?report=audience&period=" + encodeURIComponent(period.value), {
        headers: { Authorization: "Bearer " + await user.getIdToken() },
        cache: "no-store"
      });
      if (!response.ok) throw new Error("Report unavailable");
      const data = await response.json();
      const rows = Array.isArray(data) ? data : data.rows;
      if (number !== requestNumber || window.scAuth.currentUser !== user) return;

      renderAudience(data.audience);
      const pages = new Map();
      const byMonth = ["quarter", "half-year", "year", "all"].includes(period.value);
      const dates = new Map();
      let total = 0;
      for (const { date, views } of rows) {
        const label = byMonth ? date.slice(0, 7) : date;
        let subtotal = 0;
        for (const [page, count] of Object.entries(views)) {
          pages.set(page, (pages.get(page) ?? 0) + count);
          subtotal += count;
        }
        dates.set(label, (dates.get(label) ?? 0) + subtotal);
        total += subtotal;
      }
      status.textContent = "";
      const summary = document.createElement("p");
      summary.textContent = total ? `Переглядів за період — ${format.format(total)}` : "За цей період переглядів ще немає.";
      results.append(summary);
      const top = [...pages].sort((first, second) => second[1] - first[1]);
      if (total) results.append(table(byMonth ? "За місяцями" : "За днями (час Києва)", byMonth ? "Місяць" : "Дата", dates));
      if (top.length) results.append(table("За сторінками", "Сторінка", top));
    } catch {
      if (number === requestNumber) status.textContent = "Не вдалося завантажити статистику. Спробуйте оновити.";
    }
  }

  panel.addEventListener("toggle", load);
  period.addEventListener("change", load);
  document.getElementById("visitStatsRefresh").addEventListener("click", load);
})();

