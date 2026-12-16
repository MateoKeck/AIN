// Private access. ACCESS_CODE is the owner's code; invited readers each get a personal code
// (src/invites.js) that can be withdrawn on its own.
// With no ACCESS_CODE set, the server only listens on this computer (localhost).
import crypto from 'node:crypto';
import { readFileSync, writeSync, mkdirSync, openSync, closeSync, fchmodSync, linkSync, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { inviteForCode, inviteActive, INVITE_ID } from './invites.js';

const CODE = process.env.ACCESS_CODE || '';

/**
 * The random secret every signing key is made from. SESSION_SECRET if the operator set one;
 * otherwise 32 random bytes, made once and kept in the data folder.
 *
 * A key made from ACCESS_CODE alone would let anyone holding something signed with it (a feed
 * address handed to a podcast app, an invited reader's own cookie) try codes against it offline,
 * with no limiter in the way, until one matched. With a random part, what is signed says
 * nothing about the code.
 */
export function serverSecret(dir = DATA_DIR, fromEnv = process.env.SESSION_SECRET) {
  if (fromEnv) return fromEnv;
  const file = path.join(dir, 'server-secret');
  // The file is only ever touched through an open descriptor, and is made owner-only before
  // anything is read from it or written to it: one restored from a backup, or copied by hand,
  // may have come back readable by other users of the machine.
  const ownerOnly = (fd) => { try { fchmodSync(fd, 0o600); } catch { /* a filesystem without modes */ } };
  const kept = () => {
    let fd;
    try {
      fd = openSync(file, 'r');
      ownerOnly(fd);
      const s = readFileSync(fd, 'utf8').trim();
      return /^[a-f0-9]{64}$/.test(s) ? s : null;
    } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
  };
  const made = crypto.randomBytes(32).toString('hex');
  // The file appears with its whole content in one step, never empty and then filled: a second
  // server starting at the same moment either sees no file or sees the finished one.
  const publish = () => {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      try { ownerOnly(fd); writeSync(fd, made + '\n'); } finally { closeSync(fd); }
      try { linkSync(tmp, file); return made; } // refuses to take the place of a file that is already there
      catch (e) {
        // Someone else got there first: theirs is the secret, so every process signs with the same one.
        if (e.code === 'EEXIST') { const theirs = kept(); if (theirs) return theirs; }
        else if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK'].includes(e.code)) throw e;
        // A damaged file, or a filesystem without hard links: put the whole new file in its place.
        renameSync(tmp, file);
        return kept() || made;
      }
    } finally { try { unlinkSync(tmp); } catch { /* already moved into place */ } }
  };
  try {
    mkdirSync(dir, { recursive: true });
    return kept() || publish();
  } catch (e) {
    console.warn(`[auth] could not keep the signing secret in ${dir} (${e.code || e.message}). Sign-ins and podcast feed addresses will end when the server restarts. Set SESSION_SECRET to a long random value, or make the data folder writable.`);
    return made;
  }
}
const BASE = serverSecret();
// Sessions are signed with a key made from BOTH that secret and the access code, so changing
// either one signs everyone out: rotating the code is how access is withdrawn.
const SECRET = crypto.createHash('sha256').update(`daily-edition-session|${BASE}|${CODE}`).digest();
const COOKIE = 'de_session';
const MAX_AGE_S = 30 * 24 * 3600;
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED = 5000;   // addresses remembered at once
const MAX_GLOBAL = 300;     // wrong guesses from everyone together, per window (a botnet cannot out-wait the per-address limit)
const attempts = new Map(); // address -> { count, resetAt }
let everyone = { count: 0, resetAt: 0 };

export const authRequired = () => CODE.length > 0;

const sign = (payload) => crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

export function checkCode(input) {
  return authRequired() && crypto.timingSafeEqual(digest(input), digest(CODE));
}

/**
 * Whose code this is: { invite: null } for the owner's ACCESS_CODE, { invite: id } for a personal
 * invite code, or null when it is neither.
 */
