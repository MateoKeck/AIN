// The shared content library: the centralized newsroom's memory.
//
// Every distinct story is written ONCE (article, summary, takeaways, narration script) and
// reused for every reader, every format and every later edition, until the facts change.
// Stored as one small JSON file on disk: no database, survives restarts.
//
//   - story-level deduplication  : one record per story id
//   - versioning                 : a new version only when the facts materially change
//   - corrections                : an editor's fix overrides generated text and is shown to readers
//   - expiration                 : stories and their audio are deleted after a retention period
//   - publisher removal          : one call removes a publisher's content everywhere
//   - story removal              : a removed story stays removed (it is remembered, with its reports' addresses)
import crypto from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { LIBRARY } from './policy.js';
import { lead } from './verify.js';
import { llmEnabled } from './llm.js';
import { meter } from './meter.js';
import { deleteAudio, pruneAudio } from './tts.js';
import { tagsOf } from './tags.js';
import { tick, seen } from './clock.js';

const FILE = path.join(DATA_DIR, 'library.json');
// Bump when the way stories are WRITTEN changes (new excerpting, new prompt). Stored text from an
// older writer is redone once, quietly: the facts did not change, so readers see no "Updated" mark.
export const WRITER_VERSION = 6;
// removed: story id -> { at, urls } for stories an editor took down. Their reports are never clustered again.
// log: the public record of what editors changed: corrections, corrections lifted, removals. See correctionsLog.
const shape = (saved = {}) => ({ stories: saved.stories || {}, blocked: saved.blocked || [], removed: saved.removed || {}, log: Array.isArray(saved.log) ? saved.log : [] });
let db = shape();
try { db = shape(JSON.parse(readFileSync(FILE, 'utf8'))); } catch { /* first run */ }
// Texts stamped before a restart stay earlier than everything stamped after it (see clock.js).
const carryOn = () => { for (const r of Object.values(db.stories)) seen(r?.textAt, r?.body?.generatedAt, r?.correction?.at); };
carryOn();

const inflight = new Map();
const turns = new Map(); // story id -> number of the newest write in progress
const lastStored = new Map(); // story id -> number of the newest write that was stored
let turnSeq = 0;
let timer = null;
function touch() { if (!timer) { timer = setTimeout(flushLibrary, 2000); timer.unref?.(); } }
export function flushLibrary() {
  clearTimeout(timer);
  timer = null;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE + '.tmp', JSON.stringify(db));
    renameSync(FILE + '.tmp', FILE);
  } catch (e) { console.warn('[library] could not save:', e.message); }
}
process.once('exit', () => { if (timer) flushLibrary(); });

// ---- what counts as "the facts changed" ----------------------------------------
/** The facts a story's text was written from. Text is regenerated only when these change. */
export function factsOf(c) {
  const l = lead(c);
  return {
    status: c.status,
    independent: c.independent,
    conflicts: (c.conflicts || []).map((x) => `${x.unit}:${x.values.join('/')}`).join(','),
    lead: l.url,
    // The words themselves: a publisher that revises its report in place (same address) is a change too.
    text: crypto.createHash('sha1').update(`${l.title}\n${l.summary || ''}\n${l.body || ''}`.replace(/\s+/g, ' ')).digest('base64url').slice(0, 12),
    groups: [...new Set(c.articles.map((a) => a.sourceGroup))].sort(),
  };
}
const STATUS_WORDS = { confirmed: 'confirmed', developing: 'developing', official: 'direct from source', analysis: 'analysis' };
function changeReason(before, after) {
  if (!before) return 'First published';
  if (before.status !== after.status) return `Status changed from ${STATUS_WORDS[before.status] || before.status} to ${STATUS_WORDS[after.status] || after.status}`;
  if (before.independent !== after.independent) return `Now reported by ${after.independent} independent ${after.independent === 1 ? 'source' : 'sources'} (was ${before.independent})`;
  if (before.conflicts !== after.conflicts) return after.conflicts ? 'Sources now disagree on key figures' : 'Sources now agree on key figures';
  if (before.groups.join() !== after.groups.join()) return 'Sources changed';
  if (before.lead === after.lead) return 'The lead report was revised by its publisher';
  return 'Lead report changed';
}

