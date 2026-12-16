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

The only per-reader generation is the intro audio (one short clip). Everything else a reader
receives is either shared or computed for free.

A reader describes their interests in their own words. The browser maps that description onto the
topics the newsroom covers and a list of specific things to watch for (`public/welcome.js`), and
says plainly when it asked for something no licensed source provides. No model call is involved.

## Beyond the edition

`src/explore.js` answers three requests a reader can make. None of them changes the edition, and
none runs unless the reader asks.

| Request | What comes back | Rules |
| --- | --- | --- |
| Continue reading (`/api/more`) | The day's other stories that passed the source checks, eight per page, with how many remain | The reader's stated interests first, then their topics, then the rest; importance decides within each group, never clicks. Every story carries its reason. The last page says so. The app names the stories it already has (`seen=`) instead of counting them, so a story removed or added while someone is reading never makes the list skip or repeat one. |
| Read more about this (`/api/story/more`) | Each report behind the story (best source first), the full licensed text when it is longer than the page, a timeline of who reported it when and what the newsroom changed, and an optional AI briefing | A source's own words appear only where its licence allows the text to be reproduced; other newsrooms are linked, not quoted. The story model carries `deeper`, so the button only appears when there is something further to show. The briefing belongs to one revision of the story and the facts it rests on: if the story is rewritten or corrected before or while the model writes, that briefing is neither kept nor shown. |