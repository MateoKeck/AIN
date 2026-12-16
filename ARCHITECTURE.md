# Architecture: a central newsroom and a personal editor

The principle is to personalize the publication, not every piece of content in it. A central
newsroom writes each story once. A personal editor then assembles each reader's edition from
those shared stories. Generation cost follows the number of distinct stories; it does not
follow the number of readers.

```
            CENTRAL NEWSROOM (runs once, for everyone)            PERSONAL EDITOR (per reader, free to compute)
Authorized sources -> ingest -> cluster/dedupe -> verify -> CONTENT LIBRARY -> select + rank + lay out -> Daily Edition
                                                            (stories written                              |-> Read
                                                             once, versioned)                             |-> Listen / Watch (rundown)
                                                                                                          |-> Scroll (finite feed)
```

## The central newsroom

Intake lives in `src/pipeline.js`. It fetches only licensed sources, groups reports of the same
event into one story (`src/cluster.js`), and runs the trust checks (`src/verify.js`). A story's id
is anchored on its earliest report, so the id stays the same as more outlets pick the story up.

The content library (`src/library.js`) is the newsroom's memory. Each story has one record holding
its headline, summary, full article, takeaways, narration script, tags (entities, places,
industries), version history and any correction. The written parts come from a single model call.
A record is rewritten only when the facts materially change: the verification status, the number
of independent sources, a dispute over figures, or the lead report. Another article from an outlet
already in the story does not trigger a rewrite. Each new version records why it was made.

Two kinds of story enter the library. Reported stories come from the licensed feeds. Data stories
come from the data desk (`src/datadesk.js`), which turns official open data (U.S. Treasury yields,
ECB reference rates, the USGS earthquake catalogue) into a headline, a summary and a chart or map
with fixed templates. No model is involved in a data story, so its numbers cannot be wrong unless
the source is.

Every story carries one `media.visual`, chosen by `src/media.js` and `src/edition.js`: a licensed
photo, a chart, a map, key figures, or a plain headline card. Read, Watch and Scroll all draw that
same visual, so a story looks like the same story everywhere.

Assets are generated on demand. Text is written the first time a story is placed in someone's
edition. Audio is synthesized the first time someone presses play, then cached on disk by content
hash and served to everyone. Video costs nothing to generate: the broadcast and the Scroll clips
are drawn in the viewer's browser from story data and the shared narration. Licensed images are
fetched once and cached on disk the same way.

## Licences are enforced in code

A source's permission record (`src/sources.js`) says what may be done with it, and intake obeys it
field by field: a source is fetched only if it is authorized; its article text is kept only if
`fullText` is true; its images are kept only if `images` names a credit and a licence. Sources can
also be narrowed to the parts of a feed that are news (`include`, `exclude`, `only`), capped
(`maxItems`), and labelled as analysis (`form`). The licence table in `docs/SOURCES.md` is generated
from the same records, and `npm test` fails if it is out of date (the CI workflow runs the same check).

Images never load from a third party in the reader's browser. `src/images.js` fetches a licensed
image once, on the server, and serves it from this origin. Because the URL comes from a feed, that
fetch resolves the host first, refuses private and loopback addresses, pins the connection to the
address it checked, follows at most three redirects with the same checks, and stops at a size cap.

## Variety and labels

The front page prefers variety: while other organizations have a story that qualifies, each
organization gets one place, and a story several newsrooms report is exempt (`spread` in
`src/verify.js`). This is a preference, not a hard limit. If too few organizations qualify to fill
the page, the remaining places go to the next stories in ranked order, so one organization can
then hold more than one. Each story is
labelled by how it was verified: confirmed by independent newsrooms, direct from the organization
that published it, analysis from one outlet, official data, or not yet verified. The label, the
sources and the reasons for the ranking are shown under every story.

## The personal editor

`src/editions.js` assembles an edition for a reader profile. It personalizes which stories appear,
their order and layout, the topic mix, the balance of general news against personal interests,
the briefing length, the spoken intro, a "why this is in your edition" line, and whether stories
the reader already covered are left out of Listen, Watch and Scroll. It never changes the facts
or wording of a story: two readers who both get a story get identical text.

