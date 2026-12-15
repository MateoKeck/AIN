// First visit: the reader says what they care about, in their own words, and the app turns
// that into sections (topics) and specific things to watch for (interests).
//
// The understanding is done on the device with plain word rules, so it is instant, free, works
// offline and nothing the reader types leaves their device until they build the edition.
import { $, h } from './dom.js';
import { prefs } from './store.js';

// Words that point at a section. Deliberately broad: a wrong extra section costs little, and the
// reader sees (and can change) the result straight away.
const TOPIC_WORDS = {
  world: /\b(world|international|global|foreign|abroad|europe\w*|asia\w*|africa\w*|middle east|latin america|ukrain\w*|russia\w*|china|chinese|india\w*|geopolitic\w*|diplomac\w*|wars?|conflicts?|migration|refugees?|united nations)\b/i,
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
const FILLER = /^(?:i(?:'|’)?m (?:really )?(?:interested in|into|curious about)|i (?:really )?(?:like|love|care about|follow|want(?: to (?:know|hear|read|keep up))?)(?: about| with)?|interested in|anything (?:about|on|to do with)|everything (?:about|on)|(?:the )?(?:latest|news|updates?|stories|stuff)(?: about| on| in| from)?|what(?:'|’)?s (?:happening|going on) (?:in|with)|mostly|mainly|especially|also|plus|some|new|a bit of|a little|lots of|more|keep up with|all things|things like|the)\s+/i;
const TRAILING = /\s+(?:news|stuff|things|updates?|stories|too|as well|please|in general|generally)$/i;
// A phrase that is nothing more than the name of a section adds nothing as a "specific interest".
const GENERIC = /^(?:world|international|global|us|u\.s\.?|usa|america|politics|political|government|business|economy|the economy|economics|finance|markets?|tech|technology|science|health|medicine|climate|environment|energy|sports?|entertainment|culture|news|everything|anything|all)$/i;

/**
 * Turn a free-text description into { topics, interests, missing }.
 *   topics    - ids of the available sections it points at
 *   interests - short specific phrases ("interest rates", "space") used for the For You section
 *   missing   - sections the reader asked for that have no licensed source yet (shown honestly)
 */
export function understand(text, available) {
  const have = new Set(available.map((t) => t.id));
  const topics = [], missing = [];
  for (const [id, re] of Object.entries(TOPIC_WORDS)) {
    if (!re.test(text)) continue;
    (have.has(id) ? topics : missing).push(id);
  }
  const interests = [];
  const seen = new Set();
  for (let part of String(text).split(/[,;\n.]+|\s+(?:and|&|plus|as well as)\s+/i)) {
    part = part.trim().replace(/^["“'‘(]+|["”'’)!?]+$/g, '');
    for (let i = 0; i < 4 && FILLER.test(part); i++) part = part.replace(FILLER, '');
    part = part.replace(TRAILING, '').trim();
    const words = part.split(/\s+/).filter(Boolean);
    if (!part || part.length < 3 || part.length > 40 || words.length > 4 || GENERIC.test(part)) continue;
    if (missing.some((id) => TOPIC_WORDS[id].test(part))) continue; // no source for it: don't promise to watch for it
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    interests.push(part);
    if (interests.length >= 12) break;
  }
  return { topics, interests, missing };
}

const MISSING_LABEL = { sports: 'sports', entertainment: 'entertainment' };

/**
 * Wire a "describe it" text box to a set of topic chips. Typing lights up the matching sections
 * (the reader can still switch any of them by hand) and shows what else was understood.
 * Returns { topics(): string[], interests(): string[], text(): string }.
 */
export function bindDescribe({ input, chipsEl, noteEl, available, initial = {}, onChange = () => {} }) {
  const manual = new Map(); // topic id -> true/false once the reader has touched that chip
  let auto = new Set(initial.topics || []);
  let understood = { topics: [], interests: initial.interests || [], missing: [] };
  const selected = () => available.filter((t) => (manual.has(t.id) ? manual.get(t.id) : auto.has(t.id))).map((t) => t.id);

  const chips = new Map();
  chipsEl.replaceChildren();
  for (const t of available) {
    const chip = h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false' }, t.label);
    chip.addEventListener('click', () => { manual.set(t.id, chip.getAttribute('aria-pressed') !== 'true'); paint(); });
    chips.set(t.id, chip);
    chipsEl.append(chip);
  }

  function paint() {
    const on = new Set(selected());
    for (const [id, chip] of chips) chip.setAttribute('aria-pressed', String(on.has(id)));
    const bits = [];
    if (understood.interests.length) bits.push(h('p', {}, 'We’ll watch for: ', understood.interests.flatMap((x, i) => [i ? ', ' : '', h('strong', {}, x)])));
    if (understood.missing.length) bits.push(h('p', { class: 'muted' }, `We don’t have a licensed source for ${understood.missing.map((m) => MISSING_LABEL[m] || m).join(' or ')} yet, so those are left out for now.`));
    noteEl.replaceChildren(...bits);
    onChange({ topics: [...on], interests: understood.interests });
  }

  function read() {
    const text = input.value.trim();
    if (text) {
      understood = understand(text, available);
      auto = new Set(understood.topics);
    } else {
      understood = { topics: [], interests: [], missing: [] };
      auto = new Set(initial.topics || []);
    }
    paint();
  }
  input.addEventListener('input', read);
  if (input.value.trim()) read(); else paint();
  return { topics: selected, interests: () => understood.interests, text: () => input.value.trim() };
}

const LENGTHS = [
  { id: 'short', title: 'About 5 minutes', sub: 'The essentials: 6 stories', count: 6 },
  { id: 'standard', title: 'About 10 minutes', sub: 'A full briefing: 12 stories', count: 12 },
  { id: 'long', title: 'About 20 minutes', sub: 'The long read: 18 stories', count: 18 },
];

/** Run the first-visit flow. Resolves once the reader's preferences are saved. */
export function runWelcome({ topics, brand }) {
  const root = $('welcome');
  const steps = [...root.querySelectorAll('.welcome-step')];
  let step = 0;
  let length = 'standard';

  $('welcomeFormats').replaceChildren(...brand.formats.map(([name, rest]) => h('li', {}, h('strong', {}, name), ' ', rest)));
  const describe = bindDescribe({
    input: $('describe'), chipsEl: $('welcomeChips'), noteEl: $('understood'), available: topics,
    onChange: ({ topics: chosen }) => { $('welcomeNext1').disabled = chosen.length === 0; },
  });

  const choices = $('lengthChoices');
  const paintLength = () => {
    for (const b of choices.children) b.setAttribute('aria-checked', String(b.dataset.id === length));
    $('lengthHint').textContent = 'This sets the length of your podcast, your broadcast and your Scroll. The newspaper always has everything. You can change it any time.';
  };
  choices.replaceChildren(...LENGTHS.map((l) => h('button', { type: 'button', class: 'choice', role: 'radio', 'data-id': l.id, onclick: () => { length = l.id; paintLength(); } }, h('strong', {}, l.title), h('span', {}, l.sub))));
  paintLength();

  const show = (i) => {
    step = Math.max(0, Math.min(steps.length - 1, i));
    steps.forEach((el, k) => { el.hidden = k !== step; });
    root.scrollTo?.(0, 0);
    const focus = steps[step].querySelector('textarea, .primary');
    focus?.focus({ preventScroll: true });
  };
  root.querySelectorAll('[data-next]').forEach((b) => b.addEventListener('click', () => show(step + 1)));
  root.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => show(step - 1)));

  root.hidden = false;
  document.body.classList.add('welcoming');
  show(0);

  return new Promise((resolve) => {
    $('welcomeDone').addEventListener('click', () => {
      const l = LENGTHS.find((x) => x.id === length);
      prefs.set({ topics: describe.topics(), interests: describe.interests(), described: describe.text(), length: l.id, count: l.count, onboarded: true });
      root.hidden = true;
      document.body.classList.remove('welcoming');
      resolve();
    }, { once: true });
  });
}
