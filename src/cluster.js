// Groups articles about the same event using TF-IDF cosine similarity on
// title (weighted 2x) + summary, with a named-entity overlap guard.
import { tokenize, entities } from './text.js';

const WINDOW_MS = 48 * 3600 * 1000;

function vectorize(article) {
  const tf = new Map();
  for (const t of tokenize(article.title)) tf.set(t, (tf.get(t) || 0) + 2);
  for (const t of tokenize(article.summary || '')) tf.set(t, (tf.get(t) || 0) + 1);
  return tf;
}

function cosine(a, b, idf) {
  let dot = 0, na = 0, nb = 0;
  for (const [t, v] of a) {
    const w = v * (idf.get(t) || 1);
    na += w * w;
    const o = b.get(t);
    if (o) dot += w * o * (idf.get(t) || 1);
  }
  for (const [t, v] of b) { const w = v * (idf.get(t) || 1); nb += w * w; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function sharedCount(a, b) {
  let n = 0;
  for (const t of a.keys()) if (b.has(t)) n++;
  return n;
}

export function cluster(articles, { threshold = 0.32 } = {}) {
  const docs = articles.map((a) => ({ a, vec: vectorize(a), ents: entities(a.title + '. ' + (a.summary || '')) }));
  // Inverse document frequency over this batch.
  const df = new Map();
  for (const d of docs) for (const t of d.vec.keys()) df.set(t, (df.get(t) || 0) + 1);
  const idf = new Map();
  for (const [t, c] of df) idf.set(t, Math.log(1 + docs.length / c));

  const clusters = [];
  const sorted = [...docs].sort((x, y) => (y.a.publishedAt || 0) - (x.a.publishedAt || 0));
  for (const d of sorted) {
    let best = null, bestScore = 0;
    for (const c of clusters) {
      if (c.members.some((m) => m.a.sourceGroup === d.a.sourceGroup && m.a.url === d.a.url)) continue;
      if (Math.abs((c.latest || 0) - (d.a.publishedAt || 0)) > WINDOW_MS) continue;
      const sim = cosine(d.vec, c.centroid, idf);
      const shared = sharedCount(d.vec, c.centroid);
      let entShared = 0;
      for (const e of d.ents) if (c.ents.has(e)) entShared++;
      // Need strong lexical similarity AND either shared entities or high similarity.
      if (sim >= threshold && shared >= 3 && (entShared >= 1 || sim >= threshold + 0.1) && sim > bestScore) {
        best = c; bestScore = sim;
      }
    }
    if (best) {
      best.members.push(d);
      for (const [t, v] of d.vec) best.centroid.set(t, (best.centroid.get(t) || 0) + v);
      for (const e of d.ents) best.ents.add(e);
      best.latest = Math.max(best.latest || 0, d.a.publishedAt || 0);
    } else {
      clusters.push({ members: [d], centroid: new Map(d.vec), ents: new Set(d.ents), latest: d.a.publishedAt || 0 });
    }
  }
  return clusters.map((c, i) => ({
    // Stable id: anchored on the earliest report, so the id survives later outlets joining the
    // story. Saved stories and "already read" tracking depend on this.
    id: 'c' + hash([...c.members].sort((x, y) => (x.a.publishedAt || 0) - (y.a.publishedAt || 0) || x.a.url.localeCompare(y.a.url))[0].a.url),
    articles: c.members.map((m) => m.a),
  }));
}

function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
