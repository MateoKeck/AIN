// First visit: the reader says what they care about, in their own words, and the app turns
// that into sections (topics) and specific things to watch for (interests).
//
// The understanding is done on the device with plain word rules (interests.js), so it is instant,
// free, works offline and nothing the reader types leaves their device until they build the edition.
import { $, h, holdBehind } from './dom.js';
import { prefs } from './store.js';
import { understand } from './interests.js';

export { understand };


const MISSING_LABEL = { sports: 'sports', entertainment: 'entertainment' };

/**
 * Wire a "describe it" text box to a set of topic chips. Typing lights up the matching sections
 * (the reader can still switch any of them by hand) and shows what else was understood.
 * Returns { topics(): string[], interests(): string[], text(): string }.
 */
export function bindDescribe({ input, chipsEl, noteEl, available, initial = {}, onChange = () => {} }) {
  const manual = new Map(); // topic id -> true/false once the reader has touched that chip
  let auto = new Set(initial.topics || []);
  let understood = { topics: [], interests: initial.interests || [], missing: [], excluded: [] };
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
    const left = (understood.excluded || []).filter((id) => !on.has(id)).map((id) => available.find((t) => t.id === id)?.label).filter(Boolean);
    if (left.length) bits.push(h('p', { class: 'muted' }, `Left out, as you asked: ${left.join(', ')}. The day’s biggest stories still appear on the front page.`));
    noteEl.replaceChildren(...bits);
    onChange({ topics: [...on], interests: understood.interests, typed });
  }

  let typed = false; // true once the reader has edited the description in this sitting
  function read() {
    const text = input.value.trim();
    if (text) {
      understood = understand(text, available);
      auto = new Set(understood.topics);
    } else {
      understood = { topics: [], interests: [], missing: [], excluded: [] };
      auto = new Set(initial.topics || []);
    }
    paint();
  }
  // One handler per box, however many times it is bound (Preferences is opened again and again).
  input.oninput = () => { typed = true; read(); };
  // Saved choices win over re-reading a saved description: sections picked by hand must survive
  // simply opening Preferences. The description is only re-read while it is being edited.
  if (input.value.trim() && !(initial.topics || []).length) read(); else paint();
  return { topics: selected, interests: () => understood.interests, text: () => input.value.trim(), unbind: () => { input.oninput = null; } };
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
  holdBehind(true, ['#miniPlayer', '#reader']);
  show(0);

  return new Promise((resolve) => {
    $('welcomeDone').addEventListener('click', () => {
      const l = LENGTHS.find((x) => x.id === length);
      prefs.set({ topics: describe.topics(), interests: describe.interests(), described: describe.text(), length: l.id, count: l.count, onboarded: true });
      root.hidden = true;
      document.body.classList.remove('welcoming');
      holdBehind(false, ['#miniPlayer', '#reader']);
      resolve();
    }, { once: true });
  });
}
