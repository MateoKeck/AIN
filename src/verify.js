// Verification + ranking. Every decision is computed from named parameters
// (see policy.js) and returned with its evidence so it can be audited in the UI.
//
// Two independent questions are scored:
//   VERIFICATION  - is it true?   origins, tier, primary-source anchoring,
//                                 claim/figure agreement, attribution quality
//   RELEVANCE     - does it matter? impact, consequence, coverage, time sensitivity, novelty
//
// Status:
//   confirmed  - passes the gate (standard, or the stricter MAJOR gate)
//   developing - reportable but failed one or more checks; shown with warnings
//   excluded   - never shown
import { TIER_WEIGHT } from './sources.js';
import { classify } from './topics.js';
import { ROUTINE_RELEASE, ANALYSIS_TITLE } from './policy.js';
import { POLICY, IMPACT_TERMS, CONSEQUENCE_TERMS, TIME_SENSITIVE, PRIMARY_ANCHORS, ANONYMOUS_MARKERS, WIRE_MARKERS } from './policy.js';

const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const textOf = (a) => `${a.title}. ${a.summary || ''}`;

// ---- signal extraction ----------------------------------------------------

/** Origin = who actually produced the reporting. Syndicated wire copy collapses to one origin. */
export function originOf(a) {
  if (a.kind === 'official') return a.sourceGroup; // an organization's own release is its own origin
  for (const w of WIRE_MARKERS) if (w.re.test(textOf(a))) return w.origin;
  return a.sourceGroup;
}

const UNIT_ALIASES = { dead: 'deaths', deaths: 'deaths', death: 'deaths', killed: 'deaths', injured: 'injured', missing: 'missing', casualties: 'casualties', people: 'people', percent: '%', '%': '%', million: 'million', billion: 'billion', points: 'points', votes: 'votes' };
// Digit runs are bounded so a pathological string of digits cannot make matching slow.
// A match never starts inside a number (after a digit, a comma or a decimal point), so a figure
// that does not fit is skipped whole rather than read as its last few digits.
const FIGURE_RE = /(?<![\d,])(?<!\d\.)(\d[\d,]{0,17}(?:\.\d{1,12})?)\s{0,3}(%|percent|million|billion|dead|deaths?|killed|injured|missing|casualties|points|votes)\b/gi;
const NUMBER_FIRST_UNIT = /(?:kill(?:s|ed|ing)|injur(?:es|ed|ing))\s+(?:at least\s+|about\s+|more than\s+)?(\d[\d,]{0,17})/gi;

export function figuresOf(text) {
  const out = []; // [unit, number]
  let m;
  FIGURE_RE.lastIndex = 0;
  while ((m = FIGURE_RE.exec(text))) out.push([UNIT_ALIASES[m[2].toLowerCase()] || m[2].toLowerCase(), Number(m[1].replace(/,/g, ''))]);
  NUMBER_FIRST_UNIT.lastIndex = 0;
  while ((m = NUMBER_FIRST_UNIT.exec(text))) out.push([/inj/i.test(m[0]) ? 'injured' : 'deaths', Number(m[1].replace(/,/g, ''))]);
  return out;
}

/** Compare figures across independent origins; disagreement on the same unit is a conflict. */
export function figureConflicts(articles) {
  const byOrigin = new Map(); // origin -> Map(unit -> Set(numbers))
  for (const a of articles) {
    const o = originOf(a);
    const units = byOrigin.get(o) || new Map();
    for (const [u, n] of figuresOf(textOf(a))) (units.get(u) || units.set(u, new Set()).get(u)).add(n);
    byOrigin.set(o, units);
  }
  const unitsSeen = new Set([...byOrigin.values()].flatMap((m) => [...m.keys()]));
  const conflicts = [];
  for (const u of unitsSeen) {
    const sets = [...byOrigin.values()].map((m) => m.get(u)).filter(Boolean);
    if (sets.length < 2) continue;
    let disagree = false;
    for (let i = 0; i < sets.length && !disagree; i++)
      for (let j = i + 1; j < sets.length; j++) if (![...sets[i]].some((n) => sets[j].has(n))) { disagree = true; break; }
    if (disagree) conflicts.push({ unit: u, values: [...new Set(sets.flatMap((s) => [...s]))].sort((a, b) => a - b) });
  }
  return conflicts;
}

