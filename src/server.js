import './env.js';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIVE_TOPICS, ACTIVE_SOURCES, SOURCES } from './sources.js';
import { refresh, getState } from './pipeline.js';
import { parseProfile, editionFor, rundownFor, feedFor } from './editions.js';
import { audioFor, ttsUsage } from './tts.js';
import { llmEnabled } from './llm.js';
import { authRequired, checkCode, sessionCookie, clearCookie, validSession, allowAttempt, clearAttempts, adminEnabled, validAdmin, deviceId, deviceCookie } from './auth.js';
import { dropPublisher } from './pipeline.js';
import { invalidateEditions } from './editions.js';
import { correctStory, removeStory, removePublisher, unblockPublisher, libraryStats, listStories } from './library.js';
import { meter, report as costReport } from './meter.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PORT = Number(process.env.PORT || 3000);
// Private by default: with no ACCESS_CODE the app is reachable from this computer only.
const HOST = process.env.HOST || (authRequired() ? '0.0.0.0' : '127.0.0.1');
const REFRESH_MS = 30 * 60 * 1000;
const MANUAL_REFRESH_MIN_MS = 60 * 1000;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};
// Reachable without signing in: only what the sign-in page itself needs.
const PUBLIC_PATHS = new Set(['/login', '/login.js', '/styles.css', '/icon.svg', '/manifest.webmanifest', '/api/login']);

function send(req, res, code, headers, body) {
  res.writeHead(code, { ...SECURITY, ...headers });
  if (req.method !== 'HEAD' && body) meter.bytes(headers['content-type'] === 'audio/mpeg' ? 'audio' : String(headers['content-type'] || '').startsWith('application/json') ? 'api' : 'static', Buffer.byteLength(body));
  res.end(req.method === 'HEAD' ? undefined : body);
}
const json = (req, res, code, body, headers = {}) => send(req, res, code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }, JSON.stringify(body));
const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';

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
  if (!checkCode(code)) return json(req, res, 401, { error: 'That code is not right.' });
  clearAttempts(ip);
  return json(req, res, 200, { ok: true }, { 'set-cookie': sessionCookie(req.headers['x-forwarded-proto'] === 'https') });
}

