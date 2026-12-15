// Private access: one shared access code (ACCESS_CODE) for early users and investors.
// With no code set, the server only listens on this computer (localhost).
import crypto from 'node:crypto';

const CODE = process.env.ACCESS_CODE || '';
const SECRET = crypto.createHash('sha256').update('daily-edition-session|' + (process.env.SESSION_SECRET || CODE)).digest();
const COOKIE = 'de_session';
const MAX_AGE_S = 30 * 24 * 3600;
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 15 * 60 * 1000;
const attempts = new Map(); // ip -> { count, resetAt }

export const authRequired = () => CODE.length > 0;

const sign = (payload) => crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

export function checkCode(input) {
  return authRequired() && crypto.timingSafeEqual(digest(input), digest(CODE));
}

export function sessionCookie(secure, now = Date.now()) {
  const exp = String(now + MAX_AGE_S * 1000);
  return `${COOKIE}=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE_S}${secure ? '; Secure' : ''}`;
}
export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

export function validSession(cookieHeader = '', now = Date.now()) {
  if (!authRequired()) return true;
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(cookieHeader);
  if (!m) return false;
  const [exp, mac] = m[1].split('.');
  if (!exp || !mac || !/^\d+$/.test(exp) || Number(exp) < now) return false;
  const expected = Buffer.from(sign(exp));
  const got = Buffer.from(mac);
  return expected.length === got.length && crypto.timingSafeEqual(expected, got);
}

/** Returns false once an address has made too many wrong guesses in the window. */
export function allowAttempt(ip, now = Date.now()) {
  const a = attempts.get(ip);
  if (!a || a.resetAt < now) { attempts.set(ip, { count: 1, resetAt: now + WINDOW_MS }); return true; }
  a.count++;
  if (attempts.size > 5000) for (const [k, v] of attempts) if (v.resetAt < now) attempts.delete(k);
  return a.count <= MAX_ATTEMPTS;
}
export const clearAttempts = (ip) => attempts.delete(ip);

// ---- admin (editorial + cost controls) ------------------------------------------------
const ADMIN = process.env.ADMIN_TOKEN || '';
export const adminEnabled = () => ADMIN.length >= 12; // refuse weak tokens outright
export const validAdmin = (token) => adminEnabled() && typeof token === 'string' && crypto.timingSafeEqual(digest(token), digest(ADMIN));

// ---- anonymous device id (for counting active readers; not linked to what anyone reads) ----
const DEVICE = 'de_uid';
export function deviceId(cookieHeader = '') {
  const m = new RegExp(`(?:^|;\\s*)${DEVICE}=([a-f0-9]{24})`).exec(cookieHeader);
  return m ? m[1] : null;
}
export const deviceCookie = (secure) => `${DEVICE}=${crypto.randomBytes(12).toString('hex')}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure ? '; Secure' : ''}`;