function bestMatchWeight(terms, text) {
  let hits = [];
  for (const t of terms) if (t.re.test(text)) hits.push(t.w);
  if (!hits.length) return 0;
  hits.sort((a, b) => b - a);
  return clamp(hits[0] + 0.05 * (hits.length - 1));
}

/** Features, explainers, interviews and opinion: recognisable from the headline's shape. */
export function isAnalysis(a) {
  if (a.kind === 'official') return false;
  return a.form === 'analysis' || ANALYSIS_TITLE.test(a.title.trim());
}

// ---- assessment -------------------------------------------------------------

export function assess(cluster, now = Date.now()) {
  const arts = cluster.articles;
  const text = arts.map(textOf).join(' ');

  // Independent origins (ownership groups, with wire copy collapsed).
  const origins = new Map(); // origin -> best tier
  for (const a of arts) {
    const o = originOf(a);
    const cur = origins.get(o);
    if (cur === undefined || a.tier < cur) origins.set(o, a.tier);
  }
  // An organization's own release is not a newsroom confirming it. When newsrooms have reported
  // the story, only they count as independent reporting (and set the reputation of the best
  // source); a release in the same cluster still counts as a primary-source anchor below.
  const direct = arts.every((a) => a.kind === 'official');
  const newsrooms = new Map(); // origin -> best tier, newsroom reports only
  for (const a of arts) {
    if (a.kind === 'official') continue;
    const o = originOf(a);
    const cur = newsrooms.get(o);
    if (cur === undefined || a.tier < cur) newsrooms.set(o, a.tier);
  }
  const counted = direct ? origins : newsrooms;
  const independent = counted.size;
  const bestTier = Math.min(...counted.values());

  // Primary-source anchoring and attribution quality, per distinct origin.
  const anchoredOrigins = new Set();
  const anonOrigins = new Set();
  for (const a of arts) {
    const o = originOf(a);
    if (a.kind === 'official' || PRIMARY_ANCHORS.some((re) => re.test(textOf(a)))) anchoredOrigins.add(o);
    if (ANONYMOUS_MARKERS.test(textOf(a))) anonOrigins.add(o);
  }
  const primaryAnchor = anchoredOrigins.size / origins.size;
  const anonymousRatio = anonOrigins.size / origins.size;
  const conflicts = figureConflicts(arts);

  // Relevance parameters.
  const newest = Math.max(...arts.map((a) => a.publishedAt || 0));
  const ageH = Math.max(0, (now - newest) / 3.6e6);
  const recency = Math.pow(0.5, ageH / POLICY.recencyHalfLifeHours);
  const hints = [...new Set(arts.flatMap((a) => a.topicHints || []))];
  const locked = arts.every((a) => a.topicLock);
  const topics = classify(text, hints, { allowed: locked ? hints : null, categories: arts.flatMap((a) => a.categories || []) });
  // Impact: headline counts fully, body is discounted, then averaged across the cluster
  // so a stray keyword in one summary cannot make a story "major".
  const I = POLICY.impact;
  const perArticle = arts.map((a) => Math.max(bestMatchWeight(IMPACT_TERMS, a.title), I.bodyDiscount * bestMatchWeight(IMPACT_TERMS, a.summary || '')));
  let impact = perArticle.reduce((s, x) => s + x, 0) / perArticle.length;
  const deaths = Math.max(0, ...arts.flatMap((a) => figuresOf(textOf(a))).filter(([u]) => u === 'deaths').map(([, n]) => n));
  if (!deaths && I.softTopics.includes(topics[0]?.topic)) impact *= I.softTopicFactor;
  if (deaths >= I.deathTollBonusAt) impact = clamp(impact + I.deathTollBonus);
  const consequence = bestMatchWeight(CONSEQUENCE_TERMS, text);
  const coverage = clamp(independent / 5);
  const timeSensitivity = clamp((TIME_SENSITIVE.test(text) ? 0.5 : 0) + 0.5 * recency);

  // Verification score (how well it stands up).
  const tierScore = TIER_WEIGHT[bestTier];
  const verification = clamp(
    0.35 * clamp(independent / POLICY.major.minIndependentOrigins) +
    0.2 * tierScore + 0.2 * primaryAnchor + 0.15 * (1 - anonymousRatio) + 0.1 * (conflicts.length ? 0 : 1)
  );

  // Gate.
  const isMajor = impact >= POLICY.major.impactThreshold && !arts.every((a) => isAnalysis(a));
  const std = POLICY.standard;
  const checks = [];
  // name/detail are for us (logs, tuning); `reader` is the plain-language line shown in the app.
  const add = (name, pass, detail, major, [ifPass, ifFail]) => checks.push({ name, pass, detail, major: !!major, reader: pass ? ifPass : ifFail });
  const figureList = conflicts.map((c) => `${c.unit} (${c.values.join(' vs ')})`).join(', ');
  const UNNAMED = ['Sources are on the record, not anonymous', 'Relies heavily on unnamed sources or unconfirmed claims'];
  add('Independent origins', independent >= std.minIndependentOrigins, `${independent} independent origin(s); ${std.minIndependentOrigins}+ needed`, false,
    [`Reported by ${independent} independent newsrooms`, 'Reported by only one newsroom so far']);
  add('Reputable source', bestTier <= std.minBestTier, `best source tier ${bestTier}; tier ${std.minBestTier} or better needed`, false,
    ['Includes a newsroom with a strong track record', 'No well-established newsroom has reported this yet']);
  if (isMajor) {
    const m = POLICY.major;
    add('Major: 3+ independent origins', independent >= m.minIndependentOrigins, `${independent} of ${m.minIndependentOrigins} required`, true,
      [`Meets our higher bar for major news: ${m.minIndependentOrigins} or more independent newsrooms`, `Major news needs ${m.minIndependentOrigins} independent newsrooms to confirm; this has ${independent}`]);
    add('Major: top-tier source', !m.requireTier1 || bestTier === 1, `best tier ${bestTier}; tier 1 required`, true,
      ['Reported by one of our most reliable sources', 'Not yet reported by one of our most reliable sources']);
    add('Major: primary-source anchor', primaryAnchor >= m.minPrimaryAnchor, `${Math.round(primaryAnchor * 100)}% of sources cite an official statement, filing, data or named source; ${m.minPrimaryAnchor * 100}% required`, true,
      ['Cites an official statement, document, data or named source', 'Most reports do not yet cite an official statement, document or named source']);
    add('Major: figures agree', m.allowFigureConflicts || !conflicts.length, conflicts.length ? `sources disagree on ${figureList}` : 'no conflicting figures', true,
      ['Sources agree on the key numbers', `Sources disagree on the numbers: ${figureList}`]);
    add('Major: attribution is on the record', anonymousRatio <= m.maxAnonymousRatio, `${Math.round(anonymousRatio * 100)}% of sources rely on unnamed or hedged attribution; max ${m.maxAnonymousRatio * 100}%`, true, UNNAMED);
  } else if (anonymousRatio > 0.5) {
    add('Attribution is on the record', false, `${Math.round(anonymousRatio * 100)}% of sources rely on unnamed or hedged attribution`, false, UNNAMED);
  }

  // A release sitting alongside newsroom reports is worth saying so: it is the primary source, not a second newsroom.
  const releases = [...new Set(arts.filter((a) => a.kind === 'official').map((a) => a.source))];
  if (!direct && releases.length) checks.push({ name: 'Primary source', pass: true, info: true, major: false, detail: 'the organization’s own release is among the sources', reader: `Includes the original statement from ${releases.join(' and ')}` });

  // confirmed = every check passes; developing = reputable but failed a check; else excluded.
  let status = checks.every((c) => c.pass) ? 'confirmed' : bestTier <= std.minBestTier ? 'developing' : 'excluded';

  // Direct-from-source stories (an agency's or organization's own release) are neither
  // "confirmed by newsrooms" nor "unverified reporting": they get their own honest label.
  if (direct) {
    const names = [...new Set(arts.map((a) => a.source))].join(' and ');
    const what = { government: 'a government body', advocacy: 'an advocacy organization presenting its own position', research: 'a research organization', journal: 'a peer-reviewed journal (the study’s own summary)' }[arts[0].orgType] || 'the organization itself';
    // Some publishers (NASA) do not allow AI output to be attributed to them: use their required disclosure instead.
    const disclosure = arts.find((a) => a.disclosure)?.disclosure || null;
    status = arts.every((a) => ROUTINE_RELEASE.test(a.title)) ? 'excluded' : 'official';
    checks.length = 0;
    checks.push(
      { name: 'Direct from source', pass: true, major: false, detail: 'published by the organization itself', reader: disclosure || `Published directly by ${names}, ${what}` },
      { name: 'Independent reporting', pass: false, info: true, major: false, detail: 'no newsroom coverage yet', reader: 'Not independently reported by a newsroom; this is the organization’s own account' },
    );
  }

  // A feature, explainer or opinion piece from one newsroom is not "unverified breaking news":
  // it is that outlet's own analysis, and is labeled as such. It never leads the front page
  // and is never treated as a major story awaiting confirmation.
  // Two outlets' features on one subject are still features: they do not confirm each other.
  const analysis = !direct && status !== 'excluded' && arts.every((a) => isAnalysis(a));
  if (analysis) {
    const outlets = [...new Set(arts.map((a) => a.source))];
    const name = outlets.length > 2 ? `${outlets.slice(0, -1).join(', ')} and ${outlets.at(-1)}` : outlets.join(' and ');
    const one = outlets.length === 1;
    status = 'analysis';
    checks.length = 0;
    checks.push(
      { name: 'Analysis', pass: true, major: false, detail: one ? 'feature / explainer / opinion from a single newsroom' : 'features / explainers / opinion, not news reports', reader: one ? `A feature or analysis piece from ${name}` : `Features or analysis pieces from ${name}` },
      { name: 'Independent reporting', pass: false, info: true, major: false, detail: one ? 'one outlet’s own reporting and perspective' : 'each outlet’s own perspective; analysis does not confirm analysis', reader: one ? 'It reflects that newsroom’s own reporting and perspective, not a consensus of sources' : 'They reflect those newsrooms’ own perspectives, not confirmed news reporting' },
    );
  }

  const warnings = [];
  if (status === 'developing') {
    // Reader-facing, plain language. A single-source story gets one clear line, not two.
    if (independent < 2) warnings.push('Reported by only one newsroom so far; not yet confirmed by others.');
    for (const c of checks) {
      if (c.pass || (independent < 2 && /independent origins/i.test(c.name))) continue;
      warnings.push(c.reader + '.');
    }
  }
  if (conflicts.length && status !== 'excluded' && !warnings.some((w) => /disagree/.test(w))) warnings.push(`Reports differ on figures: ${conflicts.map((c) => `${c.unit} ${c.values.join(' vs ')}`).join('; ')}.`);

  const W = POLICY.importanceWeights;
  const importance = clamp(
    W.impact * impact + W.consequence * consequence + W.coverage * coverage +
    W.verification * verification + W.timeSensitivity * timeSensitivity + W.novelty * recency
  );

  const round = (x) => Math.round(x * 100) / 100;
  return {
    ...cluster, status, direct, analysis, disclosure: arts.find((a) => a.disclosure)?.disclosure || null, isMajor, independent, bestTier, newest, topics, importance, checks, warnings, conflicts,
    scores: { impact: round(impact), consequence: round(consequence), coverage: round(coverage), verification: round(verification), timeSensitivity: round(timeSensitivity), novelty: round(recency), primaryAnchor: round(primaryAnchor), anonymousRatio: round(anonymousRatio) },
  };
}

