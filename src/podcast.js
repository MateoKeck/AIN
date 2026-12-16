// The daily briefing as a private podcast feed, so Listen works in Apple Podcasts, Overcast,
// Pocket Casts and in the car without a native app.
//
//   - One feed address per reader. It carries a signed token instead of a sign-in (podcast apps
//     cannot sign in) and the reader's own settings, so the episode is their edition.
//   - One episode per day. The day's episode is FIXED the first time it is downloaded: a podcast
//     app fetches a file in pieces, and the pieces must all come from the same file. The edition
//     in the app keeps updating through the day; the episode is the briefing as of that download.
//   - Nothing is voiced until an app actually downloads the episode, and then from the same
//     per-story audio the app itself plays, so a story is still voiced once for everyone.
//   - A story that is corrected or removed takes every episode containing it out of the feed.
//     If that was today's, the next download builds a new version without it.
//   - The feed asks directories not to list it, and revoking an invite ends that reader's feed.
import crypto from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { BRAND } from './brand.js';
import { editionFor, rundownFor } from './editions.js';
import { storiesOf } from './edition.js';
import { episodeFor, segmentVoiced, voiceExt, ttsUsage, AUDIO_MIME } from './tts.js';

const FILE = path.join(DATA_DIR, 'podcast.json');
const DAYS_KEPT = 7;
const MAX_FEEDS = 500;
const ENABLED = !/^(0|off|false|no)$/i.test(process.env.PODCAST_FEED || '');
// Bytes per second, for the size a podcast app is told before the file exists.
const BYTES_PER_SECOND = { mp3: 16000, m4a: 8000 };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** False when the feed is switched off, or when there is no server voice to make a file with. */
export const podcastAvailable = () => ENABLED && !!voiceExt();
export const podcastEnabled = () => ENABLED;

const shape = (saved = {}) => ({ feeds: saved.feeds && typeof saved.feeds === 'object' && !Array.isArray(saved.feeds) ? saved.feeds : {} });
let db = shape();
try { db = shape(JSON.parse(readFileSync(FILE, 'utf8'))); } catch { /* none yet */ }
let timer = null;
function touch() { if (!timer) { timer = setTimeout(flushPodcast, 2000); timer.unref?.(); } }
export function flushPodcast() {
  clearTimeout(timer);
  timer = null;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE + '.tmp', JSON.stringify(db));
    renameSync(FILE + '.tmp', FILE);
  } catch (e) { console.warn('[podcast] could not save:', e.message); }
}
process.once('exit', () => { if (timer) flushPodcast(); });

// ---- the reader's settings, as part of the address ------------------------------------
/**
 * The settings a feed address carries, written one way. `skip` (stories already covered in the
 * app) is left out on purpose: an episode in a podcast app is the whole briefing.
 */
export function feedQuery(profile) {
  const q = new URLSearchParams();
  q.set('topics', profile.topics.join(','));
  if (profile.interests.length) q.set('interests', profile.interests.join(','));
  if (profile.mute?.length) q.set('mute', profile.mute.join(','));
  q.set('general', profile.general);
  q.set('length', profile.length);
  if (profile.tz) q.set('tz', profile.tz);
  if (!profile.data) q.set('data', '0');
  return q.toString();
}
const forPodcast = (profile) => ({ ...profile, skip: [] });
const feedKey = (who, profile) => crypto.createHash('sha256').update(`${who}|${feedQuery(profile)}`).digest('hex').slice(0, 20);

/** The calendar day a moment falls on for this reader, as YYYY-MM-DD. */
export function dayOf(ts, tz) {
  const fmt = (timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ts);
  try { return fmt(tz || 'UTC'); } catch { return fmt('UTC'); }
}

function feedOf(key, now = Date.now()) {
  // Own-property check: a key is a hash, but nothing here should ever resolve "constructor".
  let feed = Object.hasOwn(db.feeds, key) ? db.feeds[key] : null;
  if (!feed) {
    feed = db.feeds[key] = { at: now, days: {} };
    const keys = Object.keys(db.feeds);
    // The feeds nobody has fetched for longest make room.
    if (keys.length > MAX_FEEDS) keys.sort((a, b) => db.feeds[a].at - db.feeds[b].at).slice(0, keys.length - MAX_FEEDS).forEach((k) => { delete db.feeds[k]; });
  }
  feed.at = now;
  touch();
  return feed;
}

/** An episode can still be served while every one of its parts is still held, in the voice it was made with. */
const intact = (entry) => !!entry && entry.ext === voiceExt() && entry.segments.every((s) => segmentVoiced(s.id));

