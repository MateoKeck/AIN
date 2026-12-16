// Licensed imagery. An image is only ever registered here by ingest.js, and only for sources
// whose licence covers their pictures (see `images` in sources.js). The app never hot-links:
// each picture is fetched once by the server, checked, cached on disk and served from our own
// origin, so readers' devices never contact a third party and the strict CSP stays intact.
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { USER_AGENT } from './ingest.js';
import { isBlocked } from './library.js';
import { limiter } from './llm.js';
import { meter } from './meter.js';

const DIR = path.join(DATA_DIR, 'images');
const MAX_BYTES = 6 * 1024 * 1024;
const MAX_KNOWN = 4000;
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
const MIME = Object.fromEntries(Object.entries(TYPES).map(([m, e]) => [e, m]));
const known = new Map();    // id -> { url, group }
// Which publisher each cached picture came from, kept on disk so a publisher's pictures can be
// deleted with it even after a restart.
const OWNERS = path.join(DIR, 'owners.json');
let owners = {};
let recorded = false;
try { const o = JSON.parse(readFileSync(OWNERS, 'utf8')); if (o && typeof o === 'object' && !Array.isArray(o)) { owners = o; recorded = true; } } catch { /* none yet, or unreadable */ }
// A cached picture is only kept while the record says where it came from. One without an entry
// could be served but never deleted with its publisher, so it is removed at start-up and fetched
// again on demand, this time with a record. That covers the first start since owners were
// recorded, a damaged record (both: nothing is known, so the cache is emptied), and a picture
// whose entry never reached the disk because the save failed or the server stopped first.
try {
  mkdirSync(DIR, { recursive: true });
  for (const f of readdirSync(DIR)) {
    if (f.startsWith('owners.json')) continue;
    if (f.endsWith('.tmp') || !Object.hasOwn(owners, f.split('.')[0])) unlinkSync(path.join(DIR, f));
  }
  if (!recorded) writeFileSync(OWNERS, '{}');
} catch (e) { console.warn(`[images] could not prepare the picture cache: ${e.message}`); }
// One write-and-rename at a time: overlapping writes to the same temporary file can corrupt it.
// A failed save is reported and does not hold up the next one.
let ownersQueue = Promise.resolve();
const saveOwners = () => (ownersQueue = ownersQueue.then(async () => {
  await mkdir(DIR, { recursive: true });
  await writeFile(OWNERS + '.tmp', JSON.stringify(owners));
  await rename(OWNERS + '.tmp', OWNERS);
}).catch((e) => console.warn(`[images] could not save the record of picture owners: ${e.message}`)));
/** Resolves once the record on disk is up to date with every change made so far. */
export const ownersSaved = () => ownersQueue;
// Counts publisher removals, so a download that was already under way when its publisher was
// removed does not put the picture back.
const removals = new Map(); // group -> number of times removed
const removalsOf = (group) => removals.get(group) || 0;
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
    if (u.port && u.port !== '80' && u.port !== '443') return false; // pictures live on ordinary web ports; anything else is a probe
    return !u.username && !u.password;
  } catch { return false; }
}

/** Remember a licensed image; returns what the client needs to show it, or null if unusable. */
export function registerImage(image) {
  if (!image?.url || !isPublicUrl(image.url)) return null;
  // A story that was being written when its publisher was removed finishes afterwards: its
  // picture must not be put back on the list.
  if (image.group && isBlocked(image.group)) return null;
  const id = imageId(image.url);
  known.delete(id);
  known.set(id, { url: image.url, group: image.group || null });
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

const TIMEOUT_MS = 15000; // for the whole fetch: name lookup, every redirect, headers and body together

// Addresses a feed must never be able to make this server contact: loopback, private networks,
// link-local (cloud metadata lives there), carrier NAT, multicast, documentation ranges.
const BLOCKED = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) BLOCKED.addSubnet(a, n, 'ipv4');
// (IPv4-mapped IPv6 addresses are checked against the IPv4 rules above by BlockList itself.)
// Also every IPv6 form that carries or tunnels an IPv4 address (IPv4-compatible, NAT64, 6to4, Teredo),
// since the address inside could be a private one.
for (const [a, n] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) BLOCKED.addSubnet(a, n, 'ipv6');
BLOCKED.addSubnet('192.88.99.0', 24, 'ipv4'); // 6to4 relay anycast
export const isBlockedAddress = (address, family) => BLOCKED.check(address, family === 6 || family === 'ipv6' ? 'ipv6' : 'ipv4');

/** Resolve a hostname and refuse it unless EVERY address it resolves to is a public one. */
async function resolvePublic(hostname, lookup = dns.lookup, deadline = Date.now() + TIMEOUT_MS) {
  let timer;
  const addrs = await Promise.race([
    lookup(hostname, { all: true }),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), Math.max(1, deadline - Date.now())); }),
  ]).finally(() => clearTimeout(timer));
  if (!addrs.length || addrs.some((a) => isBlockedAddress(a.address, a.family))) throw new Error('address not allowed');
  return addrs[0];
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch an image without trusting the URL: the name is resolved and checked first, the request
 * is pinned to the address that was checked (so DNS cannot change its answer in between), every
 * redirect hop goes through the same checks, and the body is counted as it arrives.
 */