/** Pick the lead (headline) article: best tier, then most recent. */
export function lead(cluster) {
  return [...cluster.articles].sort((a, b) => a.tier - b.tier || (b.publishedAt || 0) - (a.publishedAt || 0))[0];
}

/**
 * Take the first n stories in ranked order, but let any one source group contribute at most `cap`
 * of them while other groups still have something to offer (multi-newsroom stories are exempt).
 * If that leaves gaps, they are filled in ranked order, so nothing important is dropped for variety.
 */
export function spread(ranked, n, cap = 1) {
  const used = new Map(), out = [], held = [];
  for (const c of ranked) {
    if (out.length >= n) break;
    const g = c.independent > 1 ? null : (lead(c)?.sourceGroup || lead(c)?.sourceId || null);
    if (g && (used.get(g) || 0) >= cap) { held.push(c); continue; }
    if (g) used.set(g, (used.get(g) || 0) + 1);
    out.push(c);
  }
  for (const c of held) { if (out.length >= n) break; out.push(c); }
  return out.sort((a, b) => ranked.indexOf(a) - ranked.indexOf(b));
}

/**
 * A pattern that finds a word or phrase where a word begins, whatever follows: "earthq" finds
 * "earthquake", "rate" does not find "karate". A word is letters and digits of any script, so
 * "édouard" finds "Édouard" and "rate" does not find "célébrate" (`\b` only knows A to Z).
 * The marks that many scripts write after a letter (the vowel signs of Hindi, say) are part of
 * the word too: "मत" is not found in the middle of "कीमत".
 * Text it is tried on should be in the same normal form: see `sameForm`.
 */
