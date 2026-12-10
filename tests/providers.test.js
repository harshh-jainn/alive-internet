const { test } = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./harness");

function withFetch(responses) {
  const seen = [];
  const fetch = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body), headers: init.headers });
    const r = responses.shift();
    return { ok: r.status < 400, status: r.status, json: async () => r.body };
  };
  const ctx = load(["providers.js"], { fetch });
  return { P: ctx.AliveProviders, seen };
}

const tweets = [
  { id: "a", author: "x", text: "first" },
  { id: "b", author: "y", text: "second" },
];

test("filters keep the 'tweets to hide' wording by default", async () => {
  const { P, seen } = withFetch([{ status: 200, body: { answers: { t0: { noul: 0.9 }, t1: { noul: 0.2 } } } }]);
  const out = await P.scoreBatch("jev", "k", "anything about AI", tweets);
  assert.equal(out.get("a"), 0.9);
  assert.equal(out.get("b"), 0.2);
  assert.equal(seen[0].body.state, "Criteria for tweets to hide:\nanything about AI");
  assert.equal(seen[0].body.model, "typesafe-ai/jev");
  assert.equal(seen[0].headers.Authorization, "Bearer k");
});

test("Diverge can pass its own lead-in", async () => {
  const { P, seen } = withFetch([{ status: 200, body: { answers: { t0: { noul: 1 }, t1: { noul: 0 } } } }]);
  await P.scoreBatch("jev", "k", "whales", tweets, "Criteria for posts to engage with:");
  assert.equal(seen[0].body.state, "Criteria for posts to engage with:\nwhales");
});

test("retries a 429 and then succeeds", async () => {
  const { P, seen } = withFetch([
    { status: 429, body: {} },
    { status: 200, body: { answers: { t0: { noul: 0.5 }, t1: { noul: 0.5 } } } },
  ]);
  const out = await P.scoreBatch("jev", "k", "p", tweets);
  assert.equal(seen.length, 2);
  assert.equal(out.size, 2);
});

test("a bad key surfaces a readable error", async () => {
  const { P } = withFetch([{ status: 401, body: { error: { message: "invalid key" } } }]);
  await assert.rejects(P.scoreBatch("jev", "bad", "p", tweets), /jev 401: invalid key/);
});

test("Sarvam uses its own header and model", async () => {
  const { P, seen } = withFetch([{ status: 200, body: { answers: { t0: { noul: 0.1 }, t1: { noul: 0.1 } } } }]);
  await P.scoreBatch("sarvam", "sk", "p", tweets);
  assert.equal(seen[0].headers["api-subscription-key"], "sk");
  assert.equal(seen[0].body.model, "sarvam-prism");
});
