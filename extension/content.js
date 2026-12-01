// Isolated world. Receives prefetched tweets from intercept.js, asks background for verdicts,
// and hides matching tweets in the DOM. Also catches any tweet the intercept missed.
(() => {
  const verdicts = new Map(); // id -> { hide, p } | "pending"
  const known = new Map(); // id -> tweet from intercept
  let blurPending = true;
  let active = false;
  let adsHide = false;
  const AD = { hide: true, reason: "Ad" };

  async function loadSettings() {
    const { settings: raw = {} } = await chrome.storage.local.get("settings");
    const s = AliveSettings.normalize(raw);
    blurPending = s.blurPending;
    active = AliveSettings.isActive(s);
    adsHide = AliveSettings.adsHide(s);
  }

  // X marks promoted tweets itself: a placementTracking wrapper and an "Ad" / "Ad from …" label.
  function isAdArticle(article) {
    if (article.closest('[data-testid="placementTracking"]')) return true;
    for (const sp of article.querySelectorAll("span")) {
      if (sp.childElementCount) continue;
      const t = sp.textContent;
      if (t === "Ad" || t === "Promoted" || t.startsWith("Ad from ")) return true;
    }
    return false;
  }

  function request(tweet) {
    if (verdicts.has(tweet.id)) return;
    if (adsHide && tweet.ad) {
      verdicts.set(tweet.id, AD); // no model call for ads
      applyAll(tweet.id, AD);
      return;
    }
    if (!active) return;
    verdicts.set(tweet.id, "pending");
    chrome.runtime
      .sendMessage({ type: "classify", tweet })
      .then((r) => {
        if (!r || r.skip || r.error) {
          verdicts.delete(tweet.id);
          if (r?.error) console.warn("[alive-internet]", r.error);
          applyAll(tweet.id, null);
          return;
        }
        verdicts.set(tweet.id, r);
        applyAll(tweet.id, r);
      })
      .catch(() => {
        // e.g. the extension was reloaded under this tab: never leave the tweet stuck blurred
        verdicts.delete(tweet.id);
        applyAll(tweet.id, null);
      });
  }

  // id -> Set of articles currently showing that tweet
  function articlesFor(id) {
    return document.querySelectorAll(`article[data-alive-id="${id}"]`);
  }

  function apply(article, v) {
    const cell = article.closest('[data-testid="cellInnerDiv"]') || article;
    cell.classList.toggle("alive-pending", blurPending && v === "pending");
    cell.classList.toggle("alive-hide", !!(v && v !== "pending" && v.hide));
    if (v && v.reason) cell.dataset.aliveReason = v.reason;
  }

  function applyAll(id, v) {
    for (const a of articlesFor(id)) apply(a, v);
  }

  function idOf(article) {
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (a.querySelector("time")) return a.getAttribute("href").match(/status\/(\d+)/)?.[1];
    }
    return null;
  }

  function fromDom(article, id) {
    const text = [...article.querySelectorAll('[data-testid="tweetText"]')].map((e) => e.innerText).join("\n\n[quoting] ");
    if (!text.trim()) return null;
    const handle = article.querySelector('[data-testid="User-Name"] a[href^="/"]')?.getAttribute("href")?.slice(1) || "";
    const name = article.querySelector('[data-testid="User-Name"] span')?.innerText || "";
    return { id, author: handle, name, text };
  }

  function scan() {
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      const id = idOf(article);
      if (!id) {
        // promoted tweets often have no timestamp link, so no id: hide them by their Ad label alone
        if (adsHide && isAdArticle(article)) apply(article, AD);
        continue;
      }
      if (article.dataset.aliveId !== id) article.dataset.aliveId = id; // X recycles nodes
      if (adsHide && !verdicts.has(id) && (known.get(id)?.ad || isAdArticle(article))) {
        verdicts.set(id, AD);
      }
      if (!verdicts.has(id)) {
        const t = known.get(id) || fromDom(article, id);
        if (t) request(t);
      }
      apply(article, verdicts.get(id));
    }
  }

  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      scan();
    });
  };

  window.addEventListener("message", (e) => {
    if (e.source !== window || e.data?.__alive !== "tweets") return;
    for (const t of e.data.tweets) {
      known.set(t.id, t);
      request(t);
    }
  });

  chrome.storage.onChanged.addListener(async (c) => {
    if (!c.settings) return;
    await loadSettings();
    verdicts.clear();
    for (const t of known.values()) request(t);
    schedule();
  });

  loadSettings().then(() => {
    for (const t of known.values()) request(t);
    new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
    schedule();
  });
})();