function sendAudio(req, res, buf) {
  const headers = { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=31536000, immutable' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (!m || (!m[1] && !m[2])) return send(req, res, 200, { ...headers, 'content-length': buf.length }, buf);
  let start = m[1] ? Number(m[1]) : Math.max(0, buf.length - Number(m[2]));
  let end = m[1] && m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
  if (start > end || start >= buf.length) return send(req, res, 416, { 'content-range': `bytes */${buf.length}` }, '');
  return send(req, res, 206, { ...headers, 'content-range': `bytes ${start}-${end}/${buf.length}`, 'content-length': end - start + 1 }, buf.subarray(start, end + 1));
}

async function handleApi(req, url, res) {
  const p = url.pathname;
  if (p === '/api/topics') return json(req, res, 200, ACTIVE_TOPICS);
  if (p === '/api/sources') {
    return json(req, res, 200, ACTIVE_SOURCES.map((s) => ({ name: s.name, kind: s.kind, tier: s.tier, license: s.permission.license, licenseUrl: s.permission.licenseUrl, attribution: s.permission.attribution })));
  }
  if (p === '/api/status') {
    const s = getState();
    return json(req, res, 200, {
      updatedAt: s.updatedAt, lastAttemptAt: s.lastAttemptAt, stale: s.stale, clusters: s.assessed.length, feeds: s.report, library: libraryStats(),
      sources: { authorized: ACTIVE_SOURCES.length, disabled: SOURCES.length - ACTIVE_SOURCES.length },
      ai: { writer: llmEnabled() ? 'claude' : 'extractive', voice: ttsUsage() },
    });
  }
  if (p === '/api/refresh') {
    if (Date.now() - getState().lastAttemptAt < MANUAL_REFRESH_MIN_MS) return json(req, res, 200, { ok: true, skipped: 'refreshed less than a minute ago' });
    await refresh();
    return json(req, res, 200, { ok: true });
  }
  if (p === '/api/edition') return json(req, res, 200, await editionFor(parseProfile(url.searchParams), { uid: deviceId(req.headers.cookie) }));
  if (p === '/api/rundown') return json(req, res, 200, await rundownFor(parseProfile(url.searchParams)));
  if (p === '/api/feed') return json(req, res, 200, await feedFor(parseProfile(url.searchParams)));
  const audio = /^\/api\/audio\/([a-f0-9]{32})\.mp3$/.exec(p);
  if (audio) {
    try {
      const buf = await audioFor(audio[1]);
      return buf ? sendAudio(req, res, buf) : json(req, res, 404, { error: 'audio not available' });
    } catch (e) {
      // Budget reached or the voice service failed: the app falls back to the device voice.
      return json(req, res, 503, { error: e.code === 'BUDGET' ? 'daily voice budget reached' : 'voice service unavailable' });
    }
  }
  return json(req, res, 404, { error: 'not found' });
}

// Editorial and cost controls. Off unless ADMIN_TOKEN is set; never reachable with the reader access code alone.
async function handleAdmin(req, url, res) {
  if (!adminEnabled()) return json(req, res, 404, { error: 'not found' });
  if (!validAdmin(req.headers['x-admin-token'])) return json(req, res, 403, { error: 'admin token required' });
  const p = url.pathname;
  if (req.method === 'GET' && p === '/api/admin/costs') return json(req, res, 200, costReport({ window: Number(url.searchParams.get('days')) || 30 }));
  if (req.method === 'GET' && p === '/api/admin/library') return json(req, res, 200, { stats: libraryStats(), stories: listStories().slice(0, 200) });
  if (req.method !== 'POST') return json(req, res, 405, { error: 'method not allowed' });
  let body = {};
  try { body = JSON.parse(await readBody(req, 16384) || '{}'); } catch { return json(req, res, 400, { error: 'bad request' }); }
  let result;
  if (p === '/api/admin/correct') result = correctStory(String(body.id || ''), body) ? { ok: true } : null;
  else if (p === '/api/admin/remove-story') result = removeStory(String(body.id || '')) ? { ok: true } : null;
  else if (p === '/api/admin/remove-publisher') { result = removePublisher(String(body.group || '')); dropPublisher(); }
  else if (p === '/api/admin/unblock-publisher') { unblockPublisher(String(body.group || '')); result = { ok: true }; }
  else return json(req, res, 404, { error: 'not found' });
  if (!result) return json(req, res, 404, { error: 'no such story' });
  invalidateEditions(); // readers get the corrected / reduced library on their next request
  return json(req, res, 200, result);
}

async function serveStatic(req, url, res) {
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { return send(req, res, 400, {}, 'Bad request'); }
  if (p === '/') p = '/index.html';
  if (p === '/login') p = '/login.html';
  const file = path.join(ROOT, path.normalize(p));
  if (!file.startsWith(ROOT + path.sep)) return send(req, res, 403, {}, 'Forbidden');
  try {
    const data = await readFile(file);
    // no-cache = always revalidate, so UI updates reach installed apps immediately.
    const headers = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' };
    // An anonymous device id, used only to count active readers for cost-per-user reporting.
    if (p === '/index.html' && !deviceId(req.headers.cookie)) headers['set-cookie'] = deviceCookie(req.headers['x-forwarded-proto'] === 'https');
    send(req, res, 200, headers, data);
  } catch {
    send(req, res, 404, { 'content-type': 'text/plain' }, 'Not found');
  }
}

export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    if (req.method === 'POST' && p === '/api/login') return await login(req, res);
    if (p.startsWith('/api/admin/')) return await handleAdmin(req, url, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(req, res, 405, { allow: 'GET, HEAD' }, 'Method not allowed');
    if (p === '/logout') return send(req, res, 302, { location: '/login', 'set-cookie': clearCookie() }, '');
    if (p === '/login' && !authRequired()) return send(req, res, 302, { location: '/' }, '');
    if (!PUBLIC_PATHS.has(p) && !validSession(req.headers.cookie)) {
      return p.startsWith('/api/') ? json(req, res, 401, { error: 'sign in required' }) : send(req, res, 302, { location: '/login' }, '');
    }
    if (p.startsWith('/api/')) return await handleApi(req, url, res);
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
    console.log(`Daily Edition running at http://localhost:${PORT}`);
    console.log(authRequired() ? 'Private access: sign-in with ACCESS_CODE is required.' : 'No ACCESS_CODE set: reachable from this computer only. Set ACCESS_CODE to share it.');
    console.log(`Sources: ${ACTIVE_SOURCES.length} authorized, ${SOURCES.length - ACTIVE_SOURCES.length} disabled pending permission. Writer: ${llmEnabled() ? 'Claude' : 'extractive (no ANTHROPIC_API_KEY)'}. Voice: ${ttsUsage().mode === 'openai' ? 'OpenAI' : 'device voice (no OPENAI_API_KEY)'}.`);
    refresh().then(() => {
      const s = getState();
      const failed = s.report.filter((f) => !f.ok);
      console.log(`Initial refresh: ${s.assessed.length} story clusters from ${s.report.length - failed.length}/${s.report.length} feeds.`);
      if (failed.length) console.warn(`Feeds that failed: ${failed.map((f) => f.id).join(', ')} (run "npm run check-feeds" for details)`);
    }).catch(console.error);
    setInterval(() => refresh().catch(console.error), REFRESH_MS).unref();
  });
}
