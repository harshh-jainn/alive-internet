# Alive Internet

A Chrome extension that filters your X (Twitter) feed using prompts you write in plain English.

Write a prompt like "anything about AI" or "rage-bait about politics". Each filter can **hide** the tweets that match it or **show only** the tweets that match it. Tweets are scored by a small yes/no model before they appear on screen, so hidden ones don't flash up first.

## Features

- **Prompt filters.** Add as many as you like. Each one is set to Hide, Show only, or Off.
- **Starter filters.** You get *AI*, *Politics* and *Ads* filters on first run. Edit or delete them.
- **Ad hiding without a model.** The Ads filter uses X's own "Ad" label, so it's instant and free.
- **Scoring before render.** The extension reads X's timeline data as it loads and scores tweets in batches of 20, ahead of the page showing them.
- **Blur while checking.** Tweets that are still being scored can be blurred until their result comes back.
- **Report page.** See hidden tweets grouped by author, search them, and export the full log as JSON.

## Install

The extension isn't on the Chrome Web Store, so you load it unpacked:

1. Clone or download this repo.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the `extension/` folder.
4. Pin **Alive Internet** to the toolbar, open it, and expand **Settings**.
5. Pick a model and paste your API key.
6. Open or reload [x.com](https://x.com).

## API keys

Scoring needs a key for one of these providers:

| Provider | Where to get a key |
|---|---|
| Jev (Vercel AI Gateway) | [vercel.com](https://vercel.com) → AI Gateway → API Keys |
| Sarvam Prism | [sarvam.ai](https://www.sarvam.ai) dashboard |

You pay your provider for usage. Each batch of up to 20 tweets is one request per active filter.

## Privacy

- Your API key and settings are stored only in Chrome's local extension storage, on your machine.
- Tweet text, the author's handle and your filter prompt are sent to the provider you chose. Nothing goes anywhere else.
- The scored-tweet log (used by the report page) stays local. You can clear it from the report page.

## Settings

| Setting | What it does |
|---|---|
| On/off toggle | Turns all filtering on or off |
| Match threshold | How confident the model must be (0–1) before a tweet counts as a match. Default 0.5 |
| Blur tweets until checked | Blurs tweets while their score is pending |

## How it works

| File | Role |
|---|---|
| `intercept.js` | Runs in the page. Reads X's timeline API responses (without changing them) and passes tweets to the content script |
| `content.js` | Asks the background worker for results and hides or blurs tweets in the page. Also picks up tweets the intercept missed |
| `background.js` | Batches tweets, calls the provider, caches scores and keeps the log |
| `providers.js` | Provider endpoints and the request format |
| `settings.js` | Settings shape, defaults and the starter prompts |
| `popup.*`, `report.*` | The toolbar popup and the report page |

No build step and no dependencies. Edit the files, then click reload on `chrome://extensions`.

## Troubleshooting

- **Nothing gets hidden.** Check that the toggle is on, an API key is set, and at least one filter is set to Hide or Show only. Then reload the X tab.
- **Errors in the popup.** The popup shows the last provider error, usually a bad key or a rate limit.
- **Just updated the extension.** Reload any X tabs that were already open. They keep running the old content scripts until you do.

## License

[MIT](LICENSE)
