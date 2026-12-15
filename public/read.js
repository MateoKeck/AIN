// READ: the personalized digital newspaper.
import { $, h, pct, ago, statusEl, saveButton, seenTag } from './dom.js';
import { seen } from './store.js';

let readObserver = null;

function sourcesPanel(s) {
  return h('details', { class: 'more' }, h('summary', {}, `Sources (${s.citations.length})`),
    h('ul', {}, s.citations.map((c) => h('li', {},
      h('a', { href: /^https?:\/\//i.test(c.url) ? c.url : '#', target: '_blank', rel: 'noopener noreferrer' }, c.source),
      c.author ? ` (${c.author})` : '', ': ', c.title,
      h('span', { class: 'tier', title: c.kind === 'official' ? 'Published by the organization itself' : 'Source reliability tier (1 = highest)' }, c.kind === 'official' ? 'Direct' : `T${c.tier}`),
      c.license ? h('span', { class: 'license' }, ' · ', c.licenseUrl ? h('a', { href: c.licenseUrl, target: '_blank', rel: 'noopener noreferrer' }, c.license) : c.license, ' · summarized') : null,
    ))));
}

function whyPanel(s) {
  const sc = s.scores || {};
  const checks = h('ul', { class: 'checks' }, (s.checks || []).map((c) =>
    h('li', { class: c.pass ? 'pass' : c.info ? 'info' : 'fail' }, h('span', { class: 'mark' }, c.pass ? '✓' : c.info ? '–' : '✗'), h('span', {}, c.reader || c.name))
  ));
  const bars = h('div', { class: 'bars' }, [
    ['How many people it affects', sc.impact], ['Real-world consequences', sc.consequence], ['How widely it is reported', sc.coverage],
    ['How well it is verified', sc.verification], ['How urgent it is', sc.timeSensitivity], ['How new it is', sc.novelty],
  ].map(([label, v]) => h('div', { class: 'bar' }, h('span', {}, label), h('i', { style: `--v:${pct(v)}%` }), h('b', {}, String(pct(v))))));
  return h('details', { class: 'more' }, h('summary', {}, 'Why this story?'),
    s.why ? h('p', { class: 'why-you' }, s.why) : null,
    h('p', { class: 'why-head' }, 'How we checked it'), checks,
    h('p', { class: 'why-head' }, `Why it ranks where it does: ${pct(s.importance)} out of 100`), bars,
    h('p', { class: 'why-note' }, 'We rank by importance and verification, never by clicks.'));
}

function storyEl(s, ctx, { lead = false, kicker = true } = {}) {
  const topic = ctx.labels[(s.topics || [])[0]];
  const also = ctx.inEpisode(s.id);
  const el = h('article', { class: 'story' + (lead ? ' lead' : ''), id: 'story-' + s.id, 'data-story': s.id },
    kicker && topic ? h('div', { class: 'kicker' }, topic) : null,
    h(lead ? 'h2' : 'h3', { class: 'hed' }, s.headline),
    s.summary ? h('p', { class: 'dek' }, s.summary) : null,
    s.correction ? h('p', { class: 'correction' }, h('strong', {}, 'Correction: '), s.correction.note) : null,
    (s.warnings || []).length ? h('ul', { class: 'warnings' }, s.warnings.map((w) => h('li', {}, w))) : null,
    s.matched?.length ? h('p', { class: 'matched' }, `Matches your interest: ${s.matched.join(', ')}`) : null,
    h('div', { class: 'meta' }, statusEl(s), s.major ? h('span', { class: 'major' }, 'Major story') : null, h('span', {}, ago(s.publishedAt)),
      s.version > 1 ? h('span', { class: 'updated', title: s.history?.at(-1)?.reason || '' }, `Updated ${ago(s.updatedAt)}`) : null,
      seenTag(s.id, 'read')),
    h('div', { class: 'story-actions' },
      saveButton(s, { text: true }),
      also ? h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(s.id, 'listen') }, 'Listen') : null,
      also ? h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(s.id, 'watch') }, 'Watch') : null),
    s.article ? h('details', { class: 'more full' }, h('summary', {}, 'Full story'), s.article.split(/\n\s*\n/).map((para) => h('p', { class: 'article-p' }, para)),
      s.version > 1 && s.history?.length ? h('p', { class: 'why-note' }, `Version ${s.version}. Last change: ${s.history.at(-1).reason}.`) : null) : null,
    sourcesPanel(s),
    whyPanel(s)
  );
  // Opening the sources or the checks counts as having read the story.
  el.querySelectorAll('details').forEach((d) => d.addEventListener('toggle', () => { if (d.open) seen.mark(s.id, 'read'); }));
  return el;
}

function sectionHead(id, title, { dev = false, note } = {}) {
  return h('div', { class: 'section-head' + (dev ? ' dev' : ''), id }, h('h2', {}, title), note ? h('p', {}, note) : null);
}

export function renderRead(edition, ctx) {
  const app = $('app');
  const nav = $('sectionNav');
  const developing = edition.developing || [];
  app.replaceChildren();
  nav.replaceChildren();
  readObserver?.disconnect();

  if (!edition.front.length && !edition.sections.length && !developing.length) {
    app.append(h('p', { class: 'empty' }, edition.notice || 'No verified stories yet. Check back shortly.'));
    return;
  }

  nav.append(h('a', { href: '#top' }, 'Top Stories'));
  if (edition.front.length) app.append(h('div', { class: 'front' }, edition.front.map((s, i) => storyEl(s, ctx, { lead: i === 0 }))));

  if (developing.length) {
    nav.append(h('a', { href: '#developing', class: 'dev' }, 'Developing'));
    app.append(sectionHead('developing', 'Developing: not yet fully verified', { dev: true, note: 'Important stories that have not yet passed our verification checks. Details may change.' }));
    app.append(h('div', { class: 'cols' }, developing.map((s) => storyEl(s, ctx))));
  }
  for (const sec of edition.sections) {
    const label = ctx.labels[sec.topic] || sec.topic;
    nav.append(h('a', { href: '#sec-' + sec.topic }, label));
    app.append(sectionHead('sec-' + sec.topic, label, sec.topic === 'foryou' ? { note: 'Stories matching the interests you told us about.' } : {}));
    app.append(h('div', { class: 'cols' }, sec.stories.map((s) => storyEl(s, ctx, { kicker: sec.topic === 'foryou' }))));
  }

  // A story counts as read once it has been on screen for a few seconds.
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

/** Bring one story into view (used when another format says "Read full story"). */
export function revealStory(id) {
  const el = document.getElementById('story-' + id);
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1600);
  return true;
}
