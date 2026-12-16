// One story in full: the article page every format opens ("Full story").
// The story's sources and "Why this story?" are always at the bottom, in plain language.
import { $, h, fill, pct, ago, statusOf, saveButton, seenTag, extLink, icon, holdBehind } from './dom.js';
import { seen, webLink } from './store.js';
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

const timeOf = (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** "Read more about this": everything the newsroom holds on one story beyond its page. */
function depthEl(d, s) {
  const b = d.briefing;
  const full = d.fullText;
  const said = d.reports.filter((r) => r.said);
  const parts = [];
  if (b) {
    parts.push(h('h2', {}, 'In depth'),
      b.background.map((p) => h('p', {}, p)),
      b.known.length ? [h('h3', {}, 'What is established'), h('ul', {}, b.known.map((x) => h('li', {}, x)))] : null,
      b.unknown.length ? [h('h3', {}, 'What is not yet known'), h('ul', {}, b.unknown.map((x) => h('li', {}, x)))] : null,
      b.next ? [h('h3', {}, 'What happens next'), h('p', {}, b.next)] : null,
      h('p', { class: 'provenance' }, 'Written by AI from the sources listed below only, then checked against them.'));
  }
  if (full) {
    parts.push(h('h2', {}, `The full text from ${full.source}`),
      h('div', { class: 'reader-text' }, full.paragraphs.map((p) => h('p', {}, p))),
      h('p', { class: 'provenance' }, full.author ? `By ${full.author}. ` : '', 'The original article from ', extLink(full.url, full.source), full.license ? ', used under ' : '.', full.license ? (full.licenseUrl ? extLink(full.licenseUrl, full.license) : full.license) : null, full.license ? '.' : null,
        full.truncated ? ' It continues at the source.' : null));
  }
  if (said.length && (said.length > 1 || !full)) {
    parts.push(h('h2', {}, said.length > 1 ? 'What each source reported' : 'What the source reported'),
      h('ul', { class: 'reports' }, said.map((r) => h('li', {},
        h('p', { class: 'report-head' }, extLink(r.url, r.source), r.kind === 'official' ? ' (its own announcement)' : '', r.publishedAt ? ` · ${timeOf(r.publishedAt)}` : ''),
        h('p', { class: 'report-title' }, r.title),
        h('blockquote', {}, r.said)))));
  }
  if (d.timeline.length > 1) {
    parts.push(h('h2', {}, 'How this story developed'),
      h('ol', { class: 'timeline' }, d.timeline.map((e) => h('li', {}, h('time', { datetime: new Date(e.at).toISOString() }, timeOf(e.at)), h('span', {}, e.text)))));
  }
  if (!parts.length) {
    parts.push(h('p', { class: 'muted' }, s.citations.length > 1
      ? 'The newsroom holds nothing on this story beyond what is on this page. Each source’s full report is linked below.'
      : 'The newsroom holds nothing on this story beyond what is on this page. The full report is linked below.'));
  }
  return parts;
}

/** "More like this": today's closest stories, and the subjects this one can be followed by. */
function relatedEl(d, ctx) {
  // One row of chips to follow, one to see less. Choosing one for a subject clears the other.
  const repaint = () => {
    follows.forEach((b) => b.setAttribute('aria-pressed', String(ctx.following(b.textContent))));
    mutes.forEach((b) => b.setAttribute('aria-pressed', String(ctx.muting(b.textContent))));
  };
  const chip = (name, isOn, set) => {
    const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(isOn(name)) }, name);
    b.addEventListener('click', () => { set(name, b.getAttribute('aria-pressed') !== 'true'); repaint(); });
    return b;
  };
  const follows = d.subjects.map((name) => chip(name, ctx.following, ctx.follow));
  const mutes = d.subjects.map((name) => chip(name, ctx.muting, ctx.mute));
  return [
    h('h2', {}, 'More like this'),
    d.related.length
      ? h('ul', { class: 'related' }, d.related.map((r) => {
        const st = statusOf(r);
        return h('li', {},
          h('button', { type: 'button', class: 'related-open', onclick: () => ctx.openStory(r.id, 'read', r) }, r.headline),
          r.summary ? h('p', { class: 'related-dek' }, r.summary) : null,
          h('div', { class: 'meta' }, h('span', { class: st.kind }, st.short), h('span', {}, ctx.labels[(r.topics || [])[0]] || 'News'), r.publishedAt ? h('span', {}, ago(r.publishedAt)) : null, seenTag(r.id, 'read')));
      }))
      : h('p', { class: 'muted' }, 'Nothing else in today’s newsroom is close to this story.'),
    d.subjects.length ? [
      h('h3', {}, 'Follow a subject from this story'),
      h('div', { class: 'chips' }, follows),
      h('h3', {}, 'Or see fewer stories about'),
      h('div', { class: 'chips' }, mutes),
      h('p', { class: 'why-note' }, 'Stories about a subject you follow get their own section in your edition; stories about one you want less of are left out of your sections, though the day’s top stories still appear. These choices are the only thing that changes what you see: what you open or linger on is never used. You can change them in Preferences.'),
    ] : null,
  ];
}

