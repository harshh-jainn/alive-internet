// Decision-model providers. Both answer yes/no ("noul") questions with P(yes), many questions per request.
// Batching: your prompt goes in `state` once; each tweet is its own question.
self.AliveProviders = (() => {
  const PROVIDERS = {
    jev: {
      label: "Jev (Vercel AI Gateway)",
      url: "https://ai-gateway.vercel.sh/typesafe/v1/systemone",
      headers: (key) => ({ Authorization: `Bearer ${key}` }),
      body: (state, questions) => ({ model: "typesafe-ai/jev", state, questions }),
    },
    sarvam: {
      label: "Sarvam Prism",
      url: "https://api.sarvam.ai/v2/systemone",
      headers: (key) => ({ "api-subscription-key": key }),
      body: (state, questions) => ({ model: "sarvam-prism", state, questions }),
    },
  };

  // tweets: [{id, text, author}] -> Map(id -> p)
  async function scoreBatch(provider, key, prompt, tweets, lead = "Criteria for tweets to hide:") {
    const P = PROVIDERS[provider];
    const state = `${lead}\n${prompt}`;
    const questions = {};
    tweets.forEach((t, i) => {
      questions["t" + i] = {
        type: "noul",
        instructions: `Does this tweet match the criteria?\n\nTweet${t.author ? ` by @${t.author}` : ""}:\n${t.text.slice(0, 2000)}`,
      };
    });
    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json", ...P.headers(key) },
      body: JSON.stringify(P.body(state, questions)),
    };
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(P.url, init);
      if ([429, 502, 503].includes(res.status) && attempt < 2) {
        await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
        continue;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`${provider} ${res.status}: ${data?.error?.message || JSON.stringify(data).slice(0, 200)}`);
      const out = new Map();
      tweets.forEach((t, i) => {
        const p = data?.answers?.["t" + i]?.noul;
        if (typeof p === "number") out.set(t.id, p);
      });
      if (!out.size) throw new Error(`${provider}: unexpected response ${JSON.stringify(data).slice(0, 200)}`);
      return out;
    }
  }

  return { PROVIDERS, scoreBatch };
})();
