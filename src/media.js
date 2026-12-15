// Derives extra representations of a story from text we already have.
// Nothing here calls a model or fetches anything: it is free and deterministic.

import { splitSentences } from './text.js';

const MONTH = /(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+$/i;
// A match is a whole number: it cannot begin inside one (after a digit, a comma or a decimal
// point) or stop part-way through one (before more digits, grouped or not).
const NUMBER = /(?:([$€£])\s?)?(?<![\d,])(?<!\d\.)(\d[\d,]{0,17}(?:\.\d{1,12})?)(?![\d,.]*\d)(?:\s?(%|percent|million|billion|trillion|basis points|bn\b|[MB]\b))?(?![\w.]*\d)(?![a-z])/gi;
const SHORT_UNIT = { m: 'million', b: 'billion', bn: 'billion' };
// "Section 230", "Article 5", "Flight 370": a reference, not a quantity.
const REFERENCE = /\b(?:section|article|rule|title|chapter|no\.?|number|page|flight|route|resolution|act|form|part|phase|step|level|grade|room|gate|channel|version)\s$/i;

const LABEL_STOP = /^(and|or|but|as|after|before|when|while|that|which|who|in|on|at|of|to|for|by|with|from|over|the|a|an|is|are|was|were|has|have|had|will|would|could|said|says)$/i;

export function sentences(text = '') {
  // Split after sentence punctuation only when a new sentence starts, so "4.25 percent" stays whole.
  return splitSentences(text).filter((s) => s.length > 3);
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
      const [raw, currency, rawDigits, rawUnit] = m;
      if (rawUnit && SHORT_UNIT[rawUnit.toLowerCase()] && !currency) continue; // "5 M" without a currency is not money
      const unit = rawUnit ? SHORT_UNIT[rawUnit.toLowerCase()] || rawUnit : rawUnit;
      const digits = rawDigits.replace(/,+$/, '');                        // "43," at a clause end is 43
      const n = Number(digits.replace(/,/g, ''));
      const before = sentence.slice(0, m.index);
      const strong = !!(unit || currency);
      if (MONTH.test(before)) continue;                                   // "December 7"
      if (!strong && /^(19|20)\d\d$/.test(digits)) continue;              // years
      if (!strong && n < 10) continue;                                    // "three days", "2 sources"
      const value = (currency || '') + digits + (unit ? (unit === '%' ? '%' : ' ' + unit.toLowerCase()) : '');
      if (seen.has(value)) continue;
      const tail = sentence.slice(m.index + raw.length - (rawDigits.length - digits.length));
      const after = tail.replace(/^[\s,]+/, '');
      // Label = the words right after the figure, up to the first connecting word ("12,000 units | are").
      const words = (after.match(/^[A-Za-z][A-Za-z'’-]*(?:\s+[A-Za-z][A-Za-z'’-]*){0,3}/) || [''])[0].split(/\s+/).filter(Boolean);
      const stop = words.findIndex((w) => LABEL_STOP.test(w));
      const label = (stop === -1 ? words : words.slice(0, stop)).slice(0, 3).join(' ');
      // A bare count only means something with a noun after it. "Anton Zalesov, 43, a dual..." is an
      // age, "Section 230" a reference, "COP31" a name: none of them is a figure worth a card.
      if (!strong && (!label || /^,/.test(tail) || /[A-Za-z#-]$/.test(before) || REFERENCE.test(before))) continue;
      seen.add(value);
      out.push({ value, label, context: sentence });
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
