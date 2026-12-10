// Diverge mode. You type what you want more of ("whales, deep sea"). A few times a day it opens a
// background X tab (logged in as you), searches it, reads the good posts, likes / bookmarks / follows
// a few, and records every action in a ledger so it can all be undone.
// "Good post" and "how much of my feed is this now" are yes/no questions for the same model the
// filters use (Settings → Model), so there's no extra model or key.
self.AliveDiverge = (() => {
  const INTENSITY = {
    gentle: { sessions: 1, likes: 6, bookmarks: 2, follows: 1, opens: 4 },
    normal: { sessions: 3, likes: 15, bookmarks: 4, follows: 3, opens: 5 },
    strong: { sessions: 4, likes: 25, bookmarks: 6, follows: 5, opens: 7 },
  };
  const QUIET_FROM = 23; // no sessions 23:00–08:00 local time
  const QUIET_TO = 8;
  const ACTIVITY_MAX = 80;
  const GOOD = 0.7; // open, read and like
  const GREAT = 0.9; // also bookmark

  let deps = null; // { getLog, getSettings }
  let st = null;
  let agentTabId = null;
  let busy = false;

  const BLANK = () => ({
    phase: "idle", // idle | running | paused | reverting
    topic: "",
    queries: [],
    intensity: "normal",
    startedAt: 0,
    day: "",
    used: { sessions: 0, likes: 0, bookmarks: 0, follows: 0 },
    queryIndex: 0,
    nextSessionAt: 0,
    ledger: [],
    activity: [],
    drift: [],
    error: "",
  });

  const today = () => new Date().toLocaleDateString("en-CA");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (a, b) => a + Math.random() * (b - a);
  const shuffle = (xs) => xs.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map((p) => p[1]);

  async function load() {
    if (!st) st = { ...BLANK(), ...((await chrome.storage.local.get("diverge")).diverge || {}) };
    if (typeof st.topic !== "string") Object.assign(st, BLANK()); // state from an older version
    if (st.day !== today()) {
      st.day = today();
      st.used = { sessions: 0, likes: 0, bookmarks: 0, follows: 0 };
    }
    return st;
  }
  const save = () => chrome.storage.local.set({ diverge: st });

  function note(text, url) {
    st.activity.push({ at: Date.now(), text, ...(url ? { url } : {}) });
    if (st.activity.length > ACTIVITY_MAX) st.activity.splice(0, st.activity.length - ACTIVITY_MAX);
    save();
  }

  // keep the MV3 service worker alive during a long session
  function keepAlive() {
    const t = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
    return () => clearInterval(t);
  }

  // ---------------- the model: yes/no scores, same provider as the filters ----------------

  async function scoreAll(prompt, tweets, lead) {
    const s = await deps.getSettings();
    const key = s.keys[s.provider];
    if (!key) throw new Error("Add your API key under Settings first.");
    const out = new Map();
    for (let i = 0; i < tweets.length; i += 20) {
      const part = await AliveProviders.scoreBatch(s.provider, key, prompt, tweets.slice(i, i + 20), lead);
      for (const [id, p] of part) out.set(id, p);
    }
    return out;
  }

  const goodPostPrompt = (topic) => `A genuine, good post about: ${topic}.
Match posts by people who know or love this topic: explanations, findings, photos, videos, stories, threads.
Do NOT match spam, ads, giveaways, engagement bait, crypto, politics, outrage, NSFW, or posts that only mention the topic in passing.`;

  // ---------------- start / schedule ----------------

  async function start(topic, intensity) {
    await load();
    topic = String(topic || "").trim();
    if (!topic) return;
    const queries = topic.split(",").map((q) => q.trim()).filter(Boolean);
    Object.assign(st, BLANK(), {
      day: st.day,
      used: st.used,
      phase: "running",
      topic,
      queries,
      intensity: INTENSITY[intensity] ? intensity : "normal",
      startedAt: Date.now(),
      nextSessionAt: Date.now() + 30e3, // first session in about 30 seconds
    });
    note(`Started: ${topic} (${st.intensity}).`);
    await save();
    measureDrift(true).catch(() => {});
  }

  function quiet(d = new Date()) {
    const h = d.getHours();
    return h >= QUIET_FROM || h < QUIET_TO;
  }

  function scheduleNext() {
    const waking = (QUIET_FROM - QUIET_TO) * 36e5;
    const gap = Math.max(1.5 * 36e5, waking / INTENSITY[st.intensity].sessions);
    let next = Date.now() + gap * rand(0.7, 1.3);
    const d = new Date(next);
    if (quiet(d)) {
      d.setHours(QUIET_TO, Math.floor(rand(0, 90)), 0, 0);
      if (d.getTime() < next) d.setDate(d.getDate() + 1);
      next = d.getTime();
    }
    st.nextSessionAt = next;
  }

  // Is the person looking at X right now? Then stay out of the way.
  async function personOnX() {
    try {
      const w = await chrome.windows.getLastFocused({ populate: true });
      if (!w?.focused) return false;
      const t = w.tabs.find((t) => t.active);
      return !!(t && t.id !== agentTabId && /^https:\/\/(x|twitter)\.com\//.test(t.url || ""));
    } catch {
      return false;
    }
  }

  async function tick() {
    await load();
    if (busy) return;
    if (st.phase === "reverting") return revertStep();
    if (st.phase !== "running") return;
    const last = st.drift[st.drift.length - 1];
    if (!last || Date.now() - last.at > 6 * 36e5) measureDrift().catch(() => {});
    if (Date.now() < st.nextSessionAt || quiet()) return;
    if (st.used.sessions >= INTENSITY[st.intensity].sessions) return;
    if (await personOnX()) {
      st.nextSessionAt = Date.now() + 20 * 60e3;
      return save();
    }
    await runSession();
  }

  // ---------------- the browser part ----------------

  async function openAgentTab(url) {
    if (agentTabId !== null) {
      try {
        await chrome.tabs.get(agentTabId);
        return navigate(url);
      } catch {}
    }
    const tab = await chrome.tabs.create({ url, active: false });
    agentTabId = tab.id;
    await waitLoaded(tab.id);
  }

  function waitLoaded(tabId) {
    return new Promise((resolve, reject) => {
      const done = (ok) => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpd);
        chrome.tabs.onRemoved.removeListener(onRem);
        ok ? setTimeout(resolve, rand(2000, 4000)) : reject(new Error("The agent tab was closed."));
      };
      const onUpd = (id, info) => id === tabId && info.status === "complete" && done(true);
      const onRem = (id) => id === tabId && done(false);
      const timer = setTimeout(() => done(true), 30000);
      chrome.tabs.onUpdated.addListener(onUpd);
      chrome.tabs.onRemoved.addListener(onRem);
    });
  }

  async function navigate(url) {
    await chrome.tabs.update(agentTabId, { url });
    await waitLoaded(agentTabId);
  }

  async function exec(func, ...args) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: agentTabId }, func, args });
    return r?.result;
  }

  async function closeAgentTab() {
    if (agentTabId === null) return;
    const id = agentTabId;
    agentTabId = null;
    await chrome.tabs.remove(id).catch(() => {});
  }

  // ---- functions below run inside the X page. They must be self-contained. ----

  // X's markup (both the old data-testid one and the Dec 2026 one): one tweet is the outermost
  // <article>; a quoted tweet is an <article> nested inside it, in [data-slot="embedded-tweet-frame"].
  // New X wraps each feed row in div[role=link][data-href="/user/status/id"] and has no <time>.

  async function pageCollect(scrolls) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const STATUS = /^\/([^/?#]+)\/status\/(\d+)\/?$/;
    const posts = () => [...document.querySelectorAll("article")].filter((a) => !a.parentElement?.closest("article"));
    const ref = (a) => {
      const m = STATUS.exec(a.closest("[data-href]")?.getAttribute("data-href") || "");
      if (m) return m;
      for (const l of a.querySelectorAll('a[href*="/status/"]')) {
        const t = l.querySelector("time") && STATUS.exec(l.getAttribute("href"));
        if (t) return t;
      }
      for (const l of a.querySelectorAll('a[href*="/status/"]')) {
        const t = !l.closest('[data-slot="embedded-tweet-frame"]') && STATUS.exec(l.getAttribute("href"));
        if (t) return t;
      }
      return null;
    };
    const isAd = (a) =>
      !!a.closest('[data-testid="placementTracking"]') ||
      [...a.querySelectorAll("span")].some((sp) => !sp.childElementCount && /^(Ad|Promoted|Ad from .*)$/.test(sp.textContent));
    const t0 = Date.now();
    while (!document.querySelector("article") && Date.now() - t0 < 15000) await sleep(500);
    const out = new Map();
    const grab = () => {
      for (const a of posts()) {
        const r = ref(a);
        if (!r || out.has(r[2]) || isAd(a)) continue;
        const text = [...a.querySelectorAll('[data-testid="tweetText"], div[dir="auto"][lang]')].map((e) => e.textContent).join("\n[quoting] ");
        if (text.trim()) out.set(r[2], { id: r[2], author: r[1], text: text.slice(0, 600) });
      }
    };
    grab();
    for (let i = 0; i < scrolls; i++) {
      window.scrollBy(0, window.innerHeight * 0.9);
      await sleep(1500 + Math.random() * 2000);
      grab();
    }
    const loggedOut =
      location.pathname.startsWith("/i/flow/login") ||
      !!document.querySelector('[data-testid="loginButton"], a[href="/login"], a[href="/i/flow/login"]');
    return { tweets: [...out.values()], loggedOut };
  }

  // On a tweet's own page: do (or undo) like / bookmark on that tweet.
  async function pageTweetAction(id, kind, undo) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const own = (l) => !l.closest('[data-slot="embedded-tweet-frame"]');
    const find = () =>
      [...document.querySelectorAll("article")]
        .filter((a) => !a.parentElement?.closest("article"))
        .find(
          (a) =>
            (a.closest("[data-href]")?.getAttribute("data-href") || "").endsWith("/status/" + id) ||
            [...a.querySelectorAll('a[href*="/status/"]')].some((l) => own(l) && /\/status\/(\d+)\/?$/.exec(l.getAttribute("href"))?.[1] === id)
        ) || document.querySelector('article[data-testid="tweet"][tabindex="-1"]');
    const t0 = Date.now();
    let art = find();
    while (!art && Date.now() - t0 < 15000) {
      await sleep(500);
      art = find();
    }
    if (!art) return "missing";
    // -> true (done), false (not done) or null (no button). Old X swapped testids like/unlike,
    // bookmark/removeBookmark; new X has [data-engagement-action=like] with aria-pressed.
    const state = () => {
      const on = kind === "like" ? "unlike" : "removeBookmark";
      if (art.querySelector(`[data-testid="${on}"]`)) return true;
      if (art.querySelector(`[data-testid="${kind}"]`)) return false;
      const el = [...art.querySelectorAll(`[data-engagement-action="${kind}"]`)].find(own);
      if (!el) return null;
      const p = el.getAttribute("aria-pressed") ?? el.querySelector("[aria-pressed]")?.getAttribute("aria-pressed");
      return p === "true";
    };
    const button = () => {
      const old = art.querySelector(`[data-testid="${kind}"], [data-testid="${kind === "like" ? "unlike" : "removeBookmark"}"]`);
      if (old) return old;
      const el = [...art.querySelectorAll(`[data-engagement-action="${kind}"]`)].find(own);
      return el && (el.matches("button, [role=button]") ? el : el.querySelector("button, [role=button]") || el);
    };
    const before = state();
    if (before === null) return "missing";
    if (before === !undo) return "already";
    button().click();
    await sleep(1200);
    return state() === !undo ? "done" : "failed";
  }

  // On a profile page: follow (or unfollow) the account.
  async function pageFollow(undo) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const col = () => document.querySelector('[data-testid="primaryColumn"]') || document.querySelector("main");
    // the profile's own button: not one inside a tweet or a "who to follow" row
    const btn = (re, aria) =>
      [...(col()?.querySelectorAll("button, [role=button]") || [])].find(
        (b) => !b.closest("article, li, aside") && (re.test(b.textContent.trim()) || aria.test(b.getAttribute("aria-label") || ""))
      );
    const sel = (s) =>
      document.querySelector(`[data-testid="primaryColumn"] [data-testid$="${s}"]`) ||
      (s === "-follow" ? btn(/^Follow( back)?$/, /^Follow @/) : btn(/^Following$/, /^(Following|Unfollow) @/));
    const t0 = Date.now();
    while (!sel("-follow") && !sel("-unfollow") && Date.now() - t0 < 15000) await sleep(500);
    if (!undo) {
      if (sel("-unfollow")) return "already";
      if (!sel("-follow")) return "missing";
      sel("-follow").click();
      await sleep(1500);
      return sel("-unfollow") ? "done" : "failed";
    }
    if (!sel("-unfollow")) return sel("-follow") ? "already" : "missing";
    sel("-unfollow").click();
    await sleep(800);
    (
      document.querySelector('[data-testid="confirmationSheetConfirm"]') ||
      [...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].find((b) => b.textContent.trim() === "Unfollow")
    )?.click();
    await sleep(1500);
    return sel("-follow") ? "done" : "failed";
  }

  // ---------------- one session ----------------

  function record(kind, target, label, url) {
    st.ledger.push({ kind, target, label: (label || "").slice(0, 140), at: Date.now(), undone: false });
    const verb = { like: "Liked", bookmark: "Bookmarked", follow: "Followed" }[kind];
    note(`${verb} ${(label || "").replace(/\s+/g, " ").slice(0, 90)}`, url);
    st.used[kind === "like" ? "likes" : kind === "bookmark" ? "bookmarks" : "follows"]++;
  }

  async function runSession({ manual = false } = {}) {
    await load();
    if (busy || !st.topic) return;
    busy = true;
    const stop = keepAlive();
    const cap = INTENSITY[st.intensity];
    const per = (k) => Math.min(Math.ceil(cap[k] / cap.sessions), Math.max(0, cap[k] - st.used[k]));
    const sessionCap = { likes: per("likes"), bookmarks: per("bookmarks"), follows: per("follows") };
    const did = { likes: 0, bookmarks: 0, follows: 0, read: 0 };
    try {
      st.error = "";
      note(manual ? "Session started (you asked for it)." : "Session started.");
      // one search per comma-separated term, rotating; a single term alternates Top and Latest
      const q = st.queries[st.queryIndex % st.queries.length];
      const latest = st.queries.length === 1 && st.queryIndex % 2 === 1;
      st.queryIndex++;
      await openAgentTab(`https://x.com/search?q=${encodeURIComponent(q)}&src=typed_query${latest ? "&f=live" : ""}`);
      const r = await exec(pageCollect, 4);
      if (r?.loggedOut) throw new Error("X looks logged out in this browser. Log in, then try again.");
      const seen = new Set(st.ledger.map((l) => l.target));
      const found = (r?.tweets || []).filter((t) => !seen.has(t.id)).slice(0, 40);
      note(`Searched "${q}"${latest ? " (Latest)" : ""}: ${found.length} new posts.`);
      if (!found.length) return;

      const scores = await scoreAll(goodPostPrompt(st.topic), found, "Criteria for posts to engage with:");
      const good = found
        .map((t) => ({ ...t, p: scores.get(t.id) ?? 0 }))
        .filter((t) => t.p >= GOOD)
        .sort((a, b) => b.p - a.p);
      note(`${good.length} of ${found.length} look good.`);

      for (const p of good.slice(0, cap.opens)) {
        if (await personOnX()) throw new Error("PAUSE");
        await navigate(`https://x.com/${p.author}/status/${p.id}`);
        await sleep(rand(8000, 22000)); // read it
        did.read++;
        if (did.likes < sessionCap.likes && (await exec(pageTweetAction, p.id, "like", false)) === "done") {
          record("like", p.id, `@${p.author}: ${p.text}`, `https://x.com/${p.author}/status/${p.id}`);
          did.likes++;
        }
        if (p.p >= GREAT && did.bookmarks < sessionCap.bookmarks && (await exec(pageTweetAction, p.id, "bookmark", false)) === "done") {
          record("bookmark", p.id, `@${p.author}: ${p.text}`, `https://x.com/${p.author}/status/${p.id}`);
          did.bookmarks++;
        }
        await save();
        await sleep(rand(3000, 9000));
      }

      // follow authors with 2+ good posts here, or one great one
      const count = {};
      for (const p of good) count[p.author] = (count[p.author] || 0) + 1;
      const followed = new Set(st.ledger.filter((l) => l.kind === "follow").map((l) => l.target.toLowerCase()));
      const authors = [...new Set(good.filter((p) => count[p.author] >= 2 || p.p >= 0.95).map((p) => p.author))].filter((a) => !followed.has(a.toLowerCase()));
      for (const a of authors) {
        if (did.follows >= sessionCap.follows) break;
        await navigate(`https://x.com/${a}`);
        await sleep(rand(4000, 10000));
        if ((await exec(pageFollow, false)) === "done") {
          record("follow", a, "@" + a, `https://x.com/${a}`);
          did.follows++;
        }
        await save();
      }
    } catch (e) {
      const msg = String(e?.message || e);
      if (msg === "PAUSE") note("Stopped early because you opened X. Will try again later.");
      else {
        st.error = msg;
        note("Session failed: " + msg);
      }
    } finally {
      note(`Done: read ${did.read}, liked ${did.likes}, bookmarked ${did.bookmarks}, followed ${did.follows}.`);
      st.used.sessions++;
      scheduleNext();
      await closeAgentTab();
      stop();
      busy = false;
      await save();
    }
  }

  // ---------------- drift meter ----------------

  // What share of the tweets you saw in the last 24h (outside the agent tab) are about the topic?
  async function measureDrift(baseline = false) {
    if (!st.topic) return;
    const since = Date.now() - 24 * 36e5;
    const sample = shuffle((await deps.getLog()).filter((t) => t.at >= since)).slice(0, 80);
    if (sample.length < 10) return;
    const scores = await scoreAll(`Posts about: ${st.topic}`, sample, "Criteria:");
    const n = [...scores.values()].filter((p) => p >= 0.5).length;
    st.drift.push({ at: Date.now(), share: n / sample.length, n: sample.length, baseline });
    await save();
  }

  // ---------------- undo ----------------

  async function revertStep() {
    if (busy) return; // one undo pass at a time, or the same action gets undone twice
    const todo = st.ledger.filter((l) => !l.undone);
    if (!todo.length) {
      note(`Undid everything for "${st.topic}".`);
      Object.assign(st, { phase: "idle", topic: "", queries: [], ledger: [], drift: [] });
      await closeAgentTab();
      return save();
    }
    busy = true;
    const stop = keepAlive();
    try {
      for (const l of todo.slice(0, 3)) {
        let r;
        if (l.kind === "follow") {
          await openAgentTab(`https://x.com/${l.target}`);
          r = await exec(pageFollow, true);
        } else {
          await openAgentTab(`https://x.com/i/status/${l.target}`);
          r = await exec(pageTweetAction, l.target, l.kind, true);
        }
        if (r === "failed") note(`Couldn't undo ${l.kind} (${l.label.slice(0, 40)}). Will retry.`);
        else {
          l.undone = true;
          note(`Undid ${l.kind}: ${l.label.slice(0, 60)}${r === "done" ? "" : ` (${r})`}`);
        }
        await save();
        await sleep(rand(8000, 20000));
      }
    } catch (e) {
      note("Undo step failed: " + String(e?.message || e));
    } finally {
      await closeAgentTab();
      stop();
      busy = false;
    }
  }

  // ---------------- popup API ----------------

  async function handle(msg) {
    await load();
    switch (msg.op) {
      case "start":
        if (st.phase === "idle") await start(msg.topic, msg.intensity);
        break;
      case "pause":
        if (st.phase === "running") st.phase = "paused";
        break;
      case "resume":
        if (st.phase === "paused") st.phase = "running";
        break;
      case "runNow":
        if (["running", "paused"].includes(st.phase) && !busy) runSession({ manual: true });
        break;
      case "stop":
        if (["running", "paused"].includes(st.phase)) {
          if (!st.ledger.length) Object.assign(st, { phase: "idle", topic: "", queries: [], drift: [] });
          else {
            st.phase = "reverting";
            note(`Undoing ${st.ledger.filter((l) => !l.undone).length} actions, a few a minute.`);
            if (!busy) revertStep();
          }
        }
        break;
    }
    await save();
    return { ...st, busy, caps: INTENSITY[st.intensity] };
  }

  function init(d) {
    deps = d;
    chrome.alarms.create("diverge", { periodInMinutes: 1 });
    chrome.alarms.onAlarm.addListener((a) => a.name === "diverge" && tick().catch((e) => console.warn("[diverge]", e)));
  }

  return {
    init,
    handle,
    isAgentTab: (id) => id != null && id === agentTabId,
    _test: { runSession, revertStep, measureDrift, quiet, scheduleNext, load, state: () => st, INTENSITY },
  };
})();
