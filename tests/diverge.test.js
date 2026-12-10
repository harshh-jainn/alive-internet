const { test } = require("node:test");
const assert = require("node:assert/strict");
const { makeChrome, load, fakeFetch } = require("./harness");

const SETTINGS = { provider: "jev", keys: { jev: "test-key", sarvam: "" }, seeded: true, adsSeeded: true, filters: [] };

// Search results the fake X page returns.
const POSTS = [
  { id: "1", author: "alice", text: "GREAT thread on humpback song" },
  { id: "2", author: "alice", text: "GREAT whale fall photos" },
  { id: "3", author: "bob", text: "GOOD orca dialects explainer" },
  { id: "4", author: "spam", text: "follow for whale giveaway" },
];

function setup({ posts = POSTS, act = () => "done", follow = () => "done", focused, collect } = {}) {
  const fetchLog = [];
  const h = makeChrome({
    storage: { settings: SETTINGS },
    focused,
    pages: {
      pageCollect: collect || (() => ({ tweets: posts, loggedOut: false })),
      pageTweetAction: (id, kind, undo) => act(id, kind, undo),
      pageFollow: (undo) => follow(undo),
    },
  });
  const ctx = load(["settings.js", "providers.js", "diverge.js"], { chrome: h.chrome, fetch: fakeFetch(fetchLog) });
  const log = [];
  ctx.AliveDiverge.init({ getLog: async () => log, getSettings: async () => ctx.AliveSettings.normalize(SETTINGS) });
  const D = ctx.AliveDiverge;
  return { ...h, ctx, D, T: D._test, log, fetchLog };
}

// Array.from: arrays made inside the sandbox have a different prototype, which strict equality rejects
const ledgerOf = (T) => Array.from(T.state().ledger, (l) => `${l.kind}:${l.target}`);
const untilIdle = async (T) => {
  for (let i = 0; i < 2000 && T.state().phase === "reverting"; i++) {
    await T.revertStep();
    await new Promise((r) => setImmediate(r));
  }
};

test("start splits comma-separated searches and starts running", async () => {
  const { D } = setup();
  const st = await D.handle({ op: "start", topic: "  whales, deep sea ,, orcas ", intensity: "normal" });
  assert.equal(st.phase, "running");
  assert.equal(st.topic, "whales, deep sea ,, orcas");
  assert.deepEqual(Array.from(st.queries), ["whales", "deep sea", "orcas"]);
});

test("empty topic doesn't start anything", async () => {
  const { D } = setup();
  const st = await D.handle({ op: "start", topic: "   ", intensity: "normal" });
  assert.equal(st.phase, "idle");
});

test("a session searches, reads the good posts, likes, bookmarks and follows within the caps", async () => {
  const { D, T, calls, tabs, fetchLog } = setup();
  await D.handle({ op: "start", topic: "whales", intensity: "normal" });
  await T.runSession({ manual: true });

  // searched the topic
  assert.equal(calls[0][0], "visit");
  assert.match(calls[0][1], /^https:\/\/x\.com\/search\?q=whales&src=typed_query$/);
  // scored with the Settings provider and an engage-with lead, not the filters' "hide" lead
  assert.match(fetchLog[0].body.state, /^Criteria for posts to engage with:/);
  assert.equal(fetchLog[0].headers.Authorization, "Bearer test-key");

  // the spam post (score 0.1) is never opened
  assert.ok(!calls.some((c) => c[0] === "visit" && c[1].includes("/status/4")));
  // normal = 15 likes / 3 sessions -> 5 per session; only 3 posts are good
  // bookmarks only for p >= 0.9 (alice's two); follow alice (2 good posts), not bob (1 good, not great)
  assert.deepEqual(ledgerOf(T).sort(), ["bookmark:1", "bookmark:2", "follow:alice", "like:1", "like:2", "like:3"]);
  const st = T.state();
  assert.deepEqual({ ...st.used }, { sessions: 1, likes: 3, bookmarks: 2, follows: 1 });
  // every action shows up in the activity log with a link
  assert.ok(st.activity.some((a) => a.text.startsWith("Liked @alice") && a.url === "https://x.com/alice/status/1"));
  assert.ok(st.activity.some((a) => a.text === "Followed @alice" && a.url === "https://x.com/alice"));
  // the agent tab is closed afterwards and the next session is scheduled
  assert.equal(tabs.size, 0);
  assert.ok(st.nextSessionAt > Date.now());
});

test("per-session caps hold: gentle intensity likes at most 6 and follows at most 1 per day", async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: String(100 + i), author: "a" + (i % 3), text: "GREAT post " + i }));
  const { D, T } = setup({ posts: many });
  await D.handle({ op: "start", topic: "surfing", intensity: "gentle" });
  await T.runSession({ manual: true });
  const st = T.state();
  assert.ok(st.used.likes <= 4, "gentle opens at most 4 posts");
  assert.ok(st.used.bookmarks <= 2);
  assert.ok(st.used.follows <= 1);
});

test("things you already liked or followed are skipped and never recorded (so undo can't touch them)", async () => {
  const { D, T } = setup({ act: () => "already", follow: () => "already" });
  await D.handle({ op: "start", topic: "whales", intensity: "normal" });
  await T.runSession({ manual: true });
  assert.deepEqual(ledgerOf(T), []);
});

test("posts already in the ledger aren't searched up and acted on twice", async () => {
  const { D, T } = setup();
  await D.handle({ op: "start", topic: "whales", intensity: "strong" });
  await T.runSession({ manual: true });
  const before = ledgerOf(T).length;
  await T.runSession({ manual: true });
  const likes = ledgerOf(T).filter((x) => x.startsWith("like:"));
  assert.equal(new Set(likes).size, likes.length, "no post liked twice");
  assert.equal(ledgerOf(T).length, before, "second session found nothing new");
});

