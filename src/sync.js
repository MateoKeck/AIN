// Opt-in: one reader's settings and saved stories kept in step across their own devices.
//
// Off until the reader switches it on. What is kept is exactly what they asked to carry over:
// their settings and the stories they saved. What they read, heard or watched is never sent
// here; that stays on each device. Stopping deletes the copy, and every other device of theirs
// is told to stop at its next visit.
//
// There is no account: the copy belongs to whoever signed in, which is one invited person
// (their invite id) or the owner's own code. With no sign-in configured there is nobody to
// keep a copy for, so sync is not offered.
//
// A device sends what it has and gets back the merged result, so a visit is one request and
// two devices changing things at once cannot lose either change:
//   settings   the more recently changed set wins, whole
//   saved      kept if either device has it, unless it was removed after it was saved
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { STORY_ID } from './editions.js';
import { onWithdrawn, onLive } from './library.js';
import { inviteActive, invitesLoaded } from './invites.js';

const FILE = path.join(DATA_DIR, 'sync.json');
export const SYNC = {
  maxReaders: 600,
  maxSaved: 100,          // saved stories kept per reader, newest first
  maxEntryChars: 6000,    // one saved story, as stored
  goneDays: 30,           // how long "this was removed" is remembered, so another device does not bring it back
  maxGone: 300,
  maxBodyBytes: 400000,   // one request: about 100 saved stories with room to spare
  maxHeld: 1000,          // stories a device has but did not send ([id, asOf] each), checked against editors' removals only
  maxWithdrawn: 5000,     // editors' removals remembered one by one, in each of the two lists; never forgotten by age (see pruneSync for what happens beyond this)
  retryMs: 5000,          // a save that failed is tried again after this long
};
const WORD = /^[a-z][a-z-]{0,19}$/;

// readers: one copy per reader. withdrawn: stories an editor removed (id -> when), kept apart
// from any reader's copy so the removal holds for every device, whenever it next visits.
// before: stories that were removed and are published again (id -> when they were removed):
// a copy of the text as it was by then is still refused, a save of the new text is not.
// floor: removals up to this time are no longer listed one by one (there were more than
// maxWithdrawn), so a copy of a text that old is not taken from a device any more.
// All three are the server's own times, and are compared with the server's stamp on a copy.
const empty = () => ({ readers: {}, withdrawn: {}, before: {}, floor: 0 });
let db = empty();
const plain = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const whole = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
/** One reader's entry as read from disk: a stop marker, or a copy with every field the code relies on. Anything else is dropped. */
function readerFrom(d) {
  if (!plain(d)) return null;
  // A stop marker has a real time. Zero (or less) is not one: read as a marker it would pass for a copy with nothing in it.
  if (Number.isFinite(d.stoppedAt) && d.stoppedAt > 0) return { stoppedAt: d.stoppedAt };
  if (!plain(d.saved) || !plain(d.gone)) return null;
  return {
    at: whole(d.at), prefs: plain(d.prefs) ? d.prefs : null, prefsAt: whole(d.prefsAt),
    saved: Object.fromEntries(Object.entries(d.saved).filter(([id, e]) => STORY_ID.test(id) && plain(e) && e.id === id && Number.isFinite(e.savedAt))),
    gone: Object.fromEntries(Object.entries(d.gone).filter(([id, at]) => STORY_ID.test(id) && Number.isFinite(at))),
  };
}
/** The file's contents as the shape the code relies on. A root that is not an object is refused (null). */
function shape(saved) {
  if (!plain(saved)) return null;
  const readers = plain(saved.readers) ? Object.entries(saved.readers).map(([k, d]) => [k, READER.test(k) ? readerFrom(d) : null]).filter(([, d]) => d) : [];
  const times = (o) => Object.fromEntries(plain(o) ? Object.entries(o).filter(([id, at]) => STORY_ID.test(id) && Number.isFinite(at)) : []);
  return { readers: Object.fromEntries(readers), withdrawn: times(saved.withdrawn), before: times(saved.before), floor: whole(saved.floor) };
}
// Only a missing file is a first run. One that is there but cannot be read or understood is
// set aside under another name, never written over: it may hold every reader's copy and every
// stop marker. If it cannot even be set aside, nothing is saved until someone has looked at it.
let blocked = false;
function loadFrom(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return empty(); return setAside(file, e.message); }
  let parsed = null;
  try { parsed = shape(JSON.parse(text)); } catch { /* not JSON */ }
  return parsed || setAside(file, 'it is not a sync file');
}
function setAside(file, why) {
  const kept = `${file}.bad-${Date.now()}`;
  try { renameSync(file, kept); console.warn(`[sync] could not use ${file} (${why}). It was kept as ${kept}; sync starts empty.`); }
  catch (e) { blocked = true; console.warn(`[sync] could not use ${file} (${why}) and could not set it aside (${e.message}). Nothing will be saved over it: fix or remove the file and restart.`); }
  return empty();
}
const READER = /^(owner|[a-f0-9]{10})$/;
db = loadFrom(FILE);
let timer = null;
let write = (file, data) => { writeFileSync(file + '.tmp', data, { mode: 0o600 }); renameSync(file + '.tmp', file); };
function touch(ms = 2000) { if (!timer) { timer = setTimeout(flushSync, ms); timer.unref?.(); } }
/**
 * Write the copy to disk now. If that fails, what is in memory is still what will be written:
 * it is tried again shortly, and again, until it succeeds. Returns whether this attempt did.
 */
