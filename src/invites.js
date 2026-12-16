// Personal invite codes: one code per invited reader, alongside the owner's ACCESS_CODE.
//
//   - Each person signs in with their own code, so one person's access can be withdrawn without
//     changing anything for anyone else.
//   - A code is shown ONCE, when it is made. Only a hash of it is kept on disk.
//   - The app records THAT an invited reader opened their edition and on which days. It never
//     records which stories they read: reading stays private.
//   - Revoking a code ends that reader's sessions and private podcast feed on their next request.
import crypto from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';

const FILE = path.join(DATA_DIR, 'invites.json');
// No 0/o, 1/l/i: a code is read out loud and typed on a phone.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const CODE_LENGTH = 12;           // about 59 bits; guesses are rate limited at the sign-in form
const MAX_ACTIVE = 500;
const MAX_KEPT = 2000;            // revoked invites are kept for the record, up to this many in all
const DAYS_KEPT = 60;
const NAME_MAX = 60;
export const INVITE_ID = /^[a-f0-9]{10}$/;

const entry = (i) => !!i && typeof i === 'object' && !Array.isArray(i) && INVITE_ID.test(i.id) && typeof i.hash === 'string';
const shape = (saved = {}) => ({ invites: Array.isArray(saved.invites) ? saved.invites.filter(entry) : [] });
/**
 * The file's contents as the invite list, or an error (code SHAPE) if it is not one: the root
 * must be an object whose `invites` is a list, and every entry must be an invite. `{"invites":[]}`
 * is a real, empty list; `[]`, `{"invites":"…"}` or a list with a damaged entry is not a list
 * anything may be concluded from.
 */
function understood(saved) {
  const ok = !!saved && typeof saved === 'object' && !Array.isArray(saved) && Array.isArray(saved.invites) && saved.invites.every(entry);
  if (!ok) throw Object.assign(new Error('not an invite list'), { code: 'SHAPE' });
  return shape(saved);
}
let db = shape();
// Whether the list was read. No file yet is an empty list; a file that is there but cannot be
// read or understood is not: nothing may be concluded from invites that merely failed to load
// (see forgetInactive in sync.js, which deletes the copies of invites that are no longer active).
let loaded = true;
// The list in memory was recovered from a file that could not be read or understood, so it may
// be missing people. That is written into the file with every save, so it is still known after
// a restart, when the file itself looks fine. It ends when someone who has looked at the list
// says it is complete (confirmInvites).
let unconfirmed = false;
// The file is there but could not be read at all (a failing disk, no permission, too many open
// files). Its contents are unknown, so nothing is written over it: saving waits until it has
// been read (see reread). A file that was read and found damaged is a different case, above.
let unread = false;
function loadFrom(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); unread = false; }
  catch (e) {
    db = shape();
    loaded = e.code === 'ENOENT';
    unread = !loaded;
    unconfirmed = false;
    if (!loaded) console.warn(`[invites] could not read ${file}: ${e.message}. It is not written over, and nobody's sync copy is deleted on the strength of it.`);
    return;
  }
  try {
    const saved = JSON.parse(text);
    db = understood(saved);
    unconfirmed = saved.unconfirmed === true;
    loaded = !unconfirmed;
    if (unconfirmed) console.warn(`[invites] ${file} was recovered from a damaged file and has not been confirmed. Check it (npm run admin -- invites), then run: npm run admin -- invites-confirm`);
    return;
  } catch (e) { console.warn(`[invites] ${file} is not an invite list (${e.message}); nothing is concluded from it. Check what was recovered (npm run admin -- invites), then run: npm run admin -- invites-confirm`); }
  loaded = false;
  unconfirmed = true;
  // What can be made out is still used, so the people in it can sign in. The file as it was
  // found is kept beside it: the next save writes the list as understood, not as found.
  try { db = shape(JSON.parse(text)); } catch { db = shape(); }
  // Named after its contents, so finding the same damaged file at every start keeps one copy, not one per start.
  try { writeFileSync(`${file}.bad-${crypto.createHash('sha256').update(text).digest('hex').slice(0, 12)}`, text, { mode: 0o600 }); } catch (e) { console.warn(`[invites] could not keep a copy of the damaged file: ${e.message}`); }
}
loadFrom(FILE);
/** After a failed read: try once more. True when the list in memory is what the file holds (or there is no file). */
function reread() {
  if (!unread) return true;
  loadFrom(FILE);
  index();
  return !unread;
}
const unreadable = () => Object.assign(new Error('the invite list on disk could not be read, so nothing is saved over it; check data/invites.json and try again'), { code: 'STORAGE' });
export const invitesLoaded = () => loaded;
/** True while the list is one recovered from a damaged file that nobody has confirmed yet. */
export const invitesUnconfirmed = () => unconfirmed;
let byHash = new Map();
let byId = new Map();
function index() {
  byHash = new Map(db.invites.map((i) => [i.hash, i]));
  byId = new Map(db.invites.map((i) => [i.id, i]));
}
index();

// `dirty` says memory holds something the file does not. It is tracked apart from the timer, so
// a save that fails is tried again (with a growing pause) and once more when the process exits.
let timer = null;
let dirty = false;
let failures = 0;
const RETRY_MAX_MS = 5 * 60 * 1000;
function schedule(ms) { if (!timer) { timer = setTimeout(flushInvites, ms); timer.unref?.(); } }
function touch() { dirty = true; schedule(2000); }
/** Written whole to a side file and renamed into place, so a crash mid-write cannot leave half a file. */
export function flushInvites() {
  clearTimeout(timer);
  timer = null;
  try {
    // A file that was never read is never replaced. (If it reads now, memory becomes what it holds.)
    if (!reread()) throw unreadable();
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE + '.tmp', JSON.stringify(unconfirmed ? { ...db, unconfirmed: true } : db), { mode: 0o600 });
    renameSync(FILE + '.tmp', FILE);
    dirty = false;
    failures = 0;
    return true;
  } catch (e) {
    console.warn('[invites] could not save:', e.message);
    failures++;
    // Only recorded activity waits for a retry; a failed invite or revocation is undone by its caller.
    if (dirty) schedule(Math.min(2000 * 2 ** Math.min(failures, 10), RETRY_MAX_MS));
    return false;
  }
}
process.once('exit', () => { if (dirty) flushInvites(); });

