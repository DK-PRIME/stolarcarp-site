(() => {
  const panel = document.getElementById("visitStats");
  const period = document.getElementById("visitStatsPeriod");
  const status = document.getElementById("visitStatsStatus");
  const results = document.getElementById("visitStatsResults");
  if (!panel || !period || !status || !results) return;
  const format = new Intl.NumberFormat("uk-UA");
  let sequence = 0;

  async function load() {
    const request = ++sequence;
    if (!panel.open) return;
    results.replaceChildren();
    status.textContent = "Завантаження…";
    const user = window.scAuth?.currentUser;
    try {
      if (!user) throw new Error("Missing session");
      const response = await fetch("/.netlify/functions/visit-stats?report=audience&period=" + encodeURIComponent(period.value), {
        headers: { Authorization: "Bearer " + await user.getIdToken() },
        cache: "no-store"
      });
      if (!response.ok) throw new Error("Report unavailable");
      const { audience, enabled } = await response.json();
      if (request !== sequence || !panel.open || window.scAuth?.currentUser !== user) return;
      if (!enabled || !audience?.total) {
        status.textContent = "Даних ще немає.";
        return;
      }
      const rows = [];
      for (const [group, title] of [["guest", "Гості"], ["account", "З акаунтом"]]) {
        const { visitors, visits, returned } = audience.total[group];
        const row = document.createElement("p");
        const label = document.createElement("strong");
        label.textContent = `${title}: ${format.format(visitors)}`;
        row.append(label, ` · Візити: ${format.format(visits)} · Повернулися: ${format.format(returned)}`);
        rows.push(row);
      }
      results.replaceChildren(...rows);
      status.textContent = audience.limited ? "Дані неповні." : "";
    } catch {
      if (request === sequence && panel.open) status.textContent = "Не вдалося завантажити.";
    }
  }

  panel.addEventListener("toggle", load);
  period.addEventListener("change", load);
})();
