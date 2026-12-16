# AINA

**Your news. Your way.** One personalized daily edition, four ways to stay informed.

| | |
| --- | --- |
| **Read** when you have time. | A digital newspaper: front page, sections, full stories, sources under every article. |
| **Listen** when you're on the move. | A narrated episode with chapters, speed control and a downloadable audio file. |
| **Watch** when you want a broadcast. | A TV-style programme: lower thirds, charts, maps, photos, captions. Saves as a video file. |
| **Scroll** when you have a few minutes. | About a dozen cards, never more than 20 (clips, charts, photos, short reads), with a progress bar. Then it ends. |

All four are views of the same edition. Save a story in one and it is saved in all; finish a story
in Read and Listen, Watch and Scroll can leave it out. The app is built to be finished, not fed:
there is no infinite feed, no comments, no followers, no streaks, and nothing is ranked by clicks.

> Stay informed, not addicted.

## Run it

Needs Node 20.12 or newer. There are no npm dependencies and no build step.

```bash
npm start
```

Then open http://localhost:3000. With no settings at all you get live stories from the licensed
sources, source text instead of AI writing, and a development voice on a Mac (or your device's own
voice elsewhere).

```bash
cp .env.example .env
```

| Setting | With it | Without it |
| --- | --- | --- |
| `ACCESS_CODE` | Reachable from other devices; asks for the code | Reachable from this computer only |
| `ANTHROPIC_API_KEY` | Claude writes summaries, takeaways and spoken scripts, checked against the sources | Each story shows the source's own words |
| `OPENAI_API_KEY` or `ELEVENLABS_API_KEY` | Natural narration, generated once per story and cached | Mac system voice (development only) or the device's voice |
| `ADMIN_TOKEN` | Corrections, story and publisher removal, personal invite codes, and the cost report | Those endpoints do not exist |
| `TRUST_PROXY=1` | Set this when the app runs behind a host's proxy or load balancer, so sign-in attempts are counted per visitor | Attempts are counted per connecting address |

Other commands:

```bash
npm test
```

```bash
npm run check-feeds
```

```bash
npm run costs
```

```bash
npm run sources-doc
```

`check-feeds` confirms every licensed feed is reachable, `costs` prints unit economics from recorded
usage, and `sources-doc` regenerates [docs/SOURCES.md](docs/SOURCES.md). Editorial controls are
`npm run admin -- <command>` (see [ARCHITECTURE.md](ARCHITECTURE.md)), or the editor console below.

### Reading further

The edition is a finite briefing, and it stays one. Going further is always the reader's choice:

- **Continue reading** at the foot of Read brings in the rest of the day's verified stories, eight
  at a time, with a count of how many are left and a plain end: "You're up to date."
- **Read more about this** on a story opens everything the newsroom holds on it: what each source
  reported, the full text where the licence allows it, how the story developed and, with
  `ANTHROPIC_API_KEY` set, a deeper briefing (background, what is known, what is not, what happens
  next) checked against the sources like every other AI text.
- **More like this** lists up to four of today's stories closest to the one being read, and offers
  the names in it (an organization, a person, a place) to follow. Nothing is followed unless the
  reader chooses it; reading a story never changes tomorrow's edition.

### More of this, less of that

On any story, "More like this" offers the names in it. A reader can follow one (matching stories
get their own section) or ask to see fewer stories about it. "Fewer" holds matching stories out of
their sections, the briefing and Scroll, never off the front page: the day's top stories reach
everyone. The edition says how many stories were held back and why, and they stay reachable under
Continue reading. Both lists are in Settings. What a reader opens or lingers on is never used.

Under the masthead, "Since you were last here" says how many stories are new, updated or
corrected since the previous visit. It is worked out on the device. Offline, the app says it is
showing the edition saved on the device, and brings the live one back when the connection returns.

### Search, share and text size

The magnifier in the top bar searches today's stories: the ones that passed the source checks,
not the wider web. Every word typed has to be in the story; a headline match comes first, then
importance. What a reader looks for is not kept or counted, and never shapes their edition.