export async function fetchPublic(url, { hops = 0, lookup, deadline = Date.now() + TIMEOUT_MS } = {}) {
  if (!isPublicUrl(url)) throw new Error('address not allowed');
  const u = new URL(url);
  if (Date.now() >= deadline) throw new Error('timed out');
  const addr = await resolvePublic(u.hostname, lookup, deadline);
  const pinned = (_host, opts, cb) => (opts?.all ? cb(null, [{ address: addr.address, family: addr.family }]) : cb(null, addr.address, addr.family));
  const res = await new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).get(u, { lookup: pinned, timeout: TIMEOUT_MS, headers: { 'user-agent': USER_AGENT, accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' } }, (r) => { clearTimeout(timer); resolve(r); });
    // The socket timeout only notices silence. A server that trickles bytes forever is cut off by the overall deadline.
    const timer = setTimeout(() => req.destroy(new Error('timed out')), Math.max(1, deadline - Date.now()));
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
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

// A download stopped because its publisher was removed. Not a fault of the picture: it is not
// held against it, so the picture is available straight away if the publisher is allowed back.
const withdrawnError = () => Object.assign(new Error('its publisher was removed'), { code: 'WITHDRAWN' });

async function download(id, { url, group }, startedAt = removalsOf(group)) {
  const withdrawn = () => group && (removalsOf(group) !== startedAt || isBlocked(group));
  if (withdrawn()) throw withdrawnError(); // removed while this waited its turn
  const buf = await fetchPublic(url);
  const type = sniff(buf); // trust the bytes, not the header
  if (!type) throw new Error('not an image');
  if (withdrawn()) throw withdrawnError();
  await mkdir(DIR, { recursive: true });
  const file = path.join(DIR, `${id}.${TYPES[type]}`);
  await writeFile(file + '.tmp', buf);
  if (withdrawn()) { await rm(file + '.tmp', { force: true }); throw withdrawnError(); }
  await rename(file + '.tmp', file);
  // The removal can also land while the rename is pending: take the file back out.
  if (withdrawn()) { await rm(file, { force: true }); throw withdrawnError(); }
  // Every cached picture gets an entry, with or without a publisher: start-up keeps only those.
  owners[id] = group || '';
  saveOwners();
  return { buf, type };
}

/** The picture for a registered id: { buf, type } or null. Fetched once, then served from disk. */
export async function imageFor(id) {
  if (!/^[a-f0-9]{24}$/.test(id)) return null;
  // While this picture is being downloaded its file can already be on disk without a recorded
  // owner. A second request waits for that download instead of reading the file early.
  if (inflight.has(id)) return inflight.get(id);
  // The publisher to check after the read: the recorded owner, or the one it is listed under.
  const owner = owners[id] || known.get(id)?.group;
  const removedBefore = owner ? removalsOf(owner) : 0;
  for (const ext of Object.keys(MIME)) {
    let buf;
    try { buf = await readFile(path.join(DIR, `${id}.${ext}`)); } catch { continue; }
    // The publisher can be removed while the file is being read: those bytes are not sent.
    if (owner && (removalsOf(owner) !== removedBefore || isBlocked(owner))) return null;
    meter.cache('image', true);
    return { buf, type: MIME[ext] };
  }
  const entry = known.get(id);
  if (!entry || (entry.group && isBlocked(entry.group)) || Date.now() - (failed.get(id) || 0) < 10 * 60 * 1000) return null;
  if (inflight.has(id)) return inflight.get(id); // started while this request was looking on disk
  meter.cache('image', false);
  const startedAt = removalsOf(entry.group); // read now, not when the queue reaches it
  const job = limit(() => download(id, entry, startedAt)).catch((e) => { if (e.code !== 'WITHDRAWN') { failed.set(id, Date.now()); if (failed.size > 2000) failed.clear(); } console.warn(`[images] ${id}: ${e.message}`); return null; }).finally(() => inflight.delete(id));
  inflight.set(id, job);
  return job;
}

export function pruneImages(maxAgeMs, now = Date.now()) {
  let n = 0;
  try {
    for (const f of readdirSync(DIR)) {
      if (f.startsWith('owners.json')) continue;
      const p = path.join(DIR, f);
      if (now - statSync(p).mtimeMs > maxAgeMs) { unlinkSync(p); delete owners[f.split('.')[0]]; n++; }
    }
  } catch { /* none yet */ }
  if (n) saveOwners();
  return n;
}

/** Publisher-level removal: forget and delete every picture that came from this publisher. */
export function dropImagesOf(group) {
  removals.set(group, removalsOf(group) + 1);
  const ids = new Set(Object.entries(owners).filter(([, g]) => g === group).map(([id]) => id));
  for (const [id, entry] of known) if (entry.group === group) { ids.add(id); known.delete(id); }
  let n = 0;
  for (const id of ids) {
    delete owners[id];
    for (const ext of Object.keys(MIME)) { try { unlinkSync(path.join(DIR, `${id}.${ext}`)); n++; } catch { /* not cached */ } }
  }
  if (ids.size) saveOwners();
  return n;
}