test("logged out of X: the session fails with a clear error and closes its tab", async () => {
  const { D, T, tabs } = setup({ collect: () => ({ tweets: [], loggedOut: true }) });
  await D.handle({ op: "start", topic: "whales", intensity: "normal" });
  await T.runSession({ manual: true });
  assert.match(T.state().error, /logged out/);
  assert.equal(tabs.size, 0);
});

test("if you open X mid-session it stops early and does nothing more", async () => {
  let n = 0;
  // you switch to an X tab after the search
  const focused = () => (n++ < 0 ? { focused: false, tabs: [] } : { focused: true, tabs: [{ id: 1, active: true, url: "https://x.com/home" }] });
  const { D, T } = setup({ focused });
  await D.handle({ op: "start", topic: "whales", intensity: "normal" });
  await T.runSession({ manual: true });
  assert.deepEqual(ledgerOf(T), []);
  assert.ok(T.state().activity.some((a) => a.text.startsWith("Stopped early")));
});

test("stop with nothing done goes straight back to idle", async () => {
  const { D } = setup();
  await D.handle({ op: "start", topic: "whales", intensity: "normal" });
  const st = await D.handle({ op: "stop" });
  assert.equal(st.phase, "idle");
  assert.equal(st.topic, "");
});

test("undo reverses every ledger entry, then resets to idle", async () => {
  const undone = [];
  const { D, T, tabs } = setup({
    act: (id, kind, undo) => (undo && undone.push(`${kind}:${id}`), "done"),
    follow: (undo) => (undo && undone.push("follow"), "done"),
  });
  await D.handle({ op: "start", topic: "whales", intensity: "normal" });
  await T.runSession({ manual: true });
  const n = T.state().ledger.length;
  assert.ok(n > 0);

  await D.handle({ op: "stop" });
  assert.equal(T.state().phase, "reverting");
  await untilIdle(T);

  assert.equal(undone.length, n);
  assert.ok(undone.includes("like:1") && undone.includes("bookmark:2") && undone.includes("follow"));
  assert.equal(T.state().phase, "idle");
  assert.equal(T.state().ledger.length, 0);
  assert.equal(tabs.size, 0);
});

test("undo keeps retrying entries that failed, and doesn't lose them", async () => {
  let fail = true;
  const { D, T } = setup({ act: (id, kind, undo) => (undo && fail ? "failed" : "done"), follow: (undo) => (undo && fail ? "failed" : "done") });
  await D.handle({ op: "start", topic: "whales", intensity: "normal" });
  await T.runSession({ manual: true });
  await D.handle({ op: "stop" });
  await new Promise((r) => setTimeout(r, 50)); // let the first undo pass (started by stop) finish
  assert.equal(T.state().ledger.filter((l) => !l.undone).length, T.state().ledger.length, "nothing marked undone after a failure");
  fail = false;
  await untilIdle(T);
  assert.equal(T.state().phase, "idle");
});

test("quiet hours are 23:00 to 08:00", () => {
  const { T } = setup();
  const at = (h, m = 0) => new Date(2026, 0, 5, h, m);
  assert.equal(T.quiet(at(22, 59)), false);
  assert.equal(T.quiet(at(23, 0)), true);
  assert.equal(T.quiet(at(3)), true);
  assert.equal(T.quiet(at(7, 59)), true);
  assert.equal(T.quiet(at(8, 0)), false);
});

test("the next session is never scheduled inside quiet hours", async () => {
  const { D, T } = setup();
  await D.handle({ op: "start", topic: "whales", intensity: "strong" });
  for (let i = 0; i < 300; i++) {
    T.scheduleNext();
    const next = new Date(T.state().nextSessionAt);
    assert.equal(T.quiet(next), false, `scheduled at ${next}`);
    assert.ok(next.getTime() - Date.now() >= 0.7 * 1.5 * 36e5 - 1000, "at least ~1h apart");
  }
});

test("drift: share of recently seen tweets that match the topic", async () => {
  const { D, T, log } = setup();
  const now = Date.now();
  for (let i = 0; i < 20; i++) log.push({ id: "f" + i, text: i < 5 ? "GOOD whales" : "ai stuff", at: now - 1000 });
  log.push({ id: "old", text: "GOOD whales", at: now - 3 * 864e5 }); // older than 24h: ignored
  await D.handle({ op: "start", topic: "whales", intensity: "normal" });
  await T.measureDrift();
  const d = T.state().drift.at(-1);
  assert.equal(d.n, 20);
  assert.equal(d.share, 0.25);
});

test("missing API key: the session reports it instead of silently doing nothing", async () => {
  const { D, T, ctx } = setup();
  ctx.AliveDiverge.init({ getLog: async () => [], getSettings: async () => ctx.AliveSettings.normalize({ ...SETTINGS, keys: { jev: "" } }) });
  await D.handle({ op: "start", topic: "whales", intensity: "normal" });
  await T.runSession({ manual: true });
  assert.match(T.state().error, /API key/);
});

test("state saved by the old GLM version is reset instead of crashing", async () => {
  const h = makeChrome({ storage: { settings: SETTINGS, diverge: { phase: "choosing", topic: { name: "Whales" }, proposals: [{}] } } });
  const ctx = load(["settings.js", "providers.js", "diverge.js"], { chrome: h.chrome, fetch: fakeFetch() });
  ctx.AliveDiverge.init({ getLog: async () => [], getSettings: async () => SETTINGS });
  const st = await ctx.AliveDiverge.handle({ op: "state" });
  assert.equal(st.phase, "idle");
  assert.equal(st.topic, "");
});
