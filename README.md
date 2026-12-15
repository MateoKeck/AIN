# The Daily Edition (V1)

One personalized daily news edition. Four ways to follow it:

- **Read**: a digital newspaper.
- **Listen**: an AI-narrated podcast episode with chapters.
- **Watch**: a TV-style broadcast (graphics rendered in the app, timed to the narration).
- **Scroll**: a finite feed of 5 to 20 cards for when you have a few minutes. It ends.

Zero npm dependencies. Needs Node 20.12 or newer.

## Run

```bash
cp .env.example .env     # then add your keys and an access code (all optional)
npm run check-feeds      # confirms the authorized feeds are reachable from your network
npm start                # http://localhost:3000
npm test                 # 62 tests, including end-to-end passes over HTTP
npm run costs            # unit-economics report from recorded usage
npm run admin -- library # editorial controls (needs ADMIN_TOKEN)
```

| Setting | With it | Without it |
| --- | --- | --- |
| `ACCESS_CODE` | App is reachable from other devices and asks for the code | Reachable from this computer only |
| `ANTHROPIC_API_KEY` | Claude writes summaries, takeaways and spoken scripts | Source excerpts are used |
| `OPENAI_API_KEY` | Natural AI voice, cached as audio files in `data/audio` | The device's built-in voice |
| `ADMIN_TOKEN` | Corrections, publisher removal and the cost endpoint are available | Those endpoints do not exist |

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for the newsroom and personal-editor design, content controls and cost measurement.

```
Authorized sources -> ingest -> cluster -> verify (trust engine) -> select (personalization)
   -> Daily Edition (shared Story objects)
        -> Read    (the edition itself)
        -> Listen  \  one rundown: the same narration segments,
        -> Watch   /  voiced once and cached
        -> Scroll  (a finite pick of the edition; clips reuse the rundown's narration)
```

- `src/sources.js` source registry. Only sources with `permission.status: 'authorized'` are ever fetched.
- `src/policy.js` every trust, ranking and feed parameter in one place.
- `src/verify.js` trust engine and personalization. `src/edition.js` the shared Story model.
- `src/script.js` the rundown (Listen/Watch). `src/feed.js` Scroll. `src/tts.js` voice with disk cache and a daily cost cap.
- `src/library.js` the shared content library: each story written once, versioned, correctable, expiring.
- `src/editions.js` the personal editor: assembles each reader's edition from the library. `src/auth.js` private access.
- `src/meter.js` cost instrumentation. `scripts/costs.js` and `scripts/admin.js` the reports and editorial controls.
- `public/` the app: `read.js`, `listen.js`, `watch.js`, `scroll.js`, shared `player.js`, `store.js`, `dom.js`.

## Content and permissions

Enabled (licence terms allow commercial reuse and adaptation; terms pages read 2026-12-07, have counsel confirm before launch):
Federal Reserve Board, U.S. FDA, U.S. Geological Survey (public domain), European Commission (CC BY 4.0),
Global Voices (CC BY 3.0), Electronic Frontier Foundation (CC BY 4.0), Our World in Data (CC BY 4.0).

Disabled: all 33 mainstream publisher feeds (no permission), plus NASA, GOV.UK and the SEC (open questions noted in `sources.js`).
No images are used from any source: none of the licences cover third-party photos, so photo cards stay off.

## Trust rules

- **Confirmed**: independent newsrooms agree and every check passes. **Developing**: reputable but failed a check; shown with plain-language warnings.
- **Direct from source**: an organization's own release (agency, advocacy group, research body). Labelled as such, never as newsroom-confirmed.
- Major stories face a stricter bar. Routine housekeeping releases are dropped.
- AI text is rejected if it contains a number that is not in the sources. The spoken source line on every story is written by code, not by a model.
- Ranking uses importance and verification only. Nothing in the app measures or optimizes clicks or watch time.

## What is stored where

No accounts yet. Preferences, saved stories, what you've already read/heard/watched, and today's pinned Scroll live in the browser on that device.

## Known limits

- Live feeds and both AI services have not been exercised from the build environment (no network there). Run `npm run check-feeds` first.
- No cost has been measured yet. The cost report works, but its prices are provisional and it has no live usage to report.
- Full articles are only as deep as the feed excerpts they are written from. Deeper articles need full-text ingestion of the licensed sources.
- Trust checks are keyword and pattern heuristics, tuned only against test fixtures so far.
- Photo stories, charts beyond "By the numbers", maps and timelines are not built. Scroll falls back to written cards.
- Cross-format tracking and saved stories do not sync between devices.
