// Understanding a reader's description of their interests, with plain word rules. No DOM and no
// network here, so it is instant, free, works offline, and can be tested on its own.

// Words that point at a section. Deliberately broad: a wrong extra section costs little, and the
// reader sees (and can change) the result straight away.
const TOPIC_WORDS = {
  world: /\b(world|international|global|foreign|abroad|europe\w*|asia\w*|africa\w*|middle east|latin america|european union|eu|ukrain\w*|russia\w*|china|chinese|india\w*|geopolitic\w*|diplomac\w*|wars?|conflicts?|migration|refugees?|united nations)\b/i,
  us: /\b(u\.s\.a?\.?|usa|united states|america|american|washington|supreme court|immigration|justice department|national news)(?![a-z])/i,
  politics: /\b(politic\w*|elections?|government\w*|polic(?:y|ies)|congress|parliament|laws?|legislation|regulat\w*|rules|democra\w*|vot(?:e|es|ing)|white house|sanctions?|courts?)\b/i,
  business: /\b(business\w*|econom\w*|markets?|stocks?|financ\w*|interest rates?|inflation|banks?|banking|invest\w*|trade|jobs|employment|startups?|compan(?:y|ies)|money|federal reserve|the fed|treasur\w*|currenc\w*|oil prices?)\b/i,
  tech: /\b(tech|technology|a\.?i\.?|artificial intelligence|machine learning|software|cyber\w*|privacy|internet|gadgets?|computing|computers?|chips?|semiconductors?|robot\w*|social media|encryption|surveillance|quantum)(?![a-z])/i,
  science: /\b(science|scientific|space|astronom\w*|nasa|physics|biolog\w*|research|discover\w*|telescopes?|planets?|galax\w*|universe|earthquakes?|volcano\w*|geolog\w*|chemistry|rockets?|mars|moon)\b/i,
  health: /\b(health\w*|medicine|medical|diseases?|drugs?|vaccines?|fda|hospitals?|nutrition|fitness|cancer|covid|pandemic|wellness|mental health)\b/i,
  climate: /\b(climate|environment\w*|energy|weather|sustainab\w*|renewable\w*|carbon|emissions?|wildlife|biodiversity|oceans?|pollution|solar|wind power|nature|conservation|wildfires?|hurricanes?|floods?)\b/i,
  sports: /\b(sports?|football|soccer|basketball|baseball|tennis|golf|nfl|nba|mlb|nhl|olympics?|formula 1|f1|cricket|rugby)\b/i,
  entertainment: /\b(entertainment|movies?|films?|music|tv|television|celebrit\w*|hollywood|gaming|video games?|books?|arts?|culture|theat(?:er|re))\b/i,
};
const FILLER = /^(?:(?:please )?(?:tell|show|give|send) (?:me|us)(?: about| more about)?|i(?:'|’)?m (?:really )?(?:interested in|into|curious about)|i (?:really )?(?:like|love|care about|follow|want(?: to (?:know|hear|read|keep up))?)(?: about| with)?|interested in|anything (?:about|on|to do with)|everything (?:about|on)|(?:the )?(?:latest|news|updates?|stories|stuff)(?: about| on| in| from)?|what(?:'|’)?s (?:happening|going on) (?:in|with)|mostly|mainly|especially|only|just|also|plus|some|new|a bit of|a little|lots of|more|keep up with|all things|things like|the)\s+/i;
const TRAILING = /\s+(?:news|stuff|things|updates?|stories|too|as well|please|in general|generally|(?:is|are|would be|sounds?) (?:fine|ok|okay|good|great|welcome))$/i;
// A phrase that is nothing more than the name of a section adds nothing as a "specific interest".
const GENERIC = /^(?:world|international|global|us|u\.s\.?|usa|america|politics|political|government|business|economy|the economy|economics|finance|markets?|tech|technology|science|health|medicine|climate|environment|energy|sports?|entertainment|culture|news|(?:everything|anything|all)(?: else)?|(?:all )?(?:the )?rest)$/i;

