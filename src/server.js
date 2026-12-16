import './env.js';
import http from 'node:http';
import crypto from 'node:crypto';
import { gzip, brotliCompress, constants as ZLIB } from 'node:zlib';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIVE_TOPICS, ACTIVE_SOURCES, SOURCES } from './sources.js';
import { refresh, getState, takeDownStory, recluster } from './pipeline.js';
import { parseProfile, editionFor, rundownFor, feedFor } from './editions.js';
import { audioFor, ttsUsage, AUDIO_MIME, episodeFor } from './tts.js';
import { llmEnabled } from './llm.js';
import { authRequired, signIn, sessionCookie, clearCookie, sessionOf, allowAttempt, clearAttempts, adminEnabled, validAdmin, adminCookie, clearAdminCookie, validAdminSession, deviceId, deviceCookie, feedToken, feedOwner, readerTag } from './auth.js';
import { dropPublisher } from './pipeline.js';
import { invalidateEditions } from './editions.js';
import { correctStory, restoreStory, removedStories, removePublisher, unblockPublisher, libraryStats, listStories, storyDetail, blockedPublishers, correctionsLog } from './library.js';
import { meter, report as costReport } from './meter.js';
import { BRAND } from './brand.js';
import { imageFor, dropImagesOf } from './images.js';
import { dataState, dropDataGroup, DATA_SOURCES } from './datadesk.js';
import { createInvite, revokeInvite, listInvites, noteOpened, inviteName, invitesUnconfirmed, confirmInvites } from './invites.js';
import { moreFor, moreCount, depthFor, MORE_PAGE, storyFor, heldToday, searchFor } from './explore.js';
import { LIBRARY } from './policy.js';
import { SYNC, readerKey, syncRead, syncMerge, syncStop, syncForget, forgetInactive } from './sync.js';
import { STORY_ID } from './editions.js';
import { podcastFeed, podcastEpisode, podcastChapters, podcastAvailable, podcastEnabled, feedQuery } from './podcast.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PORT = Number(process.env.PORT || 3000);
// Private by default: with no ACCESS_CODE the app is reachable from this computer only.
const SHUTDOWN_GRACE_MS = 8000;
const HOST = process.env.HOST || (authRequired() ? '0.0.0.0' : '127.0.0.1');
const REFRESH_MS = 30 * 60 * 1000;
const MANUAL_REFRESH_MIN_MS = 60 * 1000;
const TYPE_KIND = (t) => (t.startsWith('audio/') ? 'audio' : t.startsWith('image/') ? 'image' : t.startsWith('application/json') ? 'api' : 'static');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};
// Reachable without signing in: only what the sign-in page itself needs.
const PUBLIC_PATHS = new Set(['/login', '/login.js', '/styles.css', '/icon.svg', '/icon-180.png', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest', '/api/login']);

// Text compresses to roughly a fifth of its size, which matters on a phone connection. Audio and
// images are already compressed, and ranged responses must keep their exact bytes.
const COMPRESSIBLE = /^(text\/|application\/(json|javascript|manifest\+json)|image\/svg\+xml)/;
const MIN_COMPRESS_BYTES = 1024;
const brotli = promisify(brotliCompress);
const gz = promisify(gzip);
const ENCODERS = {
  br: (body, quality = 4) => brotli(body, { params: { [ZLIB.BROTLI_PARAM_QUALITY]: quality } }),
  gzip: (body) => gz(body, { level: 6 }),
};

/** The best encoding this client accepts ("br;q=0" means NOT brotli), or null for none. */
export function encodingFor(acceptEncoding = '') {
  const q = new Map();
  for (const part of String(acceptEncoding).toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map((x) => x.trim());
    if (!name) continue;
    const weight = params.map((x) => /^q=(\d(?:\.\d{1,3})?)$/.exec(x)).find(Boolean);
    q.set(name, weight ? Number(weight[1]) : 1);
  }
  const ok = (name) => (q.has(name) ? q.get(name) > 0 : (q.get('*') || 0) > 0);
  return ok('br') ? 'br' : ok('gzip') ? 'gzip' : null;
}

/**
 * `kept` is where a compressed copy may be remembered (a static file's cache entry), so a file is
 * compressed once, not once per request. Compression runs off the main thread either way.
 */
async function compress(req, headers, body, kept) {
  if (!body || headers['content-encoding'] || headers['content-range']) return body;
  if (!COMPRESSIBLE.test(String(headers['content-type'] || '')) || Buffer.byteLength(body) < MIN_COMPRESS_BYTES) return body;
  headers.vary = 'accept-encoding';
  const enc = encodingFor(req.headers['accept-encoding']);
  if (!enc) return body;
  headers['content-encoding'] = enc;
  if (!kept) return ENCODERS[enc](body);
  if (!kept[enc]) {
    kept[enc] = ENCODERS[enc](body, 9); // a promise, shared by everyone who asks meanwhile
    kept[enc].catch(() => { delete kept[enc]; }); // a failure is not remembered: the next request tries again
  }
  return kept[enc];
}

/** Never rejects: a response that cannot be written is logged and closed, so no caller needs to await it. */
async function send(req, res, code, headers, body, kept) {
  try {
    const out = { ...headers };
    const payload = await compress(req, out, body, kept);
    if (res.destroyed || res.headersSent) return;
    res.writeHead(code, { ...SECURITY, ...out });
    if (req.method !== 'HEAD' && payload) meter.bytes(TYPE_KIND(String(out['content-type'] || '')), Buffer.byteLength(payload));
    res.end(req.method === 'HEAD' ? undefined : payload);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500, SECURITY);
    res.end();
  }
}
const json = (req, res, code, body, headers = {}) => send(req, res, code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }, JSON.stringify(body));
// Who is asking, for the sign-in limiter. A client can put anything in X-Forwarded-For, so it is
// believed only when TRUST_PROXY says a proxy of ours wrote it, and then only the LAST entry (the
// one our proxy added). An IPv6 address counts as its /64: one subscriber holds a whole /64.
const TRUST_PROXY = /^(1|true|yes)$/i.test(process.env.TRUST_PROXY || '');
// The scheme the browser used to reach the app, read one way everywhere it matters. The app
// itself speaks plain HTTP behind a proxy that ends TLS, which reports the original scheme in
// X-Forwarded-Proto; a chain of proxies can list several ("http, https"), and any TLS hop on the
// way in means the public address is https.
export function requestScheme(req, trustProxy = TRUST_PROXY) {
  if (req.socket?.encrypted) return 'https';
  if (!trustProxy) return 'http';
  return String(req.headers['x-forwarded-proto'] || '').split(',').some((x) => x.trim().toLowerCase() === 'https') ? 'https' : 'http';
}
// Whether cookies should be marked Secure. The header is read here even without TRUST_PROXY:
// a client that forges it over plain HTTP only gets a cookie its own browser will not send back,
// while a real HTTPS deployment that forgot TRUST_PROXY still gets Secure cookies.
const secureCookies = (req) => requestScheme(req, true) === 'https';
export function clientIp(req, trustProxy = TRUST_PROXY) {
  const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean).at(-1) : '';
  let ip = forwarded || req.socket.remoteAddress || 'unknown';
  ip = ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '').replace(/%.*$/, ''); // IPv4 written as IPv6; interface suffix
  return ip.includes(':') ? prefix64(ip) : ip;
}
/** The first 64 bits of an IPv6 address, written one way however the address was abbreviated. */
function prefix64(ip) {
  const [head, tail] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

function readBody(req, max = 2048) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function login(req, res) {
  const ip = clientIp(req);
  if (!allowAttempt(ip)) return json(req, res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
  let code = '';
  try { code = String(JSON.parse(await readBody(req)).code || ''); } catch { return json(req, res, 400, { error: 'Bad request' }); }
  const who = signIn(code);
  if (!who) return json(req, res, 401, { error: 'That code is not right.' });
  clearAttempts(ip);
  return json(req, res, 200, { ok: true }, { 'set-cookie': sessionCookie(secureCookies(req), Date.now(), who.invite) });
}

// Where this app is reached from outside, for the absolute addresses a podcast feed needs.
// PUBLIC_URL settles it; otherwise it is read from the request, and a Host header that is not a
// plain host name is not repeated back.
/**
 * PUBLIC_URL as an origin the rest of the server can rely on, or '' when it is not one. Parsed
 * the way a browser would, so a port out of range or a broken host is refused here rather than
 * failing later; only http(s), no sign-in part, path, query or fragment. A trailing slash is fine.
 */
export function cleanPublicUrl(value) {
  const v = String(value || '').trim();
  if (!/^https?:\/\/[^\s/?#@\\]+\/*$/i.test(v)) return '';
  let u;
  try { u = new URL(v); } catch { return ''; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password || !/^\/*$/.test(u.pathname) || u.search || u.hash) return '';
  return u.origin; // lower-case host, default port dropped: the form a browser's Origin header takes
}
const PUBLIC_URL = cleanPublicUrl(process.env.PUBLIC_URL);
/** What to tell the operator at startup when PUBLIC_URL was set but cannot be used. */
export const publicUrlWarning = (value = process.env.PUBLIC_URL) => (String(value || '').trim() && !cleanPublicUrl(value)
  ? 'PUBLIC_URL is set but not used: it must be only a scheme and a host, with a port if needed, like https://news.example.com (no path, query, sign-in part or spaces). Podcast feed addresses and the same-site check fall back to the address each request arrives at.'
  : '');
export function publicOrigin(req, fixed = PUBLIC_URL) {
  if (fixed) return fixed;
  const host = String(req.headers.host || '');
  const ok = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(host) || /^\[[0-9a-f:]+\](:\d{1,5})?$/i.test(host);
  // Read as it is for cookies: a wrong guess here only produces a feed address that does not load.
  return `${requestScheme(req, true)}://${ok ? host : `localhost:${PORT}`}`;
}

const PODCAST_PATH = /^\/podcast\/([a-z0-9]{5,10}\.[A-Za-z0-9_-]{32})\/(?:(feed\.xml)|episode\/(\d{4}-\d{2}-\d{2})-(\d{1,4})\.(mp3|m4a|json))$/;
/**
 * The private podcast feed. There is no session here (podcast apps cannot sign in): the token in
 * the address says whose feed it is. A wrong, revoked or switched-off feed is simply not found.
 */
async function handlePodcast(req, url, res, [, token, isFeed, date, version, ext]) {
  const owner = podcastEnabled() ? feedOwner(token) : null;
  if (!owner) return send(req, res, 404, { 'content-type': 'text/plain' }, 'Not found');
  const profile = parseProfile(url.searchParams);
  const who = owner.invite || 'owner';
  const origin = publicOrigin(req);
  if (isFeed) {
    const body = await podcastFeed({ who, profile, base: `${origin}/podcast/${token}`, origin });
    return send(req, res, 200, { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'private, max-age=900' }, body);
  }
  const v = Number(version);
  if (ext === 'json') {
    const chapters = podcastChapters({ who, profile, date, v });
    return chapters ? send(req, res, 200, { 'content-type': 'application/json+chapters', 'cache-control': 'private, max-age=3600' }, JSON.stringify(chapters)) : send(req, res, 404, { 'content-type': 'text/plain' }, 'Not found');
  }
  try {
    const ep = await podcastEpisode({ who, profile, date, v });
    if (!ep || ep.ext !== ext) return send(req, res, 404, { 'content-type': 'text/plain' }, 'Not found');
    if (ep.fresh && owner.invite) noteOpened(owner.invite); // their app fetched today's briefing
    // The address names one fixed file (day and version), so it can be kept; "private" keeps it out of shared caches.
    return sendAudio(req, res, ep.buf, ep.mime, { 'cache-control': 'private, max-age=86400' });
  } catch (e) {
    if (e.code !== 'BUDGET') console.warn(`[podcast] could not build the episode: ${e.message}`);
    return send(req, res, 503, { 'content-type': 'text/plain', 'retry-after': '3600' }, e.code === 'BUDGET' ? 'Daily voice budget reached' : 'Voice service unavailable');
  }
}

function sendAudio(req, res, buf, mime = 'audio/mpeg', extra = {}) {
  // Segment audio is content-addressed, so it can be cached forever; callers (the daily episode) may override.
  const headers = { 'content-type': mime, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=31536000, immutable', ...extra };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (!m || (!m[1] && !m[2])) return send(req, res, 200, { ...headers, 'content-length': buf.length }, buf);
  let start = m[1] ? Number(m[1]) : Math.max(0, buf.length - Number(m[2]));
  let end = m[1] && m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
  if (start > end || start >= buf.length) return send(req, res, 416, { 'content-range': `bytes */${buf.length}` }, '');
  return send(req, res, 206, { ...headers, 'content-range': `bytes ${start}-${end}/${buf.length}`, 'content-length': end - start + 1 }, buf.subarray(start, end + 1));
}

async function handleApi(req, url, res, session) {
  const p = url.pathname;
  if (p === '/api/topics') return json(req, res, 200, ACTIVE_TOPICS);
  if (p === '/api/config') {
    // Everything the app shell needs to know about this deployment, in one small request.
    return json(req, res, 200, { brand: BRAND, topics: ACTIVE_TOPICS, voice: { mode: ttsUsage().mode, label: ttsUsage().label }, writer: llmEnabled() ? 'ai' : 'extractive', signOut: authRequired(), reader: session.invite ? inviteName(session.invite) : null,
      editor: adminEnabled() && !session.invite, // the owner's own sign-in is shown the way to the editor console
      sync: authRequired(), // settings can follow a reader across devices only when the server knows who signed in
      syncAs: authRequired() ? readerTag(session.invite) : null }); // whose copy that would be, so a device never syncs as someone else
  }
  const image = /^\/api\/image\/([a-f0-9]{24})$/.exec(p);
  if (image) {
    const img = await imageFor(image[1]);
    return img ? send(req, res, 200, { 'content-type': img.type, 'cache-control': 'private, max-age=604800, immutable' }, img.buf) : json(req, res, 404, { error: 'image not available' });
  }
  if (p === '/api/sources') {
    const seen = new Set();
    const news = ACTIVE_SOURCES.filter((s) => (seen.has(s.name) ? false : seen.add(s.name))).map((s) => ({ name: s.name, kind: s.kind, tier: s.tier, license: s.permission.license, licenseUrl: s.permission.licenseUrl, attribution: s.permission.attribution }));
    const data = Object.values(DATA_SOURCES).filter((d) => !seen.has(d.name)).map((d) => ({ name: d.name, kind: 'data', tier: 1, license: d.license, licenseUrl: d.licenseUrl, attribution: d.name }));
    return json(req, res, 200, [...news, ...data]);
  }
  if (p === '/api/status') {
    const s = getState();
    return json(req, res, 200, {
      updatedAt: s.updatedAt, lastAttemptAt: s.lastAttemptAt, stale: s.stale, clusters: s.assessed.length, feeds: s.report, dataFeeds: dataState().report, dataStories: dataState().stories.length, library: libraryStats(),
      sources: { authorized: ACTIVE_SOURCES.length, disabled: SOURCES.length - ACTIVE_SOURCES.length },
      ai: { writer: llmEnabled() ? 'claude' : 'extractive', voice: ttsUsage() },
    });
  }
  if (p === '/api/refresh') {
    if (Date.now() - getState().lastAttemptAt < MANUAL_REFRESH_MIN_MS) return json(req, res, 200, { ok: true, skipped: 'refreshed less than a minute ago' });
    await refresh();
    return json(req, res, 200, { ok: true });
  }
  if (p === '/api/edition') {
    const edition = await editionFor(parseProfile(url.searchParams), { uid: deviceId(req.headers.cookie) });
    if (session.invite) noteOpened(session.invite); // that they opened it today; never what they read
    // `more`: how many other verified stories today's newsroom holds, for "Continue reading".
    return json(req, res, 200, { ...edition, more: await moreCount(parseProfile(url.searchParams)) });
  }
  if (p === '/api/more') {
    // "Continue reading": a page of today's other stories, with how many are left after it.
    // `seen` lists the stories already on the reader's page; `offset` is the older way of asking, by count.
    const offset = Number(url.searchParams.get('offset'));
    const seen = url.searchParams.has('seen') ? url.searchParams.get('seen').split(',').filter((id) => STORY_ID.test(id)).slice(0, 500) : null;
    return json(req, res, 200, await moreFor(parseProfile(url.searchParams), { offset: Number.isInteger(offset) && offset >= 0 && offset <= 5000 ? offset : 0, limit: MORE_PAGE, seen }));
  }
  if (p === '/api/story/more') {
    // "Read more about this" and "More like this", for one story.
    const id = url.searchParams.get('id') || '';
    const depth = STORY_ID.test(id) ? await depthFor(id, parseProfile(url.searchParams)) : null;
    return depth ? json(req, res, 200, depth) : json(req, res, 404, { error: 'That story is no longer in today’s newsroom.' });
  }
  if (p === '/api/search') {
    // Today's verified stories that mention every word asked for. The words are used once and not kept.
    try { return json(req, res, 200, await searchFor(url.searchParams.get('q') || '', parseProfile(url.searchParams))); }
    catch (e) { if (e.code === 'BUSY') return json(req, res, 503, { error: 'The newsroom is being updated. Try again in a moment.' }); throw e; }
  }
  if (p === '/api/story') {
    // One story a reader asked for by id (from the corrections record), as today's newsroom holds it.
    const id = url.searchParams.get('id') || '';
    const story = STORY_ID.test(id) ? await storyFor(id, parseProfile(url.searchParams)) : null;
    return story ? json(req, res, 200, story) : json(req, res, 404, { error: 'That story is no longer in today’s newsroom.' });
  }
  if (p === '/api/corrections') {
    // The public record of what editors changed. `open` says the story can still be read today.
    const entries = correctionsLog();
    const held = heldToday(entries.map((e) => e.id).filter(Boolean));
    return json(req, res, 200, { days: LIBRARY.correctionsDays, entries: entries.map((e) => ({ ...e, open: !!e.id && held.has(e.id) })) });
  }
  if (p === '/api/rundown') return json(req, res, 200, await rundownFor(parseProfile(url.searchParams)));
  if (p === '/api/feed') return json(req, res, 200, await feedFor(parseProfile(url.searchParams)));
  if (p === '/api/podcast') {
    // This reader's own feed address, with their current settings in it. The app adds the site's address.
    if (!podcastEnabled()) return json(req, res, 200, { available: false, reason: 'off' });
    if (!podcastAvailable()) return json(req, res, 200, { available: false, reason: 'no-voice' });
    return json(req, res, 200, { available: true, feed: `/podcast/${feedToken(session.invite)}/feed.xml?${feedQuery(parseProfile(url.searchParams))}` });
  }
  if (p === '/api/episode') {
    // The whole briefing as ONE audio file (download, or play in any podcast app).
    const rundown = await rundownFor(parseProfile(url.searchParams));
    try {
      const ep = await episodeFor(rundown.segments);
      if (!ep) return json(req, res, 404, { error: 'No server voice is configured, so there is no episode file. The app narrates with your device’s voice instead.' });
      if (url.searchParams.get('meta') === '1') return json(req, res, 200, { seconds: ep.seconds, chapters: ep.chapters, bytes: ep.buf.length, type: ep.mime });
      // Header values are Latin-1 only: a name in another script falls back to a plain word.
      const slug = BRAND.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'daily';
      const name = `${slug}-briefing-${new Date(rundown.generatedAt).toISOString().slice(0, 10)}.${ep.ext}`;
      return sendAudio(req, res, ep.buf, ep.mime, { 'content-disposition': `${url.searchParams.get('download') === '1' ? 'attachment' : 'inline'}; filename="${name}"`, 'cache-control': 'private, max-age=3600' });
    } catch (e) {
      if (e.code !== 'BUDGET') console.warn(`[episode] could not build the episode file: ${e.message}`);
      return json(req, res, 503, { error: e.code === 'BUDGET' ? 'daily voice budget reached' : 'voice service unavailable' });
    }
  }
  const audio = /^\/api\/audio\/([a-f0-9]{32})\.(mp3|m4a)$/.exec(p);
  if (audio) {
    try {
      const buf = await audioFor(audio[1], audio[2]);
      return buf ? sendAudio(req, res, buf, AUDIO_MIME[audio[2]]) : json(req, res, 404, { error: 'audio not available' });
    } catch (e) {
      // Budget reached or the voice service failed: the app falls back to the device voice.
      return json(req, res, 503, { error: e.code === 'BUDGET' ? 'daily voice budget reached' : 'voice service unavailable' });
    }
  }
  return json(req, res, 404, { error: 'not found' });
}

/**
 * Did this request come from one of our own pages? Browsers say so themselves (Sec-Fetch-Site),
 * and older ones send Origin on anything that is not a plain GET. A request that says neither is
 * not from a page of ours.
 */
export function sameOrigin(req, trustProxy = TRUST_PROXY, fixed = PUBLIC_URL) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin';
  const origin = req.headers.origin;
  if (!origin || !req.headers.host) return false;
  // With PUBLIC_URL set, that is the app's origin, whatever this request's own headers say.
  if (fixed) { try { return new URL(origin).origin === new URL(fixed).origin; } catch { return false; } }
  // An origin is scheme, host and port: http://app.example is not the https app at app.example.
  // The scheme is worked out as it is for cookies, except that here the proxy's header is
  // believed only with TRUST_PROXY, like X-Forwarded-For.
  const scheme = requestScheme(req, trustProxy);
  try { const o = new URL(origin); return o.host === req.headers.host && o.protocol === scheme + ':'; } catch { return false; }
}

/** Every publisher an editor can act on: the licensed ones, and any that are blocked. */
function publisherList() {
  const blocked = new Set(blockedPublishers());
  const held = new Map();
  for (const s of listStories()) for (const g of s.groups || []) held.set(g, (held.get(g) || 0) + 1);
  const rows = new Map();
  for (const s of ACTIVE_SOURCES) {
    const row = rows.get(s.group) || { group: s.group, name: s.name, kind: s.kind, feeds: 0 };
    row.feeds++;
    rows.set(s.group, row);
  }
  for (const d of Object.values(DATA_SOURCES)) if (!rows.has(d.group)) rows.set(d.group, { group: d.group, name: d.name, kind: 'data', feeds: 1 });
  for (const g of blocked) if (!rows.has(g)) rows.set(g, { group: g, name: g, kind: 'unlisted', feeds: 0 });
  return [...rows.values()].map((r) => ({ ...r, blocked: blocked.has(r.group), stories: held.get(r.group) || 0 }))
    .sort((a, b) => (b.blocked - a.blocked) || a.name.localeCompare(b.name));
}

/**
 * The editor console signs in here. The token is exchanged for a short-lived HttpOnly cookie,
 * so it is typed once and never kept where a script could read it.
 */
async function adminSession(req, res) {
  if (req.method === 'GET') return json(req, res, 200, { signedIn: validAdminSession(req.headers.cookie) });
  if (!sameOrigin(req)) return json(req, res, 403, { error: 'cross-site request refused' });
  if (req.method === 'DELETE') return json(req, res, 200, { ok: true }, { 'set-cookie': clearAdminCookie() });
  if (req.method !== 'POST') return json(req, res, 405, { error: 'method not allowed' });
  const ip = clientIp(req);
  if (!allowAttempt(ip)) return json(req, res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
  let token = '';
  try { token = String(JSON.parse(await readBody(req)).token || ''); } catch { return json(req, res, 400, { error: 'bad request' }); }
  if (!validAdmin(token)) return json(req, res, 403, { error: 'That is not the admin token.' });
  clearAttempts(ip);
  return json(req, res, 200, { ok: true }, { 'set-cookie': adminCookie(secureCookies(req)) });
}

// Editorial and cost controls. Off unless ADMIN_TOKEN is set; never reachable with the reader access code alone.
// Two ways in: the X-Admin-Token header (the admin script), or the editor console's own session
// cookie, which is only honoured for requests made by our own pages.
/**
 * A reader's own copy of their settings and saved stories (src/sync.js). GET reads it; POST is
 * one device's visit (send, merge, receive); DELETE stops sync and deletes the copy. Changes
 * must come from one of the app's own pages.
 */
async function handleSync(req, res) {
  const session = sessionOf(req.headers.cookie);
  if (!session) return json(req, res, 401, { error: 'sign in required' });
  if (!authRequired()) return json(req, res, 404, { error: 'not available without sign-in' });
  const key = readerKey(session);
  // The page says whose copy it means (the tag it was given in /api/config). A tab left open
  // while someone else signed in on this browser now carries their cookie: what it sends was
  // meant for the first reader's copy, and must not be read from, merged into or deleted from
  // the second's. Reading may omit the tag; changing anything may not.
  const meant = req.headers['x-aina-reader'];
  const mine = readerTag(session.invite);
  const other = () => json(req, res, 409, { error: 'This request was made for a different reader.', other: true });
  if (req.method === 'GET' || req.method === 'HEAD') return meant !== undefined && meant !== mine ? other() : json(req, res, 200, syncRead(key));
  if (!sameOrigin(req)) return json(req, res, 403, { error: 'cross-site request refused' });
  if (meant !== mine) return other();
  if (req.method === 'DELETE') {
    try { syncStop(key); return json(req, res, 200, { on: false }); }
    catch (e) { if (e.code === 'STORAGE') return json(req, res, 500, { error: e.message }); throw e; }
  }
  if (req.method !== 'POST') return send(req, res, 405, { allow: 'GET, POST, DELETE' }, 'Method not allowed');
  let body;
  try { body = JSON.parse(await readBody(req, SYNC.maxBodyBytes)); } catch { return json(req, res, 400, { error: 'bad request' }); }
  // The body took time to arrive. If the invite was revoked meanwhile, its copy was deleted: this request must not start a new one.
  const still = sessionOf(req.headers.cookie);
  if (!still || readerKey(still) !== key) return json(req, res, 401, { error: 'sign in required' });
  try { return json(req, res, 200, syncMerge(key, body)); }
  catch (e) {
    if (e.code === 'FULL') return json(req, res, 507, { error: 'This server cannot keep a copy for another reader.' });
    throw e;
  }
}

async function handleAdmin(req, url, res) {
  if (!adminEnabled()) return json(req, res, 404, { error: 'not found' });
  if (url.pathname === '/api/admin/session') return adminSession(req, res);
  if (!validAdmin(req.headers['x-admin-token'])) {
    if (!validAdminSession(req.headers.cookie)) return json(req, res, 403, { error: 'admin token required' });
    if (req.method !== 'GET' && !sameOrigin(req)) return json(req, res, 403, { error: 'cross-site request refused' });
  }
  const p = url.pathname;
  if (req.method === 'GET' && p === '/api/admin/costs') return json(req, res, 200, costReport({ window: Number(url.searchParams.get('days')) || 30 }));
  if (req.method === 'GET' && p === '/api/admin/library') return json(req, res, 200, { stats: libraryStats(), stories: listStories().slice(0, 200), removed: removedStories() });
  if (req.method === 'GET' && p === '/api/admin/story') {
    const story = storyDetail(url.searchParams.get('id') || '');
    return story ? json(req, res, 200, story) : json(req, res, 404, { error: 'no such story' });
  }
  if (req.method === 'GET' && p === '/api/admin/publishers') return json(req, res, 200, { publishers: publisherList() });
  if (req.method === 'GET' && p === '/api/admin/invites') return json(req, res, 200, { invites: listInvites(), signInRequired: authRequired(), ...(invitesUnconfirmed() ? { unconfirmed: true, note: 'This list was recovered from a damaged file and may be missing people. Once you have checked it, confirm it (npm run admin -- invites-confirm); until then nobody’s synced copy is deleted for not being on it.' } : {}) });
  if (req.method !== 'POST') return json(req, res, 405, { error: 'method not allowed' });
  let body = {};
  try { body = JSON.parse(await readBody(req, 16384) || '{}'); } catch { return json(req, res, 400, { error: 'bad request' }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(req, res, 400, { error: 'bad request' }); // "null" and "[]" are valid JSON
  // Access: nothing about the stories changes, so no edition is rebuilt.
  if (p === '/api/admin/invites-confirm') {
    try {
      const confirmed = confirmInvites();
      // The list is the list again: copies that belong to nobody on it go, as they would at a restart.
      return json(req, res, 200, { ok: true, confirmed, forgotten: forgetInactive() });
    } catch (e) { if (e.code === 'STORAGE') return json(req, res, 500, { error: e.message }); throw e; }
  }
  if (p === '/api/admin/invite' || p === '/api/admin/revoke-invite') {
    try {
      if (p === '/api/admin/invite') return json(req, res, 200, { ok: true, ...createInvite(body.name) });
      // Already revoked (or never there): make sure nothing of theirs is left all the same, in case an earlier deletion never reached the disk.
      if (!revokeInvite(String(body.id || ''))) { forgetInactive(); return json(req, res, 404, { error: 'no such active invite' }); }
      syncForget(String(body.id)); // nothing of theirs is kept once their access ends
      return json(req, res, 200, { ok: true });
    } catch (e) {
      if (e.code === 'INVALID' || e.code === 'FULL') return json(req, res, 400, { error: e.message });
      if (e.code === 'STORAGE') return json(req, res, 500, { error: e.message });
      throw e;
    }
  }
  let result;
  if (p === '/api/admin/correct') result = correctStory(String(body.id || ''), body) ? { ok: true } : null;
  else if (p === '/api/admin/remove-story') result = takeDownStory(String(body.id || '')) ? { ok: true } : null;
  else if (p === '/api/admin/restore-story') { result = restoreStory(String(body.id || '')) ? { ok: true } : null; if (result) recluster(); }
  else if (p === '/api/admin/remove-publisher') {
    const group = String(body.group || '');
    result = removePublisher(group);
    dropPublisher();                          // its reports leave the live story set
    result.dataStoriesRemoved = dropDataGroup(group); // and any data story built on its figures
    result.imagesRemoved = dropImagesOf(group);       // and its pictures
  }
  else if (p === '/api/admin/unblock-publisher') { unblockPublisher(String(body.group || '')); result = { ok: true }; }
  else return json(req, res, 404, { error: 'not found' });
  if (!result) return json(req, res, 404, { error: 'no such story' });
  invalidateEditions(); // readers get the corrected / reduced library on their next request
  return json(req, res, 200, result);
}

// Static files are small and few: each is read, hashed and compressed once, then served from
// memory until the file on disk changes (checked by size and modified time on every request).
const files = new Map(); // path -> { mtimeMs, size, data, etag, kept: { br, gzip } }
async function fileFor(file) {
  const st = await stat(file);
  if (!st.isFile()) throw new Error('not a file');
  const hit = files.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
  const data = await readFile(file);
  const entry = { mtimeMs: st.mtimeMs, size: st.size, data, etag: `"${crypto.createHash('sha1').update(data).digest('base64url').slice(0, 20)}"`, kept: {} };
  files.set(file, entry);
  return entry;
}

async function serveStatic(req, url, res) {
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { return send(req, res, 400, {}, 'Bad request'); }
  if (p === '/') p = '/index.html';
  if (p === '/login') p = '/login.html';
  if (p === '/editor') p = '/editor.html';
  const file = path.join(ROOT, path.normalize(p));
  if (!file.startsWith(ROOT + path.sep)) return send(req, res, 403, {}, 'Forbidden');
  try {
    const { data, etag, kept } = await fileFor(file);
    // no-cache = always revalidate, so UI updates reach installed apps immediately.
    // The tag lets a revalidation come back as an empty "not modified" instead of the whole file.
    const headers = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', etag };
    // An anonymous device id, used only to count active readers for cost-per-user reporting.
    if (p === '/index.html' && !deviceId(req.headers.cookie)) headers['set-cookie'] = deviceCookie(secureCookies(req));
    if (!headers['set-cookie'] && String(req.headers['if-none-match'] || '').split(/\s*,\s*/).includes(etag)) return send(req, res, 304, { 'cache-control': 'no-cache', etag }, '');
    return await send(req, res, 200, headers, data, kept);
  } catch {
    return send(req, res, 404, { 'content-type': 'text/plain' }, 'Not found');
  }
}

export const server = http.createServer(async (req, res) => {
  try {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return await send(req, res, 400, { 'content-type': 'text/plain' }, 'Bad request'); } // e.g. "//"
    if (url.host !== 'localhost') return await send(req, res, 400, { 'content-type': 'text/plain' }, 'Bad request'); // "//other.host/…" is not a path on this server
    const p = url.pathname;
    if (req.method === 'POST' && p === '/api/login') return await login(req, res);
    if (p.startsWith('/api/admin/')) return await handleAdmin(req, url, res);
    if (p === '/api/sync') return await handleSync(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(req, res, 405, { allow: 'GET, HEAD' }, 'Method not allowed');
    const podcast = PODCAST_PATH.exec(p);
    if (podcast) return await handlePodcast(req, url, res, podcast);
    if (p === '/logout') return send(req, res, 302, { location: '/login', 'set-cookie': clearCookie() }, '');
    if (p === '/login' && !authRequired()) return send(req, res, 302, { location: '/' }, '');
    const session = sessionOf(req.headers.cookie);
    if (!PUBLIC_PATHS.has(p) && !session) {
      return p.startsWith('/api/') ? json(req, res, 401, { error: 'sign in required' }) : send(req, res, 302, { location: '/login' }, '');
    }
    if (p.startsWith('/api/')) return await handleApi(req, url, res, session || { invite: null });
    return await serveStatic(req, url, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(req, res, 500, { error: 'internal error' });
    else res.end();
  }
});

export function start(port = PORT, host = HOST) {
  return new Promise((resolve) => server.listen(port, host, () => resolve(server.address())));
}

// Run directly (npm start); tests import this file and call start() themselves.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start().then(() => {
    console.log(`${BRAND.name} running at http://localhost:${PORT}`);
    if (publicUrlWarning()) console.warn(publicUrlWarning());
    console.log(authRequired() ? 'Private access: sign-in with ACCESS_CODE is required.' : 'No ACCESS_CODE set: reachable from this computer only. Set ACCESS_CODE to share it.');
    console.log(`Sources: ${ACTIVE_SOURCES.length} authorized, ${SOURCES.length - ACTIVE_SOURCES.length} disabled pending permission. Writer: ${llmEnabled() ? 'Claude' : 'extractive (no ANTHROPIC_API_KEY)'}. Voice: ${ttsUsage().label}.`);
    refresh().then(() => {
      const s = getState();
      const failed = s.report.filter((f) => !f.ok);
      console.log(`Initial refresh: ${s.assessed.length} story clusters from ${s.report.length - failed.length}/${s.report.length} feeds.`);
      if (failed.length) console.warn(`Feeds that failed: ${failed.map((f) => f.id).join(', ')} (run "npm run check-feeds" for details)`);
    }).catch(console.error);
    setInterval(() => refresh().catch(console.error), REFRESH_MS).unref();
  });
  // Stopping the server (a deploy, Ctrl-C, `docker stop`) must not lose the last few seconds of the
  // library, the usage figures or audio timings: exiting normally lets each module write its file.
  // Requests in progress (an episode being built, a page being compressed) get a few seconds to
  // finish; `docker stop` allows ten before it kills the process.
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => {
    const exit = () => process.exit(0);
    server.close(exit);
    server.closeIdleConnections?.(); // kept-alive connections with nothing in flight would hold close() open
    setTimeout(exit, SHUTDOWN_GRACE_MS).unref();
  });
}
