// Vetted source registry.
//
// tier:  1 = wire service / primary-source-grade, 2 = established newsroom with
//        editorial standards, 3 = specialist/trade outlet (reliable in its niche).
// group: ownership/independence group. Corroboration only counts DISTINCT groups,
//        so two outlets owned by the same company don't "confirm" each other.
// topics: default topic hint used when text classification is ambiguous.

export const TIER_WEIGHT = { 1: 1.0, 2: 0.8, 3: 0.55 };

// Mainstream publishers. Their feeds work technically, but we have NOT established permission
// to use their content commercially, so every one of them is disabled (see SOURCES below).
const UNVERIFIED_PUBLISHERS = [
  { id: 'bbc-world', name: 'BBC News', tier: 1, group: 'bbc', topics: ['world'], url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
  { id: 'bbc-business', name: 'BBC News', tier: 1, group: 'bbc', topics: ['business'], url: 'https://feeds.bbci.co.uk/news/business/rss.xml' },
  { id: 'bbc-tech', name: 'BBC News', tier: 1, group: 'bbc', topics: ['tech'], url: 'https://feeds.bbci.co.uk/news/technology/rss.xml' },
  { id: 'bbc-sci', name: 'BBC News', tier: 1, group: 'bbc', topics: ['science'], url: 'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml' },
  { id: 'bbc-health', name: 'BBC News', tier: 1, group: 'bbc', topics: ['health'], url: 'https://feeds.bbci.co.uk/news/health/rss.xml' },
  { id: 'npr-news', name: 'NPR', tier: 1, group: 'npr', topics: ['us'], url: 'https://feeds.npr.org/1001/rss.xml' },
  { id: 'npr-politics', name: 'NPR', tier: 1, group: 'npr', topics: ['politics'], url: 'https://feeds.npr.org/1014/rss.xml' },
  { id: 'npr-business', name: 'NPR', tier: 1, group: 'npr', topics: ['business'], url: 'https://feeds.npr.org/1006/rss.xml' },
  { id: 'npr-health', name: 'NPR', tier: 1, group: 'npr', topics: ['health'], url: 'https://feeds.npr.org/1128/rss.xml' },
  { id: 'npr-sci', name: 'NPR', tier: 1, group: 'npr', topics: ['science'], url: 'https://feeds.npr.org/1007/rss.xml' },
  { id: 'guardian-world', name: 'The Guardian', tier: 2, group: 'guardian', topics: ['world'], url: 'https://www.theguardian.com/world/rss' },
  { id: 'guardian-us', name: 'The Guardian', tier: 2, group: 'guardian', topics: ['us'], url: 'https://www.theguardian.com/us-news/rss' },
  { id: 'guardian-business', name: 'The Guardian', tier: 2, group: 'guardian', topics: ['business'], url: 'https://www.theguardian.com/uk/business/rss' },
  { id: 'guardian-tech', name: 'The Guardian', tier: 2, group: 'guardian', topics: ['tech'], url: 'https://www.theguardian.com/technology/rss' },
  { id: 'guardian-sci', name: 'The Guardian', tier: 2, group: 'guardian', topics: ['science'], url: 'https://www.theguardian.com/science/rss' },
  { id: 'guardian-climate', name: 'The Guardian', tier: 2, group: 'guardian', topics: ['climate'], url: 'https://www.theguardian.com/environment/climate-crisis/rss' },
  { id: 'guardian-sport', name: 'The Guardian', tier: 2, group: 'guardian', topics: ['sports'], url: 'https://www.theguardian.com/sport/rss' },
  { id: 'aljazeera', name: 'Al Jazeera', tier: 2, group: 'aljazeera', topics: ['world'], url: 'https://www.aljazeera.com/xml/rss/all.xml' },
  { id: 'nyt-world', name: 'The New York Times', tier: 2, group: 'nyt', topics: ['world'], url: 'https://rss.nytimes.com/services/xml/rss/nyt/World.xml' },
  { id: 'nyt-us', name: 'The New York Times', tier: 2, group: 'nyt', topics: ['us'], url: 'https://rss.nytimes.com/services/xml/rss/nyt/US.xml' },
  { id: 'nyt-politics', name: 'The New York Times', tier: 2, group: 'nyt', topics: ['politics'], url: 'https://rss.nytimes.com/services/xml/rss/nyt/Politics.xml' },
  { id: 'nyt-business', name: 'The New York Times', tier: 2, group: 'nyt', topics: ['business'], url: 'https://rss.nytimes.com/services/xml/rss/nyt/Business.xml' },
  { id: 'nyt-tech', name: 'The New York Times', tier: 2, group: 'nyt', topics: ['tech'], url: 'https://rss.nytimes.com/services/xml/rss/nyt/Technology.xml' },
  { id: 'nyt-sci', name: 'The New York Times', tier: 2, group: 'nyt', topics: ['science'], url: 'https://rss.nytimes.com/services/xml/rss/nyt/Science.xml' },
  { id: 'nyt-health', name: 'The New York Times', tier: 2, group: 'nyt', topics: ['health'], url: 'https://rss.nytimes.com/services/xml/rss/nyt/Health.xml' },
  { id: 'nyt-sports', name: 'The New York Times', tier: 2, group: 'nyt', topics: ['sports'], url: 'https://rss.nytimes.com/services/xml/rss/nyt/Sports.xml' },
  { id: 'cnbc', name: 'CNBC', tier: 2, group: 'nbcu', topics: ['business'], url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html' },
  { id: 'dw', name: 'Deutsche Welle', tier: 2, group: 'dw', topics: ['world'], url: 'https://rss.dw.com/rdf/rss-en-all' },
  { id: 'techcrunch', name: 'TechCrunch', tier: 3, group: 'techcrunch', topics: ['tech'], url: 'https://techcrunch.com/feed/' },
  { id: 'arstechnica', name: 'Ars Technica', tier: 3, group: 'condenast', topics: ['tech', 'science'], url: 'https://feeds.arstechnica.com/arstechnica/index' },
  { id: 'verge', name: 'The Verge', tier: 3, group: 'vox', topics: ['tech'], url: 'https://www.theverge.com/rss/index.xml' },
  { id: 'espn', name: 'ESPN', tier: 3, group: 'espn', topics: ['sports'], url: 'https://www.espn.com/espn/rss/news' },
  { id: 'variety', name: 'Variety', tier: 3, group: 'penske', topics: ['entertainment'], url: 'https://variety.com/feed/' },
];

export const TOPICS = [
  { id: 'world', label: 'World' },
  { id: 'us', label: 'U.S.' },
  { id: 'politics', label: 'Politics' },
  { id: 'business', label: 'Business & Economy' },
  { id: 'tech', label: 'Technology' },
  { id: 'science', label: 'Science' },
  { id: 'health', label: 'Health' },
  { id: 'climate', label: 'Climate & Environment' },
  { id: 'sports', label: 'Sports' },
  { id: 'entertainment', label: 'Entertainment' },
];

// ---------------------------------------------------------------------------
// AUTHORIZED sources: published licence terms allow commercial reuse AND adaptation
// (summaries, narration). Terms pages were read on the date in `checkedOn`; have counsel
// confirm before a public launch. kind 'official' = the organization's own releases
// (shown to readers as "Direct from source", never as newsroom-confirmed).
// `images: false` everywhere: third-party photos in these feeds are NOT covered.
// Per-source tuning (from looking at the real feeds): `include` = URL pattern an item must match,
// `exclude` = title pattern for non-news items, `strip` = boilerplate removed from summaries,
// `maxAgeHours` = how long an item stays eligible (slow feeds get longer).
// ---------------------------------------------------------------------------
const CHECKED = '2026-12-07';
const PD = 'Public domain (U.S. government work)';
const ok = (license, licenseUrl, attribution) => ({ status: 'authorized', license, licenseUrl, attribution, images: false, checkedOn: CHECKED });
const pending = (note) => ({ status: 'pending', note });

const AUTHORIZED = [
  { id: 'fed-press', name: 'Federal Reserve Board', kind: 'official', orgType: 'government', tier: 1, group: 'us-fed', topics: ['business'], maxAgeHours: 168,
    url: 'https://www.federalreserve.gov/feeds/press_all.xml',
    permission: ok(PD, 'https://www.federalreserve.gov/disclaimer.htm', 'Source: Board of Governors of the Federal Reserve System') },
  { id: 'fda-press', name: 'U.S. Food and Drug Administration', kind: 'official', orgType: 'government', tier: 1, group: 'us-fda', topics: ['health'], maxAgeHours: 168,
    url: 'https://www.fda.gov/about-fda/contact-fda/stay-informed/rss-feeds/press-releases/rss.xml',
    permission: ok(PD, 'https://www.fda.gov/about-fda/about-website/website-policies', 'Source: U.S. Food and Drug Administration') },
  { id: 'usgs-news', name: 'U.S. Geological Survey', kind: 'official', orgType: 'government', tier: 1, group: 'us-usgs', topics: ['science', 'climate'], maxAgeHours: 120,
    exclude: /\b(maintenance|volcano minute|friday'?s findings|recognized for|project spotlight|science in action)\b/i,
    url: 'https://www.usgs.gov/news/all/feed',
    permission: ok(PD, 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits', 'Credit: U.S. Geological Survey') },
  { id: 'ec-press', name: 'European Commission', kind: 'official', orgType: 'government', tier: 1, group: 'eu-commission', topics: ['world', 'politics', 'business', 'climate'],
    include: /\/detail\/en\/ip_/, // English press releases only: no speeches, daily digests or other languages
    strip: /^European Commission\s+Press release\s+.{0,40}?\d{1,2} \w{3} \d{4}\s+/,
    url: 'https://ec.europa.eu/commission/presscorner/api/rss?language=en',
    permission: ok('CC BY 4.0', 'https://commission.europa.eu/legal-notice_en', '© European Union') },
  { id: 'globalvoices', name: 'Global Voices', kind: 'newsroom', tier: 2, group: 'globalvoices', topics: ['world', 'politics'], maxAgeHours: 120,
    url: 'https://globalvoices.org/feed/',
    permission: ok('CC BY 3.0', 'https://globalvoices.org/about/global-voices-attribution-policy/', 'Originally published by Global Voices') },
  { id: 'eff-updates', name: 'Electronic Frontier Foundation', kind: 'official', orgType: 'advocacy', tier: 2, group: 'eff', topics: ['tech', 'politics'], maxAgeHours: 120,
    exclude: /\b(podcast|donation|get amped|reflections from|speaking freely|membership)\b/i,
    url: 'https://www.eff.org/rss/updates.xml',
    permission: ok('CC BY 4.0', 'https://www.eff.org/copyright', 'Electronic Frontier Foundation') },
  { id: 'owid', name: 'Our World in Data', kind: 'official', orgType: 'research', tier: 2, group: 'owid', topics: ['science', 'health', 'climate', 'world'], maxAgeHours: 240,
    url: 'https://ourworldindata.org/atom.xml',
    permission: ok('CC BY 4.0', 'https://ourworldindata.org/about', 'Our World in Data') },
];

// Checked but NOT enabled: something still needs a decision or a second look.
const PENDING = [
  { id: 'nasa-news', name: 'NASA', kind: 'official', orgType: 'government', tier: 1, group: 'us-nasa', topics: ['science', 'tech'], url: 'https://www.nasa.gov/news-release/feed/',
    permission: pending('Not copyrighted, but NASA\'s media guidelines reportedly restrict how AI-generated output may attribute NASA. Needs a decision before enabling.') },
  { id: 'govuk-news', name: 'GOV.UK', kind: 'official', orgType: 'government', tier: 1, group: 'uk-gov', topics: ['world', 'politics', 'business', 'health'], url: 'https://www.gov.uk/search/news-and-communications.atom',
    permission: pending('Open Government Licence v3.0 is expected to allow this, but the licence text itself could not be loaded to confirm.') },
  { id: 'sec-press', name: 'U.S. Securities and Exchange Commission', kind: 'official', orgType: 'government', tier: 1, group: 'us-sec', topics: ['business'], url: 'https://www.sec.gov/news/pressreleases.rss',
    permission: pending('Site says content may be copied and distributed; adaptation is not addressed.') },
];

const unverified = { status: 'unverified', note: 'Publisher permission not established.' };
export const SOURCES = [
  ...AUTHORIZED,
  ...PENDING,
  ...UNVERIFIED_PUBLISHERS.map((s) => ({ ...s, kind: 'newsroom', permission: unverified })),
];

/** Only sources with an authorized licence are ever fetched. */
export const isAuthorized = (s) => s.permission?.status === 'authorized';
export const ACTIVE_SOURCES = SOURCES.filter(isAuthorized);
export const ACTIVE_TOPICS = TOPICS.filter((t) => ACTIVE_SOURCES.some((s) => s.topics.includes(t.id)));
export const TOPIC_LABELS = { ...Object.fromEntries(TOPICS.map((t) => [t.id, t.label])), foryou: 'For You' };

export const sourceById = Object.fromEntries(SOURCES.map((s) => [s.id, s]));