export function flushSync() {
  clearTimeout(timer);
  timer = null;
  if (blocked) return false; // an unreadable file is still in the way (see loadFrom)
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    write(FILE, JSON.stringify(db));
    return true;
  } catch (e) {
    console.warn('[sync] could not save, will try again:', e.message);
    touch(SYNC.retryMs);
    return false;
  }
}
/** A deletion is only done once it is on disk: otherwise a restart would bring the copy back. */
function flushOrFail(what) {
  if (flushSync()) return;
  throw Object.assign(new Error(`${what}, but it could not be written to disk yet. It will be tried again; until it succeeds, a restart could restore the old copy.`), { code: 'STORAGE' });
}
process.once('exit', () => { if (timer) flushSync(); });

// ---- what a device may send ------------------------------------------------------------------
/** Settings, field by field. Anything unknown or out of range is dropped, not stored. The colour theme stays per device. */
function cleanPrefs(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const out = {};
  if (Array.isArray(p.topics)) out.topics = [...new Set(p.topics.filter((t) => typeof t === 'string' && WORD.test(t)))].slice(0, 24);
  if (Array.isArray(p.interests)) out.interests = [...new Set(p.interests.filter((t) => typeof t === 'string').map((t) => t.trim().slice(0, 40)).filter((t) => t.length >= 3))].slice(0, 12);
  if (Array.isArray(p.mutes)) out.mutes = [...new Set(p.mutes.filter((t) => typeof t === 'string').map((t) => t.trim().slice(0, 40)).filter((t) => t.length >= 3))].slice(0, 12);
  if (typeof p.described === 'string') out.described = p.described.slice(0, 600);
  for (const k of ['general', 'visual', 'length']) if (typeof p[k] === 'string' && WORD.test(p[k])) out[k] = p[k];
  if (Number.isInteger(p.count) && p.count >= 5 && p.count <= 20) out.count = p.count;
  for (const k of ['autoplay', 'skipSeen', 'onboarded']) if (typeof p[k] === 'boolean') out[k] = p[k];
  if (typeof p.speed === 'number' && p.speed >= 0.5 && p.speed <= 3) out.speed = p.speed;
  return out.topics?.length ? out : null; // settings without a single topic are not settings
}

const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
/** One saved story: the fields the app shows in the Saved list, and nothing else. */
/**
 * Which text a saved copy is: the server's own time for it (`updatedAt` of the story as it was
 * served), sent back with the copy. Editors' removals are compared with this, never with the
 * device's clock. A copy without one cannot be shown to be newer than anything: it counts as oldest.
 */