/** What a person may type: any case, with or without the dashes and spaces. */
const normalize = (input) => String(input ?? '').toLowerCase().replace(/[\s-]+/g, '');
const hashOf = (code) => crypto.createHash('sha256').update('aina-invite|' + code).digest('hex');
const dayKey = (t) => new Date(t).toISOString().slice(0, 10);

function newCode() {
  let s = '';
  for (let i = 0; i < CODE_LENGTH; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return s;
}
const written = (code) => code.match(/.{4}/g).join('-');

/** What an editor sees. Never the code or its hash. */
const present = (i) => ({ id: i.id, name: i.name, createdAt: i.createdAt, revokedAt: i.revokedAt || null, lastOpenedAt: i.lastOpenedAt || null, daysOpened: (i.days || []).length, days: [...(i.days || [])] });

/**
 * Make a code for one person. Returns { invite, code }: the code is not stored and cannot be
 * shown again. Throws { code: 'INVALID' } for a missing name and { code: 'FULL' } at the cap.
 */
export function createInvite(name, now = Date.now()) {
  const clean = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
  if (!clean) throw Object.assign(new Error('a name is needed, so you can tell the codes apart'), { code: 'INVALID' });
  if (!reread()) throw unreadable(); // before anything is added: the list in memory is not the list
  if (db.invites.filter((i) => !i.revokedAt).length >= MAX_ACTIVE) throw Object.assign(new Error(`there are already ${MAX_ACTIVE} active invites; revoke one first`), { code: 'FULL' });
  let id;
  do { id = crypto.randomBytes(5).toString('hex'); } while (byId.has(id));
  let code;
  do { code = newCode(); } while (byHash.has(hashOf(code)));
  const invite = { id, name: clean, hash: hashOf(code), createdAt: now, revokedAt: null, lastOpenedAt: null, days: [] };
  db.invites.push(invite);
  // The oldest revoked records make room first; an active invite is never dropped to make room.
  if (db.invites.length > MAX_KEPT) {
    const spare = db.invites.filter((i) => i.revokedAt).sort((a, b) => a.revokedAt - b.revokedAt).slice(0, db.invites.length - MAX_KEPT);
    db.invites = db.invites.filter((i) => !spare.includes(i));
  }
  index();
  if (!flushInvites()) {
    // A code that would stop working at the next restart must not be handed out.
    db.invites = db.invites.filter((i) => i !== invite);
    index();
    throw Object.assign(new Error('the invite could not be saved'), { code: 'STORAGE' });
  }
  return { invite: present(invite), code: written(code) };
}

/** The active invite a typed code belongs to, or null. */
export function inviteForCode(input) {
  const code = normalize(input);
  if (code.length !== CODE_LENGTH) return null;
  const invite = byHash.get(hashOf(code));
  return invite && !invite.revokedAt ? present(invite) : null;
}

export const inviteActive = (id) => { const i = byId.get(id); return !!i && !i.revokedAt; };
export const inviteName = (id) => (inviteActive(id) ? byId.get(id).name : null);

/** Withdraw one person's access. Returns false when there is no such active invite. */
export function revokeInvite(id, now = Date.now()) {
  if (!reread()) throw unreadable();
  const invite = byId.get(id);
  if (!invite || invite.revokedAt) return false;
  invite.revokedAt = now;
  if (!flushInvites()) { invite.revokedAt = null; throw Object.assign(new Error('the change could not be saved'), { code: 'STORAGE' }); }
  return true;
}

/** An invited reader opened their edition. Day-level only; nothing about what they read. */
export function noteOpened(id, now = Date.now()) {
  const invite = byId.get(id);
  if (!invite || invite.revokedAt) return;
  invite.lastOpenedAt = now;
  const day = dayKey(now);
  if (!invite.days.includes(day)) invite.days = [...invite.days, day].sort().slice(-DAYS_KEPT);
  touch();
}

/**
 * Someone has looked at a recovered list and says it is complete: from now on it is the list.
 * Returns whether there was anything to confirm. Throws (code STORAGE) if that could not be
 * saved; it then stays unconfirmed.
 */
export function confirmInvites() {
  if (!reread()) throw unreadable();
  if (!unconfirmed) return false;
  const was = loaded;
  unconfirmed = false;
  loaded = true;
  if (!flushInvites()) { unconfirmed = true; loaded = was; throw Object.assign(new Error('the change could not be saved'), { code: 'STORAGE' }); }
  return true;
}

/** Newest first; active before revoked. */
export function listInvites() {
  return db.invites.map(present).sort((a, b) => (!!a.revokedAt - !!b.revokedAt) || b.createdAt - a.createdAt);
}

/** Test helpers. */
export function resetInvites() { clearTimeout(timer); timer = null; dirty = false; failures = 0; db = shape(); loaded = true; unconfirmed = false; unread = false; index(); }
/** What a restart would find: the file as it is, without saving first. */
export function reloadInvitesFromDisk() { loadFrom(FILE); index(); }
/** Test helper: as if the invite file had been unreadable at startup. */
export function markInvitesUnread() { loaded = false; }
