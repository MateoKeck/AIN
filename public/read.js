// READ: the personalized digital newspaper. Headlines and summaries on the front page; the
// full story, its sources and "Why this story?" open in the reader (article.js).
import { $, h, ago, statusEl, saveButton, seenTag, sourceNames } from './dom.js';
import { seen } from './store.js';
import { visualEl } from './visuals.js';

let readObserver = null;

function headline(s, ctx, tag) {
  const a = h('a', { href: '#story-' + s.id, class: 'hed-link' }, s.headline);
  a.addEventListener('click', (e) => { e.preventDefault(); ctx.openStory(s.id, 'read', s); });
  return h(tag, { class: 'hed' }, a);
}

function metaRow(s) {
  return h('div', { class: 'meta' }, statusEl(s), s.major ? h('span', { class: 'major' }, 'Major story') : null, s.publishedAt ? h('span', {}, ago(s.publishedAt)) : null,
    s.version > 1 ? h('span', { class: 'updated', title: s.history?.at(-1)?.reason || '' }, `Updated ${ago(s.updatedAt)}`) : null,
    seenTag(s.id, 'read'));
}

function actions(s, ctx) {
  const also = ctx.inEpisode(s.id);
  return h('div', { class: 'story-actions' },
    saveButton(s, { text: true }),
    h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(s.id, 'read', s) }, 'Full story'),
    also ? h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(s.id, 'listen', s) }, 'Listen') : null,
    also ? h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(s.id, 'watch', s) }, 'Watch') : null);
}

function storyEl(s, ctx, { lead = false, kicker = true, picture = false } = {}) {
  const topic = ctx.labels[(s.topics || [])[0]];
  const photo = s.media?.visual?.type === 'photo' ? s.media.visual : null;
  const fig = picture && photo ? visualEl(photo, { eager: lead }) : null;
  const text = h('div', { class: 'story-text' },
    kicker && topic ? h('div', { class: 'kicker' }, topic) : null,
    headline(s, ctx, lead ? 'h2' : 'h3'),
    s.summary ? h('p', { class: 'dek' }, s.summary) : null,
    s.correction ? h('p', { class: 'correction' }, h('strong', {}, 'Correction: '), s.correction.note) : null,
    (s.warnings || []).length ? h('ul', { class: 'warnings' }, s.warnings.slice(0, 2).map((w) => h('li', {}, w))) : null,
    s.matched?.length ? h('p', { class: 'matched' }, `Matches your interest: ${s.matched.join(', ')}`) : null,
    metaRow(s),
    h('p', { class: 'attrib' }, `Sources: ${sourceNames(s, 3)}`),
    actions(s, ctx));
  return h('article', { class: 'story' + (lead ? ' lead' : '') + (fig ? ' has-photo' : ''), id: 'story-' + s.id, 'data-story': s.id }, text, fig);
}

/** A data story: the picture is the story, so it leads. */
function dataEl(s, ctx) {
  return h('article', { class: 'story data-story', id: 'story-' + s.id, 'data-story': s.id },
    h('div', { class: 'kicker' }, s.media?.visual?.title || 'Data'),
    headline(s, ctx, 'h3'),
    visualEl(s.media?.visual),
    s.summary ? h('p', { class: 'dek' }, s.summary) : null,
    metaRow(s),
    actions(s, ctx));
}

function sectionHead(id, title, { dev = false, note } = {}) {
  return h('div', { class: 'section-head' + (dev ? ' dev' : ''), id }, h('h2', {}, title), note ? h('p', {}, note) : null);
}

