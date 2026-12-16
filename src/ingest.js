import { ACTIVE_SOURCES, isAuthorized } from './sources.js';
import { parseFeed } from './rss.js';
import { isBlocked } from './library.js';

const DEFAULT_MAX_AGE_HOURS = 72;
const MAX_BODY = 8000; // characters of licensed full text kept per report
export const USER_AGENT = 'AINA-NewsBot/1.0 (+news aggregator; reads openly licensed feeds; respects publisher links)';
const TRACKING_PARAM = /^(utm_|at_|ref$|cmp$|smid$|partner$|emc$|ocid$|src$|ito$)/i;

/** Accept only http(s) links (a feed must never be able to inject javascript: URLs) and strip tracking params. */
export function cleanUrl(raw) {
  try {
    const u = new URL(String(raw).trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAM.test(k)) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return null;
  }
}

const MAX_FEED_BYTES = 3 * 1024 * 1024; // the largest real feed we read is about a tenth of this

/** A response body as text, refusing anything larger than `max` bytes without buffering it all first. */
export async function readCapped(res, max) {
  if (Number(res.headers.get('content-length') || 0) > max) { await res.body?.cancel().catch(() => {}); throw new Error('feed too large'); }
  if (!res.body) return (await res.text()).slice(0, max);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) throw new Error('feed too large'); // leaving the loop cancels the download
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchFeed(src, timeoutMs = 10000) {
  const res = await fetch(src.url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'user-agent': USER_AGENT, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const items = parseFeed(await readCapped(res, MAX_FEED_BYTES));
  if (!items.length) throw new Error('no items parsed');
  return items;
}

/** Stamp a feed item with everything downstream needs to know about where it came from. */
export function toArticle(item, src, now = Date.now()) {
  const url = cleanUrl(item.url);
  if (!url) return null;
  if (src.include && !src.include.test(url)) return null;                 // e.g. press releases only
  if (src.exclude && src.exclude.test(item.title)) return null;           // maintenance notices, podcasts, appeals
  if (src.only && !src.only.test(item.title)) return null;                // e.g. headline statistics only
  const summary = src.strip ? (item.summary || '').replace(src.strip, '') : item.summary || '';
  const author = item.author && item.author !== src.name && !/^(fda|staff)$/i.test(item.author) ? item.author : null;
  const p = src.permission || {};
  // Full text and images are kept only where the source's licence covers them.
  const body = p.fullText === true && item.content ? item.content.slice(0, MAX_BODY) : ''; // explicit opt-in, like images
  // Pictures need their own explicit grant: an object naming the credit and licence, never just "true".
  const grant = p.images && typeof p.images === 'object' && (p.images.license || p.license) ? p.images : null;
  const image = grant && item.image && cleanUrl(item.image.url)
    ? { url: cleanUrl(item.image.url), alt: item.image.alt || '', credit: grant.credit || p.attribution || src.name, license: grant.license || p.license, group: src.group }
    : null;
  return {
    title: item.title, summary, body, textOk: p.fullText === true, image, categories: item.categories || [], author, url,
    publishedAt: Math.min(item.publishedAt ?? now, now), // undated or future-dated items count as "now"
    source: src.name, sourceId: src.id, sourceGroup: src.group, tier: src.tier, topicHints: src.topics,
    kind: src.kind || 'newsroom', orgType: src.orgType || null, topicLock: !!src.lock, form: src.form || null, disclosure: src.disclosure || null,
    license: p.license || null, licenseUrl: p.licenseUrl || null, attribution: p.attribution || null,
  };
}

/** Fetch every AUTHORIZED feed in parallel; failures are tolerated and reported. */
export async function ingestAll({ now = Date.now(), sources = ACTIVE_SOURCES } = {}) {
  sources = sources.filter(isAuthorized); // belt and braces: an unlicensed source can never be fetched
  sources = sources.filter((src) => !isBlocked(src.group)); // publishers removed by an editor stay removed
  const results = await Promise.allSettled(sources.map((s) => fetchFeed(s)));
  const articles = [];
  const report = [];
  const seen = new Set();
  results.forEach((r, i) => {
    const src = sources[i];
    if (r.status !== 'fulfilled') { report.push({ id: src.id, ok: false, error: String(r.reason?.message || r.reason) }); return; }
    const maxAge = (src.maxAgeHours || DEFAULT_MAX_AGE_HOURS) * 3600 * 1000;
    let kept = 0;
    const cap = src.maxItems || 40;
    for (const it of r.value.slice(0, 60)) {
      if (kept >= cap) break;
      const a = toArticle(it, src, now);
      if (!a || seen.has(a.url) || now - a.publishedAt > maxAge) continue;
      seen.add(a.url);
      articles.push(a);
      kept++;
    }
    report.push({ id: src.id, ok: true, kept });
  });
  return { articles, report };
}
