// The data desk: daily "by the numbers" stories built straight from official open data.
//
// No model writes these and nothing is estimated: every sentence is assembled by this file from
// the published figures, so they cost nothing to produce and cannot hallucinate. Each data story
// uses the same Story shape as a news story, plus a `media.visual` (a chart or a map) that Read,
// Scroll and Watch all draw from the same numbers.
//
// Feeds (no API keys):
//   U.S. Treasury  - daily par yield curve rates (public domain)
//   ECB            - euro foreign exchange reference rates (free reuse with attribution)
//   USGS           - earthquake catalog, past 7 days (public domain)
import { USER_AGENT } from './ingest.js';
import { tick } from './clock.js';

const DAY = 86400000;
const CHECKED = '2026-12-15';

export const DATA_SOURCES = {
  treasury: {
    name: 'U.S. Department of the Treasury', group: 'us-treasury', license: 'Public domain (U.S. government work)', checkedOn: CHECKED,
    licenseUrl: 'https://home.treasury.gov/subfooter/site-policies-and-notices',
    page: 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve',
    url: (year) => `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`,
  },
  ecb: {
    name: 'European Central Bank', group: 'ecb', license: 'Free reuse with attribution (ECB)', checkedOn: CHECKED,
    licenseUrl: 'https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html',
    page: 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html',
    url: () => 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml',
  },
  usgs: {
    name: 'U.S. Geological Survey', group: 'us-usgs', license: 'Public domain (U.S. government work)', checkedOn: CHECKED,
    licenseUrl: 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits',
    page: 'https://earthquake.usgs.gov/earthquakes/map/',
    url: (kind) => `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/${kind}.geojson`,
  },
};

