// Shared text utilities: tokenizing, light stemming, stopwords.

const STOP = new Set(('a an and are as at be but by for from has have he her his how i in is it its of on or our she so that the their them they this to up was we were what when where which who why will with you your said says say after over new more not no than into out about amid against also could would may might can just now been being do does did vs via per live update updates watch report reports').split(' '));

export function stem(w) {
  return w
    .replace(/(ing|ed|es|s)$/i, (m, _s, off) => (off >= 4 ? '' : m))
    .replace(/(ly)$/i, (m, _s, off) => (off >= 5 ? '' : m));
}

// Normalize common British/American spelling variants so cross-outlet stories match.
const SPELLING = { vapour: 'vapor', colour: 'color', favour: 'favor', labour: 'labor', harbour: 'harbor', neighbour: 'neighbor', defence: 'defense', offence: 'offense', programme: 'program', centre: 'center', fuelled: 'fueled', realise: 'realize', organisation: 'organization', exoplanet: 'planet', exoplanets: 'planets' };

export function tokenize(text = '') {
  return text
    .toLowerCase()
    .replace(/[’']s\b/g, '')
    .replace(/light[- ]years?/g, 'lightyear')
    .replace(/[a-z-]+/g, (w) => SPELLING[w] || w)
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter((w) => (w.length > 2 || w === 'ai') && !STOP.has(w))
    .map(stem);
}

export function entities(text = '') {
  // Capitalized word runs that are not at sentence start: cheap named-entity proxy.
  // Returns single lowercase tokens so "United Nations" in a sentence-case headline
  // still matches "United Nations" inside a Title Case headline from another outlet.
  const out = new Set();
  const words = text.split(/[\s-]+/).filter(Boolean);
  let sentenceStart = true;
  words.forEach((raw, i) => {
    const w = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').replace(/[’']s$/, '');
    const lw = w.toLowerCase();
    const acronym = /^[A-Z]{2,}$/.test(w);
    const capitalized = /^[A-Z][a-zA-Z]{2,}$/.test(w);
    // A sentence-initial capital only counts when the next word is capitalized too ("Harbor City").
    const nextCap = /^[A-Z]/.test((words[i + 1] || '').replace(/^[^A-Za-z0-9]+/, ''));
    if (!STOP.has(lw) && (acronym || (capitalized && (!sentenceStart || nextCap)))) out.add(lw);
    sentenceStart = /[.!?:]["”')]*$/.test(raw);
  });
  return out;
}

// ---- sentence splitting -----------------------------------------------------------------
// "U.S. Department", "Dr. Smith", "VEB.RF" and "4.25 percent" are not sentence ends. A wrong merge
// only makes a sentence longer; a wrong split produces a fragment a reader sees, so when in doubt, merge.
const ABBREV = /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sen|Rep|Gov|Gen|Col|Lt|Sgt|Capt|Adm|Rev|Hon|St|Mt|Ft|No|Nos|vs|v|etc|Inc|Ltd|Co|Corp|Bros|Jr|Sr|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|approx|est|al|Fig|Vol|Dept|Univ)\.|\b(?:e\.g|i\.e|a\.m|p\.m)\.|(?:^|[\s(“"])[A-Z]\.)$/;
const ACRONYM = /(?:\b[A-Z]\.){2,}$/;
const STARTER = /^["“(]?(?:The|A|An|It|Its|He|She|They|We|I|In|On|At|But|And|This|That|These|Those|There|If|When|While|After|Before|However|Meanwhile|Officials|According|Under|For|As|By|With|Since|Last|Earlier|Later|Now|Still|Yet|So|Both|Each|Many|Most|Some|No|Not|His|Her|Their|Our)\b/;

/** Split text into sentences without breaking abbreviations, initials, acronyms or decimals. */
export function splitSentences(text = '') {
  const parts = String(text).replace(/\s+/g, ' ').trim().split(/(?<=[.!?…]["”’')\]]?)\s+(?=["“‘(\[]?[A-Z0-9])/);
  const out = [];
  for (const part of parts) {
    const prev = out[out.length - 1];
    if (prev !== undefined && (ABBREV.test(prev) || (ACRONYM.test(prev) && !STARTER.test(part)))) out[out.length - 1] = prev + ' ' + part;
    else out.push(part);
  }
  return out.map((x) => x.trim()).filter(Boolean);
}
