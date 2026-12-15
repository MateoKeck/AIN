// Categorizes a story beyond its topic: named entities, places and industries.
// Deterministic and free: derived from the source text, no model calls.
import { entities } from './text.js';

const PLACES = {
  'North America': /\b(United States|U\.S\.|US|America|American|Canada|Canadian|Mexico|Mexican|Washington|New York|California|Texas)\b/,
  Europe: /\b(Europe|European|EU|United Kingdom|UK|Britain|British|France|French|Germany|German|Italy|Spain|Poland|Ukraine|Russia|Russian|Brussels|London|Paris|Berlin)\b/,
  Asia: /\b(Asia|Asian|China|Chinese|Japan|Japanese|India|Indian|Korea|Korean|Indonesia|Pakistan|Vietnam|Taiwan|Beijing|Tokyo|Delhi)\b/,
  'Middle East': /\b(Middle East|Israel|Israeli|Gaza|Iran|Iranian|Iraq|Syria|Saudi|Turkey|Turkish|Egypt|Egyptian|Lebanon|Yemen)\b/,
  Africa: /\b(Africa|African|Nigeria|Kenya|Ethiopia|South Africa|Sudan|Ghana|Congo|Uganda|Tanzania|Morocco)\b/,
  'Latin America': /\b(Latin America|Brazil|Brazilian|Argentina|Colombia|Chile|Peru|Venezuela|Cuba)\b/,
  Oceania: /\b(Australia|Australian|New Zealand|Pacific)\b/,
};

const INDUSTRIES = {
  Finance: /\b(bank|banks|banking|interest rates?|markets?|stocks?|investors?|bonds?|inflation|central bank|federal reserve|securities)\b/i,
  Technology: /\b(software|AI|artificial intelligence|chips?|semiconductors?|cyber\w*|data privacy|cloud|startup|apps?|encryption)\b/i,
  Healthcare: /\b(drug|drugs|vaccine|hospital|patients?|medical|clinical|recall|disease|health)\b/i,
  Energy: /\b(oil|gas|energy|solar|wind power|nuclear|electricity|pipeline|renewable)\b/i,
  Environment: /\b(climate|emissions|wildfires?|floods?|drought|earthquakes?|volcano|wetlands?|conservation)\b/i,
  Government: /\b(legislation|regulation|ministry|commission|parliament|congress|senate|election|treaty|sanctions?)\b/i,
  Space: /\b(space|telescope|satellite|rocket|planet|orbit|astronom\w+)\b/i,
};

export function tagsOf(cluster) {
  const text = cluster.articles.map((a) => `${a.title}. ${a.summary || ''}`).join(' ');
  // Entities that more than one report mentions (or all of them, for single-source stories).
  const counts = new Map();
  for (const a of cluster.articles) for (const e of entities(`${a.title}. ${a.summary || ''}`)) counts.set(e, (counts.get(e) || 0) + 1);
  const need = cluster.articles.length > 1 ? 2 : 1;
  const named = [...counts].filter(([, n]) => n >= need).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([e]) => e);
  return {
    entities: named,
    places: Object.entries(PLACES).filter(([, re]) => re.test(text)).map(([k]) => k),
    industries: Object.entries(INDUSTRIES).filter(([, re]) => re.test(text)).map(([k]) => k),
  };
}