const stampOf = (asOf, now) => (Number.isFinite(asOf) && asOf > 0 ? Math.min(Math.floor(asOf), now) : 0);
function cleanSaved(e, now) {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !STORY_ID.test(e.id) || typeof e.headline !== 'string' || !e.headline.trim() || !Number.isFinite(e.savedAt)) return null;
  const out = {
    id: e.id, headline: text(e.headline, 300), summary: text(e.summary, 1500),
    topics: Array.isArray(e.topics) ? e.topics.filter((t) => typeof t === 'string' && WORD.test(t)).slice(0, 6) : [],
    status: typeof e.status === 'string' && WORD.test(e.status) ? e.status : 'developing',
    leadSource: text(e.leadSource, 120) || null,
    independentSources: Number.isInteger(e.independentSources) && e.independentSources >= 0 && e.independentSources < 1000 ? e.independentSources : 0,
    citations: Array.isArray(e.citations) ? e.citations.filter((c) => c && typeof c === 'object' && typeof c.source === 'string' && typeof c.url === 'string' && /^https?:\/\//i.test(c.url)).slice(0, 12).map((c) => ({ source: c.source.slice(0, 120), url: c.url.slice(0, 600) })) : [],
    savedAt: Math.min(Math.max(0, Math.floor(e.savedAt)), now),
    asOf: stampOf(e.asOf, now),
  };
  return JSON.stringify(out).length <= SYNC.maxEntryChars ? out : null;
}

function cleanGone(g, now) {
  const out = {};
  if (!g || typeof g !== 'object' || Array.isArray(g)) return out;
  for (const [id, at] of Object.entries(g).slice(0, SYNC.maxGone * 2)) if (STORY_ID.test(id) && Number.isFinite(at) && at > 0) out[id] = Math.min(Math.floor(at), now);
  return out;
}

// ---- the copy --------------------------------------------------------------------------------
const blank = () => ({ at: 0, prefs: null, prefsAt: 0, saved: {}, gone: {} });
const has = (key) => Object.hasOwn(db.readers, key);
const view = (doc) => ({ prefs: doc.prefs, prefsAt: doc.prefsAt, saved: Object.values(doc.saved).sort((a, b) => b.savedAt - a.savedAt), gone: doc.gone, at: doc.at });

/** Whose copy this is: an invite id, or the owner's code. */
export const readerKey = (session) => (session?.invite ? session.invite : 'owner');

/** What is kept for this reader, or `{ on: false }`. Reading never creates a copy. */
export function syncRead(key) {
  const doc = has(key) ? db.readers[key] : null;
  return doc && !doc.stoppedAt ? { on: true, ...view(doc) } : { on: false };
}

/**
 * One visit from one device: merge what it has with what is kept, keep the result, return it.
 * `since` is when that device switched sync on; `enable` says the reader has just done so.
 * A device that was switched on before the reader stopped sync elsewhere is told to stop.
 */
