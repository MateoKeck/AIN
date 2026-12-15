// Minimal dependency-free RSS 2.0 / Atom / RDF parser.
//
// Besides the headline, link and short description it also returns, when the feed carries them:
//   content    - the full article text as plain paragraphs (from content:encoded / content)
//   image      - the item's lead image { url, alt }
//   categories - the feed's own category labels
// Whether the app may USE the full text or the image is decided later, per source licence
// (see ingest.js). This file only parses.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', eacute: 'é', egrave: 'è', aacute: 'á', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä', atilde: 'ã', otilde: 'õ', euro: '€', pound: '£', deg: '°', copy: '©', reg: '®', trade: '™', bull: '•', middot: '·' };

export const MAX_SUMMARY = 600;
export const MAX_CONTENT = 12000;
export const MAX_TITLE = 300;
const MAX_ITEM = 400000;  // characters of one <item>; real ones are a few thousand
const MAX_ITEMS = 200;

export function decodeEntities(s = '') {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n] ?? ENTITIES[n.toLowerCase()] ?? m);
}

function safeChar(cp) {
  try { return String.fromCodePoint(cp); } catch { return ''; }
}

// A feed is untrusted input, so nothing here may take longer than a single pass over it however
// it is malformed. Patterns of the form "<x … lazily up to </x>" re-scan the rest of the text for
// every unclosed "<x", which a hostile (or just broken) feed can turn into minutes of work. The
// helpers below walk forward with indexOf instead and give up on a tag the first time it has no end.

/** ASCII-only lower-casing: the result has exactly the same length and positions as the input. */
const lowerAscii = (s) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
const isNameEnd = (ch) => ch === '>' || ch === '/' || ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r' || ch === undefined;

function unwrapCdata(s) {
  let i = s.indexOf('<![CDATA[');
  if (i === -1) return s;
  let out = '', from = 0;
  while (i !== -1) {
    const end = s.indexOf(']]>', i + 9);
    if (end === -1) break; // unclosed: leave the rest as it is
    out += s.slice(from, i) + s.slice(i + 9, end);
    from = end + 3;
    i = s.indexOf('<![CDATA[', from);
  }
  return out + s.slice(from);
}

/** Remove each <name …>…</name> for the given names (whole element, content included). */
function dropElements(x, names) {
  const lower = lowerAscii(x);
  const cuts = [];
  for (const name of names) {
    const open = '<' + name, close = '</' + name + '>';
    let i = lower.indexOf(open);
    while (i !== -1) {
      if (!isNameEnd(lower[i + open.length])) { i = lower.indexOf(open, i + open.length); continue; } // "<styles", "<asides"
      const end = lower.indexOf(close, i + open.length);
      if (end === -1) break;
      cuts.push([i, end + close.length]);
      i = lower.indexOf(open, end + close.length);
    }
  }
  if (!cuts.length) return x;
  cuts.sort((a, b) => a[0] - b[0]);
  let out = '', from = 0;
  for (const [a, b] of cuts) {
    if (a < from) continue; // inside a block already removed
    out += x.slice(from, a) + ' ';
    from = b;
  }
  return out + x.slice(from);
}
const DROPPED = ['script', 'style', 'figure', 'figcaption', 'iframe', 'noscript', 'svg', 'form', 'button', 'aside'];
const dropBlocks = (x) => dropElements(x, DROPPED);
const dropTags = (x) => x.replace(/<[^<>]+>/g, ' ');

/** The inner text of each <name …>…</name> in `block`, in order (at most `max`). */
function elements(block, name, max = 50, lower = lowerAscii(block)) {
  const out = [];
  const open = '<' + name.toLowerCase(), close = '</' + name.toLowerCase() + '>';
  let i = lower.indexOf(open);
  while (i !== -1 && out.length < max) {
    if (!isNameEnd(lower[i + open.length])) { i = lower.indexOf(open, i + open.length); continue; } // "<titles"
    const gt = lower.indexOf('>', i + open.length);
    if (gt === -1) break;
    if (lower[gt - 1] === '/') { i = lower.indexOf(open, gt + 1); continue; } // <name/>: nothing inside
    const end = lower.indexOf(close, gt + 1);
    if (end === -1) break;
    out.push(block.slice(gt + 1, end));
    i = lower.indexOf(open, end + close.length);
  }
  return out;
}

