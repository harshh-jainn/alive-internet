importScripts("providers.js", "settings.js", "diverge.js");

const BATCH = 20; // tweets per request
const FLUSH_MS = 30; // wait this long for more tweets before sending a partial batch
const MAX_INFLIGHT = 8; // parallel requests across all filters

const hash = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

let settings = null;
async function getSettings() {
  if (settings) return settings;
  const { settings: raw = {} } = await chrome.storage.local.get("settings");
  settings = AliveSettings.normalize(raw);
  return settings;
}
chrome.storage.onChanged.addListener((c) => {
  if (c.settings) settings = null;
});

// `${provider}:${promptHash}:${tweetId}` -> Promise<p>. Survives mode/threshold changes, so cycling is instant.
const scores = new Map();
const stats = { scored: 0, hidden: 0, requests: 0, errors: 0, lastError: "", ms: [] };

// ---- batcher: one queue per prompt ----
const queues = new Map(); // provider:promptHash -> { provider, prompt, items, timer }
const ready = []; // batches waiting for an inflight slot
let inflight = 0;

function enqueue(provider, prompt, ph, tweet) {
  return new Promise((resolve, reject) => {
    const qk = provider + ":" + ph;
    if (!queues.has(qk)) queues.set(qk, { provider, prompt, items: [], timer: null });
    const q = queues.get(qk);
    q.items.push({ tweet, resolve, reject });
    if (q.items.length >= BATCH) flush(qk);
    else if (!q.timer) q.timer = setTimeout(() => flush(qk), FLUSH_MS);
  });
}

function flush(qk) {
  const q = queues.get(qk);
  clearTimeout(q.timer);
  q.timer = null;
  while (q.items.length) ready.push({ provider: q.provider, prompt: q.prompt, items: q.items.splice(0, BATCH) });
  pump();
}

function pump() {
  while (inflight < MAX_INFLIGHT && ready.length) send(ready.shift());
}

async function send({ provider, prompt, items }) {
  inflight++;
  const s = await getSettings();
  const t0 = Date.now();
  try {
    const out = await AliveProviders.scoreBatch(provider, s.keys[provider], prompt, items.map((i) => i.tweet));
    stats.requests++;
    stats.ms.push(Date.now() - t0);
    if (stats.ms.length > 100) stats.ms.shift();
    for (const it of items) {
      const p = out.get(it.tweet.id);
      if (p === undefined) it.reject(new Error("missing answer"));
      else {
        stats.scored++;
        it.resolve(p);
      }
    }
  } catch (e) {
    stats.errors++;
    stats.lastError = String(e?.message || e);
    for (const it of items) it.reject(e);
  } finally {
    inflight--;
    pump();
  }
}

function score(s, f, tweet) {
  const ph = hash(f.prompt);
  const k = `${s.provider}:${ph}:${tweet.id}`;
  if (!scores.has(k)) {
    const p = enqueue(s.provider, f.prompt, ph, tweet);
    p.catch(() => scores.delete(k)); // retry on next sighting
    scores.set(k, p);
  }
  return scores.get(k);
}

// ---- log of every scored tweet, persisted (debounced) for the report page ----
const LOG_MAX = 20000;
let log = null;
let index = null;
let saveTimer = null;
async function getLog() {
  if (!log) {
    log = (await chrome.storage.local.get("log")).log || [];
    index = new Map(log.map((r) => [r.id, r]));
  }
  return log;
}
async function record(t, byFilter, hidden, reason) {
  await getLog();
  let r = index.get(t.id);
  if (!r) {
    r = { id: t.id, author: t.author || "", name: t.name || "", text: t.text, at: Date.now() };
    log.push(r);
    index.set(t.id, r);
    if (log.length > LOG_MAX) index.delete(log.shift().id);
  }
  if (hidden && !r.hidden) stats.hidden++;
  r.scores = { ...r.scores, ...byFilter };
  r.hidden = hidden;
  r.reason = reason;
  r.p = Math.max(...Object.values(r.scores));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => chrome.storage.local.set({ log }), 1000);
}

async function classify(tweet) {
  const s = await getSettings();
  if (!AliveSettings.isActive(s)) return { skip: true };
  const active = AliveSettings.activeFilters(s);
  let ps;
  try {
    ps = await Promise.all(active.map((f) => score(s, f, tweet)));
  } catch (e) {
    return { error: String(e?.message || e) };
  }
  const byFilter = {};
  active.forEach((f, i) => (byFilter[f.name || f.id] = Math.round(ps[i] * 1000) / 1000));
  const match = (i) => ps[i] >= s.threshold;
  const hideHit = active.findIndex((f, i) => f.mode === "hide" && match(i));
  const shows = active.map((f, i) => (f.mode === "show" ? i : -1)).filter((i) => i >= 0);
  let hide = false;
  let reason = "";
  if (hideHit >= 0) {
    hide = true;
    reason = active[hideHit].name;
  } else if (shows.length && !shows.some(match)) {
    hide = true;
    reason = "not " + shows.map((i) => active[i].name).join(" / ");
  }
  record(tweet, byFilter, hide, reason);
  return { hide, reason };
}

AliveDiverge.init({ getLog, getSettings });

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === "classify") {
    // the Diverge agent's own tab: don't filter it, and keep its tweets out of the feed log
    if (AliveDiverge.isAgentTab(sender.tab?.id)) return reply({ skip: true });
    classify(msg.tweet).then(reply);
    return true;
  }
  if (msg?.type === "diverge") {
    AliveDiverge.handle(msg).then(reply, (e) => reply({ error: String(e?.message || e) }));
    return true;
  }
  if (msg?.type === "clearLog") {
    getLog().then(() => {
      log.length = 0;
      index.clear();
      stats.hidden = 0;
      stats.scored = 0;
      chrome.storage.local.set({ log: [] }).then(() => reply(true));
    });
    return true;
  }
  if (msg?.type === "log") {
    getLog().then(reply);
    return true;
  }
  if (msg?.type === "stats") {
    const sorted = [...stats.ms].sort((a, b) => a - b);
    reply({ ...stats, ms: undefined, p50: sorted[Math.floor(sorted.length / 2)] ?? null, inflight, queued: ready.length });
  }
});
