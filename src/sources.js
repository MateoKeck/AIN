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
const CHECKED2 = '2026-12-15'; // second research pass: every licence page below was loaded and quoted that day
const PD = 'Public domain (U.S. government work)';
const OGL = 'Open Government Licence v3.0';
const OGL_URL = 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/';
// fullText: the licence allows the article text itself to be reproduced and adapted (public domain, CC BY, OGL).
const ok = (license, licenseUrl, attribution, extra = {}) => ({ status: 'authorized', license, licenseUrl, attribution, fullText: true, images: false, checkedOn: CHECKED, ...extra });
const ok2 = (license, licenseUrl, attribution, extra = {}) => ok(license, licenseUrl, attribution, { checkedOn: CHECKED2, ...extra });
const pending = (note) => ({ status: 'pending', note });
// NASA's media guidelines forbid attributing AI output to NASA ("according to NASA"), but allow a
// factual source disclosure. Stories from these feeds carry this line instead of "Direct from source".
const NASA_DISCLOSURE = 'AI-assisted summary based on a NASA release. Not reviewed or endorsed by NASA.';
const NASA_URL = 'https://www.nasa.gov/nasa-brand-center/images-and-media/';
const nasaImages = { credit: 'NASA', license: 'Not copyrighted (NASA media guidelines)' };

