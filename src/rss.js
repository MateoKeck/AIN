// Minimal dependency-free RSS 2.0 / Atom / RDF parser.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…' };

export function decodeEntities(s = '') {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

function safeChar(cp) {
  try { return String.fromCodePoint(cp); } catch { return ''; }
}

export function stripHtml(s = '') {
  const strip = (x) => x.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
  const unwrapped = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  // Some feeds entity-escape their HTML (&lt;p&gt;): strip, decode, then strip again.
  return strip(decodeEntities(strip(unwrapped))).replace(/\s+/g, ' ').trim();
}

function tag(block, names) {
  for (const n of names) {
    const m = block.match(new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`, 'i'));
    if (m) return m[1];
  }
  return '';
}

function linkOf(block) {
  const atom = block.match(/<link[^>]*?href=["']([^"']+)["'][^>]*?(?:rel=["']alternate["'])?[^>]*\/?>/i);
  if (atom) return decodeEntities(atom[1]);
  const plain = tag(block, ['link']);
  return stripHtml(plain);
}

export function parseFeed(xml) {
  const blocks = xml.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) || [];
  const items = [];
  for (const b of blocks) {
    const title = stripHtml(tag(b, ['title']));
    const url = linkOf(b);
    if (!title || !url) continue;
    const summary = stripHtml(tag(b, ['description', 'summary', 'content:encoded', 'content'])).slice(0, 600);
    const dateStr = stripHtml(tag(b, ['pubDate', 'published', 'updated', 'dc:date']));
    const t = Date.parse(dateStr);
    const author = stripHtml(tag(b, ['dc:creator', 'author'])).replace(/\S+@\S+/g, '').replace(/https?:\S+/g, '').trim().slice(0, 80);
    items.push({ title, url, summary, author: author || null, publishedAt: Number.isNaN(t) ? null : t });
  }
  return items;
}
