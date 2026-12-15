// One story in full: the article page every format opens ("Full story").
// The story's sources and "Why this story?" are always at the bottom, in plain language.
import { $, h, fill, pct, ago, statusOf, saveButton, seenTag, extLink, icon, holdBehind } from './dom.js';
import { seen } from './store.js';
import { visualEl } from './visuals.js';

/** Sources, with the licence each one is used under. */
export function sourcesPanel(s, { open = false } = {}) {
  return h('details', { class: 'more', open }, h('summary', {}, `Sources (${s.citations.length})`),
    h('ul', { class: 'source-list' }, s.citations.map((c) => h('li', {},
      extLink(c.url, c.source), c.author ? ` (${c.author})` : '', ': ', c.title,
      h('span', { class: 'tier', title: c.kind === 'official' ? 'Published by the organization itself' : 'Source reliability tier (1 = highest)' }, c.kind === 'official' ? 'Direct' : `T${c.tier}`),
      c.license ? h('span', { class: 'license' }, ' · ', c.licenseUrl ? extLink(c.licenseUrl, c.license) : c.license) : null,
    ))));
}

/** Why the story is here, how it was checked and why it ranks where it does. */
export function whyPanel(s, { open = false } = {}) {
  const sc = s.scores || {};
  const checks = h('ul', { class: 'checks' }, (s.checks || []).map((c) =>
    h('li', { class: c.pass ? 'pass' : c.info ? 'info' : 'fail' }, h('span', { class: 'mark' }, c.pass ? '✓' : c.info ? '–' : '✗'), h('span', {}, c.reader || c.name))));
  const rows = [
    ['How many people it affects', sc.impact], ['Real-world consequences', sc.consequence], ['How widely it is reported', sc.coverage],
    ['How well it is verified', sc.verification], ['How urgent it is', sc.timeSensitivity], ['How new it is', sc.novelty],
  ].filter(([, v]) => v != null);
  const bars = h('div', { class: 'bars' }, rows.map(([label, v]) => h('div', { class: 'bar' }, h('span', {}, label), h('i', { style: `--v:${pct(v)}%` }), h('b', {}, String(pct(v))))));
  return h('details', { class: 'more', open }, h('summary', {}, 'Why this story?'),
    s.why ? h('p', { class: 'why-you' }, s.why) : null,
    (s.checks || []).length ? [h('p', { class: 'why-head' }, 'How we checked it'), checks] : null,
    rows.length ? [h('p', { class: 'why-head' }, `Why it ranks where it does: ${pct(s.importance)} out of 100`), bars] : null,
    h('p', { class: 'why-note' }, 'We rank by importance and verification, never by clicks.'));
}

/** Where the words came from: the source's own text, an AI summary, or figures. */
function provenance(s) {
  if (s.status === 'data') return 'Written automatically from official figures. No AI model was used.';
  if (s.excerptOf) return ['From the original article by ', extLink(s.excerptOf.url, s.excerptOf.source), s.excerptOf.license ? `, used under ${s.excerptOf.license}.` : '.'];
  if (s.generatedBy === 'claude') return 'Summary written by AI from the sources listed below, then checked against them.';
  return 'Taken from the sources’ own descriptions. Follow the links below for the full reports.';
}

