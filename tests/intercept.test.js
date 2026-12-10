// intercept.js reads X's timeline JSON in the page. X moved it in Dec 2026: the API host became
// api.x.com/graphql/… (was x.com/i/api/graphql/…) and the text moved from legacy.full_text to
// details.full_text. Both shapes must still be read.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./harness");

function page() {
  const posted = [];
  let respond = null;
  const ctx = load(["intercept.js"], {
    location: { origin: "https://x.com" },
    fetch: async () => ({ clone: () => ({ text: async () => JSON.stringify(respond) }) }),
    XMLHttpRequest: class {},
  });
  ctx.postMessage = (m) => posted.push(m);
  const get = async (url, json) => {
    respond = json;
    await ctx.fetch(url);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    return posted.flatMap((m) => m.tweets);
  };
  return { get };
}

const user = (screen_name, name) => ({ user_results: { result: { __typename: "User", rest_id: "9", core: { screen_name, name } } } });
const timeline = (...results) => ({
  data: { home: { home_timeline_urt: { instructions: [{ entries: results.map((r) => ({ content: { content: { tweet_results: { result: r } } } })) }] } } },
});

test("new X (Dec 2026): api.x.com/graphql URL and details.full_text", async () => {
  const { get } = page();
  const tweets = await get(
    "https://api.x.com/graphql/iR7ypaBp3u4jyrz8NFoY5A/HomeTimeline?variables=%7B%7D",
    timeline(
      { __typename: "Tweet", rest_id: "1", core: user("alice", "Alice"), details: { full_text: "short text" }, legacy: { lang: "en" } },
      {
        __typename: "Tweet",
        rest_id: "2",
        core: user("bob", "Bob"),
        details: { full_text: "cut off…" },
        note_tweet: { note_tweet_results: { result: { text: "the whole long post" } } },
      }
    )
  );
  assert.deepEqual(
    tweets.map((t) => [t.id, t.author, t.name, t.text]),
    [
      ["1", "alice", "Alice", "short text"],
      ["2", "bob", "Bob", "the whole long post"],
    ]
  );
});

test("old X: x.com/i/api/graphql URL and legacy.full_text", async () => {
  const { get } = page();
  const tweets = await get(
    "https://x.com/i/api/graphql/abc/HomeTimeline",
    timeline({ __typename: "Tweet", rest_id: "3", core: user("carol", "Carol"), legacy: { full_text: "old shape" } })
  );
  assert.deepEqual(tweets.map((t) => [t.id, t.author, t.text]), [["3", "carol", "old shape"]]);
});

test("other graphql calls (sidebar, notifications) are ignored", async () => {
  const { get } = page();
  const tweets = await get(
    "https://api.x.com/graphql/x/newsSidebarQuery",
    timeline({ __typename: "Tweet", rest_id: "4", core: user("d", "D"), details: { full_text: "x" } })
  );
  assert.equal(tweets.length, 0);
});