/**
 * Passing a story on. The app is private, so what is shared is the headline and a link to the
 * original report at its publisher, which anyone can open. Nothing goes through this server.
 */
function shareButtons(s, first, ctx) {
  const none = () => ctx.toast('This story has no link to pass on.');
  const copy = async () => {
    const url = webLink(first.url);
    if (!url) return none();
    try { await navigator.clipboard.writeText(`${s.headline}\n${url}`); ctx.toast(`Copied the headline and the link to ${first.source}.`); }
    catch { ctx.toast('Could not copy the link. Use “Read the original” below instead.'); }
  };
  const share = async () => {
    const url = webLink(first.url);
    if (!url) return none();
    try { await navigator.share({ title: s.headline, text: s.headline, url }); }
    // The sheet was closed, or the device had nowhere to send it (both are reported the same
    // way): nothing is copied behind the reader's back. "Copy link" is next to this button.
    catch (e) { if (e?.name !== 'AbortError') await copy(); }
  };
  return [
    typeof navigator.share === 'function' ? h('button', { type: 'button', class: 'pill-btn', onclick: share, title: `Share the headline and the link to ${first.source}` }, icon('share'), 'Share') : null,
    h('button', { type: 'button', class: 'pill-btn', onclick: copy, title: `Copy the headline and the link to ${first.source}` }, 'Copy link'),
  ];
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
        saveButton(s, { text: true }),
        first ? shareButtons(s, first, ctx) : null),
      visual,
      points.length >= 2 ? h('div', { class: 'keypoints' }, h('h2', {}, 'Key points'), h('ul', {}, points.map((t) => h('li', {}, t)))) : null,
      showBody ? h('div', { class: 'reader-text' }, paragraphs.map((p) => h('p', {}, p))) : null,
      h('p', { class: 'provenance' }, provenance(s)),
      s.version > 1 && s.history?.length ? h('p', { class: 'why-note' }, `Version ${s.version}. Last change: ${s.history.at(-1).reason}.`) : null,
      first ? h('p', { class: 'original' }, extLink(first.url, s.status === 'data' ? 'See the data at ' : 'Read the original at ', first.source, ' ', icon('external'))) : null,
      deeper(s),
      h('div', { class: 'reader-foot' }, sourcesPanel(s, { open: true }), whyPanel(s, { open: true })),
    );
  }

  /**
   * The two ways further into a story. Nothing is fetched until the reader asks; one request
   * answers both buttons. A data story is its own source, so it has neither.
   */
  function deeper(s) {
    if (s.status === 'data') return null;
    const status = h('p', { class: 'deeper-status', role: 'status' });
    const panels = { depth: h('div', { class: 'deeper-panel', hidden: true }), related: h('div', { class: 'deeper-panel', hidden: true }) };
    let request = null;
    const load = () => (request ||= ctx.depth(s.id).catch((e) => { request = null; throw e; }));
    const show = async (which, button) => {
      button.disabled = true;
      status.textContent = 'Looking in today’s newsroom…';
      try {
        const d = await load();
        if (current !== s) return; // another story is on the page now
        status.textContent = '';
        fill(panels[which], which === 'depth' ? depthEl(d, s) : relatedEl(d, ctx));
        panels[which].hidden = false;
        button.hidden = true;
        const heading = panels[which].querySelector('h2, p');
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
        panels[which].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      } catch (e) {
        if (current !== s) return;
        status.textContent = e.message === '404' ? 'This story has left today’s newsroom, so there is nothing more to show for it.' : 'Could not load more. Check your connection and try again.';
        button.disabled = e.message === '404';
      }
    };
    // Offered only when the newsroom holds more than this page shows (story.deeper).
    const more = s.deeper ? h('button', { type: 'button', class: 'pill-btn', onclick: () => show('depth', more) }, icon('read'), 'Read more about this') : null;
    const like = h('button', { type: 'button', class: 'pill-btn', onclick: () => show('related', like) }, icon('scroll'), 'More like this');
    return h('section', { class: 'deeper', 'aria-label': 'More on this story' }, h('div', { class: 'deeper-actions' }, more, like), status, panels.depth, panels.related);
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
    ctx.afterReading?.();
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