// When the text readers are shown was last put together here: written, rewritten, corrected by
// an editor, or a correction lifted. Each of those gets a reading of the server's clock all to
// itself (clock.js), so two saved copies of one story can always be told apart, and a removal,
// stamped by the same clock, is always later than the text it removed (see `asOf` in sync.js).
// Records from before this was kept answer with the times they do have.
const textStamp = (r) => r.textAt || Math.max(r.body?.generatedAt || 0, r.correction?.at || 0);
const restamp = (r) => { r.textAt = tick(); };

function present(r) {
  const fix = r.correction?.fields || {};
  // Key points and the "excerpt of" credit were drawn from the text that was corrected: they go with it.
  const retold = fix.summary || fix.article ? { takeaways: [], excerptOf: null } : null;
  return {
    ...r.body, ...fix, ...retold,
    version: r.version, firstSeenAt: r.firstSeenAt, updatedAt: r.body.generatedAt, asOf: textStamp(r), tags: r.tags,
    history: r.history.slice(-3),
    correction: r.correction ? { at: r.correction.at, note: r.correction.note } : null,
  };
}

/**
 * The written story for a cluster. Returns the stored version when the facts are unchanged
 * (free), otherwise calls `generate` once, even if many readers ask at the same moment.
 */
export function bodyFor(c, generate, now = Date.now()) {
  const facts = factsOf(c);
  const material = JSON.stringify(facts);
  let r = db.stories[c.id];
  if (!r) r = db.stories[c.id] = { id: c.id, version: 0, firstSeenAt: now, lastSeenAt: now, facts: null, material: null, body: null, narration: null, audio: [], history: [], correction: null, tags: null, groups: facts.groups, impressions: 0 };
  r.lastSeenAt = now;
  r.groups = facts.groups;
  const b = r.body;
  // An extractive (non-AI) body is upgraded once a model is available, but not retried constantly.
  const current = r.writer === WRITER_VERSION;
  const usable = b && current && r.material === material && (b.generatedBy === 'claude' || !llmEnabled() || now - b.generatedAt < LIBRARY.retryFailedAfterMs);
  if (usable) { meter.cache('story', true); touch(); return Promise.resolve(present(r)); }
  const key = c.id + '|' + material;
  if (inflight.has(key)) { meter.cache('story', true); return inflight.get(key); }
  meter.cache('story', false);
  const turn = ++turnSeq; // never reused, so a finished write can forget its entry without an older one mistaking itself for the newest
  turns.set(c.id, turn);
  const p = generate().then((body) => {
    // A newer write for this story began while this one was running (its facts moved again):
    // the newer one decides what is stored, so an older answer can never overwrite it.
    if ((turns.get(c.id) !== turn || (lastStored.get(c.id) || 0) > turn) && r.body) return present(r);
    lastStored.set(c.id, turn);
    if (lastStored.size > 5000) lastStored.delete(lastStored.keys().next().value);
    // Same facts, new text (writer upgrade or an AI retry): not a new version of the story.
    // Records written before the text itself was tracked compare on everything else.
    const rest = (f) => JSON.stringify({ ...f, text: undefined });
    const sameFacts = r.version > 0 && (r.material === material || (r.facts && r.facts.text === undefined && rest(r.facts) === rest(facts)));
    const reason = sameFacts ? null : changeReason(r.facts, facts);
    if (!sameFacts) r.version++;
    r.facts = facts;
    r.material = material;
    r.writer = WRITER_VERSION;
    restamp(r); // a new text, even when an editor's correction still covers part of it
    r.body = { headline: body.headline, summary: body.summary, article: body.article || body.summary, takeaways: body.takeaways || [], generatedBy: body.generatedBy, excerptOf: body.excerptOf || null, generatedAt: Date.now() };
    r.tags = tagsOf(c);
    if (reason) r.history = [...r.history, { version: r.version, at: r.body.generatedAt, reason }].slice(-LIBRARY.historyKept);
    else r.narration = null; // the spoken script follows the text
    meter.generated(c.id);
    touch();
    return present(r);
  }).finally(() => { inflight.delete(key); if (turns.get(c.id) === turn) turns.delete(c.id); });
  inflight.set(key, p);
  return p;
}