/** Forget episodes that can no longer be served, and all but the most recent days. */
function tidy(feed) {
  for (const [date, entry] of Object.entries(feed.days)) if (!intact(entry)) { feed.gone = { ...(feed.gone || {}), [date]: entry.v }; delete feed.days[date]; }
  const dates = Object.keys(feed.days).sort();
  for (const date of dates.slice(0, Math.max(0, dates.length - DAYS_KEPT))) delete feed.days[date];
  // Version numbers of withdrawn episodes are remembered just as long, so a rebuilt one gets a new number.
  const gone = Object.keys(feed.gone || {}).sort();
  for (const date of gone.slice(0, Math.max(0, gone.length - DAYS_KEPT))) delete feed.gone[date];
}
const lastVersion = (feed, date) => Math.max(feed.days[date]?.v || 0, feed.gone?.[date] || 0);

/** The briefing as it stands now, in the shape an episode is recorded in. */
async function current(profile) {
  const [edition, rundown] = await Promise.all([editionFor(profile), rundownFor(profile)]);
  const headlines = new Map(storiesOf(edition).map((s) => [s.id, s.headline]));
  const segments = rundown.segments.map((s) => ({ id: s.id, kind: s.kind, storyId: s.storyId || null, seconds: s.seconds, title: s.kind === 'story' ? headlines.get(s.storyId) || 'Story' : s.title || '' }));
  return { date: dayOf(rundown.generatedAt, profile.tz), label: rundown.date, at: rundown.generatedAt, storyCount: rundown.storyCount, seconds: rundown.seconds, segments };
}

// ---- the feed ------------------------------------------------------------------------
const xml = (s) => String(s ?? '')
  .replace(/[^\u0009\u000a\u000d -퟿-�\u{10000}-\u{10ffff}]/gu, '') // characters XML 1.0 does not allow
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const clockTime = (sec) => { sec = Math.max(0, Math.round(sec)); return [Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), sec % 60].map((n) => String(n).padStart(2, '0')).join(':'); };
// Podcast apps show an episode description as HTML. A headline is text: anything shaped like a
// tag is taken out, and any angle bracket left over with it ("5 < 7" keeps its numbers), so it reads the same in every app.
export const plain = (s) => String(s ?? '').replace(/<[a-z\/!?][^<>]*>/gi, ' ').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
const storyTitles = (segments) => segments.filter((s) => s.kind === 'story').map((s) => plain(s.title)).filter(Boolean);

function itemXml({ base, query, date, v, label, at, segments, seconds, bytes, ext, built }) {
  const titles = storyTitles(segments);
  const file = `${base}/episode/${date}-${v}`;
  const q = xml(`?${query}`);
  const about = `${titles.length} ${titles.length === 1 ? 'story' : 'stories'}: ${titles.join('; ')}. Every story is checked against its sources; the sources are listed in the app. Narrated by a synthetic voice (${ttsUsage().label}).`;
  return [
    '    <item>',
    `      <title>${xml(`${BRAND.edition}: ${label}`)}</title>`,
    `      <guid isPermaLink="false">${xml(`${BRAND.name.toLowerCase()}-${date}-v${v}-${crypto.createHash('sha256').update(base + query).digest('hex').slice(0, 12)}`)}</guid>`,
    `      <pubDate>${new Date(at).toUTCString()}</pubDate>`,
    `      <description>${xml(about)}</description>`,
    `      <enclosure url="${xml(file)}.${ext}${q}" length="${bytes}" type="${AUDIO_MIME[ext]}"/>`,
    `      <itunes:duration>${clockTime(seconds)}</itunes:duration>`,
    '      <itunes:episodeType>full</itunes:episodeType>',
    '      <itunes:explicit>false</itunes:explicit>',
    built ? `      <podcast:chapters url="${xml(file)}.json${q}" type="application/json+chapters"/>` : null,
    '    </item>',
  ].filter(Boolean).join('\n');
}

/**
 * The feed document for one reader. `base` is the feed's own address without the file name
 * (https://host/podcast/<token>), `origin` the site.
 */