export function signIn(input) {
  if (!authRequired()) return null;
  if (checkCode(input)) return { invite: null };
  const invite = inviteForCode(input);
  return invite ? { invite: invite.id } : null;
}

/** The owner's cookie is "expiry.mac"; an invited reader's is "expiry.inviteId.mac". */
export function sessionCookie(secure, now = Date.now(), invite = null) {
  const exp = String(now + MAX_AGE_S * 1000);
  const payload = invite ? `${exp}.${invite}` : exp;
  return `${COOKIE}=${payload}.${sign(payload)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE_S}${secure ? '; Secure' : ''}`;
}
export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

/**
 * Who a request comes from: { invite: null } (the owner, or anyone when no sign-in is required),
 * { invite: id } (an invited reader whose code is still active), or null (not signed in).
 * A revoked invite's cookie stops working here, on its very next request.
 */
export function sessionOf(cookieHeader = '', now = Date.now()) {
  if (!authRequired()) return { invite: null };
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(cookieHeader);
  if (!m) return null;
  const parts = m[1].split('.');
  if (parts.length !== 2 && parts.length !== 3) return null;
  const mac = parts.pop();
  const [exp, invite] = parts;
  if (!exp || !mac || !/^\d+$/.test(exp) || Number(exp) < now) return null;
  if (invite !== undefined && !INVITE_ID.test(invite)) return null;
  const expected = Buffer.from(sign(parts.join('.')));
  const got = Buffer.from(mac);
  if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) return null;
  if (invite && !inviteActive(invite)) return null;
  return { invite: invite || null };
}
export const validSession = (cookieHeader = '', now = Date.now()) => sessionOf(cookieHeader, now) !== null;

/** Returns false once an address has made too many wrong guesses in the window. */
export function allowAttempt(ip, now = Date.now()) {
  if (everyone.resetAt < now) everyone = { count: 0, resetAt: now + WINDOW_MS };
  const a = attempts.get(ip);
  // An address that is already locked out is refused here and adds nothing to the shared count,
  // so one address hammering the form cannot use up everyone else's allowance.
  if (a && a.resetAt >= now && a.count >= MAX_ATTEMPTS) { a.count++; return false; }
  if (everyone.count >= MAX_GLOBAL) return false;
  everyone.count++;
  if (a && a.resetAt >= now) { a.count++; a.counted = a.window === everyone.resetAt ? a.counted + 1 : 1; a.window = everyone.resetAt; return true; }
  if (attempts.size >= MAX_TRACKED) {
    // Forget windows that have ended; if that is not enough, forget the oldest. The table never grows past its cap.
    for (const [k, v] of attempts) if (v.resetAt < now) attempts.delete(k);
    for (const k of attempts.keys()) { if (attempts.size < MAX_TRACKED) break; attempts.delete(k); }
  }
  attempts.set(ip, { count: 1, resetAt: now + WINDOW_MS, window: everyone.resetAt, counted: 1 });
  return true;
}
/**
 * A correct code gives that address a clean slate, and takes back out of the shared count the
 * guesses it added to the CURRENT shared window. Guesses counted in a window that has since
 * rolled over are not refunded: they are no longer in the count.
 */
export function clearAttempts(ip) {
  const a = attempts.get(ip);
  if (a && a.window === everyone.resetAt) everyone.count = Math.max(0, everyone.count - a.counted);
  attempts.delete(ip);
}
/** Test helper. */
export function resetAttempts() { attempts.clear(); everyone = { count: 0, resetAt: 0 }; }
export const trackedAddresses = () => attempts.size;

// ---- admin (editorial + cost controls) ------------------------------------------------
const ADMIN = process.env.ADMIN_TOKEN || '';
export const adminEnabled = () => ADMIN.length >= 12; // refuse weak tokens outright
export const validAdmin = (token) => adminEnabled() && typeof token === 'string' && crypto.timingSafeEqual(digest(token), digest(ADMIN));