A reader can also name subjects to see less of (`mute` in the profile). `select` in
`src/verify.js` holds matching stories out of For You and the topic sections, and counts them
(`held`) so the edition can say so. It does not apply to the front page or to Developing, which
are the same for everyone, and held stories are listed last under Continue reading with the
reason. Like interests, mutes are the reader's own typed or tapped choices; nothing is inferred.

The only per-reader generation is the intro audio (one short clip). Everything else a reader
receives is either shared or computed for free.

A reader describes their interests in their own words. The browser maps that description onto the
topics the newsroom covers and a list of specific things to watch for (`public/welcome.js`), and
says plainly when it asked for something no licensed source provides. No model call is involved.

## Beyond the edition

`src/explore.js` answers four requests a reader can make. None of them changes the edition, and
none runs unless the reader asks.

| Request | What comes back | Rules |
| --- | --- | --- |
| Continue reading (`/api/more`) | The day's other stories that passed the source checks, eight per page, with how many remain | The reader's stated interests first, then their topics, then the rest; importance decides within each group, never clicks. Every story carries its reason. The last page says so. The app names the stories it already has (`seen=`) instead of counting them, so a story removed or added while someone is reading never makes the list skip or repeat one. |
| Read more about this (`/api/story/more`) | Each report behind the story (best source first), the full licensed text when it is longer than the page, a timeline of who reported it when and what the newsroom changed, and an optional AI briefing | A source's own words appear only where its licence allows the text to be reproduced; other newsrooms are linked, not quoted. The story model carries `deeper`, so the button only appears when there is something further to show. The briefing belongs to one revision of the story and the facts it rests on: if the story is rewritten or corrected before or while the model writes, that briefing is neither kept nor shown. |
| Search (`/api/search?q=`) | Up to twelve of today's stories that mention every word asked for, and how many matched in all | The pool is the same one the edition is chosen from: nothing that failed the source checks, nothing an editor removed. Words are matched from the start of a word, as plain text (never as a pattern), six at most. A headline match ranks first, then importance. The answer is `no-store`, the service worker does not keep it, and the words are neither logged nor counted. |
| More like this (same request) | Up to four of today's stories nearest to this one, and up to four names from it to follow | Likeness is shared names first, then headline words, field, topic and region, with a floor: nothing similar means an empty list. Names must be proper nouns the reports repeat. Following a name adds it to the reader's own interests in their browser; it is their action, visible and removable in settings. |

The AI briefing is written once per story version from the same source excerpts as the story,
must pass the same number check, is stored in the library beside the story and is shared by every
reader, so it costs one model call per story someone asks about, not one per reader. It is not
written for a story under an editor's correction. A briefing that fails its checks is not shown
and is not requested again for a while. Stories reached through Continue reading are written and
stored the same way as edition stories, so with a paid model a reader who reads to the end of the
day causes each remaining story to be written once, for everyone.

## The four formats

| Format | Built from | Where |
| --- | --- | --- |
| Read | The edition itself; full text, sources and "Why this story?" open in a reader | `public/read.js`, `public/article.js` |
| Listen | The rundown: an intro, one narration segment per story, an outro | `src/script.js`, `public/listen.js` |
| Watch | The same rundown, drawn on a canvas as a broadcast and timed to the narration | `public/broadcast.js`, `public/watch.js` |
| Scroll | A finite pick of the edition, pinned for the day, one card format per story | `src/feed.js`, `public/scroll.js` |

One player (`public/player.js`) drives Listen and Watch, so pausing one pauses the other and a
story finished in one is finished in both. The broadcast is motion graphics computed in the
browser; "Save as video" records that canvas with the narration into a file on the device.

Scroll is finite by construction: the server returns at most 20 cards (12 by default), the day's set is
pinned in the browser so it does not reshuffle, and the last card is an end screen. The words on a
pinned card still follow the newsroom, so a correction reaches a reader who is halfway through.

## Storage choice

The library is one JSON file (`data/library.json`), audio is plain files (`data/audio/`), and
metrics are one JSON file (`data/metrics.json`). This needs no database and no paid service, and
it comfortably holds a few thousand stories on a single server. Move to SQLite when there are tens
of thousands of live stories or more than one server process, and put audio behind object storage
and a CDN when traffic justifies it. Reader state (preferences, saved stories, what has been
covered) still lives in the browser; syncing it across devices needs accounts, which V1 does not have.