// A part of the description that says what the reader does NOT want.
const NEGATIVE = /^(?:but\s+)?(?:not?\b|never\b|except\b|without\b|nothing\b|less\b|skip\b|avoid\b|ignore\b|i (?:do not|don['’]?t|dont|am not|hate|can['’]?t stand)\b|i['’]m not\b|not interested\b|tired of\b|sick of\b)/i;
const NEGATIVE_LEAD = /^(?:but\s+)?(?:(?:i )?(?:do not|don['’]?t|dont) (?:care (?:about|for)|want|like|need|follow)|i(?: am|['’]m) not (?:interested in|into)|not interested in|i (?:hate|can['’]?t stand)|tired of|sick of|no more|nothing (?:about|on)|not?|never|except(?: for)?|without|less|skip|avoid|ignore)\s+/i;

// "US" in capitals is the country; "us" is just a word, so that one check is case-sensitive.
const pointsAt = (id, part) => TOPIC_WORDS[id].test(part) || (id === 'us' && /\bUS\b/.test(part));
const QUESTION = /^(?:what|how|why|who|when|where|whether)\b/i; // "what the Fed does" is not a phrase to match stories on
const EVERYTHING = /\b(?:everything|anything else|(?:a )?(?:little )?bit of everything|all (?:of it|topics|the news|news|sections))\b/i;
// "the rest" asks for every section only when it is the whole request ("not politics, but the
// rest"). Inside a longer phrase ("the rest of Europe") it is part of what the reader described.
const THE_REST = /^(?:all )?(?:the )?rest(?: of (?:it|them|the (?:news|sections|topics)))?$/i;

/**
 * Turn a free-text description into { topics, interests, missing, excluded }.
 *   topics    - ids of the available sections it points at
 *   interests - short specific phrases ("interest rates", "space") used for the For You section
 *   missing   - sections the reader asked for that have no licensed source yet (shown honestly)
 *   excluded  - sections the reader said they do not want ("not politics")
 */
export function understand(text, available) {
  const have = new Set(available.map((t) => t.id));
  const wanted = new Set(), unwanted = new Set();
  const interests = [];
  const seen = new Set();
  let everything = false; // asked for in a positive clause ("a bit of everything"), not "I don't want everything"
  // Sentences, then comma-separated segments. A segment that opens with a negative ("no sports or
  // celebrities") is negative throughout, until a new "I ..." clause starts.
  // "everything except politics" and "science but not sport" read as "..., not politics".
  const plain = String(text || '')
    .replace(/\b(?:e\.g\.|i\.e\.|etc\.?|a\.k\.a\.)(?=[\s,;:)]|$)/gi, ', ') // "e.g. space": the abbreviation is not part of the interest
    .replace(/\b(?:[A-Za-z]\.){2,}/g, (m) => m.replace(/\./g, '').toUpperCase() + ' ') // "U.S." and "A.I." are not sentence ends
    .replace(/\b(?:anything|everything|all)\s+but\s+/gi, 'everything, not ')
    .replace(/\s+(?:except(?: for)?|excluding|apart from|other than|but not|but no|but nothing (?:about|on|to do with)|without)\s+/gi, ', not ');
  for (const segment of plain.split(/[,;\n.!?]+|\s+but\s+(?=(?:never|i|everything|anything|all|the rest)\b)/i)) {
    let negative = false;
    for (let part of segment.split(/\s+(?:and|&|plus|as well as|or)\s+/i)) {
      part = part.replace(/\s+/g, ' ').trim().replace(/^["“'‘(]+|["”'’)]+$/g, '');
      if (!part) continue;
      if (NEGATIVE.test(part)) negative = true;
      else if (/^i\b/i.test(part)) negative = false;
      for (const id of Object.keys(TOPIC_WORDS)) if (pointsAt(id, part)) (negative ? unwanted : wanted).add(id);
      if (negative) continue;
      if (EVERYTHING.test(part)) everything = true;
      part = part.replace(/^(?:but|and|or|so|then)\s+/i, ''); // ", but the rest": the joining word is not part of the interest
      for (let i = 0; i < 4 && FILLER.test(part); i++) part = part.replace(FILLER, '');
      const whole = part.trim(); // "the rest of the news": checked before "news" is taken off the end
      part = part.replace(TRAILING, '').trim();
      if (THE_REST.test(whole) || THE_REST.test(part)) { everything = true; continue; }
      const words = part.split(/\s+/).filter(Boolean);
      if (part.length < 3 || part.length > 40 || words.length > 4 || GENERIC.test(part) || NEGATIVE_LEAD.test(part) || QUESTION.test(part)) continue;
      if (Object.keys(TOPIC_WORDS).some((id) => !have.has(id) && pointsAt(id, part))) continue; // no source for it: don't promise to watch for it
      const key = part.toLowerCase();
      if (seen.has(key) || interests.length >= 12) continue;
      seen.add(key);
      interests.push(part);
    }
  }
  if (everything) for (const id of have) if (!unwanted.has(id)) wanted.add(id); // "everything except politics"
  const ids = Object.keys(TOPIC_WORDS);
  return {
    topics: ids.filter((id) => wanted.has(id) && have.has(id)),
    interests,
    missing: ids.filter((id) => wanted.has(id) && !have.has(id)),
    excluded: ids.filter((id) => unwanted.has(id) && !wanted.has(id) && have.has(id)),
  };
}
