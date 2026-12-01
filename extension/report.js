let log = [];
const $ = (id) => document.getElementById(id);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function render() {
  const q = $("q").value.trim().toLowerCase();
  const hidden = log.filter((r) => r.hidden);
  const by = new Map();
  for (const r of hidden) {
    const k = r.author || "(unknown)";
    if (!by.has(k)) by.set(k, { author: k, name: r.name, tweets: [] });
    by.get(k).tweets.push(r);
  }
  let rows = [...by.values()].sort((a, b) => b.tweets.length - a.tweets.length);
  if (q) rows = rows.filter((r) => r.author.toLowerCase().includes(q) || (r.name || "").toLowerCase().includes(q));
  const max = rows[0]?.tweets.length || 1;
  $("summary").textContent = `${hidden.length} hidden of ${log.length} scored · ${by.size} authors`;
  $("list").innerHTML = rows
    .map(
      (r) => `<details><summary><span><b>${esc(r.name || r.author)}</b> <span class="muted">@${esc(r.author)}</span></span>
      <span>${r.tweets.length}</span><span class="bar" style="width:${(r.tweets.length / max) * 100}%"></span></summary>
      ${r.tweets
        .map((t) => `<div class="tw">${esc(t.text)}<br><a href="https://x.com/${esc(r.author)}/status/${t.id}" target="_blank">${esc(t.reason || "")} · p=${t.p} · open</a></div>`)
        .join("")}</details>`
    )
    .join("");
}

$("q").oninput = render;
$("dl").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(log, null, 1)], { type: "application/json" }));
  a.download = `alive-internet-log-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
};

chrome.runtime.sendMessage({ type: "log" }).then((l) => {
  log = l || [];
  render();
});

$("clear").onclick = async () => {
  if (!confirm("Clear the whole log?")) return;
  await chrome.runtime.sendMessage({ type: "clearLog" });
  log = [];
  render();
};
