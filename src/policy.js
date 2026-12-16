// Single place for every trust/ranking parameter. Tune here; nothing is hidden elsewhere.

export const POLICY = {
  // --- Standard story gate -------------------------------------------------
  standard: {
    minIndependentOrigins: 2,   // distinct, non-syndicated origins required for "confirmed"
    minBestTier: 2,             // at least one source of this tier or better (1 = best)
  },

  // --- Major story gate (stricter) ----------------------------------------
  // A story is "major" when impact >= impactThreshold. Major stories must pass
  // ALL checks to be "confirmed"; otherwise they run as "developing" with warnings.
  major: {
    impactThreshold: 0.6,       // 0..1 impact score that triggers the stricter gate
    minIndependentOrigins: 3,
    requireTier1: true,         // at least one tier-1 source
    minPrimaryAnchor: 0.5,      // 0..1: official statement / filing / data / on-record named source
    allowFigureConflicts: false,// differing numbers across sources block confirmation
    maxAnonymousRatio: 0.5,     // share of sources relying on unnamed/hedged attribution
  },

  // --- Impact calibration ---------------------------------------------------
  // Impact is scored per article (headline counts fully, body text is discounted)
  // and averaged over the cluster, so one stray keyword can't make a story "major".
  impact: {
    bodyDiscount: 0.55,                      // a keyword only in the body can never make a story "major" by itself;
                                             // the headline has to carry it (tuned on real feeds, 2026-12-07)
    softTopics: ['sports', 'entertainment'], // "attack", "final", "crash" mean less here
    softTopicFactor: 0.5,                    // ...unless the story reports deaths
    deathTollBonusAt: 10,
    deathTollBonus: 0.1,
  },

  // --- Importance score (transparent weighted sum, all inputs 0..1) --------
  importanceWeights: {
    impact: 0.30,
    consequence: 0.15,
    coverage: 0.15,       // breadth of independent coverage
    verification: 0.20,   // how well it passed the checks
    timeSensitivity: 0.12,
    novelty: 0.08,        // recency of newest report
  },

  recencyHalfLifeHours: 14,

  // Ranking boost for stories matching the reader's own stated interests.
  interestBoost: 0.15,

  // --- Scroll feed (finite by design) ---------------------------------------
  feed: {
    defaultCount: 12, minCount: 5, maxCount: 20,
    // Share of the feed that may be short videos, by the reader's visual preference.
    videoShare: { text: 0, balanced: 0.3, visual: 0.5 },
    clipSeconds: [10, 60],          // a story is only offered as a clip if its narration fits this
    readSecondsPerCard: 18,         // used for the "about N min" estimate of written cards
  },
};

// --- Shared content library ----------------------------------------------------
export const LIBRARY = {
  retentionDays: 7,          // a story's text and narration are deleted this long after it was last seen in a feed
  audioRetentionDays: 14,    // cached audio files older than this are deleted (they regenerate on demand)
  maxStories: 5000,
  retryFailedAfterMs: 30 * 60 * 1000, // don't pay to retry a rejected AI write more often than this
  historyKept: 10,
  correctionsKept: 300,      // the public corrections log: entries kept, and for how long. It outlives the stories
  correctionsDays: 90,       // themselves, so a correction stays on the record after its story has left the library
};

// --- Briefing length (Listen / Watch) -----------------------------------------
export const BRIEFING = { short: 6, standard: 12, long: 18 };

// --- Cost model. PROVISIONAL list prices looked up on 2026-12-07; override with env vars and
// check against real invoices. Storage and bandwidth are generic placeholders for a typical host.
const price = (name, fallback) => (Number.isFinite(Number(process.env[name])) && process.env[name] !== undefined && process.env[name] !== '' ? Number(process.env[name]) : fallback);
export const PRICES = {
  llmInputPerMTok: price('PRICE_LLM_INPUT_PER_MTOK', 2.0),    // Claude Sonnet 5.5, USD per million input tokens
  llmOutputPerMTok: price('PRICE_LLM_OUTPUT_PER_MTOK', 10.0), // USD per million output tokens
  ttsPerMinute: price('PRICE_TTS_PER_MINUTE', 0.015),         // gpt-4o-mini-tts, approximate USD per minute of speech
  storagePerGBMonth: price('PRICE_STORAGE_PER_GB_MONTH', 0.023),
  bandwidthPerGB: price('PRICE_BANDWIDTH_PER_GB', 0.09),
};
export const TARGETS = { freeUserMonthly: 0.2, premiumUserMonthly: 2.0 };

