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
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { LIBRARY } from './policy.js';
import { lead } from './verify.js';
import { llmEnabled } from './llm.js';
import { meter } from './meter.js';
import { deleteAudio, pruneAudio } from './tts.js';
import { tagsOf } from './tags.js';

const FILE = path.join(DATA_DIR, 'library.json');
// Bump when the way stories are WRITTEN changes (new excerpting, new prompt). Stored text from an
// older writer is redone once, quietly: the facts did not change, so readers see no "Updated" mark.
export const WRITER_VERSION = 5;
let db = { stories: {}, blocked: [] };
try { const saved = JSON.parse(readFileSync(FILE, 'utf8')); db = { stories: saved.stories || {}, blocked: saved.blocked || [] }; } catch { /* first run */ }

const inflight = new Map();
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
  return {
    status: c.status,
    independent: c.independent,
    conflicts: (c.conflicts || []).map((x) => `${x.unit}:${x.values.join('/')}`).join(','),
    lead: lead(c).url,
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
  return 'Lead report changed';
}

function present(r) {
  const fix = r.correction?.fields || {};
  return {
    ...r.body, ...fix,
    version: r.version, firstSeenAt: r.firstSeenAt, updatedAt: r.body.generatedAt, tags: r.tags,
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
  const p = generate().then((body) => {
    // Same facts, new text (writer upgrade or an AI retry): not a new version of the story.
    const sameFacts = r.material === material && r.version > 0;
    const reason = sameFacts ? null : changeReason(r.facts, facts);
    if (!sameFacts) r.version++;
    r.facts = facts;
    r.material = material;
    r.writer = WRITER_VERSION;
    r.body = { headline: body.headline, summary: body.summary, article: body.article || body.summary, takeaways: body.takeaways || [], generatedBy: body.generatedBy, excerptOf: body.excerptOf || null, generatedAt: Date.now() };
    r.tags = tagsOf(c);
    if (reason) r.history = [...r.history, { version: r.version, at: r.body.generatedAt, reason }].slice(-LIBRARY.historyKept);
    else r.narration = null; // the spoken script follows the text
    meter.generated(c.id);
    touch();
    return present(r);
  }).finally(() => inflight.delete(key));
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
  const key = 'n|' + story.id + '|' + r.version + '|' + textAt;
  if (inflight.has(key)) { meter.cache('narration', true); return inflight.get(key); }
  meter.cache('narration', false);
  const p = generate().then((out) => {
    // If the text was rewritten while this script was being written, the script is for the old text: don't keep it.
    if ((r.body?.generatedAt || 0) === textAt) { r.narration = { text: out.text, generatedBy: out.generatedBy, version: r.version, textAt, generatedAt: Date.now() }; touch(); }
    return out.text;
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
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
function drop(id) {
  const r = db.stories[id];
  if (!r) return 0;
  r.audio.forEach(deleteAudio);
  delete db.stories[id];
  return r.audio.length;
}

/** An editor's correction. The fixed text replaces the generated text and readers see the note. */
export function correctStory(id, { headline, summary, article, note }) {
  const r = db.stories[id];
  if (!r || !r.body) return null;
  const fields = Object.fromEntries(Object.entries({ headline, summary, article }).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => [k, v.trim()]));
  if (fields.summary && !fields.article) fields.article = fields.summary;
  r.correction = { at: Date.now(), note: String(note || 'This story has been corrected.').slice(0, 400), fields };
  r.version++;
  r.history = [...r.history, { version: r.version, at: r.correction.at, reason: 'Correction: ' + r.correction.note }].slice(-LIBRARY.historyKept);
  r.narration = null; // the spoken version must be redone from the corrected text
  r.audio.forEach(deleteAudio);
  r.audio = [];
  flushLibrary();
  return present(r);
}

export function removeStory(id) {
  const had = !!db.stories[id];
  drop(id);
  flushLibrary();
  return had;
}

/**
 * Publisher-level removal: delete everything that came only from this publisher, force a
 * rewrite of stories it contributed to, and block it from being ingested again.
 */
export function removePublisher(group, { block = true } = {}) {
  let removed = 0, rewritten = 0;
  for (const r of Object.values(db.stories)) {
    if (!r.groups?.includes(group)) continue;
    if (r.groups.length === 1) { drop(r.id); removed++; }
    else { r.groups = r.groups.filter((g) => g !== group); r.material = null; r.narration = null; r.audio.forEach(deleteAudio); r.audio = []; rewritten++; }
  }
  if (block && !db.blocked.includes(group)) db.blocked.push(group);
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
  };
}
export function listStories() {
  return Object.values(db.stories).filter((r) => r.body).sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .map((r) => ({ id: r.id, version: r.version, headline: r.correction?.fields?.headline || r.body.headline, groups: r.groups, impressions: r.impressions, corrected: !!r.correction, lastSeenAt: r.lastSeenAt }));
}

/** Test helper. */
export function resetLibrary() { db = { stories: {}, blocked: [] }; inflight.clear(); }
export function reloadLibraryFromDisk() { flushLibrary(); const saved = JSON.parse(readFileSync(FILE, 'utf8')); db = { stories: saved.stories || {}, blocked: saved.blocked || [] }; inflight.clear(); }