async function get(url, timeoutMs = 12000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': USER_AGENT, accept: '*/*' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

// ---- parsing (exported for tests) ---------------------------------------------------
/** Treasury CSV -> [{ t, values: { '2 Yr': 4.72, '10 Yr': 4.86, ... } }] oldest first. */
export function parseTreasuryCsv(csv) {
  const lines = csv.trim().split(/\r?\n/);
  const cols = (lines.shift() || '').split(',').map((c) => c.replace(/"/g, '').trim());
  const rows = [];
  for (const line of lines) {
    const cells = line.split(',').map((c) => c.replace(/"/g, '').trim());
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(cells[0] || '');
    if (!m) continue;
    const values = {};
    cols.forEach((c, i) => { const v = Number(cells[i]); if (i > 0 && cells[i] !== '' && Number.isFinite(v)) values[c] = v; });
    rows.push({ t: Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2])), values });
  }
  return rows.sort((a, b) => a.t - b.t);
}

/** ECB XML -> [{ t, rates: { USD: 1.0754, ... } }] oldest first (units of currency per 1 euro). */
export function parseEcbXml(xml) {
  const days = [];
  for (const m of xml.matchAll(/<Cube\s+time=["'](\d{4})-(\d{2})-(\d{2})["']\s*>([\s\S]*?)<\/Cube>/g)) {
    const rates = {};
    for (const r of m[4].matchAll(/currency=["']([A-Z]{3})["']\s+rate=["']([\d.]+)["']/g)) rates[r[1]] = Number(r[2]);
    days.push({ t: Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])), rates });
  }
  return days.sort((a, b) => a.t - b.t);
}

/** USGS GeoJSON -> [{ id, mag, place, t, lat, lon, depth, url, tsunami, alert }] strongest first. */
export function parseQuakes(geojson) {
  const d = typeof geojson === 'string' ? JSON.parse(geojson) : geojson;
  return (d.features || []).map((f) => {
    const p = f.properties || {}; const [lon, lat, depth] = f.geometry?.coordinates || [];
    return { id: f.id, mag: p.mag == null ? NaN : Number(p.mag), // a quake with no magnitude yet is not a magnitude-zero quake
       place: String(p.place || '').slice(0, 120), t: Number(p.time), lat: Number(lat), lon: Number(lon), depth: Number(depth) || 0, url: /^https:\/\/earthquake\.usgs\.gov\//.test(p.url || '') ? p.url : DATA_SOURCES.usgs.page, tsunami: !!p.tsunami, alert: p.alert || null };
  }).filter((q) => Number.isFinite(q.mag) && Number.isFinite(q.lat) && Number.isFinite(q.lon) && Number.isFinite(q.t))
    .sort((a, b) => b.mag - a.mag);
}

// ---- wording helpers -----------------------------------------------------------------
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const dateWords = (t) => { const d = new Date(t); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
const fix = (n, dp) => n.toFixed(dp);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
function moved(delta, unitOne, unitMany, dp = 0) {
  const a = Math.abs(delta);
  if (a < 10 ** -dp / 2) return 'unchanged';
  const n = Number(a.toFixed(dp));
  return `${delta > 0 ? 'up' : 'down'} ${dp ? n.toFixed(dp) : n} ${n === 1 ? unitOne : unitMany}`;
}
const round = (x, dp = 4) => Math.round(x * 10 ** dp) / 10 ** dp;

function citation(src, title, url, t) {
  return { source: src.name, kind: 'official', tier: 1, title, url, author: null, publishedAt: t, license: src.license, licenseUrl: src.licenseUrl };
}

function dataStory({ id, topics, headline, summary, spoken, article, takeaways, numbers, visual, citations, t, importance, tags }) {
  const names = [...new Set(citations.map((c) => c.source))];
  return {
    id, version: 1, headline, summary, article: article || null, generatedBy: 'data', spoken,
    status: 'data', major: false, warnings: [],
    checks: [
      { name: 'Official data', pass: true, info: false, detail: 'figures read directly from the publisher’s data file', reader: `Figures come straight from ${names.join(' and ')} data` },
      { name: 'No model involved', pass: true, info: false, detail: 'sentences assembled by code from the numbers', reader: 'Written by a fixed template from the numbers, with no AI text and no forecasts' },
    ],
    scores: {}, importance, independentSources: names.length, topics, tags: tags || { entities: [], places: [], industries: [] },
    matched: [], why: 'A daily data briefing, built from official figures.',
    publishedAt: t, firstPublishedAt: t, updatedAt: t, history: [], correction: null,
    leadSource: names[0], citations,
    media: { takeaways, numbers, image: null, visual },
  };
}

// ---- stories ---------------------------------------------------------------------------
/** Markets: Treasury yields and the euro. Needs at least one of the two datasets. */
export function marketsStory({ treasury = [], ecb = [] } = {}) {
  const series = [];
  const sentences = [];
  const spoken = [];
  const numbers = [];
  const citations = [];
  const takeaways = [];
  let t = 0;

  const y = treasury.filter((r) => r.values['10 Yr'] != null).slice(-90);
  if (y.length >= 2) {
    const last = y.at(-1), prev = y.at(-2);
    const ten = last.values['10 Yr'], two = last.values['2 Yr'];
    const bp = Math.round((ten - prev.values['10 Yr']) * 100);
    const when = dateWords(last.t);
    sentences.push(`The 10-year U.S. Treasury yield closed at ${fix(ten, 2)}% on ${when}, ${moved(bp, 'basis point', 'basis points')}${bp ? ' from the previous session' : ''}.`);
    if (two != null) sentences.push(`The 2-year yield was ${fix(two, 2)}%.`);
    spoken.push(`The ten-year U.S. Treasury yield closed at ${fix(ten, 2)} percent, ${moved(bp, 'basis point', 'basis points')}${bp ? ' from the previous session' : ''}.`);
    takeaways.push(`10-year Treasury yield: ${fix(ten, 2)}% (${moved(bp, 'bp', 'bp')}).`);
    numbers.push({ value: `${fix(ten, 2)}%`, label: '10-year Treasury yield', context: sentences[0] });
    if (two != null) numbers.push({ value: `${fix(two, 2)}%`, label: '2-year Treasury yield', context: sentences[1] });
    series.push({ label: '10-year Treasury yield', unit: '%', decimals: 2, points: y.map((r) => [r.t, r.values['10 Yr']]) });
    citations.push(citation(DATA_SOURCES.treasury, 'Daily Treasury Par Yield Curve Rates', DATA_SOURCES.treasury.page, last.t));
    t = Math.max(t, last.t);
  }

  const fx = ecb.filter((d) => d.rates.USD).slice(-90);
  if (fx.length >= 2) {
    const last = fx.at(-1), prev = fx.at(-2);
    const usd = last.rates.USD;
    const pct = ((usd - prev.rates.USD) / prev.rates.USD) * 100;
    const when = dateWords(last.t);
    const line = `The euro’s reference rate was $${fix(usd, 4)} on ${when}, ${moved(pct, 'percent', 'percent', 1)}${Math.abs(pct) >= 0.05 ? ' on the day' : ''}.`;
    sentences.push(line);
    spoken.push(`The euro’s reference rate was ${fix(usd, 4)} dollars, ${moved(pct, 'percent', 'percent', 1)}${Math.abs(pct) >= 0.05 ? ' on the day' : ''}.`);
    takeaways.push(`Euro: $${fix(usd, 4)} (${moved(pct, '%', '%', 1).replace(' %', '%')}).`);
    numbers.push({ value: `$${fix(usd, 4)}`, label: 'per euro', context: line });
    series.push({ label: 'Euro in U.S. dollars', unit: '$', decimals: 4, points: fx.map((d) => [d.t, d.rates.USD]) });
    if (last.rates.JPY) {
      const yen = last.rates.JPY / usd;
      sentences.push(`One U.S. dollar bought ${fix(yen, 2)} yen at the same reference rates.`);
      series.push({ label: 'Japanese yen per U.S. dollar', unit: '¥', decimals: 2, points: fx.filter((d) => d.rates.JPY).map((d) => [d.t, round(d.rates.JPY / d.rates.USD, 3)]) });
    }
    citations.push(citation(DATA_SOURCES.ecb, 'Euro foreign exchange reference rates', DATA_SOURCES.ecb.page, last.t));
    t = Math.max(t, last.t);
  }
  if (!series.length) return null;

  const lead = numbers[0];
  const second = numbers.find((n) => n.label === 'per euro');
  const headline = `Markets: ${lead.label === '10-year Treasury yield' ? `10-year Treasury yield at ${lead.value}` : `euro at ${lead.value}`}${second && second !== lead ? `, euro at ${second.value}` : ''}`;
  return dataStory({
    id: 'd-markets', topics: ['business'], headline, t, importance: 0.3,
    summary: sentences.slice(0, 3).join(' '),
    article: sentences.join(' ') + '\n\n' + 'Reference rates are published once per working day and are for information only; they are not prices at which anyone can trade. Yields are the Treasury’s daily par yield curve rates.',
    spoken: spoken.join(' '),
    takeaways, numbers: numbers.slice(0, 3),
    visual: { type: 'chart', title: 'Markets', series, note: 'Last 90 published days' },
    citations,
    tags: { entities: ['treasury', 'euro'], places: ['North America', 'Europe'], industries: ['Finance'] },
  });
}

/** Earthquakes: the week's activity on a map. `all` = magnitude 4.5+, `significant` = USGS "significant" list. */
export function quakesStory({ all = [], significant = [] } = {}, now = Date.now()) {
  const week = all.filter((q) => now - q.t < 7.5 * DAY);
  if (!week.length) return null;
  const sig = significant.filter((q) => now - q.t < 7.5 * DAY);
  const top = (sig.length ? sig : week)[0];
  const strongest = week[0].mag > top.mag ? week[0] : top;
  const sigIds = new Set(sig.map((q) => q.id));
  const where = strongest.place.replace(/^\d+\s*km\s+[NSEW]+\s+of\s+/i, '') || 'an offshore area';
  const s1 = `The U.S. Geological Survey recorded ${plural(week.length, 'earthquake')} of magnitude 4.5 or greater worldwide in the past seven days.`;
  const s2 = sig.length
    ? `It classed ${sig.length === 1 ? 'one' : sig.length} as significant; the strongest was a magnitude ${fix(strongest.mag, 1)} ${strongest.place ? `(${strongest.place})` : ''} on ${dateWords(strongest.t)}.`.replace(/\s+\(/, ' (').replace(' () ', ' ')
    : `The strongest was a magnitude ${fix(strongest.mag, 1)} ${strongest.place ? `(${strongest.place})` : ''} on ${dateWords(strongest.t)}.`;
  const s3 = week.some((q) => q.tsunami) ? 'At least one of them carried a tsunami flag in the USGS catalog; check local authorities for warnings.' : '';
  const points = week.slice(0, 160).map((q) => ({ lat: round(q.lat, 2), lon: round(q.lon, 2), mag: q.mag, label: q.place, t: q.t, key: sigIds.has(q.id) || q.id === strongest.id }));
  return dataStory({
    id: 'd-quakes', topics: ['science', 'climate', 'world'], t: Math.max(...week.map((q) => q.t)), importance: 0.28,
    headline: `Earthquakes: ${plural(week.length, 'quake')} of magnitude 4.5+ this week, strongest ${fix(strongest.mag, 1)} near ${where}`,
    summary: [s1, s2, s3].filter(Boolean).join(' '),
    article: [s1, s2, s3].filter(Boolean).join(' ') + (sig.length > 1 ? '\n\n' + 'Significant events this week: ' + sig.slice(0, 6).map((q) => `magnitude ${fix(q.mag, 1)}, ${q.place} (${dateWords(q.t)})`).join('; ') + '.' : '') + '\n\n' + 'The USGS marks an earthquake as significant from a combination of its magnitude, how many people reported feeling it, and its estimated impact. Counts can change as the catalog is revised.',
    spoken: `Around the world, the U.S. Geological Survey recorded ${plural(week.length, 'earthquake')} of magnitude four point five or greater in the past week. The strongest was a magnitude ${fix(strongest.mag, 1)}${strongest.place ? ', ' + strongest.place.replace(/\bkm\b/g, 'kilometers').replace(/\b([NSEW]{1,3})\b of/, (m, d) => compass(d) + ' of') : ''}.`,
    takeaways: [`${plural(week.length, 'earthquake')} of magnitude 4.5+ in seven days.`, `Strongest: magnitude ${fix(strongest.mag, 1)}, ${strongest.place || 'offshore'}.`, sig.length ? `${plural(sig.length, 'event')} classed as significant by the USGS.` : null].filter(Boolean),
    numbers: [{ value: String(week.length), label: 'quakes of magnitude 4.5+', context: s1 }, { value: fix(strongest.mag, 1), label: 'strongest magnitude', context: s2 }, sig.length ? { value: String(sig.length), label: 'classed significant', context: s2 } : null].filter(Boolean),
    visual: { type: 'map', title: 'Earthquakes, past 7 days', points, legend: 'Magnitude 4.5 and above. Larger dots are stronger quakes.', focus: { lat: round(strongest.lat, 2), lon: round(strongest.lon, 2), label: `M ${fix(strongest.mag, 1)} · ${where}` } },
    citations: [citation(DATA_SOURCES.usgs, 'Earthquake catalog: magnitude 4.5+ and significant events, past 7 days', strongest.url, strongest.t)],
    tags: { entities: ['usgs'], places: [], industries: ['Environment'] },
  });
}
const compass = (d) => ({ N: 'north', S: 'south', E: 'east', W: 'west', NE: 'northeast', NW: 'northwest', SE: 'southeast', SW: 'southwest', NNE: 'north-northeast', NNW: 'north-northwest', SSE: 'south-southeast', SSW: 'south-southwest', ENE: 'east-northeast', ESE: 'east-southeast', WNW: 'west-northwest', WSW: 'west-southwest' }[d] || d);

// ---- the desk ----------------------------------------------------------------------------
const state = { stories: [], updatedAt: 0, report: [], refreshing: null };
const MIN_REFRESH_MS = 20 * 60 * 1000;
// Yields are published every business day. Figures older than this are an outage, not today's data.
const MAX_YIELD_AGE_MS = 10 * 24 * 3600 * 1000;
// The first days of January, when this year's yield file may not exist yet.
const ROLLOVER_DAYS = 10;

export async function refreshData({ now = Date.now(), force = false, blocked = () => false, removed = () => false } = {}) {
  if (state.refreshing) return state.refreshing;
  if (!force && now - state.updatedAt < MIN_REFRESH_MS) return state.stories;
  state.refreshing = (async () => {
    const year = new Date(now).getUTCFullYear();
    const want = {
      treasury: !blocked(DATA_SOURCES.treasury.group) && (async () => {
        const date = new Date(now);
        const rollover = date.getUTCMonth() === 0 && date.getUTCDate() <= ROLLOVER_DAYS;
        let rows = [];
        let failure = null;
        try { rows = parseTreasuryCsv(await get(DATA_SOURCES.treasury.url(year))); } catch (e) { failure = e; }
        // Only at the turn of the year can this year's file be legitimately missing. Any other
        // time a failed download is a failure: last year's figures must not stand in for today's.
        if (failure && !rollover) throw failure;
        // Early in the year the file is short: last year's rows fill out the chart behind it.
        if (rows.length < 30) { try { rows = [...parseTreasuryCsv(await get(DATA_SOURCES.treasury.url(year - 1))), ...rows]; } catch (e) { failure ||= e; } }
        if (!rows.length) throw failure || new Error('no rows');
        if (now - rows.at(-1).t > MAX_YIELD_AGE_MS) throw new Error('the latest yields are out of date');
        return rows;
      })(),
      ecb: !blocked(DATA_SOURCES.ecb.group) && get(DATA_SOURCES.ecb.url()).then(parseEcbXml),
      quakesAll: !blocked(DATA_SOURCES.usgs.group) && get(DATA_SOURCES.usgs.url('4.5_week')).then(parseQuakes),
      quakesSig: !blocked(DATA_SOURCES.usgs.group) && get(DATA_SOURCES.usgs.url('significant_week')).then(parseQuakes),
    };
    const keys = Object.keys(want);
    const settled = await Promise.allSettled(keys.map((k) => want[k] || Promise.reject(new Error('removed by an editor'))));
    const got = {};
    // A publisher blocked while its download was in the air stays out: check again now.
    const groupOfKey = { treasury: DATA_SOURCES.treasury.group, ecb: DATA_SOURCES.ecb.group, quakesAll: DATA_SOURCES.usgs.group, quakesSig: DATA_SOURCES.usgs.group };
    keys.forEach((k, i) => { if (settled[i].status === 'fulfilled' && blocked(groupOfKey[k])) settled[i] = { status: 'rejected', reason: new Error('removed by an editor') }; });
    state.report = keys.map((k, i) => { const r = settled[i]; if (r.status === 'fulfilled') got[k] = r.value; return { id: 'data-' + k, ok: r.status === 'fulfilled', ...(r.status === 'fulfilled' ? { kept: r.value.length } : { error: String(r.reason?.message || r.reason) }) }; });
    const stories = [marketsStory({ treasury: got.treasury, ecb: got.ecb }), quakesStory({ all: got.quakesAll, significant: got.quakesSig }, now)].filter(Boolean)
      .filter((s) => !removed(s.id) && !groupsOf(s).some((g) => blocked(g))) // a data story an editor took down, or a blocked publisher's, stays down
      // When this text was put together here: the server's clock as it reads now (clock.js), not
      // when the downloads began, so a story taken down and restored while they ran is stamped
      // after its removal. Its other times are the figures' own dates, which do not move when a
      // story an editor took down is built again (see `asOf` in sync.js).
      .map((s) => ({ ...s, asOf: tick() }));
    // If everything failed, keep the last good set rather than dropping the data briefing,
    // but never a story an editor removed or one built on a publisher that is now blocked.
    state.stories = stories.length ? stories : state.stories.filter((s) => !removed(s.id) && !groupsOf(s).some((g) => blocked(g)));
    state.updatedAt = now;
    return state.stories;
  })().finally(() => { state.refreshing = null; });
  return state.refreshing;
}

export const dataState = () => state;

/** Take one data story out of the live set (an editor removed it). */
export function dropDataStory(id) {
  const before = state.stories.length;
  state.stories = state.stories.filter((s) => s.id !== id);
  if (state.stories.length !== before) state.updatedAt = Math.max(Date.now(), state.updatedAt + 1);
  return before - state.stories.length;
}

/** The publishers whose figures a data story is built on. */
const GROUP_OF = new Map(Object.values(DATA_SOURCES).map((d) => [d.name, d.group]));
const groupsOf = (story) => [...new Set((story.citations || []).map((c) => GROUP_OF.get(c.source)).filter(Boolean))];

/** Take out every data story that uses a publisher's figures (publisher-level removal). It is rebuilt without them at the next refresh. */
export function dropDataGroup(group) {
  if (![...GROUP_OF.values()].includes(group)) return 0;
  const before = state.stories.length;
  state.stories = state.stories.filter((s) => !groupsOf(s).includes(group));
  if (state.stories.length !== before) state.updatedAt = Math.max(Date.now(), state.updatedAt + 1);
  return before - state.stories.length;
}
/** Test helper. */
export function setDataStories(stories) { state.stories = stories; state.updatedAt = Date.now(); }

/** The data stories that suit one reader's topics (at most `max`), most relevant first. */
export function dataFor(topics = [], max = 2) {
  const chosen = new Set(topics);
  return state.stories.filter((s) => s.topics.some((t) => chosen.has(t))).slice(0, max);
}