// Housekeeping announcements from official feeds that are not news (media logistics etc.).
// ...and advice or how-to posts, which are guidance for an audience, not news of an event.
// "Tips for ..." counts only as the headline's own form ("Winter safety tips for drivers"), not as
// words inside a news headline ("New law protects tips for hospitality workers").
export const ROUTINE_RELEASE = /\b(media (advisory|accreditation|invited|availability)|invites? media|to (host|hold) (a )?(media|press|news) (briefing|conference|teleconference|call)|coverage (set|schedule)|schedule (of|for) (events|meetings)|meeting (minutes|agenda)|approval of application|we(’|')?re hiring|job opening|vacanc(y|ies)|now is the time to|how to (prepare|apply|register|get|claim|check|stay)|what you need to know|get(ting)? ready for|a guide to|your questions answered|frequently asked questions|faqs?|reminder (to|for|about))\b|(?:^|[:|–—-]\s*)(?:(?:\d+|top|quick|simple|safety|expert|helpful|practical|essential|seasonal|holiday|winter|summer|travel|more)\s+){0,3}tips (?:for|on|to)\b/i;

// Headlines shaped like features, explainers, interviews or opinion rather than news reports.
// Deliberately narrow: "Will Smith ...", "Court agrees to review ruling" and "Police interview
// witnesses" are news. Generic words only count as a label ("Analysis: ...", "... | Opinion").
const FORM_LABEL = '(?:analysis|opinion|commentary|interview|review|perspective|explainer|essay|podcast|q ?& ?a)';
export const ANALYSIS_TITLE = new RegExp([
  '^(?:how|why|inside|behind|meet|remembering|reflections?|lessons? (?:from|of|in))\\b',
  // "What officials called a minor fire kills 20" is news: only the explainer shapes count.
  "^what (?:(?:is|are|was|were|does|do|did|happens|happened|comes next|it means|it takes|this means|that means|we (?:know|learned)|you (?:need|should)|to (?:know|expect|watch))\\b|[^,:]{1,60} (?:means? for|means? to|tells? us|reveals? about|says? about|could mean|would mean|might mean)\\b)",
  '^the (?:case (?:for|against)|story of|rise (?:of|and)|fall of|future of|problem with|trouble with|truth about|fight (?:for|over)|struggle (?:for|over)|battle (?:for|over)|legacy of|art of|politics of|hidden|untold|making of|limits of|myth of)\\b',
  '\\?\\s*$',
  `^${FORM_LABEL}\\s*[:|–—-]`,
  `[:|–—-]\\s*${FORM_LABEL}\\s*$`,
  '\\b(?:explained|in pictures|photo essay|a guide to|what to know|what we know|deep dive|long read|(?:and|its|the) implications (?:for|of))\\b',
].join('|'), 'i');

// Impact vocabulary: severity-weighted terms. Highest match wins, extras add a little.
export const IMPACT_TERMS = [
  { w: 1.0, re: /\b(war|invasion|nuclear|terror(ist|ism)?|attacks?|attacked|assassinat\w+|coup|mass shooting|explosions?|blasts?|earthquakes?|tsunami|pandemic|outbreak|evacuat\w+|state of emergency)\b/i },
  { w: 0.85, re: /\b(killed|kills|dead|deaths?|casualt\w+|fatalit\w+|injur\w+|recall(s|ed)?|ceasefire|truce|sanctions?|elections?|referendum|impeach\w+|resign\w*|crash(es|ed)?|collapse[sd]?|default(s|ed)?)\b/i },
  { w: 0.65, re: /\b(interest rates?|inflation|recession|layoffs?|strikes?|tariffs?|ruling|verdict|supreme court|legislation|laws?|ban(s|ned)?|breach|hack(s|ed)?|data leak|vaccines?|warning|wildfires?|hurricane|floods?|flooding)\b/i },
  { w: 0.4, re: /\b(mergers?|acquisition|launch(es|ed)?|unveil\w*|record|championship|final|study|discover\w*|hearing|investigation)\b/i },
];

// Consequence categories: does this change policy, markets, safety, health or daily life?
export const CONSEQUENCE_TERMS = [
  { w: 1.0, re: /\b(evacuat\w+|emergency|recall|warning|outbreak|lockdown|shelter|public health|safety|killed|kills|dead|deaths?|injur\w+|casualt\w+|earthquakes?|explosions?|rescue\w*)\b/i },
  { w: 0.8, re: /\b(interest rates?|central bank|tariffs?|inflation|stock\w*|markets?|jobs?|unemployment|tax\w*|prices?)\b/i },
  { w: 0.7, re: /\b(law|legislation|bill|policy|ruling|court|ban|regulat\w+|sanction\w*|ceasefire|treaty|election)\b/i },
  { w: 0.5, re: /\b(health|drug|vaccine|school|energy|power|climate)\b/i },
];

export const TIME_SENSITIVE = /\b(breaking|today|tonight|midnight|this morning|immediately|urgent|deadline|takes? effect|begins? at|ongoing|developing)\b/i;

// Primary-source anchors: official statement, filing, dataset, on-record named source.
export const PRIMARY_ANCHORS = [
  /\b(said in a statement|according to a statement|official statement|press conference|press release|in a statement)\b/i,
  /\b(court filing|filed (a )?(lawsuit|complaint|motion)|indictment|ruling|transcript|testified)\b/i,
  /\b(official data|figures (released|show)|data (released|from)|report (released|published) by|census|bureau|ministry|department of|agency said|officials? said|spokes(man|woman|person)|governments? said|announced)\b/i,
  /\b(peer-reviewed|published in|journal|study (found|published))\b/i,
];

// Weak/unnamed attribution and hedging.
export const ANONYMOUS_MARKERS = /\b(sources? (say|says|said|claim|claims)|unnamed|anonymous|insiders?|allegedly|reportedly|rumou?rs?|claims? that|according to people|people familiar|unconfirmed|not (been )?confirmed|has not commented|have not responded|reported:)\b/i;

// Wire/syndication markers: same underlying copy republished by multiple outlets.
export const WIRE_MARKERS = [
  { origin: 'wire:ap', re: /\(AP\)|\bAssociated Press\b|\bAP\b/ },
  { origin: 'wire:reuters', re: /\bReuters\b/ },
  { origin: 'wire:afp', re: /\(AFP\)|\bAgence France-Presse\b|\bAFP\b/ },
];