export function syncMerge(key, incoming, now = Date.now()) {
  if (!READER.test(key)) throw Object.assign(new Error('no such reader'), { code: 'INVALID' });
  const body = incoming && typeof incoming === 'object' && !Array.isArray(incoming) ? incoming : {};
  pruneSync(now);
  let doc = has(key) ? db.readers[key] : null;
  if (doc?.stoppedAt) {
    const since = Number.isFinite(body.since) ? body.since : 0;
    if (body.enable !== true && since <= doc.stoppedAt) return { on: false, stopped: true };
    doc = null; // switched on again: a fresh copy
  }
  // No copy is ever started by a device that has not just been asked to: one that was switched on
  // long ago and comes back after the copy was stopped, forgotten or lost is told to stop, and
  // keeps what it has. Only the reader switching it on (again) uploads anything.
  if (!doc && body.enable !== true) return { on: false, stopped: true };
  if (!doc) {
    if (Object.keys(db.readers).filter((k) => !db.readers[k].stoppedAt).length >= SYNC.maxReaders) throw Object.assign(new Error('no room for another reader'), { code: 'FULL' });
    doc = blank();
  }
  const prefs = cleanPrefs(body.prefs);
  const prefsAt = Number.isFinite(body.prefsAt) ? Math.min(Math.max(0, Math.floor(body.prefsAt)), now) : 0;
  if (prefs && (!doc.prefs || prefsAt > doc.prefsAt)) { doc.prefs = prefs; doc.prefsAt = prefsAt; }

  const cutoff = now - SYNC.goneDays * 86400000;
  const gone = { ...doc.gone };
  for (const [id, at] of Object.entries(cleanGone(body.gone, now))) if (!(gone[id] >= at)) gone[id] = at;
  const saved = { ...doc.saved };
  const list = Array.isArray(body.saved) ? body.saved : [];
  // Stories the device has but that are not merged: any beyond what one request may carry, any
  // saved so long ago that an editor's removal of it may no longer be on record, and those the
  // device only named (`held`). They are checked against editors' removals, nothing else.
  const unmerged = new Map();
  // An editor's removal, named apart from the reader's own removals. Two cases: the story is
  // down now (any copy goes), or it was down and is published again (a copy of the text as it
  // was by then goes). Which text a copy is comes from the server's own stamp on it (`asOf`),
  // so none of this depends on the device's clock.
  const withdrawn = new Set();
  const editorial = (id, asOf) => Object.hasOwn(db.withdrawn, id) || db.before[id] >= asOf;
  // unmerged: id -> [asOf, savedAt or null]
  const mention = (id, asOf, savedAt) => { if (typeof id === 'string' && STORY_ID.test(id)) unmerged.set(id, [stampOf(asOf, now), Number.isFinite(savedAt) ? savedAt : null]); };
  for (const raw of list.slice(0, SYNC.maxSaved * 2)) {
    const e = cleanSaved(raw, now);
    if (!e) { if (plain(raw)) mention(raw.id, raw.asOf, raw.savedAt); continue; } // not storable (too big, no headline), but still checked against editors' removals
    if (editorial(e.id, e.asOf)) { withdrawn.add(e.id); continue; }
    if (db.floor > 0 && e.asOf <= db.floor && !Object.hasOwn(saved, e.id)) { unmerged.set(e.id, [e.asOf, e.savedAt]); continue; }
    if (!(saved[e.id]?.savedAt >= e.savedAt)) saved[e.id] = e;
  }
  for (const raw of list.slice(SYNC.maxSaved * 2)) if (plain(raw)) mention(raw.id, raw.asOf, raw.savedAt);
  // `held`: [id, asOf] for each story the device keeps but did not send.
  for (const h of Array.isArray(body.held) ? body.held.slice(0, SYNC.maxHeld) : []) if (Array.isArray(h)) mention(h[0], h[1], null);
  for (const [id, [asOf]] of unmerged) if (editorial(id, asOf)) { withdrawn.add(id); unmerged.delete(id); }
  for (const id of withdrawn) gone[id] = now;
  // Removed after it was saved: it stays removed. Saved again after it was removed: it stays saved.
  for (const id of Object.keys(saved)) if (gone[id] >= saved[id].savedAt) delete saved[id];
  // An editor's removal is not the reader's to undo: whenever the device saved it, and whether
  // or not this copy ever held it, the story is dropped and the device is told it is gone.
  for (const [id, e] of Object.entries(saved)) if (editorial(id, e.asOf || 0)) { delete saved[id]; gone[id] = now; withdrawn.add(id); }
  const newest = Object.values(saved).sort((a, b) => b.savedAt - a.savedAt);
  doc.saved = Object.fromEntries(newest.slice(0, SYNC.maxSaved).map((e) => [e.id, e]));
  // More than fit: the older ones are not kept here, and the device is told which. That covers
  // every story it sent that is neither carried nor removed, the unmerged ones included. (A
  // device keeps its own copy of anything that was not removed, whether or not it is named here.)
  const over = [...new Set([
    ...newest.slice(SYNC.maxSaved).map((e) => e.id),
    ...[...unmerged].filter(([id, [, savedAt]]) => !Object.hasOwn(doc.saved, id) && !(savedAt !== null && gone[id] >= savedAt)).map(([id]) => id),
  ])];
  doc.gone = Object.fromEntries(Object.entries(gone).filter(([, at]) => at >= cutoff).sort((a, b) => b[1] - a[1]).slice(0, SYNC.maxGone));
  doc.at = now;
  db.readers[key] = doc;
  touch();
  return { on: true, ...view(doc), ...(over.length ? { over } : {}), ...(withdrawn.size ? { withdrawn: [...withdrawn] } : {}) };
}

/**
 * The reader stopped: the copy is deleted now, and only the fact that it was stopped is kept, so
 * their other devices stop too. Throws (code STORAGE) if the deletion could not be written to
 * disk; it is then retried until it is.
 */
export function syncStop(key, now = Date.now()) {
  if (!has(key)) return false;
  db.readers[key] = { stoppedAt: now };
  flushOrFail('The copy was deleted');
  return true;
}

