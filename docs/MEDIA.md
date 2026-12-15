# Audio and video: what is built, and what to connect next

The brief was to prefer programmatic rendering, motion graphics, licensed imagery, charts and
narration over full-frame generative video, and to buy nothing without approval. Everything below
under "Built" runs today with no paid service. "Worth connecting" is a shortlist for a decision;
none of it has been purchased or signed up for, and prices change, so check each one before
committing.

## Built

### Narration

One spoken script per story, written once (by Claude when a key is set, otherwise from the story's
own summary) and voiced once. Listen, Watch and Scroll clips all play that same audio file, so a
story costs the same to voice whether one person hears it or a million do.

| Voice | When it is used | Cost |
| --- | --- | --- |
| OpenAI (`gpt-4o-mini-tts`) | `OPENAI_API_KEY` is set | Paid per character, capped per day by `TTS_DAILY_CHAR_LIMIT` |
| ElevenLabs | `ELEVENLABS_API_KEY` is set | Paid per character, same cap |
| Mac system voice | Running on a Mac with no key | Free. For development only: it sounds synthetic, and Apple licenses its system voices for personal, non-commercial use. |
| The listener's device voice | Anything else | Free; quality depends on the device, and it cannot be put in a downloaded file |

The episode download (`/api/episode`) stitches the per-story files into one audio file, so nothing
is voiced twice.

### The broadcast (Watch)

`public/broadcast.js` draws the programme on a canvas, frame by frame, from story data: an opening
title, a headline scene per story with a lower third, the verification label, a licensed photo, a
chart or a map where the story has one, live captions timed to the narration, a ticker, and a
progress bar. It has a wide (16:9) and a vertical (9:16) layout from the same drawing code.

Because it is drawn from data, it costs nothing to produce, nothing per viewer, and it cannot show
something that did not happen. There is no generated footage anywhere in the app.

### Saving a video

"Save as video" records the canvas and the narration into an MP4 (or WebM where the browser has no
MP4 encoder) using the browser's own recorder. The file stays on the device. It records in real
time, so a four-minute broadcast takes four minutes.

### Charts, maps and photos

- **Charts** are drawn from official open data (U.S. Treasury yields, ECB reference rates).
- **Maps** use a coarse world outline traced for this project, drawn as a dot matrix. It is good for
  "where in the world" and nothing finer: no borders, no coastlines to read off.
- **Photos** appear only from sources whose licence covers images (NASA, ESO, ESA/Hubble, ESA/Webb,
  NOIRLab), fetched through the app's own proxy, with the credit under each one.

## Worth connecting, in the order I would do it

### 1. A production voice (small, decide first)

The single biggest quality jump for Listen and Watch. Both integrations are already written and
tested against stand-ins; they need a key and a listen.

- **OpenAI `gpt-4o-mini-tts`**: cheapest route to a natural voice; one key you may already have.
- **ElevenLabs**: generally the most natural news-read voices, at a higher price per character.
- **A free, self-hosted voice** (for example Kokoro or Piper): no per-character cost and no
  third party, but you run the model yourself and should check the licence of the specific voice.
  This needs a small adapter in `src/tts.js`, about the size of the existing ones.

Either paid option stays inside the cost targets only because audio is shared per story. Keep it
that way: do not voice anything per reader except the short intro.

### 2. Server-side rendering of the broadcast (free, engineering only)

Today the video is rendered in the viewer's browser. To publish a finished file each morning (for a
podcast feed with video, YouTube, or social clips) render the same canvas on the server:
headless Chromium plays the broadcast page and FFmpeg encodes the frames with the narration. Both are
free and open source, and it reuses `broadcast.js` unchanged. One render per edition variant, not per
reader.

- **Remotion** is the polished alternative if the graphics move to React. It needs a paid company
  licence above a small team size, so it is a purchase decision.

### 3. A studio look without a presenter (free)

A virtual set makes the broadcast feel like television without putting a synthetic person on screen.
Model a simple studio or an animated ident once in **Blender** (free), render it to a short loop or
a still plate, and use it as the background layer behind the existing graphics. It is rendered once
and reused every day, so it adds no running cost.

### 4. An AI presenter (paid, and an editorial decision)

Services such as **HeyGen**, **Synthesia**, **D-ID** and **Tavus** generate a talking presenter from
a script. They charge per minute of video, which is the opposite of this app's cost model, so if
you want one:

- use it for the 15-second open and close only, generated once per day and shared by everyone;
- label it on screen as an AI presenter;
- use a stock or commissioned avatar with a clear licence, never a likeness of a real journalist.

My recommendation is to ship without one. The motion-graphics broadcast is honest about what it is,
and a synthetic anchor is the part of AI news most likely to cost trust.

### 5. Generative video (not recommended for news)

Text-to-video models (Runway, Luma, Google Veo, OpenAI Sora and others) are expensive per second
and, more importantly, they invent footage. Showing invented pictures of a real event is the fastest
way to break the trust rules this app is built on. If it is ever used, limit it to abstract
idents and bumpers that depict nothing real.

### 6. Real pictures of the news (a licensing decision)

The edition has photos for space and Earth science because those agencies license them openly. It
has none for general news because no open source provides them.

- **Wikimedia Commons**: free, but every file has its own licence and attribution; needs a
  per-image check and suits evergreen subjects (places, buildings, people at public events).
- **A wire photo licence** (AP, Reuters, Getty): the real answer for daily news photography. Paid,
  and it usually comes together with a text licence, which would also fix the thin world, sport and
  culture coverage.

### 7. Maps with real geography (free)

For regional maps (a country, a coastline, a conflict area) replace the traced outline with
**Natural Earth** vector data, which is public domain. It is a data-file swap in
`public/worldmap.js` plus a zoomed projection.

## What I would not spend on yet

Music beds and sound design, multiple voices or languages, per-reader video, and any avatar or
generative-video subscription. None of them moves the product from "works" to "trusted", and each
adds a cost that scales with usage.