## Content controls

| Need | How it works |
| --- | --- |
| Permissions | Only sources marked `authorized` in `src/sources.js` are fetched. After every ingest, library content from any source that is no longer authorized is deleted. |
| Publisher removal | `npm run admin -- remove-publisher <group>` deletes stories that came only from that publisher, forces a rewrite of stories it contributed to, deletes their audio and cached pictures, drops any data story built on its figures, blocks re-ingestion, and clears every assembled edition. |
| Story removal | `npm run admin -- remove-story <id>` takes one story down in every format at once and remembers it: the story's reports are still clustered on later refreshes, so a new report on the same event joins them and is dropped with them instead of starting the story again. Any report that joins the removed story is remembered with it, so the story does not return when the original reports age out of their feeds. The removal is forgotten after the retention period; `restore-story <id>` undoes it sooner. Removing a daily data story (`d-markets`, `d-quakes`) covers that day only. |
| Corrections | `npm run admin -- correct <id> "note" "new summary"` replaces the text, shows the note to readers, bumps the version and redoes the narration. Key points drawn from the old text are no longer shown. A correction outranks later automatic rewrites and stays in force until `lift-correction <id>`. |
| The public record | Each correction, lifted correction, story removal and publisher removal is appended to a log in the library (`correctionsLog` in `src/library.js`, served at `/api/corrections`, shown as "Corrections and changes" at the foot of Read). It is kept apart from the stories, for 90 days and at most 300 entries, so a correction stays on the record after its story has expired. A removed story's entries are deleted and the removal is recorded without its headline; a publisher removal records a count. An entry says whether its correction is still in force, and opens the story while today's newsroom holds it (`/api/story`). Routine licence upkeep is not an editor's decision and is not listed. |
| Honest labels | Only newsrooms count as independent reporting. An organization's own release in the same story is credited as the primary source, never as a second newsroom, and analysis pieces from several outlets stay labelled analysis. |
| Feed outages | Reports already held from a feed that fails one refresh are kept (within that source's age limit), so a story is not relabelled or rewritten because one publisher's server was briefly down. |
| Expiration | Stories are deleted 7 days after they were last seen in a feed; cached audio after 14 days (`LIBRARY` in `src/policy.js`). |
| Cache invalidation | Assembled editions are keyed on the newsroom's last update, so any new ingest, correction or removal produces fresh editions. |

Admin commands need `ADMIN_TOKEN` in `.env`. Without it the endpoints do not exist.

The same controls are in the editor console at `/editor` (`public/editor.html`, `public/editor.js`).
The console never keeps the admin token: it posts it once to `/api/admin/session` and gets an
HttpOnly, `SameSite=Strict` cookie scoped to `/api/admin` that lasts eight hours. A request that
relies on that cookie to change something must also come from one of the app's own pages
(`Sec-Fetch-Site: same-origin`, or a matching `Origin` on older browsers); the admin script's
`X-Admin-Token` header needs neither. Guesses at the token share the sign-in limiter.

## Podcast feed

`src/podcast.js` serves the Listen briefing as a private RSS feed, so it plays in any podcast app
and in the car without a native app.

| Need | How it works |
| --- | --- |
| No sign-in | Podcast apps cannot sign in, so the address carries a token: whose feed it is, signed with a key of its own (`feedToken` in `src/auth.js`). `/api/podcast` hands a signed-in reader their address. Revoking an invite ends its feed; changing `ACCESS_CODE` or `SESSION_SECRET` replaces every address. |
| Personal | The address also carries the reader's settings (topics, interests, length, time zone), so the episode is their edition. Stories already read in the app are not left out. |
| One episode a day | Nothing is voiced when an app checks the feed. The first download of the day builds the episode from the same per-story audio the app plays, and from then on that day's address always returns that exact file: a podcast app downloads in pieces, and the pieces must come from one file. The edition in the app keeps updating. |
| Corrections and removals | Deleting a story's audio (correction, story or publisher removal, expiry) also deletes every whole-episode file that contains it, and drops those episodes from every feed. If it was today's, the feed offers a new version with a new id, built without the withdrawn text. A copy already downloaded to someone's phone cannot be recalled. |
| Not for directories | The feed sets `itunes:block` and `podcast:locked`, and every response is `private`. |
| Cost | A podcast app downloads daily whether or not anyone listens. Stories are voiced once and shared, the short personal introduction once per reader per day, and `TTS_DAILY_CHAR_LIMIT` caps the day. `PODCAST_FEED=off` switches the feed off. |

## Access

| Need | How it works |
| --- | --- |
| The owner's code | `ACCESS_CODE`. With none set the server answers on this computer only and asks for nothing. |
| Personal invite codes | `npm run admin -- invite "Name"` makes a 12-character code for one person (`src/invites.js`). It is shown once; `data/invites.json` holds only a SHA-256 hash, and guesses at the sign-in form are rate limited. |
| Sessions | A signed cookie. The owner's is `expiry.mac`; an invited reader's is `expiry.inviteId.mac`, so the signature covers whose session it is. Every request checks that the invite is still active. |
| Withdrawing one person | `npm run admin -- revoke-invite <id>`: their sessions stop on the next request and the code no longer signs in. An edition already saved on their device for offline reading stays there. |
| Signing keys | Sessions, the editor console's session and feed addresses are each signed with their own key, made from a random secret plus the code it guards (`serverSecret` in `src/auth.js`): `SESSION_SECRET`, or 32 random bytes kept in `DATA_DIR/server-secret`. No key rests on a code alone, so a cookie or a feed address cannot be used to guess the code offline. |
| Withdrawing everyone | Change `ACCESS_CODE` or `SESSION_SECRET` and restart: every session ends. Invite codes stay valid, so invited readers sign in again with the same code. |
| Who opened it | `npm run admin -- invites` lists each invite with the last time its reader opened an edition and the days they did. Which stories anyone read is never recorded. |

## Sync across devices

Off by default, and only offered when sign-in is on (`config.sync`): there are no accounts, so the
copy belongs to whoever signed in, an invite id or the owner's code. `src/sync.js` keeps it in
`data/sync.json`; `public/sync.js` is one device's part.

| Need | How it works |
| --- | --- |
| What is kept | The settings that shape the edition and the saved list, field by field against an allowlist with size limits. Never what was read, heard or watched, and not the colour theme, which stays per device. |
| Two devices at once | A visit is one `POST /api/sync`: the device sends what it has and gets back the merged result. Settings are taken whole from whichever device changed them most recently. A saved story is kept if either device has it, unless it was removed after it was saved; removals are remembered for 30 days so another device cannot bring a story back. |
| A new device | A device that has never been set up, signed in by a reader who syncs, takes their settings and saved stories instead of asking the first-visit questions. |
| Whose copy | The switch lives in the browser, which outlives a sign-in, so it is kept with a tag for the reader who set it (`readerTag`, sent as `config.syncAs`). Signing out clears it, and a browser where someone else then signs in does not sync until they switch it on themselves: one reader's settings are never uploaded into another's copy. The server checks it too: every sync request names the reader it was made for (`x-aina-reader`), and one that names anyone but the signed-in reader is refused (409) before it can read, change or delete a copy. That covers a tab left open while someone else signs in on the same browser; the tab then stops syncing and says so. |
| Starting | Only a request that says the reader has just switched sync on (`enable`) starts a copy. A device with the switch on and no copy on the server (stopped long ago, forgotten, lost) is told to stop and keeps what it has. |
| Stopping | `DELETE /api/sync` deletes the copy at once and leaves only a marker, so the reader's other devices stop at their next visit and keep what they have. Revoking an invite deletes that reader's copy outright, and a request of theirs still arriving is refused. A deletion counts once it is on disk: if the write fails the caller is told, it is retried until it succeeds, and at startup any copy whose invite is no longer active is deleted. |
| Takedowns | When an editor removes a story or a publisher, the library tells the sync store (`onWithdrawn`): the story leaves every reader's saved list on the server, and the removal is remembered by itself (story id and when, by the server's clock). It never lapses with time, so a device that was offline for any length of time cannot bring the story back. The rule is about a text, not a name: every story is served with the server's own time for its text (`asOf`), a saved copy carries it, and a copy is refused when its text is no newer than the removal. So nothing depends on a device's clock; a copy without the stamp counts as oldest; and a story that is published again (restored by an editor, a daily data story the day after, a story rewritten without a removed publisher) is written again, carries a newer stamp, and can be saved afresh while the old text stays refused. A device is told which of the copies it offered were removed (`withdrawn`) and drops them; this is kept apart from the reader's own removals, which go by when things were saved and which a later save may undo. Of two copies of one story the newer text is kept, on the server and on each device: every text readers are shown (written, rewritten, corrected by an editor, a correction lifted) gets a later stamp than the one before, so a device still holding the uncorrected text cannot put it back. Text stamps and removals are readings of one clock (`src/clock.js`): the wall clock, except that it never repeats and never runs backward. It keeps a mark in `data/clock.json` that no reading has passed, and a new process starts from it and from the stamps the library and readers' copies hold, so a removal is later than the text it removed and earlier than the text that replaces it even within a millisecond or after the machine's clock is set back. At most 5,000 removals are listed; past that the oldest drop off and a text that old is no longer accepted from a device (it stays on that device) rather than risk bringing one back. |
| Abuse | Changes need a session and must come from one of the app's own pages. One request is capped at 400 KB, a reader at 100 saved stories, the store at 600 readers. |
| More than fits | A device takes new saves until it holds 100, and says so when it is full. Sync carries a reader's newest 100. A story leaves a device only when it was removed (by the reader on another device, or by an editor), never for lack of room: one the copy does not carry stays on the device it is on, and the reader is told how many those are. So devices that held more than 100 between them can each end up above 100; saving is then refused until some are removed. A device sends its newest 100 (fewer if they would not fit in 300 KB) and only names the rest (`held`: id and when saved, 1,000 a request, taking turns if there are more), so a request never outgrows the 400 KB cap and an editor's removal still reaches every story that is not uploaded. The server names what it was sent and does not carry (`over`). |
| The file | `data/sync.json` is read entry by entry: anything that is not the expected shape is dropped, the rest is kept. A file that cannot be read or is not a sync file is renamed `sync.json.bad-<time>` rather than written over. Copies are never deleted for inactive invites when the invite list itself could not be read or is not an invite list (a root that is not an object, an `invites` that is not a list, an entry that is not an invite). The file as found is kept as `invites.json.bad-<hash>`; whoever can still be made out can sign in, and invites can be made and revoked as usual, but every save marks the list `unconfirmed`, so it is still not acted on after a restart. It becomes the list again when an editor who has checked it runs `npm run admin -- invites-confirm`. An invite file that is there but cannot be read at all (a disk error, no permission) is a third case: its contents are unknown, so nothing is saved over it, making or revoking an invite is refused, and it is read again at the next attempt. |

