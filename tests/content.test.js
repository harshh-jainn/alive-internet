// content.js runs inside x.com. These cover what happens after the extension is reloaded
// while an X tab is open: the old script is cut off and every chrome.* call throws.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { makeChrome, load } = require("./harness");

const SETTINGS = {
  enabled: true,
  provider: "jev",
  keys: { jev: "k" },
  seeded: true,
  adsSeeded: true,
  filters: [{ id: "f1", name: "AI", prompt: "anything about AI", mode: "hide" }],
};

function page(chrome) {
  const handlers = {};
  const ctx = load(["settings.js", "content.js"], {
    chrome,
    document: { documentElement: {}, querySelectorAll: () => [] },
    MutationObserver: class {
      observe() {}
      disconnect() {
        ctx.disconnected = true;
      }
    },
    requestAnimationFrame: (f) => setImmediate(f),
    addEventListener: (type, f) => (handlers[type] = f),
  });
  const win = vm.runInContext("window", ctx); // the page's own `window`, as content.js sees it
  const postTweets = (tweets) => handlers.message({ source: win, data: { __alive: "tweets", tweets } });
  return { ctx, postTweets };
}

const tick = () => new Promise((r) => setImmediate(r));

test("tweets are sent to the background for scoring", async () => {
  const h = makeChrome({ storage: { settings: SETTINGS } });
  const sent = [];
  h.chrome.runtime.sendMessage = async (m) => (sent.push(m), { hide: false });
  const { postTweets } = page(h.chrome);
  await tick();
  postTweets([{ id: "1", author: "a", text: "hello" }]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "classify");
});

test("after an extension reload, a throwing sendMessage doesn't crash the page, and it stops trying", async () => {
  const h = makeChrome({ storage: { settings: SETTINGS } });
  let calls = 0;
  h.chrome.runtime.sendMessage = () => {
    calls++;
    throw new Error("Extension context invalidated.");
  };
  const { ctx, postTweets } = page(h.chrome);
  await tick();
  assert.doesNotThrow(() => postTweets([{ id: "1", author: "a", text: "hello" }]));
  assert.doesNotThrow(() => postTweets([{ id: "2", author: "a", text: "again" }]));
  assert.equal(calls, 1, "gives up after the first failure");
  assert.equal(ctx.disconnected, true, "stops watching the page");
});

test("when the extension is gone (no runtime id), it never calls sendMessage", async () => {
  const h = makeChrome({ storage: { settings: SETTINGS } });
  let calls = 0;
  h.chrome.runtime.sendMessage = async () => (calls++, {});
  const { postTweets } = page(h.chrome);
  await tick();
  delete h.chrome.runtime.id;
  postTweets([{ id: "1", author: "a", text: "hello" }]);
  assert.equal(calls, 0);
});