/** The spoken script for a story, written once per story version. */
export function narrationFor(story, generate) {
  const r = db.stories[story.id];
  if (!r) return generate().then((n) => n.text);
  const n = r.narration;
  // A script belongs to one revision of the text. The version only changes when the facts do, so
  // a same-facts rewrite is told apart by the time the text was written.
  const textAt = r.body?.generatedAt || 0;
  const usable = n && n.version === r.version && (n.textAt ?? textAt) === textAt && (n.generatedBy === 'claude' || !llmEnabled() || Date.now() - n.generatedAt < LIBRARY.retryFailedAfterMs);
  if (usable) { meter.cache('narration', true); return Promise.resolve(n.text); }
  const version = r.version;
  const key = 'n|' + story.id + '|' + version + '|' + textAt;
  if (inflight.has(key)) { meter.cache('narration', true); return inflight.get(key); }
  meter.cache('narration', false);
  const p = generate().then((out) => {
    // If the text was rewritten while this script was being written, the script is for the old text: don't keep it.
    // The same goes for a correction made meanwhile (it raises the version): the script must be redone from the corrected text.
    if ((r.body?.generatedAt || 0) === textAt && r.version === version) { r.narration = { text: out.text, generatedBy: out.generatedBy, version, textAt, generatedAt: Date.now() }; touch(); }
    return out.text;
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/**
 * The deeper briefing for a story (see explore.js), written once per revision of its text and
 * kept with it. Resolves to null when it could not be written; that is remembered too, so a
 * rejected briefing is not paid for again on every request.
 *
 * `story` is the revision the reader is being shown and `c` the cluster the briefing is written
 * from. A briefing is read from the record, kept in it and handed back only while the record is
 * still at that revision and still rests on those facts. If it has moved on (a newer write, an
 * editor's correction, before this call or while the model was writing), the answer is null:
 * the page stands without a briefing, and the next request writes one from the newer facts.
 */
export function depthFor(story, c, generate, { basis = '', now = Date.now() } = {}) {
  const r = Object.hasOwn(db.stories, story.id) ? db.stories[story.id] : null;
  // No record: the story was removed while it was being written. A removed story gets no briefing.
  if (!r || !r.body) return Promise.resolve(null);
  const material = JSON.stringify(factsOf(c));
  const textAt = r.body.generatedAt || 0;
  const version = r.version;
  const current = () => db.stories[story.id] === r && r.version === version && (r.body?.generatedAt || 0) === textAt && r.material === material && !r.correction;
  if (version !== story.version || !current()) return Promise.resolve(null);
  // `basis` stands for everything the briefing is written from (every report's text, not only the
  // lead's, which is all the story's own facts track): a kept briefing is used only for the same basis.
  const d = r.depth;
  if (d && d.version === version && d.textAt === textAt && (d.basis || '') === basis && (d.value || now - d.generatedAt < LIBRARY.retryFailedAfterMs)) { meter.cache('depth', true); return Promise.resolve(d.value); }
  const key = 'd|' + story.id + '|' + version + '|' + textAt + '|' + basis;
  if (inflight.has(key)) { meter.cache('depth', true); return inflight.get(key); }
  meter.cache('depth', false);
  const p = generate()
    .catch((e) => { console.warn(`[library] deeper briefing rejected for ${story.id}: ${e.message}`); return null; })
    .then((value) => {
      // The text it was written for is no longer the text: it is neither kept nor shown.
      if (!current()) return null;
      r.depth = { value, version, textAt, basis, generatedAt: Date.now() };
      touch();
      return value;
    }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Whether the library still holds this story at the revision given, with no correction on it. */
export function atRevision(story) {
  const r = Object.hasOwn(db.stories, story.id) ? db.stories[story.id] : null;
  return !!r && r.version === story.version && !r.correction;
}

/** Remember which audio files belong to a story so they can be deleted with it. */
export function linkAudio(storyId, audioId) {
  const r = db.stories[storyId];
  if (r && !r.audio.includes(audioId)) { r.audio = [...r.audio, audioId].slice(-6); touch(); }
}

export function countImpressions(ids) {
  for (const id of ids) if (db.stories[id]) db.stories[id].impressions++;
  touch();
}

// ---- editorial control ------------------------------------------------------------
// Told whenever stories are taken down (by an editor, or with their publisher), so copies held
// elsewhere, such as readers' synced saved lists, go too.
const withdrawnListeners = [];
export function onWithdrawn(fn) { withdrawnListeners.push(fn); }
function withdrawn(ids) { if (ids.length) for (const fn of withdrawnListeners) { try { fn(ids); } catch (e) { console.warn('[library] withdrawal listener failed:', e.message); } } }
function drop(id) {
  const r = db.stories[id];
  if (!r) return 0;
  deleteAudio(r.audio);
  delete db.stories[id];
  return r.audio.length;
}

/**
 * An editor's correction. The fixed text replaces the generated text and readers see the note.
 * It stays in force through later automatic rewrites (a person's fix outranks the machine) until
 * an editor lifts it with { clear: true }.
 */
export function correctStory(id, { headline, summary, article, note, clear } = {}) {
  const r = db.stories[id];
  if (!r || !r.body) return null;
  if (clear) {
    if (!r.correction) return present(r);
    restamp(r); // the newsroom text is shown again: not the same text as the corrected one
    r.correction = null;
    r.version++;
    r.history = [...r.history, { version: r.version, at: Date.now(), reason: 'An editor lifted the correction; the newsroom text is shown again' }].slice(-LIBRARY.historyKept);
    r.narration = null;
    deleteAudio(r.audio);
    r.audio = [];
    record({ kind: 'lifted', id, headline: r.body.headline, note: 'An editor lifted an earlier correction; the newsroom text is shown again.' });
    flushLibrary();
    return present(r);
  }
  const fields = Object.fromEntries(Object.entries({ headline, summary, article }).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => [k, v.trim()]));
  if (fields.summary && !fields.article) fields.article = fields.summary;
  restamp(r); // a second correction to one story is a different text again
  // `rev`: which correction this is. Its entry on the public record carries the same, so the
  // record can say which correction is in force even when two were made in the same instant.
  r.correction = { at: Date.now(), rev: r.textAt, note: String(note || 'This story has been corrected.').slice(0, 400), fields };
  r.version++;
  r.history = [...r.history, { version: r.version, at: r.correction.at, reason: 'Correction: ' + r.correction.note }].slice(-LIBRARY.historyKept);
  r.narration = null; // the spoken version must be redone from the corrected text
  deleteAudio(r.audio);
  r.audio = [];
  record({ kind: 'correction', id, headline: fields.headline || r.body.headline, note: r.correction.note, at: r.correction.at, rev: r.correction.rev });
  flushLibrary();
  return present(r);
}

// ---- the public record of editors' changes -------------------------------------------
/**
 * Every correction, lifted correction and removal goes on a record readers can see. It is kept
 * apart from the stories so a correction stays on the record after the story has aged out.
 * A removed story's headline is never kept: the removal is recorded, what was removed is not.
 */
function record({ kind, id = null, headline = null, note = null, count = null, rev = null, at = Date.now() }) {
  db.log.push({ at, kind, ...(id ? { id } : {}), ...(headline ? { headline: String(headline).slice(0, 200) } : {}), ...(note ? { note: String(note).slice(0, 400) } : {}), ...(count != null ? { count } : {}), ...(rev != null ? { rev } : {}) });
  if (db.log.length > LIBRARY.correctionsKept) db.log = db.log.slice(-LIBRARY.correctionsKept);
}
/** A story taken down takes its entries with it; `blank` keeps the entries but not the headline (it may be the removed publisher's wording). */
function unrecord(id, { blank = false } = {}) {
  if (blank) db.log = db.log.map((e) => (e.id === id && e.headline ? (({ headline, ...rest }) => rest)(e) : e));
  else db.log = db.log.filter((e) => e.id !== id);
}
/** Newest first. `headline` is the story's current one while the library still holds it. */
export function correctionsLog(now = Date.now()) {
  const cutoff = now - LIBRARY.correctionsDays * 86400000;
  return [...db.log].filter((e) => e.at >= cutoff).sort((a, b) => b.at - a.at).map((e) => {
    const r = e.id && Object.hasOwn(db.stories, e.id) ? db.stories[e.id] : null;
    // Which correction a story carries now goes by the correction itself (`rev`), not by the
    // clock: two made within one millisecond are still two. Older records have only the time.
    const mine = (c) => (c.rev != null ? e.rev === c.rev : c.at === e.at);
    return { at: e.at, kind: e.kind, id: e.id || null, headline: r?.body ? present(r).headline : e.headline || null, note: e.note || null, count: e.count ?? null, inForce: e.kind === 'correction' ? !!r?.correction && mine(r.correction) : null };
  });
}

/**
 * Take one story down for good. The library copy and its audio go at once, and the story is
 * remembered as removed (with the addresses of its reports) so the next refresh cannot bring it
 * back under the same or a new id. `exists` says the story is live even if never written here.
 */
export function removeStory(id, { urls = [], exists = false, now = Date.now(), until = null } = {}) {
  const had = !!db.stories[id] || exists || urls.length > 0;
  // Kept so an editor looking at the list of removals can tell which story each one was.
  const r = db.stories[id];
  const title = String(r?.correction?.fields?.headline || r?.body?.headline || '').slice(0, 200);
  drop(id);
  // `until`: when the removal lapses by itself (a daily data story keeps the same id every day, so
  // taking down today's must not silence the rest of the week). Otherwise the retention period applies.
  if (had) {
    db.removed[id] = { at: now, urls: [...new Set(urls)].slice(0, MAX_REMOVED_URLS), ...(until ? { until } : {}), ...(title ? { title } : {}) };
    unrecord(id);
    record({ kind: 'removed', at: now, note: 'An editor removed a story.' });
    withdrawn([id]);
  }
  flushLibrary();
  return had;
}
const MAX_REMOVED_URLS = 200;
const lapsed = (x, now) => (x.until ? x.until <= now : false);
export const isRemoved = (id, now = Date.now()) => Object.hasOwn(db.removed, id) && !lapsed(db.removed[id], now);
/**
 * Reports that were clustered with a removed story's reports belong to that removal from now on.
 * Without this the story would come back, under a new id, as soon as the original reports aged
 * out of their feeds and only the later ones were left.
 */
export function extendRemoval(urls) {
  // Every removal the cluster touches, not just the first: restoring one of them must not let
  // go of reports that another still covers.
  let changed = false;
  for (const target of Object.values(db.removed)) {
    const have = new Set(target.urls || []);
    if (!urls.some((u) => have.has(u))) continue;
    const joining = urls.filter((u) => !have.has(u));
    if (!joining.length) continue; // compared by content: at the cap the length alone says nothing
    target.urls = [...have, ...joining].slice(-MAX_REMOVED_URLS);
    changed = true;
  }
  if (changed) touch();
  return changed;
}
/** Addresses of every report that belonged to a removed story. */
export const removedUrls = () => new Set(Object.values(db.removed).flatMap((x) => x.urls || []));
export const removedStories = () => Object.entries(db.removed).map(([id, x]) => ({ id, at: x.at, reports: (x.urls || []).length, title: x.title || null, until: x.until || null }));
/** Undo a removal: the story may appear again from the next refresh. */
export function restoreStory(id) {
  const had = isRemoved(id);
  delete db.removed[id];
  flushLibrary();
  return had;
}

/**
 * Publisher-level removal: delete everything that came only from this publisher, force a
 * rewrite of stories it contributed to, and block it from being ingested again.
 */
export function removePublisher(group, { block = true } = {}) {
  let removed = 0, rewritten = 0;
  const ids = [];
  for (const r of Object.values(db.stories)) {
    if (!r.groups?.includes(group)) continue;
    ids.push(r.id); // a saved copy of a shared story may still carry this publisher's words and link
    if (r.groups.length === 1) { drop(r.id); unrecord(r.id); removed++; }
    else { r.groups = r.groups.filter((g) => g !== group); r.material = null; r.narration = null; deleteAudio(r.audio); r.audio = []; unrecord(r.id, { blank: true }); rewritten++; }
  }
  withdrawn(ids);
  if (block && !db.blocked.includes(group)) db.blocked.push(group);
  // An editor's decision goes on the record; routine licence upkeep (block: false) does not.
  if (block) record({ kind: 'publisher', note: 'An editor removed a publisher and the stories that relied on it alone.', count: removed });
  flushLibrary();
  return { group, storiesRemoved: removed, storiesToRewrite: rewritten, blocked: block };
}
export const isBlocked = (group) => db.blocked.includes(group);
export const blockedPublishers = () => [...db.blocked];
export function unblockPublisher(group) { db.blocked = db.blocked.filter((g) => g !== group); flushLibrary(); }

/** Housekeeping after each ingest: enforce permissions and retention. */
export function maintain({ allowedGroups, now = Date.now() } = {}) {
  let expired = 0, unlicensed = 0;
  if (allowedGroups) {
    const gone = new Set(Object.values(db.stories).flatMap((r) => r.groups || []).filter((g) => !allowedGroups.has(g)));
    for (const g of gone) { const out = removePublisher(g, { block: false }); unlicensed += out.storiesRemoved + out.storiesToRewrite; }
  }
  const cutoff = now - LIBRARY.retentionDays * 86400000;
  for (const r of Object.values(db.stories)) if (r.lastSeenAt < cutoff) { drop(r.id); expired++; }
  // A removal is remembered for as long as a story could still be in any feed, then forgotten.
  for (const [id, x] of Object.entries(db.removed)) if (x.at < cutoff || lapsed(x, now)) { delete db.removed[id]; expired++; }
  const kept = db.log.filter((e) => e.at >= now - LIBRARY.correctionsDays * 86400000);
  if (kept.length !== db.log.length) { db.log = kept; expired++; }
  const ids = Object.keys(db.stories);
  if (ids.length > LIBRARY.maxStories) ids.sort((a, b) => db.stories[a].lastSeenAt - db.stories[b].lastSeenAt).slice(0, ids.length - LIBRARY.maxStories).forEach((id) => { drop(id); expired++; });
  const audioDeleted = pruneAudio(LIBRARY.audioRetentionDays * 86400000, now);
  if (expired || unlicensed) touch();
  return { expired, unlicensed, audioDeleted };
}

export function libraryStats() {
  const all = Object.values(db.stories);
  return {
    stories: all.length,
    written: all.filter((r) => r.body).length,
    narrated: all.filter((r) => r.narration).length,
    aiWritten: all.filter((r) => r.body?.generatedBy === 'claude').length,
    updatedStories: all.filter((r) => r.version > 1).length,
    corrected: all.filter((r) => r.correction).length,
    impressions: all.reduce((s, r) => s + (r.impressions || 0), 0),
    blockedPublishers: db.blocked,
    removedStories: Object.keys(db.removed).length,
  };
}
export function listStories() {
  return Object.values(db.stories).filter((r) => r.body).sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .map((r) => ({ id: r.id, version: r.version, headline: r.correction?.fields?.headline || r.body.headline, groups: r.groups, impressions: r.impressions, corrected: !!r.correction, lastSeenAt: r.lastSeenAt }));
}
/** Everything an editor needs to see before correcting one story: the text readers get now, and its record. */
export function storyDetail(id) {
  const r = Object.hasOwn(db.stories, id) ? db.stories[id] : null;
  if (!r || !r.body) return null;
  const shown = present(r);
  return {
    id: r.id, version: r.version, headline: shown.headline, summary: shown.summary, article: shown.article,
    newsroom: { headline: r.body.headline, summary: r.body.summary }, // what the newsroom wrote, under any correction
    writtenBy: r.body.generatedBy, groups: r.groups || [], impressions: r.impressions || 0,
    firstSeenAt: r.firstSeenAt, lastSeenAt: r.lastSeenAt, correction: r.correction ? { at: r.correction.at, note: r.correction.note, fields: Object.keys(r.correction.fields || {}) } : null,
    history: r.history,
  };
}

/** Test helper. */
export function resetLibrary() { db = shape(); inflight.clear(); turns.clear(); lastStored.clear(); }
export function reloadLibraryFromDisk() { flushLibrary(); db = shape(JSON.parse(readFileSync(FILE, 'utf8'))); carryOn(); inflight.clear(); turns.clear(); }
