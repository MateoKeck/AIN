// Derives extra representations of a story from text we already have.
// Nothing here calls a model or fetches anything: it is free and deterministic.

const MONTH = /(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+$/i;
const NUMBER = /(?:([$€£])\s?)?(\d[\d,]*(?:\.\d+)?)(?:\s?(%|percent|million|billion|trillion|basis points))?(?![\w.]*\d)(?![a-z])/gi;

const LABEL_STOP = /^(and|or|but|as|after|before|when|while|that|which|who|in|on|at|of|to|for|by|with|from|over|the|a|an|is|are|was|were|has|have|had|will|would|could|said|says)$/i;

export function sentences(text = '') {
  // Split after sentence punctuation only when a new sentence starts, so "4.25 percent" stays whole.
  return text.split(/(?<=[.!?…]["”']?)\s+(?=[A-Z0-9"“(])/).map((s) => s.trim()).filter((s) => s.length > 3);
}

/**
 * Key figures for a "By the numbers" card: [{ value, label, context }].
 * Only "strong" figures qualify: money, percentages, large units, or counts of 10 or more.
 */
export function keyNumbers(text = '', max = 3) {
  const out = [];
  const seen = new Set();
  for (const sentence of sentences(text)) {
    NUMBER.lastIndex = 0;
    let m;
    while ((m = NUMBER.exec(sentence)) && out.length < max) {
      const [raw, currency, digits, unit] = m;
      const n = Number(digits.replace(/,/g, ''));
      const before = sentence.slice(0, m.index);
      if (MONTH.test(before)) continue;                                   // "December 7"
      if (!unit && !currency && /^(19|20)\d\d$/.test(digits)) continue;   // years
      if (!unit && !currency && n < 10) continue;                         // "three days", "2 sources"
      const value = (currency || '') + digits + (unit ? (unit === '%' ? '%' : ' ' + unit.toLowerCase()) : '');
      if (seen.has(value)) continue;
      seen.add(value);
      const after = sentence.slice(m.index + raw.length).replace(/^[\s,]+/, '');
      // Label = the words right after the figure, up to the first connecting word ("12,000 units | are").
      const words = (after.match(/^[A-Za-z][A-Za-z'’-]*(?:\s+[A-Za-z][A-Za-z'’-]*){0,3}/) || [''])[0].split(/\s+/).filter(Boolean);
      const stop = words.findIndex((w) => LABEL_STOP.test(w));
      out.push({ value, label: (stop === -1 ? words : words.slice(0, stop)).slice(0, 3).join(' '), context: sentence });
    }
  }
  return out;
}

/** Up to `max` short takeaways: distinct sentences drawn from the story's source excerpts. */
export function extractTakeaways(summaryText, excerpts = [], max = 3) {
  const picked = [];
  const key = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(' ').filter((w) => w.length > 3).slice(0, 6).join(' ');
  const seen = new Set();
  for (const s of [...sentences(summaryText), ...excerpts.flatMap(sentences)]) {
    const k = key(s);
    if (!k || seen.has(k) || s.length > 200) continue;
    seen.add(k);
    picked.push(s);
    if (picked.length >= max) break;
  }
  return picked;
}

/**
 * Sentences that each add something new: a sentence is skipped when most of its content
 * words already appeared in one we kept (different outlets often restate the same fact).
 */
export function distinctSentences(excerpts = [], max = 8) {
  const words = (t) => new Set(t.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 3));
  const kept = [];
  for (const s of excerpts.flatMap(sentences)) {
    if (s.length > 260) continue;
    const w = words(s);
    if (w.size < 3) continue;
    const repeats = kept.some((k) => { let shared = 0; for (const x of w) if (k.w.has(x)) shared++; return shared / Math.min(w.size, k.w.size) > 0.6; });
    if (repeats) continue;
    kept.push({ s, w });
    if (kept.length >= max) break;
  }
  return kept.map((k) => k.s);
}
