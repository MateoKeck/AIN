// Keyword-weighted topic classifier. Source topic hints add a prior, text evidence decides.
import { tokenize } from './text.js';

const KEYWORDS = {
  politics: 'election vote voter senate congress house president white-house biden trump harris democrat republican parliament minister governor campaign ballot legislation lawmaker bill supreme court policy cabinet',
  world: 'war ceasefire ukraine russia china israel gaza iran europe africa asia summit united-nations nato treaty refugee border embassy diplomat sanction',
  us: 'american states county police shooting fbi city mayor federal national guard immigration homeland',
  business: 'economy market stock inflation fed interest rate bank earnings revenue profit company ceo merger acquisition trade tariff oil jobs unemployment gdp investor shares wall-street',
  tech: 'ai artificial intelligence model laptop benchmark software app apple google microsoft meta openai chip startup cyber data robot cloud iphone android semiconductor nvidia tesla algorithm open-weight',
  science: 'study researchers scientist nasa space telescope physics species discovery mars moon rocket genome fossil astronomy experiment quantum',
  health: 'health disease virus vaccine cancer hospital drug fda patients doctor medical outbreak mental diabetes obesity treatment clinical',
  climate: 'climate warming emissions carbon wildfire flood hurricane drought renewable solar wind fossil biodiversity cop environmental temperature',
  sports: 'game season coach league championship nba nfl mlb nhl fifa soccer football basketball baseball tennis olympic playoff tournament goal champion title',
  entertainment: 'film movie box-office actor actress album music concert netflix streaming hollywood oscar grammy series celebrity festival tv show',
};

const WEIGHTS = {};
for (const [topic, words] of Object.entries(KEYWORDS)) {
  const set = new Set();
  for (const w of words.split(' ')) for (const t of tokenize(w.replace(/-/g, ' '))) set.add(t);
  WEIGHTS[topic] = set;
}

/** Returns topics sorted by score: [{topic, score}], top entries only. */
export function classify(text, hints = []) {
  const toks = tokenize(text);
  const scores = {};
  for (const [topic, set] of Object.entries(WEIGHTS)) {
    let s = 0;
    for (const t of toks) if (set.has(t)) s += 1;
    if (hints.includes(topic)) s += 1.5;
    if (s > 0) scores[topic] = s;
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return hints.length ? [{ topic: hints[0], score: 1 }] : [{ topic: 'world', score: 0.1 }];
  const top = ranked[0][1];
  return ranked.filter(([, s], i) => i === 0 || s >= Math.max(1.5, top * 0.6)).slice(0, 3).map(([topic, score]) => ({ topic, score }));
}