A story's Share and Copy link buttons pass on its headline and the link to the original report
at its publisher: Share through the device's own share sheet, where there is one, and Copy link
through the clipboard, always. The app itself stays private; nothing shared goes through this server.

Settings has a text size for reading (standard, large, extra large). Like the colour theme, it
belongs to the device and is not synced.

### The same on every device

In Settings, "Keep my settings and saved stories the same on all my devices" is off until a
reader switches it on. It needs sign-in (`ACCESS_CODE` or an invite), because the copy is kept
under whoever signed in. Only settings and saved stories are kept. What someone read, heard or
watched never leaves their device. Switching it off deletes the copy and stops it on their other
devices; revoking an invite deletes that person's copy.
It belongs to the sign-in, not the browser: signing out switches it off on that device, and
someone else signing in there starts their own only if they choose to.

### Editor console

With `ADMIN_TOKEN` set, open `/editor` in the app (there is a link at the foot of the Read page
when you are signed in with your own code). It asks for the admin token once and then does
everything the admin script does, from a browser: correct a story, lift a correction, remove and
restore stories, remove and unblock publishers, make and revoke invite codes, and read the cost
report.

### The briefing in a podcast app

In Listen, "Get this every day in your podcast app" gives each reader a private feed address to
paste into Apple Podcasts, Overcast or Pocket Casts. It carries their own topics and briefing
length, needs a server voice (a paid voice key, or the Mac voice in development), and can be
switched off with `PODCAST_FEED=off`. See [ARCHITECTURE.md](ARCHITECTURE.md) for how the day's
episode is fixed and what happens when a story in it is corrected.

### Inviting people

`ACCESS_CODE` is your own code. Give everyone else a personal one, so you can withdraw one
person's access without touching anyone else's, and see who has opened the app:

```bash
npm run admin -- invite "Dana Okafor"
```

```bash
npm run admin -- invites
```

```bash
npm run admin -- revoke-invite <inviteId>
```

The code is shown once, when it is made; only a hash of it is stored. The list shows when each
person last opened their edition and on how many days. It never records which stories they read.
If `data/invites.json` is ever found damaged, the list says so: check it, then run
`npm run admin -- invites-confirm`. Until then nobody's synced copy is deleted for not being on it.

## How an edition is made

```
Licensed sources ─┐
Official open data ┴─> ingest ─> cluster ─> verify ─> CONTENT LIBRARY ─> personal editor ─> Daily Edition
                                            (trust)   (each story written                    ├─ Read
                                                       once, for everyone)                   ├─ Listen ┐ one rundown,
                                                                                             ├─ Watch  ┘ voiced once
                                                                                             └─ Scroll (finite pick)
```

The newsroom writes each story once. The personal editor only chooses which stories you get, in what
order, and how the briefing opens. Two readers who both get a story get identical words. See
[ARCHITECTURE.md](ARCHITECTURE.md).

## Trust rules

- **Confirmed** means at least two independent newsrooms agree and every check passes.
- **Direct from source** is an organization's own release. It is never presented as newsroom reporting.
- **Analysis** is a feature or explainer from one outlet. **Official data** is figures taken straight from open data.
- **Not yet verified** stories are shown apart, with the reason in plain language.
- Every story ends with its sources and a "Why this story?" panel: how it was checked and why it ranks where it does.
- AI-written text is rejected if it contains a number that is not in the sources.
- Ranking uses importance and verification. Nothing measures or optimizes clicks, watch time or engagement.
- Every editor's correction, lifted correction and removal is listed for readers under "Corrections and changes" for 90 days, after the story itself has gone. A removal is recorded without naming what was removed.
- Personalization changes selection and order. It never changes facts.

## Content

