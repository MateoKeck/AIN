// Licensed imagery. An image is only ever registered here by ingest.js, and only for sources
// whose licence covers their pictures (see `images` in sources.js). The app never hot-links:
// each picture is fetched once by the server, checked, cached on disk and served from our own
// origin, so readers' devices never contact a third party and the strict CSP stays intact.
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { readdirSync, statSync, unlinkSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { USER_AGENT } from './ingest.js';
import { limiter } from './llm.js';
import { meter } from './meter.js';

const DIR = path.join(DATA_DIR, 'images');
const MAX_BYTES = 6 * 1024 * 1024;
const MAX_KNOWN = 4000;
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
const MIME = Object.fromEntries(Object.entries(TYPES).map(([m, e]) => [e, m]));
const known = new Map();    // id -> origin url
const inflight = new Map();
const failed = new Map();   // id -> time of last failure (don't hammer a broken image)
const limit = limiter(4);

export const imageId = (url) => crypto.createHash('sha256').update(url).digest('hex').slice(0, 24);

/** Only plain public web addresses: never localhost, private ranges or raw IPs. */
export function isPublicUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    if (!host.includes('.') || net.isIP(host.replace(/^\[|\]$/g, '')) || host.endsWith('.local') || host.endsWith('.internal') || host === 'localhost') return false;
    return !u.username && !u.password;
  } catch { return false; }
}

/** Remember a licensed image; returns what the client needs to show it, or null if unusable. */
export function registerImage(image) {
  if (!image?.url || !isPublicUrl(image.url)) return null;
  const id = imageId(image.url);
  known.delete(id);
  known.set(id, image.url);
  if (known.size > MAX_KNOWN) known.delete(known.keys().next().value);
  return { id, url: `/api/image/${id}`, alt: image.alt || '', credit: image.credit || '', license: image.license || null };
}

function sniff(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
  if (buf.toString('ascii', 4, 12) === 'ftypavif') return 'image/avif';
  return null;
}

// Addresses a feed must never be able to make this server contact: loopback, private networks,
// link-local (cloud metadata lives there), carrier NAT, multicast, documentation ranges.
const BLOCKED = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) BLOCKED.addSubnet(a, n, 'ipv4');
// (IPv4-mapped IPv6 addresses are checked against the IPv4 rules above by BlockList itself.)
for (const [a, n] of [['::', 127], ['64:ff9b::', 96], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) BLOCKED.addSubnet(a, n, 'ipv6');
export const isBlockedAddress = (address, family) => BLOCKED.check(address, family === 6 || family === 'ipv6' ? 'ipv6' : 'ipv4');

/** Resolve a hostname and refuse it unless EVERY address it resolves to is a public one. */
async function resolvePublic(hostname, lookup = dns.lookup) {
  const addrs = await lookup(hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isBlockedAddress(a.address, a.family))) throw new Error('address not allowed');
  return addrs[0];
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TIMEOUT_MS = 15000;

/**
 * Fetch an image without trusting the URL: the name is resolved and checked first, the request
 * is pinned to the address that was checked (so DNS cannot change its answer in between), every
 * redirect hop goes through the same checks, and the body is counted as it arrives.
 */
export async function fetchPublic(url, { hops = 0, lookup, deadline = Date.now() + TIMEOUT_MS } = {}) {
  if (!isPublicUrl(url)) throw new Error('address not allowed');
  const u = new URL(url);
  const addr = await resolvePublic(u.hostname, lookup);
  const pinned = (_host, opts, cb) => (opts?.all ? cb(null, [{ address: addr.address, family: addr.family }]) : cb(null, addr.address, addr.family));
  const res = await new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).get(u, { lookup: pinned, timeout: TIMEOUT_MS, headers: { 'user-agent': USER_AGENT, accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' } }, resolve);
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
  if (REDIRECTS.has(res.statusCode) && res.headers.location) {
    res.resume();
    if (hops >= 3) throw new Error('too many redirects');
    return fetchPublic(new URL(res.headers.location, u).href, { hops: hops + 1, lookup, deadline });
  }
  if (res.statusCode !== 200) { res.resume(); throw new Error('HTTP ' + res.statusCode); }
  if (Number(res.headers['content-length'] || 0) > MAX_BYTES) { res.destroy(); throw new Error('image too large'); }
  const timer = setTimeout(() => res.destroy(new Error('timed out')), Math.max(1000, deadline - Date.now()));
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of res) {
      size += chunk.length;
      if (size > MAX_BYTES) { res.destroy(); throw new Error('image too large'); } // stop reading, don't buffer it
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally { clearTimeout(timer); }
}

async function download(id, url) {
  const buf = await fetchPublic(url);
  const type = sniff(buf); // trust the bytes, not the header
  if (!type) throw new Error('not an image');
  await mkdir(DIR, { recursive: true });
  const file = path.join(DIR, `${id}.${TYPES[type]}`);
  await writeFile(file + '.tmp', buf);
  await rename(file + '.tmp', file);
  return { buf, type };
}

/** The picture for a registered id: { buf, type } or null. Fetched once, then served from disk. */
export async function imageFor(id) {
  if (!/^[a-f0-9]{24}$/.test(id)) return null;
  for (const ext of Object.keys(MIME)) {
    try { const buf = await readFile(path.join(DIR, `${id}.${ext}`)); meter.cache('image', true); return { buf, type: MIME[ext] }; } catch { /* next */ }
  }
  const url = known.get(id);
  if (!url || Date.now() - (failed.get(id) || 0) < 10 * 60 * 1000) return null;
  if (inflight.has(id)) return inflight.get(id);
  meter.cache('image', false);
  const job = limit(() => download(id, url)).catch((e) => { failed.set(id, Date.now()); if (failed.size > 2000) failed.clear(); console.warn(`[images] ${id}: ${e.message}`); return null; }).finally(() => inflight.delete(id));
  inflight.set(id, job);
  return job;
}

export function pruneImages(maxAgeMs, now = Date.now()) {
  let n = 0;
  try { for (const f of readdirSync(DIR)) { const p = path.join(DIR, f); if (now - statSync(p).mtimeMs > maxAgeMs) { unlinkSync(p); n++; } } } catch { /* none yet */ }
  return n;
}
