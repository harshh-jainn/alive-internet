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

  // After an extension reload, this old copy of the script is cut off: every chrome.* call throws.
  // Stop quietly and leave the page as X drew it.
  let dead = false;
  function orphaned(force) {
    if (!dead && (force || !chrome.runtime?.id)) {
      dead = true;
      observer?.disconnect();
      document.querySelectorAll(".alive-pending, .alive-hide").forEach((el) => el.classList.remove("alive-pending", "alive-hide"));
    }
    return dead;
  }
  let observer = null;

  function request(tweet) {
    if (verdicts.has(tweet.id)) return;
    if (adsHide && tweet.ad) {
      verdicts.set(tweet.id, AD); // no model call for ads
      applyAll(tweet.id, AD);
      return;
    }
    if (!active || orphaned()) return;
    verdicts.set(tweet.id, "pending");
    let sent;
    try {
      sent = chrome.runtime.sendMessage({ type: "classify", tweet });
    } catch {
      // the extension was reloaded under this tab: sendMessage throws instead of rejecting
      verdicts.delete(tweet.id);
      applyAll(tweet.id, null);
      orphaned(true);
      return;
    }
    sent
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

  // id -> articles currently showing that tweet
  function articlesFor(id) {
    return document.querySelectorAll(`article[data-alive-id="${id}"]`);
  }

  // The feed row to hide: old X wrapped each tweet in a cellInnerDiv, new X (Dec 2026) in an <li data-index>.
  function apply(article, v) {
    const cell = article.closest('[data-testid="cellInnerDiv"], li[data-index]') || article;
    cell.classList.toggle("alive-pending", blurPending && v === "pending");
    cell.classList.toggle("alive-hide", !!(v && v !== "pending" && v.hide));
    if (v && v.reason) cell.dataset.aliveReason = v.reason;
  }

  function applyAll(id, v) {
    for (const a of articlesFor(id)) apply(a, v);
  }

  // One tweet = one outermost <article>. A quoted tweet is an <article> nested inside it.
  function posts() {
    return [...document.querySelectorAll("article")].filter((a) => !a.parentElement?.closest("article"));
  }

  const STATUS = /^\/([^/?#]+)\/status\/(\d+)\/?$/;

  // -> { id, author } of the tweet itself (not of a tweet it quotes)
  function ref(article) {
    // new X: the row is a div[role=link][data-href="/user/status/id"] around the article
    const m = STATUS.exec(article.closest("[data-href]")?.getAttribute("data-href") || "");
    if (m) return { author: m[1], id: m[2] };
    // old X: the timestamp link wraps a <time>
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (!a.querySelector("time")) continue;
      const t = STATUS.exec(a.getAttribute("href"));
      if (t) return { author: t[1], id: t[2] };
    }
    // new X without a row link (e.g. a tweet's own page): its first status link outside a quoted tweet
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (a.closest('[data-slot="embedded-tweet-frame"]')) continue;
      const t = STATUS.exec(a.getAttribute("href"));
      if (t) return { author: t[1], id: t[2] };
    }
    return null;
  }

  function fromDom(article, { id, author }) {
    const text = [...article.querySelectorAll('[data-testid="tweetText"], div[dir="auto"][lang]')].map((e) => e.innerText).join("\n\n[quoting] ");
    if (!text.trim()) return null;
    const name = (article.querySelector('[data-testid="User-Name"] span') || article.querySelector(`a[href="/${author}"] div[dir="auto"]`))?.innerText || "";
    return { id, author, name, text };
  }

  function scan() {
    if (orphaned()) return;
    for (const article of posts()) {
      const r = ref(article);
      if (!r) {
        // promoted tweets often have no timestamp link, so no id: hide them by their Ad label alone
        if (adsHide && isAdArticle(article)) apply(article, AD);
        continue;
      }
      const id = r.id;
      if (article.dataset.aliveId !== id) article.dataset.aliveId = id; // X recycles nodes
      if (adsHide && !verdicts.has(id) && (known.get(id)?.ad || isAdArticle(article))) {
        verdicts.set(id, AD);
      }
      if (!verdicts.has(id)) {
        const t = known.get(id) || fromDom(article, r);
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
    observer = new MutationObserver(schedule);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    schedule();
  });
})();