27 feeds are enabled, all with terms that allow reuse and adaptation: U.S. federal agencies
(public domain), GOV.UK and the ONS (Open Government Licence), the European Commission, ESO,
ESA/Hubble, ESA/Webb, NOIRLab, Our World in Data, Futurity, PLOS, Global Voices, 360info, SciDev.Net,
Universe Today and the EFF (Creative Commons Attribution). Photos appear only from sources whose
licence covers images, with the credit under each one. "By the Numbers" is built from U.S. Treasury,
European Central Bank and USGS open data.

Mainstream publisher feeds are in the registry but switched off until a licence exists; a test fails
if one is enabled without a recorded licence. The full table, including what was considered and
rejected, is in [docs/SOURCES.md](docs/SOURCES.md).

What this means in practice: the edition is strong on science, space, health, economics, policy and
official announcements, and thin on general world news, sport and culture, because no openly licensed
newsroom covers those well. Closing that gap is a licensing decision, not an engineering one.

## Audio and video

Narration is one script per story, voiced once and reused by Listen, Watch and Scroll clips. The
Watch broadcast is drawn in the browser from story data (no generated footage), so it costs nothing
per viewer, and "Save as video" records it to an MP4 on the device (WebM where the browser has no MP4
encoder). What was built, what was
evaluated, and which tools are worth connecting next are in [docs/MEDIA.md](docs/MEDIA.md).

## Where things are

| Path | What it holds |
| --- | --- |
| `src/sources.js` | The source registry and each source's licence record |
| `src/policy.js` | Every trust, ranking, feed and price parameter |
| `src/pipeline.js`, `ingest.js`, `rss.js`, `cluster.js` | Intake |
| `src/verify.js` | Trust checks, ranking, source variety, selection |
| `src/library.js`, `edition.js` | The shared content library and the story writer |
| `src/editions.js` | The personal editor |
| `src/explore.js` | Beyond the edition: Continue reading, Read more about this, More like this, search |
| `src/sync.js`, `public/sync.js` | Opt-in sync of one reader's settings and saved stories across their devices |
| `src/clock.js` | The server's time for texts and removals: never repeats, never runs backward |
| `src/script.js`, `tts.js` | The rundown and the voice |
| `src/feed.js` | Scroll |
| `src/datadesk.js`, `media.js`, `images.js` | Data stories, the visual chosen for each story, the licensed image proxy |
| `src/meter.js` | Cost instrumentation |
| `public/` | The app: `read.js`, `article.js`, `listen.js`, `watch.js`, `broadcast.js`, `scroll.js`, `welcome.js`, shared `player.js`, `store.js`, `dom.js` |
| `test/` | `node --test` suites: end-to-end passes over HTTP, editorial safety and hostile input (`hardening.test.js`), the offline worker (`sw.test.js`), the paid AI paths against stand-ins (`ai.test.js`, `explore-ai.test.js`) |
| `docs/` | [Sources and licences](docs/SOURCES.md), [audio and video](docs/MEDIA.md), [deployment](docs/DEPLOY.md) |

## Known limits

- **AI writing and paid voices have not been run against the real services.** No API keys were
  available while this was built. The Claude writer and the OpenAI and ElevenLabs voices are tested
  against stand-ins (request shape, the checks on what comes back, caching, the spending cap), so
  expect to tune prompts and voices on first real use.
- **No cost has been measured.** The cost report works; its prices are provisional list prices and
  it has no live usage yet.
- **No accounts.** Preferences and saved stories live in the browser on each device unless a
  signed-in reader switches sync on; what was read, heard or watched never leaves the device.
- **Trust checks are heuristics** (source independence, keyword and pattern rules), tuned against
  fixtures and a few days of live feeds.
- **Video export records in real time** in the browser, so a four-minute broadcast takes four
  minutes. It needs a current Chrome, Edge, Safari or Firefox.
- **Offline use is tested in code, not in a browser.** The service worker is exercised by
  `test/sw.test.js` against a simulated cache and network; installing the app on a phone and
  opening it without a connection has not been tried.
- **The container has not been built locally** (no Docker on the build machine); CI builds it.
- **Payments, tiers and usage limits are not built**, by design, for V1.