export async function podcastFeed({ who, profile, base, origin }) {
  profile = forPodcast(profile);
  const query = feedQuery(profile);
  const feed = feedOf(feedKey(who, profile));
  tidy(feed);
  const ext = voiceExt();
  const items = [];
  if (podcastAvailable()) {
    const now = await current(profile);
    // Today's episode before anyone has downloaded it: described from the briefing as it stands.
    if (!feed.days[now.date] && now.storyCount) {
      items.push({ date: now.date, v: lastVersion(feed, now.date) + 1, label: now.label, at: now.at, segments: now.segments, seconds: now.seconds, bytes: Math.round(now.seconds * BYTES_PER_SECOND[ext]), ext, built: false });
    }
  }
  for (const [date, e] of Object.entries(feed.days)) items.push({ date, v: e.v, label: e.label, at: e.editionAt, segments: e.segments, seconds: e.seconds, bytes: e.bytes, ext: e.ext, built: true });
  items.sort((a, b) => (a.date < b.date ? 1 : -1));
  const note = podcastAvailable() ? '' : ' There is no episode file at the moment: no server voice is configured.';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0">',
    '  <channel>',
    `    <title>${xml(BRAND.edition)}</title>`,
    `    <link>${xml(origin)}/</link>`,
    '    <language>en</language>',
    `    <description>${xml(`Your personal daily briefing from ${BRAND.name}: one episode a day, made from your own edition. This is a private feed. Its address is your key, so please do not share it.${note}`)}</description>`,
    `    <itunes:author>${xml(BRAND.name)}</itunes:author>`,
    `    <itunes:image href="${xml(origin)}/icon-512.png"/>`,
    `    <image><url>${xml(origin)}/icon-512.png</url><title>${xml(BRAND.edition)}</title><link>${xml(origin)}/</link></image>`,
    '    <itunes:category text="News"><itunes:category text="Daily News"/></itunes:category>',
    '    <itunes:explicit>false</itunes:explicit>',
    '    <itunes:type>episodic</itunes:type>',
    '    <itunes:block>Yes</itunes:block>', // a private feed: directories must not list it
    '    <podcast:locked>yes</podcast:locked>',
    ...items.map((i) => itemXml({ base, query, ...i })),
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}

// ---- episodes ------------------------------------------------------------------------
const freezing = new Map(); // feed|date -> Promise (two downloads starting together must fix the same episode)

/**
 * The audio for one day's episode, version `v`. Returns { buf, ext, mime, seconds, chapters, fresh }
 * (fresh: this call is the one that fixed the episode) or null when there is no such episode.
 * Throws what the voice service throws (a reached budget, an outage).
 */
export async function podcastEpisode({ who, profile, date, v }) {
  if (!podcastAvailable() || !DATE.test(date) || !Number.isInteger(v) || v < 1) return null;
  profile = forPodcast(profile);
  const key = feedKey(who, profile);
  const feed = feedOf(key);
  tidy(feed);
  const entry = feed.days[date];
  if (entry) {
    if (entry.v !== v) return null;
    // Rebuilt from the per-story audio if the whole file has been cleared out since.
    try { return { ...(await episodeFor(entry.segments)), fresh: false }; }
    catch (e) {
      // Still whole, so this was a passing failure (a full disk, a converter that timed out):
      // the fixed day stays as it is and the app is told to come back.
      if (e.code === 'BUDGET' || intact(entry)) throw e;
      delete feed.days[date]; feed.gone = { ...(feed.gone || {}), [date]: entry.v }; touch(); return null;
    }
  }
  // Not fixed yet. Only the next version of the current day's briefing can be made.
  if (v !== lastVersion(feed, date) + 1) return null;
  const slot = `${key}|${date}`;
  if (!freezing.has(slot)) {
    freezing.set(slot, (async () => {
      const now = await current(profile);
      if (now.date !== date || !now.storyCount) return null;
      const ep = await episodeFor(now.segments);
      if (!ep) return null;
      feedOf(key).days[date] = { v, at: Date.now(), editionAt: now.at, label: now.label, segments: now.segments, seconds: ep.seconds, bytes: ep.buf.length, ext: ep.ext, chapters: ep.chapters };
      flushPodcast();
      return { ...ep, fresh: true };
    })().finally(() => freezing.delete(slot)));
  }
  const made = await freezing.get(slot);
  return made && feedOf(key).days[date]?.v === v ? made : null;
}

/** Chapter marks for a fixed episode (the Podcasting 2.0 JSON chapters format), or null. */
export function podcastChapters({ who, profile, date, v }) {
  if (!podcastAvailable() || !DATE.test(date)) return null;
  profile = forPodcast(profile);
  const feed = feedOf(feedKey(who, profile));
  tidy(feed);
  const entry = feed.days[date];
  if (!entry || entry.v !== v) return null;
  const titles = entry.segments.map((s) => s.title);
  return {
    version: '1.2.0',
    title: `${BRAND.edition}: ${entry.label}`,
    chapters: (entry.chapters || []).map((c, i) => ({ startTime: c.start, title: titles[i] || c.title || '' })).filter((c) => c.title),
  };
}

/** Test helper. */
export function resetPodcast() { db = shape(); freezing.clear(); }