export function renderRead(edition, ctx) {
  const app = $('app');
  const nav = $('sectionNav');
  const developing = edition.developing || [];
  const data = edition.data || [];
  app.replaceChildren();
  nav.replaceChildren();
  readObserver?.disconnect();

  if (!edition.front.length && !edition.sections.length && !developing.length && !data.length) {
    app.append(h('p', { class: 'empty' }, edition.notice || 'No verified stories yet. Check back shortly.'));
    return;
  }

  const jump = (id, label, cls) => {
    const a = h('a', { href: '#' + id, class: cls }, label);
    a.addEventListener('click', (e) => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ block: 'start' }); });
    nav.append(a);
  };

  if (edition.front.length) {
    jump('front', 'Top Stories');
    const [lead, ...rest] = edition.front;
    app.append(h('div', { class: 'front', id: 'front' }, storyEl(lead, ctx, { lead: true, picture: true }), rest.length ? h('div', { class: 'front-rest' }, rest.map((s) => storyEl(s, ctx, { picture: true }))) : null));
  }

  if (data.length) {
    jump('numbers', 'By the Numbers');
    app.append(sectionHead('numbers', 'By the Numbers', { note: 'Today’s figures, taken straight from official open data.' }));
    app.append(h('div', { class: 'cols data-cols' }, data.map((s) => dataEl(s, ctx))));
  }

  if (developing.length) {
    jump('developing', 'Developing', 'dev');
    app.append(sectionHead('developing', 'Developing: not yet fully verified', { dev: true, note: 'Important stories that have not yet passed our verification checks. Details may change.' }));
    app.append(h('div', { class: 'cols' }, developing.map((s) => storyEl(s, ctx))));
  }
  for (const sec of edition.sections) {
    const label = ctx.labels[sec.topic] || sec.topic;
    jump('sec-' + sec.topic, label);
    app.append(sectionHead('sec-' + sec.topic, label, sec.topic === 'foryou' ? { note: 'Stories matching the interests you told us about.' } : {}));
    app.append(h('div', { class: 'cols' }, sec.stories.map((s) => storyEl(s, ctx, { kicker: sec.topic === 'foryou', picture: true }))));
  }

  app.append(editionEnd(edition, ctx));

  // A story counts as read once its summary has been on screen for a few seconds.
  if ('IntersectionObserver' in window) {
    const timers = new Map();
    readObserver = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const id = e.target.dataset.story;
        clearTimeout(timers.get(id));
        if (e.isIntersecting) timers.set(id, setTimeout(() => seen.mark(id, 'read'), 2500));
      }
    }, { threshold: 0.6 });
    app.querySelectorAll('[data-story]').forEach((el) => readObserver.observe(el));
  }
}

/**
 * The end of the edition, and the way past it. The edition stays a finite briefing; the day's
 * other verified stories are shown only when the reader asks, a page at a time, and the count
 * of what is left is always in view, so there is an end to reach.
 */
function editionEnd(edition, ctx) {
  const count = edition.front.length + (edition.developing || []).length + (edition.data || []).length + edition.sections.reduce((n, s) => n + s.stories.length, 0);
  const plural = (n) => `${n} ${n === 1 ? 'story' : 'stories'}`;
  const list = h('div', { class: 'cols more-cols' });
  const head = sectionHead('more', 'More from today', { note: 'Outside your edition, and checked the same way. Most relevant to you first, then by importance.' });
  const status = h('p', { class: 'end-status', role: 'status' });
  const button = h('button', { type: 'button', class: 'primary' }, 'Continue reading');
  let shown = 0;
  // Everything on the page, the edition included: the next request names it, so nothing is skipped or shown twice
  // even if the newsroom has moved on since this edition was loaded.
  const have = [...edition.front, ...(edition.developing || []), ...(edition.data || []), ...(edition.forYou || []), ...edition.sections.flatMap((sec) => sec.stories)].map((s) => s.id);
  const paint = (remaining) => {
    button.hidden = remaining <= 0;
    button.textContent = shown ? `Show ${Math.min(remaining, 8)} more` : 'Continue reading';
    status.textContent = remaining > 0
      ? (shown ? `${plural(remaining)} left today.` : `${remaining} more ${remaining === 1 ? 'story' : 'stories'} today, beyond your edition.`)
      : shown ? 'That is everything today’s newsroom has verified. You’re up to date.' : '';
  };
  head.hidden = true;
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = 'Loading…';
    try {
      const page = await ctx.more(have);
      const fresh = page.stories.filter((s) => !document.getElementById('story-' + s.id));
      const els = fresh.map((s) => storyEl(s, ctx, { picture: true }));
      head.hidden = false;
      list.append(...els);
      els.forEach((el) => readObserver?.observe(el));
      have.push(...page.stories.map((s) => s.id));
      shown += page.stories.length;
      paint(page.remaining);
      // Keyboard and screen-reader users land on the first new story, not back at the button.
      els[0]?.querySelector('.hed-link')?.focus({ preventScroll: true });
    } catch {
      status.textContent = 'Could not load more stories. Check your connection and try again.';
    }
    button.disabled = false;
  });
  paint(edition.more || 0);
  return h('section', { class: 'edition-end', 'aria-label': 'End of your edition' },
    h('p', { class: 'end-note' }, `That is your edition: ${plural(count)}.`, edition.more ? '' : ' You’re up to date.'),
    // Said plainly, with the way to undo it: nothing is left out without the reader knowing.
    edition.held ? h('p', { class: 'end-held' }, `${plural(edition.held)} left out because you asked to see fewer about: ${(edition.mute || []).join(', ')}. `,
      h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openSettings() }, 'Change'), edition.more ? ' They are still under Continue reading.' : '') : null,
    head, list,
    h('div', { class: 'end-actions' }, button, status));
}

/** Bring one story into view on the front page. */
export function revealStory(id) {
  const el = document.getElementById('story-' + id);
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1600);
  return true;
}