export const fromWordStart = (t) => new RegExp('(?<![\\p{L}\\p{N}\\p{M}_])' + sameForm(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
/** One spelling for a letter with an accent, however it was typed or published. */
export const sameForm = (text) => String(text ?? '').normalize('NFC');

/** Which of a reader's own interests ("earthquakes", "interest rates") a story is about. */
export function interestMatcher(interests = []) {
  const terms = interests.map((t) => ({ t, re: fromWordStart(t) }));
  if (!terms.length) return () => [];
  return (c) => { const text = sameForm(c.articles.map(textOf).join(' ')); return terms.filter((x) => x.re.test(text)).map((x) => x.t); };
}

/**
 * Select stories for a reader.
 * - front: top confirmed stories overall (never lets anyone live in a bubble)
 * - developing: top unverified-but-important stories, clearly separated and labeled
 * - sections: remaining stories in the reader's chosen topics
 */
/**
 * `mute`: subjects the reader asked to see fewer stories about. Matching stories are held out of
 * the topic sections and For You. They are never held off the front page or out of Developing:
 * the day's most important stories reach everyone. `held` counts what was left out, so the
 * edition can say so.
 */
export function select(assessed, { topics = [], interests = [], mute = [], max = 24, frontPage = 3, developing = 3 } = {}) {
  // Reader's own interests ("earthquakes", "interest rates"): matching stories get a ranking
  // boost and a "For You" section, even outside the chosen topics. Importance still leads.
  const matchOf = interestMatcher(interests);
  const ok = assessed.filter((c) => c.status !== 'excluded')
    .map((c) => { const matched = matchOf(c); return matched.length ? { ...c, matched, rank: c.importance + POLICY.interestBoost } : { ...c, matched, rank: c.importance }; })
    .sort((a, b) => b.importance - a.importance);
  const chosen = new Set(topics);
  // General news: the most important verified or direct-from-source stories, whatever the reader's topics.
  // An advocacy group's own post can appear in a topic section, but it never leads the general front page.
  // No single organization may fill the front page: one story per source group unless newsrooms confirmed it.
  const front = spread(ok.filter((c) => c.status === 'confirmed' || (c.status === 'official' && c.articles.some((a) => a.orgType !== 'advocacy'))), frontPage, 1);
  front.forEach((c) => { c.placement = 'front'; });
  // The Developing section is reserved for MAJOR stories that failed the stricter bar.
  // Ordinary single-source stories stay in their topic section with a "Developing" badge.
  const dev = ok.filter((c) => c.status === 'developing' && c.isMajor).slice(0, developing);
  dev.forEach((c) => { c.placement = 'developing'; });
  const taken = new Set([...front, ...dev].map((c) => c.id));

  const muteOf = interestMatcher(mute);
  const quiet = (c) => muteOf(c).length > 0;
  const perSection = Math.max(2, Math.floor((max - frontPage) / Math.max(1, chosen.size)));
  /** For You and the topic sections, leaving out whatever `skip` says. Changes nothing it is given. */
  const place = (skip) => {
    const used = new Set(taken);
    const forYou = ok.filter((c) => c.matched.length && !used.has(c.id) && !skip(c)).sort((a, b) => b.rank - a.rank).slice(0, 6);
    for (const c of forYou) used.add(c.id);
    const sections = new Map();
    for (const c of ok) {
      if (used.has(c.id) || skip(c)) continue;
      const primary = c.topics.find((t) => chosen.has(t.topic));
      if (!primary) continue;
      if (!sections.has(primary.topic)) sections.set(primary.topic, []);
      sections.get(primary.topic).push(c);
    }
    const placed = [...sections].map(([topic, arr]) => ({ topic, stories: spread(arr, perSection, Math.max(1, Math.ceil(perSection / 2))) }));
    placed.sort((a, b) => topics.indexOf(a.topic) - topics.indexOf(b.topic));
    if (forYou.length) placed.unshift({ topic: 'foryou', stories: forYou });
    return placed;
  };
  const out = place(quiet);
  for (const section of out) for (const c of section.stories) c.placement = section.topic;
  // What muting actually cost this reader: the stories that would have been on the page without
  // it. A muted story that would not have made a section anyway is not counted as left out.
  const held = mute.length ? place(() => false).flatMap((section) => section.stories).filter(quiet).length : 0;
  return { front, developing: dev, sections: out, held };
}