export function createReader(ctx) {
  const root = $('reader');
  const body = $('readerBody');
  let current = null;
  let readTimer = null;
  let lastFocus = null;

  function render(s) {
    const st = statusOf(s);
    const topic = s.status === 'data' ? 'By the numbers' : ctx.labels[(s.topics || [])[0]] || 'News';
    const visual = visualEl(s.media?.visual, { eager: true });
    const paragraphs = (s.article || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    const summary = (s.summary || '').trim();
    const stem = summary.replace(/…$/, '');
    // Never print the same words twice: when the text simply continues from the summary (short
    // source descriptions do), the summary is not repeated above it; when the text IS the summary,
    // it is shown once, as the summary.
    const showBody = paragraphs.length > 0 && !(paragraphs.length === 1 && paragraphs[0] === summary);
    const showDek = summary && !(showBody && stem && paragraphs[0].startsWith(stem));
    const long = paragraphs.length >= 3 || (s.article || '').length > 900;
    const points = long ? (s.media?.takeaways || []).filter((t) => t !== summary) : []; // key points only earn their place on a long read
    const also = ctx.inEpisode(s.id);
    const first = s.citations?.[0];

    $('readerKicker').textContent = topic;
    $('readerSave').replaceChildren(saveButton(s));
    fill(body,
      h('p', { class: 'kicker' }, topic),
      h('h1', { class: 'reader-hed' }, s.headline),
      showDek ? h('p', { class: 'reader-dek' }, summary) : null,
      h('div', { class: 'meta' }, h('span', { class: st.kind }, st.text), s.major ? h('span', { class: 'major' }, 'Major story') : null, s.publishedAt ? h('span', {}, ago(s.publishedAt)) : null,
        s.version > 1 ? h('span', { class: 'updated', title: s.history?.at(-1)?.reason || '' }, `Updated ${ago(s.updatedAt)}`) : null, seenTag(s.id, 'read')),
      h('p', { class: 'status-detail ' + st.kind }, st.detail),
      s.correction ? h('p', { class: 'correction' }, h('strong', {}, 'Correction: '), s.correction.note) : null,
      (s.warnings || []).length ? h('ul', { class: 'warnings' }, s.warnings.map((w) => h('li', {}, w))) : null,
      s.matched?.length ? h('p', { class: 'matched' }, `Matches your interest: ${s.matched.join(', ')}`) : null,
      h('div', { class: 'story-actions' },
        also ? h('button', { type: 'button', class: 'pill-btn', onclick: () => ctx.openStory(s.id, 'listen', s) }, icon('listen'), 'Listen') : null,
        also ? h('button', { type: 'button', class: 'pill-btn', onclick: () => ctx.openStory(s.id, 'watch', s) }, icon('watch'), 'Watch') : null,
        saveButton(s, { text: true })),
      visual,
      points.length >= 2 ? h('div', { class: 'keypoints' }, h('h2', {}, 'Key points'), h('ul', {}, points.map((t) => h('li', {}, t)))) : null,
      showBody ? h('div', { class: 'reader-text' }, paragraphs.map((p) => h('p', {}, p))) : null,
      h('p', { class: 'provenance' }, provenance(s)),
      s.version > 1 && s.history?.length ? h('p', { class: 'why-note' }, `Version ${s.version}. Last change: ${s.history.at(-1).reason}.`) : null,
      first ? h('p', { class: 'original' }, extLink(first.url, s.status === 'data' ? 'See the data at ' : 'Read the original at ', first.source, ' ', icon('external'))) : null,
      h('div', { class: 'reader-foot' }, sourcesPanel(s, { open: true }), whyPanel(s, { open: true })),
    );
  }

  function open(story, { push = true } = {}) {
    if (!story) return false;
    if (root.hidden) lastFocus = document.activeElement;
    current = story;
    render(story);
    root.hidden = false;
    document.body.classList.add('reading');
    holdBehind(true);
    root.scrollTop = 0;
    if (push && history.state?.reader !== story.id) history.pushState({ reader: story.id }, '');
    $('readerBack').focus({ preventScroll: true });
    clearTimeout(readTimer);
    readTimer = setTimeout(() => seen.mark(story.id, 'read'), 2500); // open for a few seconds = read
    return true;
  }

  function close({ pop = true } = {}) {
    if (root.hidden) return;
    clearTimeout(readTimer);
    root.hidden = true;
    document.body.classList.remove('reading');
    holdBehind(false);
    current = null;
    if (pop && history.state?.reader) history.back();
    lastFocus?.focus?.({ preventScroll: true });
  }

  $('readerBack').addEventListener('click', () => close());
  // Back leaves the reader; Forward returns to its history entry, so the story is shown again
  // (without adding another entry). A story that has left the edition just stays closed.
  window.addEventListener('popstate', (e) => {
    const story = e.state?.reader ? ctx.story(e.state.reader) : null;
    if (story?.citations) open(story, { push: false });
    else close({ pop: false });
  });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !root.hidden && !document.querySelector('dialog[open]')) close(); });

  return { open, close, get current() { return current; }, isOpen: () => !root.hidden };
}
