const $ = (id) => document.getElementById(id);
let s;
let selId = null;
const HINT = {
  off: "Not running.",
  hide: "Tweets that match this prompt are hidden.",
  show: "Only tweets that match this prompt are shown.",
};

for (const [id, p] of Object.entries(AliveProviders.PROVIDERS)) $("provider").add(new Option(p.label, id));

let saveTimer;
function save(now) {
  clearTimeout(saveTimer);
  const go = async () => {
    await chrome.storage.local.set({ settings: s });
    $("saved").textContent = "Saved";
    setTimeout(() => ($("saved").textContent = ""), 900);
  };
  now ? go() : (saveTimer = setTimeout(go, 500));
}

const sel = () => s.filters.find((f) => f.id === selId);

function renderChips() {
  const box = $("chips");
  box.innerHTML = "";
  for (const f of s.filters) {
    const b = document.createElement("button");
    b.className = `chip ${f.mode}${f.id === selId ? " sel" : ""}`;
    b.innerHTML = `<span class="dot"></span>`;
    b.append(f.name || "Untitled");
    b.title = `${f.name}: ${AliveSettings.MODE_LABEL[f.mode]}`;
    b.onclick = () => {
      selId = f.id;
      render();
    };
    box.appendChild(b);
  }
  const add = document.createElement("button");
  add.className = "chip new";
  add.textContent = "+ New filter";
  add.onclick = () => {
    const f = { id: "f" + Date.now(), name: "New filter", prompt: "", mode: "hide" };
    s.filters.push(f);
    selId = f.id;
    render();
    save(true);
    $("fname").select();
  };
  box.appendChild(add);
}

function renderPanel() {
  const f = sel();
  $("panel").style.display = f ? "" : "none";
  if (!f) return;
  if (document.activeElement !== $("fname")) $("fname").value = f.name;
  if (document.activeElement !== $("fprompt")) $("fprompt").value = f.prompt;
  const isAds = f.kind === "ads";
  for (const b of $("seg").children) {
    b.classList.toggle("on", b.dataset.mode === f.mode);
    b.style.display = isAds && b.dataset.mode === "show" ? "none" : "";
  }
  $("seg").style.gridTemplateColumns = isAds ? "repeat(2, 1fr)" : "";
  $("fprompt").style.display = isAds ? "none" : "";
  $("hint").textContent = isAds
    ? f.mode === "hide"
      ? "Promoted tweets are hidden. Uses X's own Ad label, so it's instant and free (no model call)."
      : "Ads are shown."
    : HINT[f.mode];
}

function render() {
  if (!sel()) selId = s.filters[0]?.id ?? null;
  renderChips();
  renderPanel();
}

$("fname").oninput = () => {
  sel().name = $("fname").value;
  renderChips();
  save();
};
$("fprompt").oninput = () => {
  sel().prompt = $("fprompt").value;
  save();
};
for (const b of $("seg").children)
  b.onclick = () => {
    sel().mode = b.dataset.mode;
    render();
    save(true);
  };
$("del").onclick = () => {
  const f = sel();
  if (!f || !confirm(`Delete "${f.name}"?`)) return;
  s.filters = s.filters.filter((x) => x !== f);
  selId = null;
  render();
  save(true);
};

$("enabled").onchange = () => ((s.enabled = $("enabled").checked), save(true));
$("blurPending").onchange = () => ((s.blurPending = $("blurPending").checked), save(true));
$("threshold").oninput = () => {
  s.threshold = Number($("threshold").value);
  $("tval").textContent = s.threshold;
  save();
};
const keyLabel = () => ($("keyLabel").textContent = `API key for ${AliveProviders.PROVIDERS[s.provider].label}`);
$("provider").onchange = () => {
  s.provider = $("provider").value;
  $("key").value = s.keys[s.provider];
  keyLabel();
  save(true);
};
$("key").oninput = () => ((s.keys[s.provider] = $("key").value.trim()), save());

async function load() {
  const { settings: raw = {} } = await chrome.storage.local.get("settings");
  s = AliveSettings.normalize(raw);
  const upgraded = s._upgraded;
  delete s._upgraded;
  if (!raw.seeded || upgraded) save(true); // persist starter filters
  $("enabled").checked = s.enabled;
  $("provider").value = s.provider;
  $("key").value = s.keys[s.provider];
  keyLabel();
  $("threshold").value = s.threshold;
  $("tval").textContent = s.threshold;
  $("blurPending").checked = s.blurPending;
  if (!s.keys[s.provider]) document.querySelector("details").open = true;
  render();
}

async function refreshStats() {
  const r = await chrome.runtime.sendMessage({ type: "stats" }).catch(() => null);
  if (!r) return;
  $("status").innerHTML = `<span><b>${r.hidden}</b> hidden</span><span><b>${r.scored}</b> checked</span><span><b>${r.p50 ?? "–"}</b> ms / batch</span>`;
  $("err").textContent = r.errors ? `${r.errors} errors · ${r.lastError}` : "";
}

load();
refreshStats();
setInterval(refreshStats, 1000);
