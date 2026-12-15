// SCROLL: a finite, vertically scrolling feed for when you have a few minutes.
// Built from today's edition, pinned once per day, and it ends. There is no "load more".
import { h, api, ago, minutes, statusEl, sourceNames, saveButton, seenTag, captionAt, setIcon } from './dom.js';
import { prefs, seen, saved, daily } from './store.js';
import { Voice } from './player.js';
import { storyGraphics } from './watch.js';

export function createScroll(root, ctx) {
  let d = null;          // today's pinned feed + progress (persisted)
  let builtFor = null;   // which pinned feed the DOM currently shows
  let pages = [];        // [cover, ...cards, done]
  let active = -1;
  let dwell = null;
  let clockTimer = null;
  let clipUi = null;     // controls of the clip that is playing
  let top = null;

  const voice = new Voice({
    onProgress: (f) => { if (!clipUi) return; clipUi.fill.style.width = f * 100 + '%'; clipUi.caption.textContent = captionAt(clipUi.clip.text, f); },
    onEnd: (seg) => { seen.mark(seg.storyId, 'watch'); if (clipUi) { clipUi.card.classList.remove('playing'); setIcon(clipUi.playBtn, 'play', 'Play again'); } clipUi = null; },
  });

  const feedKey = (p) => prefs.query(p, { count: p.count, visual: p.visual });
  const label = (story) => ctx.labels[story.topics[0]] || 'News';

  async function show() {
    const p = prefs.get();
    const key = feedKey(p);
    d = daily.get(key);
    if (!d) {
      root.replaceChildren(h('p', { class: 'loading' }, 'Preparing today’s Scroll…'));
      // Stories already covered elsewhere are left out when the day's feed is first built; the pin keeps it stable after that.
      try { d = daily.pin(key, await api('/api/feed?' + key + '&skip=' + ctx.skipIds())); }
      catch { root.replaceChildren(h('p', { class: 'empty' }, 'Could not load your Scroll. Check your connection and try again.')); return; }
    }
    if (builtFor !== d) build();
    clearInterval(clockTimer);
    clockTimer = setInterval(() => {
      if (ctx.tab() !== 'scroll' || document.hidden || !d || d.done) return;
      d.ms += 1000;
      if (d.ms % 5000 === 0) daily.update(d, {});
    }, 1000);
  }

  function hide() {
    stopClip();
    clearInterval(clockTimer);
    clearTimeout(dwell);
    if (d) daily.update(d, {});
  }

  function reset() { builtFor = null; d = null; active = -1; }

  // ---- cards ----------------------------------------------------------------
  function foot(story, { dark = false } = {}) {
    return h('div', { class: 'card-foot' },
      h('div', { class: 'meta' }, statusEl(story), story.major ? h('span', { class: 'major' }, 'Major story') : null, h('span', {}, ago(story.publishedAt)), seenTag(story.id, 'scroll')),
      h('p', { class: 'attrib' }, `Sources: ${sourceNames(story, 3)}`, story.citations[0]?.license ? ` · ${story.citations[0].license}` : ''),
      h('div', { class: 'card-actions' },
        saveButton(story, { text: true }),
        h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(story.id, 'read', story) }, 'Full story'),
        h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(story.id, 'listen', story) }, 'Listen'),
        dark ? null : h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(story.id, 'watch', story) }, 'Watch')));
  }
  const cardTop = (story, n, total, tag) => h('div', { class: 'card-top' }, h('span', { class: 'kicker' }, tag || label(story)), h('span', { class: 'card-pos' }, `${n} / ${total}`));
  const warningsOf = (story) => (story.warnings?.length ? h('ul', { class: 'warnings' }, story.warnings.slice(0, 2).map((w) => h('li', {}, w))) : null);

  function writtenCard(story, n, total) {
    const points = story.media?.takeaways || [];
    return h('section', { class: 'card written' }, h('div', { class: 'card-inner' },
      cardTop(story, n, total),
      h('h2', { class: 'card-hed' }, story.headline),
      points.length >= 2 ? h('ul', { class: 'takeaways' }, points.map((t) => h('li', {}, t))) : story.summary ? h('p', { class: 'card-dek' }, story.summary) : null,
      warningsOf(story),
      foot(story)));
  }

  function numbersCard(story, n, total) {
    const figures = story.media.numbers.slice(0, 3);
    return h('section', { class: 'card numbers' }, h('div', { class: 'card-inner' },
      cardTop(story, n, total, `${label(story)} · By the numbers`),
      h('div', { class: 'figures' }, figures.map((f) => h('div', { class: 'figure' }, h('strong', {}, f.value), f.label ? h('span', {}, f.label) : null))),
      h('h2', { class: 'card-hed small' }, story.headline),
      h('p', { class: 'card-dek' }, figures[0].context),
      warningsOf(story),
      foot(story)));
  }

  function videoCard(story, clip, n, total) {
    const g = storyGraphics(story, label(story));
    const fill = h('i');
    const playBtn = h('button', { type: 'button', class: 'round-btn big light' });
    const muteBtn = h('button', { type: 'button', class: 'round-btn light' });
    setIcon(playBtn, 'play', 'Play clip');
    setIcon(muteBtn, 'sound', 'Mute');
    const card = h('section', { class: 'card video', style: `--st:${g.color}` }, h('div', { class: 'card-inner' },
      h('div', { class: 'card-top' }, h('span', { class: 'ai-tag' }, `AI-narrated clip · ${clip.seconds}s`), h('span', { class: 'card-pos' }, `${n} / ${total}`)),
      h('div', { class: 'clip-stage' }, g.pane, g.verify),
      h('div', { class: 'clip-bar' }, fill),
      h('div', { class: 'clip-controls' }, playBtn, muteBtn, h('span', { class: 'clip-hint' }, 'Captions on')),
      foot(story, { dark: true })));
    g.caption.textContent = captionAt(clip.text, 0);
    const ui = { card, clip, fill, caption: g.caption, playBtn, muteBtn };
    playBtn.addEventListener('click', () => toggleClip(ui));
    muteBtn.addEventListener('click', () => { const m = !voice.muted; voice.setMuted(m); setIcon(muteBtn, m ? 'muted' : 'sound', m ? 'Unmute' : 'Mute'); });
    card._clip = ui;
    return card;
  }

  function playClip(ui, { muted = voice.muted } = {}) {
    stopClip();
    ctx.player.pause(); // never two voices at once
    clipUi = ui;
    ui.card.classList.add('playing');
    setIcon(ui.playBtn, 'pause', 'Pause clip');
    setIcon(ui.muteBtn, muted ? 'muted' : 'sound', muted ? 'Unmute' : 'Mute');
    voice.start(ui.clip, { muted });
  }
  function toggleClip(ui) {
    if (clipUi !== ui || !voice.active) return playClip(ui);
    if (voice.paused) { voice.resume(); setIcon(ui.playBtn, 'pause', 'Pause clip'); ui.card.classList.add('playing'); }
    else { voice.pause(); setIcon(ui.playBtn, 'play', 'Resume clip'); ui.card.classList.remove('playing'); }
  }
  function stopClip() {
    if (!clipUi) return;
    voice.stop();
    clipUi.card.classList.remove('playing');
    setIcon(clipUi.playBtn, 'play', 'Play clip');
    clipUi = null;
  }

  // ---- build ------------------------------------------------------------------
  function build() {
    builtFor = d;
    active = -1;
    const { feed } = d;
    const total = feed.cards.length;
    if (!total) { root.replaceChildren(h('p', { class: 'empty' }, ctx.notice() || 'No stories in today’s edition yet.')); return; }

    const count = h('span', { class: 'sc-count' });
    const fill = h('i');
    const left = h('span', { class: 'sc-left' });
    top = { count, fill, left };
    const scroller = h('div', { class: 'scroller', tabindex: '0', 'aria-label': 'Today’s stories' });
    const go = (i) => pages[Math.max(0, Math.min(pages.length - 1, i))]?.scrollIntoView({ behavior: 'smooth', block: 'start' });

    const mix = feed.cards.reduce((m, c) => ({ ...m, [c.format]: (m[c.format] || 0) + 1 }), {});
    const cover = h('section', { class: 'card cover' }, h('div', { class: 'card-inner' },
      h('div', { class: 'kicker' }, 'Today’s Scroll'),
      h('h2', { class: 'cover-hed' }, `${total} stories.`, h('br'), `${minutes(feed.seconds).replace('about', 'About')}.`),
      h('p', { class: 'card-dek' }, 'Taken from today’s edition. When you reach the end, you’re done.'),
      h('p', { class: 'cover-mix' }, [mix.video && `${mix.video} short ${mix.video === 1 ? 'clip' : 'clips'}`, mix.numbers && `${mix.numbers} by the numbers`, mix.written && `${mix.written} to read`].filter(Boolean).join(' · ')),
      h('button', { type: 'button', class: 'primary', onclick: () => go(1) }, 'Start')));

    const cards = feed.cards.map((c, i) => {
      const story = feed.stories[c.storyId];
      const el = c.format === 'video' && c.clip ? videoCard(story, c.clip, i + 1, total)
        : c.format === 'numbers' && story.media?.numbers?.length ? numbersCard(story, i + 1, total)
        : writtenCard(story, i + 1, total); // photo and anything unavailable falls back to a written card
      el.dataset.story = story.id;
      return el;
    });

    const stats = h('div', { class: 'done-stats' });
    const doneMsg = h('p', { class: 'card-dek' }, 'You’ve covered today’s essential news.');
    const done = h('section', { class: 'card done' }, h('div', { class: 'card-inner' },
      h('div', { class: 'done-mark', 'aria-hidden': 'true' }, '✓'),
      h('h2', { class: 'cover-hed' }, 'You’re all caught up.'),
      doneMsg,
      stats,
      h('p', { class: 'done-bye' }, 'Go enjoy your day. We’ll have your next edition ready tomorrow.'),
      h('div', { class: 'card-actions center' },
        h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openSaved() }, 'Saved stories'),
        h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.switchTab('read') }, 'Read the full paper'))));
    done._stats = stats;
    done._msg = doneMsg;

    pages = [cover, ...cards, done];
    pages.forEach((p, i) => { p.dataset.page = String(i); });
    scroller.append(...pages);
    scroller.addEventListener('keydown', (e) => {
      if (['ArrowDown', 'PageDown', ' '].includes(e.key) && e.target === scroller) { e.preventDefault(); go(active + 1); }
      if (['ArrowUp', 'PageUp'].includes(e.key) && e.target === scroller) { e.preventDefault(); go(active - 1); }
    });
    root.replaceChildren(h('div', { class: 'scroll-top' }, count, h('div', { class: 'sc-bar', role: 'progressbar', 'aria-label': 'Progress through today’s stories' }, fill), left), scroller);

    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) setActive(Number(e.target.dataset.page)); }, { root: scroller, threshold: 0.6 });
      pages.forEach((p) => io.observe(p));
    }
    // Resume where the reader left off today.
    const resumeAt = Math.min(d.index || 0, pages.length - 1);
    if (resumeAt > 0) { pages[resumeAt].scrollIntoView({ block: 'start' }); if (!d.done) ctx.toast('Picked up where you left off.'); }
    setActive(resumeAt);
  }

  function setActive(i) {
    if (i === active || !d) return;
    active = i;
    stopClip();
    clearTimeout(dwell);
    const { feed } = d;
    const total = feed.cards.length;
    const cardIndex = i - 1;
    daily.update(d, { index: i });
    const remaining = feed.cards.slice(Math.max(0, cardIndex)).reduce((s, c) => s + (c.clip ? c.clip.seconds : 18), 0);
    top.count.textContent = i === 0 ? `${total} stories` : i > total ? 'Done' : `${i} of ${total}`;
    top.left.textContent = i > total ? '' : `${minutes(remaining)} left`;
    top.fill.style.width = Math.min(100, (Math.max(0, i) / (total + 1)) * 100) + '%';
    if (cardIndex >= 0 && cardIndex < total) {
      const c = feed.cards[cardIndex];
      dwell = setTimeout(() => {
        seen.mark(c.storyId, 'scroll');
        if (!d.viewed.includes(c.storyId)) daily.update(d, { viewed: [...d.viewed, c.storyId] });
      }, 1500);
      const ui = pages[i]._clip;
      if (ui && prefs.get().autoplay) playClip(ui, { muted: true }); // autoplay is opt-in, muted, and never chains to the next card
    }
    if (i > total) finish();
  }

  function finish() {
    daily.update(d, { done: true });
    const viewed = d.viewed.map((id) => d.feed.stories[id]).filter(Boolean);
    const topics = new Set(viewed.map(label));
    const total = d.feed.cards.length;
    // Only claim full coverage when it is true.
    pages.at(-1)._msg.textContent = viewed.length >= total ? 'You’ve covered today’s essential news.' : `You viewed ${viewed.length} of today’s ${total} stories. The rest are still above if you want them.`;
    const stat = (value, name) => h('div', { class: 'stat' }, h('strong', {}, String(value)), h('span', {}, name));
    pages.at(-1)._stats.replaceChildren(
      stat(viewed.length, viewed.length === 1 ? 'story viewed' : 'stories viewed'),
      stat(topics.size, topics.size === 1 ? 'topic covered' : 'topics covered'),
      stat(d.ms < 60000 ? '<1' : Math.round(d.ms / 60000), 'min spent'),
      stat(viewed.filter((s) => saved.has(s.id)).length, 'saved'));
  }

  return { show, hide, reset };
}
