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

const shape = (saved = {}) => ({ invites: Array.isArray(saved.invites) ? saved.invites.filter((i) => i && INVITE_ID.test(i.id) && typeof i.hash === 'string') : [] });
let db = shape();
// Whether the list was read. No file yet is an empty list; a file that is there but cannot be
// read or understood is not: nothing may be concluded from invites that merely failed to load.
let loaded = true;
try { db = shape(JSON.parse(readFileSync(FILE, 'utf8'))); }
catch (e) { loaded = e.code === 'ENOENT'; if (!loaded) console.warn(`[invites] could not read ${FILE}: ${e.message}`); }
export const invitesLoaded = () => loaded;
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
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE + '.tmp', JSON.stringify(db), { mode: 0o600 });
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

/** Newest first; active before revoked. */
export function listInvites() {
  return db.invites.map(present).sort((a, b) => (!!a.revokedAt - !!b.revokedAt) || b.createdAt - a.createdAt);
}

/** Test helpers. */
export function resetInvites() { clearTimeout(timer); timer = null; dirty = false; failures = 0; db = shape(); loaded = true; index(); }
/** What a restart would find: the file as it is, without saving first. */
export function reloadInvitesFromDisk() { db = shape(JSON.parse(readFileSync(FILE, 'utf8'))); loaded = true; index(); }
/** Test helper: as if the invite file had been unreadable at startup. */
export function markInvitesUnread() { loaded = false; }
