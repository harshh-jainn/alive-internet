// Runs in the page (MAIN world) at document_start. Reads X's timeline JSON as it arrives,
// so tweets are sent for scoring before they render. Never modifies responses.
(() => {
  // Old: x.com/i/api/graphql/<hash>/HomeTimeline. Since Dec 2026: api.x.com/graphql/<hash>/HomeTimeline.
  const URL_RE = /\/graphql\/[^/?]+\/(HomeTimeline|HomeLatestTimeline|TweetDetail|UserTweets|SearchTimeline|ListLatestTweetsTimeline|Bookmarks|Likes|CommunityTweetsTimeline)/;

  // The tweet text was legacy.full_text; X's new API puts it in details.full_text.
  const fullText = (t) => t?.legacy?.full_text ?? t?.details?.full_text;

  function extract(json) {
    const out = [];
    const seen = new Set();
    const adIds = new Set(); // promoted timeline entries
    const walk = (o, depth) => {
      if (!o || typeof o !== "object" || depth > 60) return;
      if (Array.isArray(o)) {
        for (const x of o) walk(x, depth + 1);
        return;
      }
      if ((o.promotedMetadata || o.promoted_metadata) && o.tweet_results?.result) {
        const r = o.tweet_results.result;
        const id = r.rest_id || r.tweet?.rest_id;
        if (id) adIds.add(id);
      }
      const t = o.__typename === "TweetWithVisibilityResults" ? o.tweet : o;
      if (t && t.rest_id && typeof fullText(t) === "string" && !seen.has(t.rest_id)) {
        seen.add(t.rest_id);
        const note = t.note_tweet?.note_tweet_results?.result?.text;
        const user = t.core?.user_results?.result;
        const author = user?.core?.screen_name || user?.legacy?.screen_name || "";
        let text = note || fullText(t);
        const quoted = (t.quoted_status_result || t.quoted_tweet_results)?.result;
        const qt = quoted?.tweet || quoted;
        if (typeof fullText(qt) === "string") text += `\n\n[quoting] ${qt.note_tweet?.note_tweet_results?.result?.text || fullText(qt)}`;
        // link cards and X articles: their titles often carry the topic when the tweet text doesn't
        const bv = t.card?.legacy?.binding_values || t.card?.binding_values;
        if (Array.isArray(bv)) {
          const get = (k) => bv.find((b) => b.key === k)?.value?.string_value;
          const card = [get("title"), get("description")].filter(Boolean).join(" — ");
          if (card) text += `\n\n[link] ${card}`;
        }
        const art = t.article?.article_results?.result;
        if (art?.title) text += `\n\n[article] ${art.title}${art.preview_text ? " — " + art.preview_text : ""}`;
        const name = user?.core?.name || user?.legacy?.name || "";
        out.push({ id: t.rest_id, author, name, text });
      }
      for (const k in o) walk(o[k], depth + 1);
    };
    walk(json, 0);
    for (const t of out) if (adIds.has(t.id)) t.ad = true;
    return out;
  }

  function emit(raw) {
    try {
      const tweets = extract(typeof raw === "string" ? JSON.parse(raw) : raw);
      if (tweets.length) window.postMessage({ __alive: "tweets", tweets }, location.origin);
    } catch {}
  }

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const p = origFetch.apply(this, arguments);
    try {
      const url = typeof input === "string" ? input : input?.url;
      if (url && URL_RE.test(url)) p.then((r) => r.clone().text().then(emit)).catch(() => {});
    } catch {}
    return p;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      if (URL_RE.test(String(url))) {
        this.addEventListener("load", () => {
          try {
            emit(this.responseType === "json" ? this.response : this.responseText);
          } catch {}
        });
      }
    } catch {}
    return origOpen.apply(this, arguments);
  };
})();