// Fields: lock = file stories only under this source's own topics; maxItems = cap per refresh
// (high-volume feeds must not drown the edition); form 'analysis' = features, not news reports.
const AUTHORIZED = [
  // ---- U.S. federal (17 U.S.C. §105) -------------------------------------------------
  { id: 'fed-press', name: 'Federal Reserve Board', kind: 'official', orgType: 'government', tier: 1, group: 'us-fed', topics: ['business'], lock: true, maxAgeHours: 168,
    url: 'https://www.federalreserve.gov/feeds/press_all.xml',
    permission: ok(PD, 'https://www.federalreserve.gov/disclaimer.htm', 'Source: Board of Governors of the Federal Reserve System') },
  { id: 'fda-press', name: 'U.S. Food and Drug Administration', kind: 'official', orgType: 'government', tier: 1, group: 'us-fda', topics: ['health'], lock: true, maxAgeHours: 168,
    url: 'https://www.fda.gov/about-fda/contact-fda/stay-informed/rss-feeds/press-releases/rss.xml',
    permission: ok(PD, 'https://www.fda.gov/about-fda/about-website/website-policies', 'Source: U.S. Food and Drug Administration') },
  { id: 'usgs-news', name: 'U.S. Geological Survey', kind: 'official', orgType: 'government', tier: 1, group: 'us-usgs', topics: ['science', 'climate'], lock: true, maxAgeHours: 120, maxItems: 6,
    exclude: /\b(maintenance|outage|volcano minute|volcano watch|photo (&|and) video chronology|friday'?s findings|recognized for|selected as|named (as )?|project spotlight|science in action|celebrating \d+ years)\b/i,
    url: 'https://www.usgs.gov/news/all/feed',
    permission: ok(PD, 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits', 'Credit: U.S. Geological Survey') },
  { id: 'sec-press', name: 'U.S. Securities and Exchange Commission', kind: 'official', orgType: 'government', tier: 1, group: 'us-sec', topics: ['business'], lock: true, maxAgeHours: 120,
    url: 'https://www.sec.gov/news/pressreleases.rss',
    permission: ok2(PD, 'https://www.sec.gov/about/privacy-information', 'Source: U.S. Securities and Exchange Commission') },
  { id: 'whitehouse', name: 'The White House', kind: 'official', orgType: 'government', tier: 1, group: 'us-whitehouse', topics: ['politics', 'us'], lock: true, maxItems: 6,
    // Official acts only (orders, memoranda, bills signed, joint statements). The feed's
    // "releases" and "fact sheets" are political messaging, whoever is in office, so they stay out.
    include: /\/(presidential-actions|briefings-statements)\//,
    exclude: /\b(first lady|presidential message|proclamation on|national .{3,40} (day|week|month)|nominations? sent|appointments?|remarks by|press gaggle|readout|icymi)\b/i,
    url: 'https://www.whitehouse.gov/news/feed/',
    permission: ok2(PD, 'https://www.whitehouse.gov/copyright/', 'Source: The White House') },
  { id: 'doj-news', name: 'U.S. Department of Justice', kind: 'official', orgType: 'government', tier: 1, group: 'us-doj', topics: ['us', 'politics'], lock: true, maxItems: 6,
    url: 'https://www.justice.gov/news/rss?m=1',
    permission: ok2(PD, 'https://www.justice.gov/legalpolicies', 'Source: U.S. Department of Justice') },
  { id: 'nist-news', name: 'National Institute of Standards and Technology', kind: 'official', orgType: 'government', tier: 1, group: 'us-nist', topics: ['tech', 'science'], lock: true, maxAgeHours: 240,
    url: 'https://www.nist.gov/news-events/news/rss.xml',
    permission: ok2(PD, 'https://www.nist.gov/copyrights-disclaimers', 'Source: National Institute of Standards and Technology') },
  { id: 'eia-today', name: 'U.S. Energy Information Administration', kind: 'official', orgType: 'government', tier: 1, group: 'us-eia', topics: ['business', 'climate'], lock: true, maxAgeHours: 168,
    url: 'https://www.eia.gov/rss/todayinenergy.xml',
    permission: ok2(PD, 'https://www.eia.gov/about/copyrights_reuse.php', 'Source: U.S. Energy Information Administration') },
  { id: 'nasa-news', name: 'NASA', kind: 'official', orgType: 'government', tier: 1, group: 'us-nasa', topics: ['science', 'tech'], lock: true, maxAgeHours: 120, maxItems: 6,
    include: /\/news-release\//, // the URL also returns general nasa.gov items (some with third-party images): news releases only
    exclude: /\b(invites? media|media (accreditation|advisory|invited)|to (host|hold|provide) |coverage (set|of)|sets coverage|news conference|briefings?)\b/i,
    disclosure: NASA_DISCLOSURE,
    url: 'https://www.nasa.gov/news-release/feed/',
    permission: ok2('Not copyrighted (NASA media guidelines)', NASA_URL, 'Based on NASA source material', { images: nasaImages }) },
  { id: 'nasa-earth', name: 'NASA Earth Observatory', kind: 'official', orgType: 'government', tier: 1, group: 'us-nasa', topics: ['climate', 'science'], lock: true, maxAgeHours: 120, maxItems: 4,
    disclosure: NASA_DISCLOSURE,
    url: 'https://earthobservatory.nasa.gov/feeds/earth-observatory.rss',
    permission: ok2('Not copyrighted (NASA media guidelines)', NASA_URL, 'Based on NASA source material', { images: { ...nasaImages, credit: 'NASA Earth Observatory' } }) },

  // ---- UK and EU official ---------------------------------------------------------------
  { id: 'govuk-news', name: 'GOV.UK', kind: 'official', orgType: 'government', tier: 1, group: 'uk-gov', topics: ['world', 'politics', 'business', 'health', 'climate'], lock: true, maxItems: 8,
    include: /\/government\/news\//, // news stories and press releases: no speeches, statements or case studies
    exclude: /\b(appointed|appointments?|reappointed|honours|minutes|speech|lecture|transcript|consultation (outcome|response)|statistics release calendar|ambassador)\b/i,
    url: 'https://www.gov.uk/search/news-and-communications.atom',
    permission: ok2(OGL, OGL_URL, 'Contains public sector information licensed under the Open Government Licence v3.0.') },
  { id: 'uk-ons', name: 'UK Office for National Statistics', kind: 'official', orgType: 'government', tier: 1, group: 'uk-ons', topics: ['business'], lock: true, maxItems: 3,
    // The calendar lists every release; only the headline economic statistics are news.
    only: /\b(GDP|gross domestic product|consumer price inflation|labour market overview|retail sales|public sector finances|house price index|uk trade|balance of payments)\b/i,
    exclude: /\b(quality|methodology|revisions?|time series|dataset)\b/i,
    url: 'https://www.ons.gov.uk/releasecalendar?rss',
    permission: ok2(OGL, 'https://www.ons.gov.uk/help/terms-conditions', 'Source: Office for National Statistics, licensed under the Open Government Licence v3.0.') },
  { id: 'ec-press', name: 'European Commission', kind: 'official', orgType: 'government', tier: 1, group: 'eu-commission', topics: ['world', 'politics', 'business', 'climate'], lock: true,
    include: /\/detail\/en\/ip_/, // English press releases only: no speeches, daily digests or other languages
    strip: /^European Commission\s+Press release\s+.{0,40}?\d{1,2} \w{3} \d{4}\s+/,
    url: 'https://ec.europa.eu/commission/presscorner/api/rss?language=en',
    permission: ok('CC BY 4.0', 'https://commission.europa.eu/legal-notice_en', '© European Union') },

  // ---- observatories: text AND images are CC BY 4.0 -----------------------------------------
  { id: 'eso', name: 'European Southern Observatory', kind: 'official', orgType: 'research', tier: 1, group: 'eso', topics: ['science'], lock: true, maxAgeHours: 336,
    exclude: /^(organi[sz]ation release|announcement)\b/i,
    url: 'https://www.eso.org/public/news/feed/',
    permission: ok2('CC BY 4.0', 'https://www.eso.org/public/outreach/copyright/', 'Credit: ESO', { images: { credit: 'ESO (full credit on the linked release)', license: 'CC BY 4.0' } }) },
  { id: 'esa-hubble', name: 'ESA/Hubble', kind: 'official', orgType: 'research', tier: 1, group: 'esa-hubble', topics: ['science'], lock: true, maxAgeHours: 336,
    url: 'https://esahubble.org/news/feed/',
    permission: ok2('CC BY 4.0', 'https://esahubble.org/copyright/', 'Credit: ESA/Hubble', { images: { credit: 'ESA/Hubble (full credit on the linked release)', license: 'CC BY 4.0' } }) },
  { id: 'esa-webb', name: 'ESA/Webb', kind: 'official', orgType: 'research', tier: 1, group: 'esa-webb', topics: ['science'], lock: true, maxAgeHours: 336,
    url: 'https://esawebb.org/news/feed/',
    permission: ok2('CC BY 4.0', 'https://esawebb.org/copyright/', 'Credit: ESA/Webb', { images: { credit: 'ESA/Webb (full credit on the linked release)', license: 'CC BY 4.0' } }) },
  { id: 'noirlab', name: 'NSF NOIRLab', kind: 'official', orgType: 'research', tier: 1, group: 'noirlab', topics: ['science'], lock: true, maxAgeHours: 336,
    exclude: /^(organi[sz]ation release|announcement)\b/i,
    url: 'https://noirlab.edu/public/news/feed/',
    permission: ok2('CC BY 4.0', 'https://noirlab.edu/public/copyright/', 'Credit: NOIRLab', { images: { credit: 'NOIRLab (full credit on the linked release)', license: 'CC BY 4.0' } }) },

  // ---- research and journals ------------------------------------------------------------------
  { id: 'owid', name: 'Our World in Data', kind: 'official', orgType: 'research', tier: 2, group: 'owid', topics: ['science', 'health', 'climate', 'world'], lock: true, maxAgeHours: 240,
    url: 'https://ourworldindata.org/atom.xml',
    permission: ok('CC BY 4.0', 'https://ourworldindata.org/about', 'Our World in Data') },
  { id: 'futurity', name: 'Futurity', kind: 'official', orgType: 'research', tier: 2, group: 'futurity', topics: ['science', 'health', 'climate', 'tech'], lock: true, maxAgeHours: 120, maxItems: 6,
    url: 'https://www.futurity.org/feed/',
    permission: ok2('CC BY 4.0', 'https://www.futurity.org/about/', 'Originally published by Futurity.org') },
  { id: 'plos-medicine', name: 'PLOS Medicine', kind: 'official', orgType: 'journal', tier: 2, group: 'plos', topics: ['health'], lock: true, maxAgeHours: 168, maxItems: 2,
    exclude: /^(correction|retraction|expression of concern)\b/i,
    url: 'https://journals.plos.org/plosmedicine/feed/atom',
    permission: ok2('CC BY 4.0', 'https://journals.plos.org/plosone/s/licenses-and-copyright', 'PLOS Medicine (authors and DOI on the linked article)') },
  { id: 'plos-climate', name: 'PLOS Climate', kind: 'official', orgType: 'journal', tier: 2, group: 'plos', topics: ['climate'], lock: true, maxAgeHours: 168, maxItems: 2,
    exclude: /^(correction|retraction|expression of concern)\b/i,
    url: 'https://journals.plos.org/climate/feed/atom',
    permission: ok2('CC BY 4.0', 'https://journals.plos.org/plosone/s/licenses-and-copyright', 'PLOS Climate (authors and DOI on the linked article)') },
  { id: 'plos-biology', name: 'PLOS Biology', kind: 'official', orgType: 'journal', tier: 2, group: 'plos', topics: ['science'], lock: true, maxAgeHours: 168, maxItems: 2,
    exclude: /^(correction|retraction|expression of concern)\b/i,
    url: 'https://journals.plos.org/plosbiology/feed/atom',
    permission: ok2('CC BY 4.0', 'https://journals.plos.org/plosone/s/licenses-and-copyright', 'PLOS Biology (authors and DOI on the linked article)') },

  // ---- newsrooms with open licences -------------------------------------------------------------
  { id: 'globalvoices', name: 'Global Voices', kind: 'newsroom', tier: 2, group: 'globalvoices', topics: ['world', 'politics'], maxAgeHours: 120, maxItems: 8,
    form: 'analysis', // community features and explainers rather than wire-style news reports
    url: 'https://globalvoices.org/feed/',
    permission: ok('CC BY 3.0', 'https://globalvoices.org/about/global-voices-attribution-policy/', 'Originally published by Global Voices') },
  { id: '360info', name: '360info', kind: 'newsroom', tier: 2, group: '360info', topics: ['world', 'climate', 'health', 'tech'], maxAgeHours: 168, maxItems: 6,
    form: 'analysis', // explainers written by academics
    url: 'https://360info.org/feed/',
    permission: ok2('CC BY 4.0', 'https://360info.org/about-us/', 'Originally published under Creative Commons by 360info') },
  { id: 'scidev', name: 'SciDev.Net', kind: 'newsroom', tier: 2, group: 'scidev', topics: ['science', 'health', 'climate'], maxAgeHours: 240,
    url: 'https://www.scidev.net/global/global_rss.xml',
    permission: ok2('CC BY 2.0', 'https://www.scidev.net/global/content/media.html', 'This article was originally published by SciDev.Net') },
  { id: 'universetoday', name: 'Universe Today', kind: 'newsroom', tier: 2, group: 'universetoday', topics: ['science'], lock: true, maxAgeHours: 96, maxItems: 6,
    url: 'https://www.universetoday.com/feed',
    permission: ok2('CC BY 4.0', 'https://www.universetoday.com/', 'Originally published by Universe Today') },
  { id: 'eff-updates', name: 'Electronic Frontier Foundation', kind: 'official', orgType: 'advocacy', tier: 2, group: 'eff', topics: ['tech'], lock: true, maxAgeHours: 120, maxItems: 6,
    exclude: /\b(podcast|donation|get amped|reflections from|speaking freely|membership|say hi|year in review)\b/i,
    url: 'https://www.eff.org/rss/updates.xml',
    permission: ok('CC BY 4.0', 'https://www.eff.org/copyright', 'Electronic Frontier Foundation') },
];

// Checked but NOT enabled: something still needs a decision or a second look. Each has a working
// feed; moving an entry up to AUTHORIZED (with an ok(...) permission) switches it on.
const fed105 = 'U.S. federal work (17 U.S.C. §105), but the site’s own reuse statement could not be loaded to confirm. Low risk; enable after a quick look.';
const PENDING = [
  { id: 'wikipedia-current', name: 'Wikipedia: Current events', kind: 'newsroom', tier: 2, group: 'wikipedia', topics: ['world', 'politics', 'sports', 'entertainment'], url: 'https://en.wikipedia.org/w/api.php?action=parse&page=Portal:Current_events&prop=wikitext&format=json&formatversion=2',
    permission: pending('CC BY-SA 4.0 is share-alike: summaries written from it would themselves have to be CC BY-SA. It is the only open source found for general world news, sports and culture, so this is a business decision. It also needs a small API adapter (it is not an RSS feed).') },
  { id: 'noaa-news', name: 'NOAA', kind: 'official', orgType: 'government', tier: 1, group: 'us-noaa', topics: ['climate', 'science'], url: 'https://www.noaa.gov/rss.xml', permission: pending(fed105) },
  { id: 'cdc-news', name: 'U.S. Centers for Disease Control and Prevention', kind: 'official', orgType: 'government', tier: 1, group: 'us-cdc', topics: ['health'], url: 'https://tools.cdc.gov/api/v2/resources/media/132608.rss', permission: pending(fed105 + ' The feed is very large (items back to 2006) and its image is the CDC logo, which must not be used.') },
  { id: 'nsf-news', name: 'U.S. National Science Foundation', kind: 'official', orgType: 'government', tier: 1, group: 'us-nsf', topics: ['science'], url: 'https://www.nsf.gov/rss/rss_www_news.xml', permission: pending(fed105) },
  { id: 'doe-news', name: 'U.S. Department of Energy', kind: 'official', orgType: 'government', tier: 1, group: 'us-doe', topics: ['business', 'climate'], url: 'https://www.energy.gov/rss/news.xml', permission: pending(fed105) },
  { id: 'census-news', name: 'U.S. Census Bureau', kind: 'official', orgType: 'government', tier: 1, group: 'us-census', topics: ['us', 'business'], url: 'https://www.census.gov/newsroom/press-releases.xml', permission: pending(fed105) },
  { id: 'cbo', name: 'Congressional Budget Office', kind: 'official', orgType: 'government', tier: 1, group: 'us-cbo', topics: ['politics', 'business'], url: 'https://www.cbo.gov/publications/all/rss.xml', permission: pending(fed105) },
  { id: 'gao', name: 'U.S. Government Accountability Office', kind: 'official', orgType: 'government', tier: 1, group: 'us-gao', topics: ['politics'], url: 'https://www.gao.gov/rss/reports.xml', permission: pending(fed105) },
  { id: 'cisa', name: 'CISA', kind: 'official', orgType: 'government', tier: 1, group: 'us-cisa', topics: ['tech'], url: 'https://www.cisa.gov/cybersecurity-advisories/all.xml', permission: pending(fed105) },
  { id: 'loc-film', name: 'Library of Congress: Now See Hear!', kind: 'official', orgType: 'government', tier: 1, group: 'us-loc', topics: ['entertainment'], url: 'https://blogs.loc.gov/now-see-hear/feed/', permission: pending(fed105 + ' One of the few open sources for film and music; collection images have their own rights.') },
  { id: 'nea-arts', name: 'National Endowment for the Arts', kind: 'official', orgType: 'government', tier: 1, group: 'us-nea', topics: ['entertainment'], url: 'https://www.arts.gov/rss.xml', permission: pending(fed105) },
  { id: 'elife', name: 'eLife', kind: 'official', orgType: 'journal', tier: 1, group: 'elife', topics: ['science', 'health'], url: 'https://elifesciences.org/rss/recent.xml', permission: pending('CC BY per the site footer; the full terms page did not load. Very technical abstracts.') },
  { id: 'kremlin-en', name: 'Kremlin.ru', kind: 'official', orgType: 'government', tier: 2, group: 'ru-kremlin', topics: ['world', 'politics'], url: 'http://en.kremlin.ru/events/president/news/feed', permission: pending('Licence is CC BY 4.0. Whether to carry a state source is an editorial decision, not a licensing one.') },
];

// Looked at and ruled out (licence forbids commercial use or adaptation, or the source is gone).
// Kept here so nobody spends time re-checking them.
export const REJECTED_SOURCES = [
  ['Wikinews', 'Closed: read-only since May 2026.'], ['Voice of America', 'Public domain, but the feed has been dormant since March 2025.'],
  ['Agência Brasil', 'No open licence any more; commercial reuse needs their licensing office.'], ['Meduza', 'All rights reserved except selected items.'],
  ['The Conversation', 'CC BY-ND: no edits or summaries.'], ['ProPublica', 'CC BY-NC-ND.'], ['Mongabay', 'CC BY-ND.'], ['KFF Health News', 'CC BY-NC-ND.'],
  ['UN News', 'Personal, non-commercial use only.'], ['World Bank news', 'No derivative or commercial use.'], ['ESA (esa.int)', 'No redistribution or derivative works.'],
  ['Bank of England news', 'Non-commercial use only.'], ['European Parliament press', 'Whole-item reproduction only; no adaptation.'], ['CERN', 'No open licence for news text.'],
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
