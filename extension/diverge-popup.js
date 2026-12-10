// Popup: the Diverge tab. Talks to diverge.js in the background through {type: "diverge", op}.
// Shares `s` with popup.js (same page, classic scripts).
(() => {
  const $ = (id) => document.getElementById(id);
  const view = $("divergeView");
  const esc = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const ui = { tab: localStorage.aliveTab || "filters", intensity: "normal", draft: "" };
  let st = null;

  const LEVELS = [["gentle", "Gentle"], ["normal", "Normal"], ["strong", "Strong"]];
  const LEVEL_HINT = {
    gentle: "1 session a day: up to 6 likes, 1 follow.",
    normal: "Up to 3 sessions a day: 15 likes, 3 follows.",
    strong: "Up to 4 sessions a day: 25 likes, 5 follows.",
  };

  const send = (op, extra = {}) => chrome.runtime.sendMessage({ type: "diverge", op, ...extra }).catch((e) => ({ error: String(e) }));

  function setTab(t) {
    ui.tab = localStorage.aliveTab = t;
    for (const b of $("tabs").children) b.classList.toggle("on", b.dataset.view === t);
    $("filtersView").style.display = t === "filters" ? "" : "none";
    view.style.display = t === "diverge" ? "" : "none";
    if (t === "diverge") refresh();
  }
  for (const b of $("tabs").children) b.onclick = () => setTab(b.dataset.view);

  const VERB = { like: "Liked", bookmark: "Bookmarked", follow: "Followed" };
  // tweet entries store the tweet id, follows store the handle
  const itemUrl = (l) => (l.kind === "follow" ? `https://x.com/${l.target}` : `https://x.com/i/status/${l.target}`);
  const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const when = (t) => (new Date(t).toDateString() === new Date().toDateString() ? hhmm(t) : "tomorrow " + hhmm(t));

  function render() {
    if (!st) return;
    const noKey = s && !s.keys[s.provider];
    const keyMsg = noKey ? `<p class="small" style="color:var(--hide)">Add your API key under Settings below first.</p>` : "";
    const err = st.error ? `<p class="small" style="color:var(--hide)">${esc(st.error)}</p>` : "";
    let h = "";

    if (st.phase === "idle") {
      h = `<h2>What do you want more of?</h2>
        <p class="muted small" style="margin:0 0 8px">A few times a day it searches this on X in a background tab and likes and follows good posts, so your feed starts showing it. You can undo it all later.</p>
        <input id="dvTopic" type="text" placeholder="whales, deep sea, orcas" value="${esc(ui.draft)}" style="width:100%;font:inherit;font-size:14px;padding:9px;border:1px solid var(--line);border-radius:8px;background:var(--field);color:var(--fg)" />
        <p class="small muted" style="margin:4px 0 0">Separate several searches with commas.</p>
        <div class="opts"><div class="row"><b>How hard</b><span class="pills">${LEVELS.map(([k, l]) => `<button class="pill ${ui.intensity === k ? "on" : ""}" data-level="${k}">${l}</button>`).join("")}</span></div>
          <span class="small muted">${LEVEL_HINT[ui.intensity]}</span></div>
        ${keyMsg}${err}
        <button class="btn primary" id="dvStart" ${noKey ? "disabled" : ""}>Start</button>`;
    } else {
      const caps = st.caps || {};
      const open = st.ledger.filter((l) => !l.undone).length;
      const status = st.busy
        ? "Running a session now…"
        : st.phase === "paused"
          ? "Paused."
          : st.phase === "reverting"
            ? `Undoing: ${open} left, a few a minute.`
            : `Next session around ${when(st.nextSessionAt)}.`;
      const d = st.drift || [];
      const first = d.find((x) => x.baseline) || d[0];
      const last = d[d.length - 1];
      const drift =
        last && first && last !== first
          ? `<p class="small" style="margin:6px 0 0"><b>${Math.round(last.share * 100)}%</b> of what you saw today is about it (was ${Math.round(first.share * 100)}%).</p>`
          : "";
      h = `<div class="kicker live">${st.phase === "reverting" ? "Undoing" : "Diverging to"}</div>
        <h2>${esc(st.topic)}</h2>
        <p class="muted small" style="margin:0">${esc(status)}</p>${drift}${keyMsg}${err}
        <p class="small" style="margin:8px 0 0">Today: <b>${st.used.likes}</b>/${caps.likes} likes · <b>${st.used.follows}</b>/${caps.follows} follows · <b>${st.used.sessions}</b>/${caps.sessions} sessions</p>
        ${
          st.phase === "reverting"
            ? ""
            : `<div class="btns">
          <button class="btn" id="dvRun" ${st.busy ? "disabled" : ""}>Run now</button>
          ${st.phase === "paused" ? `<button class="btn" id="dvResume">Resume</button>` : `<button class="btn" id="dvPause">Pause</button>`}
        </div>
        <button class="btn danger" id="dvStop">Stop and undo everything</button>`
        }
        <details id="dvLiked" style="margin:10px 0 0" ${ui.likedOpen === false ? "" : "open"}><summary>What it liked (${st.ledger.length})</summary>
          <div class="acts">${
            st.ledger.length
              ? st.ledger
                  .slice()
                  .reverse()
                  .map((l) => `<div><time>${esc(hhmm(l.at))}</time><a href="${esc(itemUrl(l))}" target="_blank" style="color:var(--div);text-decoration:none${l.undone ? ";opacity:.5;text-decoration:line-through" : ""}">${esc(VERB[l.kind] || l.kind)} ${esc(l.label.replace(/\s+/g, " ").slice(0, 100))} ↗</a></div>`)
                  .join("")
              : `<div class="muted">Nothing yet.</div>`
          }</div>
        </details>
        <details id="dvLog" style="margin:10px 0 0" ${ui.logOpen ? "open" : ""}><summary>What it did</summary>
          <div class="acts">${st.activity.slice(-30).reverse().map((a) => `<div><time>${esc(hhmm(a.at))}</time>${a.url ? `<a href="${esc(a.url)}" target="_blank" style="color:var(--div);text-decoration:none">${esc(a.text)} ↗</a>` : `<span>${esc(a.text)}</span>`}</div>`).join("")}</div>
        </details>`;
    }

    view.innerHTML = h;
    if ($("dvLiked")) $("dvLiked").ontoggle = () => (ui.likedOpen = $("dvLiked").open);
    if ($("dvLog")) $("dvLog").ontoggle = () => (ui.logOpen = $("dvLog").open);
    const on = (id, fn) => $(id) && ($(id).onclick = fn);
    on("dvStart", () => {
      if (!$("dvTopic").value.trim()) return $("dvTopic").focus();
      ui.draft = "";
      act("start", { topic: $("dvTopic").value, intensity: ui.intensity });
    });
    on("dvPause", () => act("pause"));
    on("dvResume", () => act("resume"));
    on("dvRun", () => act("runNow"));
    on("dvStop", () => {
      const n = st.ledger.filter((l) => !l.undone).length;
      if (!n || confirm(`Undo the ${n} likes, bookmarks and follows it made?`)) act("stop");
    });
    if ($("dvTopic")) {
      $("dvTopic").oninput = () => (ui.draft = $("dvTopic").value);
      $("dvTopic").onkeydown = (e) => {
        if (e.key === "Enter") $("dvStart").click();
      }; // block body: returning false from an on-handler would cancel every keypress
    }
    for (const b of view.querySelectorAll("[data-level]")) b.onclick = () => ((ui.intensity = b.dataset.level), render());
  }

  async function act(op, extra) {
    const r = await send(op, extra);
    if (r && !r.error) st = r;
    render();
    setTimeout(refresh, 400);
  }

  async function refresh() {
    if (ui.tab !== "diverge") return;
    const r = await send("state");
    if (!r || r.error) return;
    st = r;
    if (document.activeElement?.id !== "dvTopic") render();
  }

  setTab(ui.tab);
  setInterval(refresh, 1500);
})();