export function stripHtml(s = '') {
  const strip = (x) => dropTags(dropElements(x, ['script', 'style']));
  // Some feeds entity-escape their HTML (&lt;p&gt;): strip, decode, then strip again.
  return decodeLeftovers(strip(decodeEntities(strip(unwrapCdata(s))))).replace(/\s+/g, ' ').trim();
}

// Some feeds escape two or three times (&amp;amp;nbsp;), which leaves "&nbsp;" behind after one pass.
// The result is only ever shown as text, never as HTML, so decoding the common ones again is safe.
const LEFTOVER = /&(quot|apos|amp|nbsp|rsquo|lsquo|rdquo|ldquo|ndash|mdash|hellip|#39|#x27|#160|#xa0);/gi;
function decodeLeftovers(x) {
  for (let pass = 0; pass < 3 && x.includes('&'); pass++) {
    const next = x.replace(LEFTOVER, (m) => decodeEntities(m.toLowerCase()));
    if (next === x) break;
    x = next;
  }
  return x;
}

// Boilerplate lines that feeds append to article bodies.
const BOILERPLATE = /^(the post .{0,200} appeared first on|read more\b|continue reading|share this|related:|image:|photo:|credit:|subscribe to|sign up for|follow us|click here|written by|translated by|this (article|post|story) (was|is) (originally )?published)/i;

/** HTML -> plain text that keeps paragraph breaks ("\n\n"), without captions, embeds or boilerplate. */
export function htmlToParagraphs(s = '', max = MAX_CONTENT) {
  let x = unwrapCdata(s);
  if (!/<[a-z][^>]*>/i.test(x) && /&lt;[a-z]/i.test(x)) x = decodeEntities(x); // entity-escaped HTML
  x = dropBlocks(x)
    .replace(/<\/(p|div|h[1-6]|li|blockquote|tr|section|article)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n');
  const paras = decodeLeftovers(decodeEntities(dropTags(x))).split(/\n\s*\n|\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length >= 40 && !BOILERPLATE.test(p));
  const out = [];
  let used = 0;
  for (const p of paras) {
    if (used + p.length > max) break;
    out.push(p);
    used += p.length + 2;
  }
  return out.join('\n\n');
}

function tag(block, names, lower = lowerAscii(block)) {
  for (const n of names) {
    const found = elements(block, n, 1, lower);
    if (found.length) return found[0];
  }
  return '';
}

const tagAll = (block, name, lower) => elements(block, name, 30, lower);

const attr = (el, name) => { const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(el); return m ? decodeEntities(m[1] ?? m[2]) : ''; };

function linkOf(block) {
  // Atom: prefer rel="alternate", then a link with no rel; never rel="self"/"enclosure"/"edit".
  const links = block.match(/<link\b[^<>]*>/gi) || [];
  const withHref = links.filter((l) => /\bhref\s*=/.test(l));
  const pick = withHref.find((l) => /rel\s*=\s*["']alternate["']/i.test(l)) || withHref.find((l) => !/\brel\s*=/i.test(l));
  if (pick) return attr(pick, 'href');
  const plain = stripHtml(tag(block, ['link']));
  if (plain) return plain;
  const guid = stripHtml(tag(block, ['guid', 'id']));
  return /^https?:\/\//i.test(guid) ? guid : '';
}

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|avif)(\?|#|$)/i;

/** The item's lead image, if the feed names one. Relative URLs are resolved against the item link. */
function imageOf(block, pageUrl) {
  const candidates = [];
  for (const el of block.match(/<media:content\b[^<>]*>/gi) || []) {
    const url = attr(el, 'url');
    if (url && (/image/i.test(attr(el, 'medium') + attr(el, 'type')) || IMAGE_EXT.test(url))) candidates.push({ url, alt: attr(el, 'alt'), width: Number(attr(el, 'width')) || 0 });
  }
  for (const el of block.match(/<enclosure\b[^<>]*>/gi) || []) {
    const url = attr(el, 'url');
    if (url && (/^image\//i.test(attr(el, 'type')) || IMAGE_EXT.test(url))) candidates.push({ url, alt: attr(el, 'alt'), width: 0 });
  }
  for (const el of block.match(/<media:thumbnail\b[^<>]*>/gi) || []) {
    const url = attr(el, 'url');
    if (url) candidates.push({ url, alt: '', width: Number(attr(el, 'width')) || 0 });
  }
  // An <img> inside the description/content (possibly entity-escaped).
  const html = decodeEntities(unwrapCdata(tag(block, ['content:encoded', 'content', 'description', 'summary'])));
  const img = /<img\b[^<>]*>/i.exec(html);
  if (img) { const url = attr(img[0], 'src'); if (url) candidates.push({ url, alt: attr(img[0], 'alt'), width: Number(attr(img[0], 'width')) || 0, inline: true }); }
  if (!candidates.length) return null;
  // Prefer the largest declared image; a full-size inline image beats a small thumbnail.
  candidates.sort((a, b) => (b.width || (b.inline ? 800 : 300)) - (a.width || (a.inline ? 800 : 300)));
  for (const c of candidates) {
    try {
      const u = new URL(c.url, pageUrl || undefined);
      if (u.protocol === 'https:' || u.protocol === 'http:') return { url: u.toString(), alt: (c.alt || '').replace(/\s+/g, ' ').trim().slice(0, 300) };
    } catch { /* unusable URL: try the next one */ }
  }
  return null;
}

/** Every <item> (RSS, RDF) or <entry> (Atom), in document order. */
function itemBlocks(xml) {
  const lower = lowerAscii(xml);
  const found = [];
  for (const name of ['item', 'entry']) {
    const open = '<' + name, close = '</' + name + '>';
    let i = lower.indexOf(open);
    while (i !== -1 && found.length < MAX_ITEMS * 2) {
      if (!isNameEnd(lower[i + open.length])) { i = lower.indexOf(open, i + open.length); continue; } // "<items>" in RDF
      const end = lower.indexOf(close, i + open.length);
      if (end === -1) break;
      if (end - i <= MAX_ITEM) found.push([i, xml.slice(i, end + close.length)]);
      i = lower.indexOf(open, end + close.length);
    }
  }
  return found.sort((a, b) => a[0] - b[0]).slice(0, MAX_ITEMS).map(([, block]) => block);
}

export function parseFeed(xml) {
  const items = [];
  for (const b of itemBlocks(String(xml))) {
    const title = stripHtml(tag(b, ['title'])).slice(0, MAX_TITLE);
    const url = linkOf(b);
    if (!title || !url) continue;
    const rawShort = tag(b, ['description', 'summary']);
    const rawFull = tag(b, ['content:encoded', 'content']) || rawShort;
    const summary = stripHtml(rawShort || rawFull).slice(0, MAX_SUMMARY);
    const content = htmlToParagraphs(rawFull);
    const dateStr = stripHtml(tag(b, ['pubDate', 'published', 'updated', 'dc:date']));
    const t = Date.parse(dateStr);
    const author = stripHtml(tag(b, ['dc:creator', 'author'])).replace(/\S+@\S+/g, '').replace(/https?:\S+/g, '').trim().slice(0, 80);
    const categories = [...tagAll(b, 'category').map(stripHtml), ...(b.match(/<category\b[^<>]*\/>/gi) || []).map((el) => attr(el, 'term') || attr(el, 'label'))]
      .map((c) => c.trim()).filter((c) => c && c.length <= 60).slice(0, 12);
    items.push({
      title, url, summary,
      content: content.length > summary.length + 80 ? content : '',
      image: imageOf(b, /^https?:\/\//i.test(url) ? url : undefined),
      categories,
      author: author || null,
      publishedAt: Number.isNaN(t) ? null : t,
    });
  }
  return items;
}
