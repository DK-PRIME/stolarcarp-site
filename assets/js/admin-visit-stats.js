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

  async function load() {
    if (!panel.open) return;
    const number = ++requestNumber;
    results.replaceChildren();
    status.textContent = "Завантаження…";
    try {
      const user = window.scAuth?.currentUser;
      if (!user) throw new Error("Missing session");
      const response = await fetch("/.netlify/functions/visit-stats?period=" + period.value, {
        headers: { Authorization: "Bearer " + await user.getIdToken() },
        cache: "no-store"
      });
      if (!response.ok) throw new Error("Report unavailable");
      const rows = await response.json();
      if (number !== requestNumber || window.scAuth.currentUser !== user) return;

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
      status.textContent = total ? `Переглядів за період — ${format.format(total)}` : "За цей період переглядів ще немає.";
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