// ---- private podcast feed ---------------------------------------------------------------
// A podcast app cannot sign in, so a feed address carries its own proof: whose feed it is and a
// signature. It is signed with a key of its own (a leaked feed address is not a session), made
// from the same secrets, so changing ACCESS_CODE or the signing secret replaces every feed address.
// The key never rests on ACCESS_CODE alone (see serverSecret): an address cannot be used to guess it.
const FEED_SECRET = crypto.createHash('sha256').update(`aina-podcast-feed|${BASE}|${CODE}`).digest();
const signFeed = (who) => crypto.createHmac('sha256', FEED_SECRET).update(who).digest('base64url').slice(0, 32);
export const FEED_TOKEN = /^(owner|[a-f0-9]{10})\.[A-Za-z0-9_-]{32}$/;
/**
 * A short tag for whoever is signed in, the same on every device of theirs and different for
 * everyone else. The app keeps it beside its "sync is on" switch, so a browser that someone
 * else then signs in on does not carry on syncing as the first person. It reveals neither the
 * invite id nor any code.
 */
const TAG_KEY = crypto.createHash('sha256').update(`aina-reader-tag|${BASE}`).digest(); // not the access code: changing that signs people out, it does not make them someone else
export const readerTag = (invite = null) => crypto.createHmac('sha256', TAG_KEY).update(invite || 'owner').digest('base64url').slice(0, 16);
/** The feed token for the owner (invite null) or for one invited reader. */
export const feedToken = (invite = null) => { const who = invite || 'owner'; return `${who}.${signFeed(who)}`; };
/** Whose feed a token opens: { invite: null }, { invite: id } while that invite is active, or null. */
export function feedOwner(token) {
  if (typeof token !== 'string' || !FEED_TOKEN.test(token)) return null;
  const [who, mac] = token.split('.');
  const expected = Buffer.from(signFeed(who));
  const got = Buffer.from(mac);
  if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) return null;
  if (who === 'owner') return { invite: null };
  return inviteActive(who) ? { invite: who } : null;
}

// The editor console's browser session: proof that this browser was given the admin token, without
// keeping the token itself anywhere a script could read it. HttpOnly, SameSite=Strict, sent only
// to /api/admin, and short-lived. Changing ADMIN_TOKEN (or SESSION_SECRET) ends every one.
const ADMIN_COOKIE = 'de_admin';
const ADMIN_MAX_AGE_S = 8 * 3600;
const ADMIN_SECRET = crypto.createHash('sha256').update(`aina-admin-session|${BASE}|${ADMIN}`).digest();
const signAdmin = (payload) => crypto.createHmac('sha256', ADMIN_SECRET).update(payload).digest('base64url');
export function adminCookie(secure, now = Date.now()) {
  const exp = String(now + ADMIN_MAX_AGE_S * 1000);
  return `${ADMIN_COOKIE}=${exp}.${signAdmin(exp)}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${ADMIN_MAX_AGE_S}${secure ? '; Secure' : ''}`;
}
export const clearAdminCookie = () => `${ADMIN_COOKIE}=; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=0`;
export function validAdminSession(cookieHeader = '', now = Date.now()) {
  if (!adminEnabled()) return false;
  const m = new RegExp(`(?:^|;\\s*)${ADMIN_COOKIE}=([^;]+)`).exec(cookieHeader);
  if (!m) return false;
  const [exp, mac, extra] = m[1].split('.');
  if (!exp || !mac || extra !== undefined || !/^\d+$/.test(exp) || Number(exp) < now) return false;
  const expected = Buffer.from(signAdmin(exp));
  const got = Buffer.from(mac);
  return expected.length === got.length && crypto.timingSafeEqual(expected, got);
}

// ---- anonymous device id (for counting active readers; not linked to what anyone reads) ----
const DEVICE = 'de_uid';
export function deviceId(cookieHeader = '') {
  const m = new RegExp(`(?:^|;\\s*)${DEVICE}=([a-f0-9]{24})`).exec(cookieHeader);
  return m ? m[1] : null;
}
export const deviceCookie = (secure) => `${DEVICE}=${crypto.randomBytes(12).toString('hex')}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure ? '; Secure' : ''}`;