## Measuring cost

`src/meter.js` records model tokens by purpose, audio characters and minutes, bytes stored and
served, cache hits and misses, unique stories generated, story impressions and anonymous active
reader-days. Run `npm run costs` for the report. It splits spending into shared newsroom work and
per-reader work, then projects the monthly cost per reader at 100 to 100,000 readers against the
provisional targets ($0.20 free, $2.00 premium, excluding licensing).

The prices in `PRICES` (`src/policy.js`) are provisional list prices looked up on 2026-12-07:
Claude Sonnet 5.5 at $2 and $10 per million input and output tokens, and roughly $0.015 per
minute for gpt-4o-mini-tts. Storage and bandwidth prices are generic placeholders. None of this
has been checked against an invoice, and there is no measured data yet, because the app has not
run with live keys.

## Optimization opportunities to evaluate once there is data

Audio is likely to be the largest cost. The simplest lever is to keep the AI voice for premium
readers and use the device voice for free readers; no code change is needed beyond a tier flag.
Personal intros can be assembled from cached phrase audio so they cost nothing. Summaries could
move to a smaller model if the rejection rate from the number-grounding check stays low. Prompt
caching and overnight batch generation would cut text cost further. Audio files are immutable and
identical for everyone, so a CDN removes most bandwidth cost. Pre-generating only the top stories
per topic each morning keeps the long tail on demand.

Not built, by design: payments, subscription tiers and any usage restrictions.