/** An invite was revoked: nothing of that person's is kept. Throws (code STORAGE) like syncStop. */
export function syncForget(key) {
  if (!has(key)) return false;
  delete db.readers[key];
  flushOrFail('The copy was deleted');
  return true;
}

/**
 * Copies that belong to an invite that is no longer active are deleted. Revoking an invite
 * does this at once (syncForget); this is the backstop for a deletion that never reached the
 * disk before a restart, so it does not depend on the invite being revoked a second time.
 */
export function forgetInactive(active = inviteActive, known = invitesLoaded()) {
  // If the invite list itself could not be read, every invite looks inactive. That is not a reason to delete anyone's copy.
  if (!known) return 0;
  let n = 0;
  for (const key of Object.keys(db.readers)) if (key !== 'owner' && !active(key)) { delete db.readers[key]; n++; }
  if (n) flushSync();
  return n;
}
forgetInactive();

/**
 * Stories an editor took down (or whose publisher was removed) leave every reader's saved list
 * here, and each of their devices drops its own copy at its next visit. The removal is also
 * remembered on its own, so a device that was offline, or a copy that never held the story,
 * cannot bring it back later (see syncMerge).
 */
export function withdrawSaved(ids, now = Date.now()) {
  let n = 0;
  for (const id of ids) if (STORY_ID.test(id)) db.withdrawn[id] = now;
  for (const doc of Object.values(db.readers)) {
    if (doc.stoppedAt) continue;
    for (const id of ids) if (Object.hasOwn(doc.saved, id)) { delete doc.saved[id]; doc.gone[id] = now; doc.at = now; n++; }
  }
  if (ids.length) { pruneSync(now); flushSync(); }
  return n;
}
onWithdrawn((ids) => withdrawSaved(ids));

/**
 * The newsroom is publishing these stories now. One that was withdrawn is no longer down: it
 * can be saved again. When it was removed is kept, so a copy saved before then (the text an
 * editor took down, or one that still carries a removed publisher's words) stays refused.
 */
export function publishedAgain(ids) {
  let n = 0;
  for (const id of ids) {
    if (!Object.hasOwn(db.withdrawn, id)) continue;
    db.before[id] = Math.max(db.before[id] || 0, db.withdrawn[id]);
    delete db.withdrawn[id];
    n++;
  }
  if (n) touch();
  return n;
}
onLive(publishedAgain);

/** Upkeep: a "stopped" marker has done its job once every device has had time to see it. */
export function pruneSync(now = Date.now()) {
  for (const [key, doc] of Object.entries(db.readers)) if (doc.stoppedAt && now - doc.stoppedAt > SYNC.goneDays * 86400000) { delete db.readers[key]; touch(); }
  // An editor's removal is never forgotten because time passed: a device can stay away for any
  // length of time. The list is still bounded. Beyond maxWithdrawn the oldest entries go, and
  // `floor` remembers up to when: a story saved by then is no longer taken from a device that
  // offers it (syncMerge), since its removal may be one of those no longer listed.
  for (const list of ['withdrawn', 'before']) {
    const all = Object.entries(db[list]);
    if (all.length <= SYNC.maxWithdrawn) continue;
    all.sort((a, b) => b[1] - a[1]);
    db.floor = Math.max(db.floor || 0, all[SYNC.maxWithdrawn][1]);
    db[list] = Object.fromEntries(all.slice(0, SYNC.maxWithdrawn));
    touch();
  }
}

export function syncStats() {
  const docs = Object.values(db.readers).filter((d) => !d.stoppedAt);
  return { readers: docs.length, savedStories: docs.reduce((n, d) => n + Object.keys(d.saved).length, 0) };
}

/** Test helpers. */
export function resetSync() { db = empty(); blocked = false; clearTimeout(timer); timer = null; }
export function reloadSyncFromDisk() { blocked = false; db = loadFrom(FILE); }
export const syncFile = FILE;
/** Stand in for the disk (a test makes it fail); call with no argument to put the real one back. */
export function setSyncWriter(fn) { write = fn || ((file, data) => { writeFileSync(file + '.tmp', data, { mode: 0o600 }); renameSync(file + '.tmp', file); }); }
export const syncSavePending = () => timer !== null;
