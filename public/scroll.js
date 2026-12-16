// SCROLL: a finite, vertically scrolling feed for when you have a few minutes.
// Built from today's edition, pinned once per day, and it ends. There is no "load more",
// no comments, no followers, no streaks, and nothing plays on to the next card by itself.
import { h, api, ago, minutes, statusOf, statusEl, sourceNames, saveButton, seenTag, captionAt, setIcon } from './dom.js';
import { prefs, seen, saved, daily, today } from './store.js';
import { Voice } from './player.js';
import { Broadcast, sceneFor } from './broadcast.js';
import { visualEl } from './visuals.js';

const REDUCED = matchMedia('(prefers-reduced-motion: reduce)');

export function createScroll(root, ctx) {
  let d = null;          // today's pinned feed + progress (persisted)
  let builtFor = '';     // identity of the pinned feed the DOM currently shows
  let loading = null;    // the request for today's feed, while one is out
  let loadingKey = '';   // the preferences that request was made for
  let pages = [];        // [cover, ...cards, done]
  let active = -1;
  let dwell = null;
  let clockTimer = null;
  let clipUi = null;     // the clip that is playing
  let top = null;
  let raf = 0;
  let sizer = null;
  let fitter = null;

  /** Trim a card's text to whole lines (or whole bullet points) that fit the room it has. */
  function fitText(el) {
    if (el.classList.contains('takeaways')) {
      const items = [...el.children];
      items.forEach((li) => { li.hidden = false; });
      items.forEach((li, i) => { if (i > 0 && li.offsetTop - el.offsetTop + li.offsetHeight > el.clientHeight + 1) li.hidden = true; });
      // The first point always shows; when even that is too long it ends on a whole line with an ellipsis.
      const first = items[0]?.firstElementChild;
      if (first) {
        const lh = parseFloat(getComputedStyle(el).lineHeight) || 24;
        const lines = String(Math.max(1, Math.floor((el.clientHeight + 1) / lh)));
        first.style.webkitLineClamp = lines;
        first.style.lineClamp = lines;
      }
      return;
    }
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 24;
    const lines = String(Math.max(1, Math.floor((el.clientHeight + 1) / lh)));
    el.style.webkitLineClamp = lines;
    el.style.lineClamp = lines;
  }

  const voice = new Voice({
    onProgress: (f) => { if (clipUi) clipUi.fraction = f; },
    onEnd: (seg) => {
      seen.mark(seg.storyId, 'watch');
      if (clipUi) { clipUi.card.classList.remove('playing'); clipUi.fraction = 1; setIcon(clipUi.playBtn, 'play', 'Play again'); drawClip(clipUi); }
      clipUi = null; // the clip ends here; nothing else starts
    },
    onInterrupted: () => stopClip(), // the episode took the device voice back
  });

  const feedKey = (p) => prefs.query(p, { count: p.count, visual: p.visual });
  const label = (story) => (story.status === 'data' ? 'By the numbers' : ctx.labels[story.topics?.[0]] || 'News');

  // What is on screen was built for this day, these preferences and this feed.
  const identity = (x) => (x ? `${x.date}|${x.key}|${x.feed?.generatedAt || 0}|${x.feed?.cards?.length || 0}` : '');
  // The pin fixes which cards the day has; their words follow the newsroom. This is how the cards
  // on screen know that a story has since been corrected or rewritten.
  const wording = (s) => (s ? `${s.version || 0}.${s.correction?.at || 0}.${s.headline}.${s.summary}` : '');
  const revisions = (x) => (x?.feed?.cards || []).map((c) => wording(ctx.story(c.storyId))).join('|');
  const drawn = (x) => identity(x) + '#' + revisions(x);

  async function show() {
    const p = prefs.get();
    const key = feedKey(p);
    const found = daily.get(key);
    const pinned = found?.feed?.cards?.length ? found : null; // an empty feed is never kept
    // Keep working with the object already on screen (it holds the live progress) while it is still today's.
    if (pinned) { if (!(d && identity(d) === identity(pinned))) d = pinned; }
    // Nothing stored (site data blocked, storage full): the feed held in memory still serves, for today and these preferences.
    else if (!(d && d.key === key && d.date === today() && d.feed?.cards?.length)) d = null;
    if (!d) {
      if (loading && loadingKey === key) return loading; // one request, however many times the tab is opened meanwhile
      root.replaceChildren(h('p', { class: 'loading' }, 'Preparing today’s Scroll…'));
      const skip = ctx.skipIds();
      loadingKey = key;
      const mine = (loading = (async () => {
        // Stories already covered elsewhere are left out when the day's feed is first built; the pin keeps it stable after that.
        let feed = null;
        try { feed = await api('/api/feed?' + key + '&skip=' + skip); } catch { /* reported below */ }
        if (loading !== mine) return; // preferences changed while this was out: the newer request is in charge
        loading = null;
        if (!feed) { root.replaceChildren(h('div', { class: 'empty' }, h('p', {}, 'Could not load your Scroll. Check your connection and try again.'), h('button', { type: 'button', class: 'primary', onclick: show }, 'Try again'))); return; }
        if (!feed.cards?.length) {
          // Nothing to show is not worth remembering: an empty feed pinned now would hide the stories that arrive later today.
          builtFor = '';
          root.replaceChildren(h('div', { class: 'empty' }, h('p', {}, ctx.notice() || (skip ? 'You’ve already covered today’s stories in your other formats.' : 'No stories in today’s edition yet.')), h('button', { type: 'button', class: 'primary', onclick: show }, 'Check again')));
          return;
        }
        d = daily.pin(key, feed);
        if (ctx.tab() === 'scroll') show();
      })());
      return loading;
    }
    if (builtFor !== drawn(d)) build();
    else track(active); // same cards as before: leaving the tab stopped the count for the card on screen
    clearInterval(clockTimer);
    clockTimer = setInterval(() => {
      if (ctx.tab() !== 'scroll' || document.hidden || !d || d.done) return;
      d.ms += 1000;
      if (d.ms % 5000 === 0) daily.update(d, {});
    }, 1000);
    loop();
  }

  function hide() {
    stopClip();
    cancelAnimationFrame(raf);
    clearInterval(clockTimer);
    clearTimeout(dwell);
    if (d) daily.update(d, {});
  }

  function reset() { builtFor = ''; d = null; active = -1; }

  // ---- cards ----------------------------------------------------------------
  function foot(story, { compact = false } = {}) {
    return h('div', { class: 'card-foot' },
      h('div', { class: 'meta' }, statusEl(story), story.major ? h('span', { class: 'major' }, 'Major story') : null, story.publishedAt ? h('span', {}, ago(story.publishedAt)) : null, seenTag(story.id, 'scroll')),
      compact ? null : h('p', { class: 'attrib' }, `Sources: ${sourceNames(story, 3)}`, story.citations[0]?.license ? ` · ${story.citations[0].license}` : ''),
      h('div', { class: 'card-actions' },
        saveButton(story, { text: true }),
        h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(story.id, 'read', story) }, 'Full story'),
        h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(story.id, 'listen', story) }, 'Listen'),
        compact ? null : h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(story.id, 'watch', story) }, 'Watch')));
  }
  const cardTop = (story, n, total, tag) => h('div', { class: 'card-top' }, h('span', { class: 'kicker' }, tag || label(story)), h('span', { class: 'card-pos' }, `${n} / ${total}`));
  const warningsOf = (story) => (story.warnings?.length ? h('ul', { class: 'warnings' }, story.warnings.slice(0, 2).map((w) => h('li', {}, w))) : null);

  function writtenCard(story, n, total) {
    const points = story.media?.takeaways || [];
    return h('section', { class: 'card written' }, h('div', { class: 'card-inner' },
      cardTop(story, n, total),
      h('h2', { class: 'card-hed' }, story.headline),
      points.length >= 2 ? h('ul', { class: 'takeaways' }, points.slice(0, 3).map((t) => h('li', {}, h('span', {}, t)))) : story.summary ? h('p', { class: 'card-dek' }, story.summary) : null,
      warningsOf(story),
      foot(story)));
  }

  function numbersCard(story, n, total) {
    const figures = story.media.numbers.slice(0, 3);
    return h('section', { class: 'card numbers' }, h('div', { class: 'card-inner' },
      cardTop(story, n, total, `${label(story)} · By the numbers`),
      h('div', { class: 'figures' }, figures.map((f) => h('div', { class: 'figure' }, h('strong', {}, f.value), f.label ? h('span', {}, f.label) : null))),
      h('h2', { class: 'card-hed small' }, story.headline),
      figures[0].context ? h('p', { class: 'card-dek' }, figures[0].context) : null,
      warningsOf(story),
      foot(story)));
  }

  /** A chart or a map: the picture leads, the words explain it. */
  function dataCard(story, n, total) {
    const v = story.media.visual;
    return h('section', { class: 'card datacard ' + v.type }, h('div', { class: 'card-inner' },
      cardTop(story, n, total, v.title || 'By the numbers'),
      h('h2', { class: 'card-hed small' }, story.headline),
      visualEl(v, { max: 2 }),
      story.summary ? h('p', { class: 'card-dek' }, story.summary) : null,
      foot(story)));
  }

  function photoCard(story, n, total) {
    const fig = visualEl(story.media.visual);
    if (!fig) return writtenCard(story, n, total);
    const card = h('section', { class: 'card photo' }, h('div', { class: 'card-inner' },
      cardTop(story, n, total),
      fig,
      h('h2', { class: 'card-hed small' }, story.headline),
      story.summary ? h('p', { class: 'card-dek' }, story.summary) : null,
      warningsOf(story),
      foot(story)));
    return card;
  }

  // A short clip: the same canvas renderer as Watch, in a vertical shape, narrated on demand.
  function videoCard(story, clip, n, total) {
    const canvas = h('canvas', { class: 'clip-canvas', role: 'img', 'aria-label': `Clip: ${story.headline}` });
    const playBtn = h('button', { type: 'button', class: 'round-btn big light' });
    const muteBtn = h('button', { type: 'button', class: 'round-btn light' });
    setIcon(playBtn, 'play', 'Play clip');
    setIcon(muteBtn, 'sound', 'Mute');
    const stage = h('div', { class: 'clip-stage' }, canvas);
    const card = h('section', { class: 'card video' }, h('div', { class: 'card-inner' },
      h('div', { class: 'card-top' }, h('span', { class: 'ai-tag' }, `Narrated clip · ${Math.round(clip.seconds)}s · captions on`), h('span', { class: 'card-pos' }, `${n} / ${total}`)),
      stage,
      h('div', { class: 'clip-controls' }, playBtn, muteBtn, h('span', { class: 'clip-title' }, story.headline)),
      foot(story, { compact: true })));
    const ui = { card, clip, story, canvas, stage, playBtn, muteBtn, bc: null, fraction: 0, n, total };
    playBtn.addEventListener('click', () => toggleClip(ui));
    canvas.addEventListener('click', () => toggleClip(ui));
    muteBtn.addEventListener('click', () => { const m = !voice.muted; voice.setMuted(m); setIcon(muteBtn, m ? 'muted' : 'sound', m ? 'Unmute' : 'Mute'); });
    card._clip = ui;
    return card;
  }

  /** Create (once) and size a clip's renderer to the room its card has. */
  function prepareClip(ui) {
    const w = ui.stage.clientWidth, hgt = ui.stage.clientHeight;
    if (!w || !hgt) return false;
    const cw = Math.min(w, hgt * (720 / 900));
    const designH = Math.max(900, Math.min(1280, Math.round(720 * (hgt / cw))));
    if (!ui.bc) {
      ui.bc = new Broadcast(ui.canvas, { brand: ctx.brand.name, layout: 'portrait', height: designH });
      const st = sceneFor(ui.clip, ui.story, { labels: ctx.labels, statusOf, date: '', index: ui.n, count: ui.total, brand: ctx.brand.name });
      ui.bc.setScene(st, performance.now() / 1000 - 30); // start "settled": a still poster until it is played
    } else if (ui.bc.H !== designH) ui.bc.setSize('portrait', designH);
    ui.canvas.style.width = `${Math.round(cw)}px`;
    ui.canvas.style.height = `${Math.round((cw * ui.bc.H) / ui.bc.W)}px`;
    return true;
  }

  function drawClip(ui) {
    if (!ui.bc && !prepareClip(ui)) return;
    const playing = clipUi === ui && voice.active && !voice.paused;
    ui.bc.draw(performance.now() / 1000, { caption: captionAt(ui.clip.text, ui.fraction), progress: ui.fraction, paused: !playing });
  }

  function loop() {
    cancelAnimationFrame(raf);
    if (ctx.tab() !== 'scroll') return;
    const ui = pages[active]?._clip;
    if (ui) drawClip(ui);
    raf = requestAnimationFrame(loop);
  }

  function playClip(ui, { muted = voice.muted } = {}) {
    stopClip();
    ctx.player.pause(); // never two voices at once
    if (!prepareClip(ui)) return;
    clipUi = ui;
    ui.fraction = 0;
    ui.bc.setScene(ui.bc.scene); // replay the entrance animation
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
    builtFor = drawn(d);
    active = -1;
    sizer?.disconnect();
    const { feed } = d;
    const total = feed.cards.length;
    if (!total) { root.replaceChildren(h('p', { class: 'empty' }, ctx.notice() || 'No stories in today’s edition yet.')); return; }

    const count = h('span', { class: 'sc-count' });
    const fill = h('i');
    const left = h('span', { class: 'sc-left' });
    const bar = h('div', { class: 'sc-bar', role: 'progressbar', 'aria-label': 'Progress through today’s stories', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': '0' }, fill);
    top = { count, fill, left, bar };
    const scroller = h('div', { class: 'scroller', tabindex: '0', 'aria-label': 'Today’s stories' });
    const go = (i) => pages[Math.max(0, Math.min(pages.length - 1, i))]?.scrollIntoView({ behavior: REDUCED.matches ? 'auto' : 'smooth', block: 'start' });

    const mix = feed.cards.reduce((m, c) => ({ ...m, [c.format]: (m[c.format] || 0) + 1 }), {});
    const visuals = (mix.chart || 0) + (mix.map || 0) + (mix.photo || 0);
    const cover = h('section', { class: 'card cover' }, h('div', { class: 'card-inner' },
      h('div', { class: 'kicker' }, 'Today’s Scroll'),
      h('h2', { class: 'cover-hed' }, `${total} ${total === 1 ? 'story' : 'stories'}.`, h('br'), `${minutes(feed.seconds).replace('about', 'About')}.`),
      h('p', { class: 'card-dek' }, 'Taken from today’s edition. When you reach the end, you’re done.'),
      h('p', { class: 'cover-mix' }, [mix.video && `${mix.video} short ${mix.video === 1 ? 'clip' : 'clips'}`, visuals && `${visuals} ${visuals === 1 ? 'chart or photo' : 'charts and photos'}`, mix.numbers && `${mix.numbers} by the numbers`, mix.written && `${mix.written} to read`].filter(Boolean).join(' · ')),
      h('button', { type: 'button', class: 'primary big', onclick: () => go(1) }, 'Start')));

    const cards = feed.cards.map((c, i) => {
      // The day's cards and their order stay pinned, but the words follow the newsroom: a story
      // that has since been corrected or updated is shown as it stands now.
      const pinned = feed.stories[c.storyId];
      const latest = ctx.story(c.storyId);
      const story = latest && pinned ? { ...pinned, ...latest, media: latest.media || pinned.media } : pinned;
      const v = story.media?.visual?.type;
      // A pinned clip was narrated and captioned from the story as it stood then. If the story has
      // since been corrected or rewritten, the clip would say the old words under the new
      // headline, so that card is shown as a written card instead.
      const revised = !!(latest && pinned) && (latest.version !== pinned.version || (latest.correction?.at || 0) !== (pinned.correction?.at || 0)
        || latest.headline !== pinned.headline || latest.summary !== pinned.summary);
      const el = c.format === 'video' && c.clip && !revised ? videoCard(story, c.clip, i + 1, total)
        : (c.format === 'chart' || c.format === 'map') && (v === 'chart' || v === 'map') ? dataCard(story, i + 1, total)
        : c.format === 'photo' && v === 'photo' ? photoCard(story, i + 1, total)
        : c.format === 'numbers' && story.media?.numbers?.length ? numbersCard(story, i + 1, total)
        : writtenCard(story, i + 1, total); // anything unavailable falls back to a written card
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
    root.replaceChildren(h('div', { class: 'scroll-top' }, count, bar, left), scroller);

    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) setActive(Number(e.target.dataset.page)); }, { root: scroller, threshold: 0.6 });
      pages.forEach((p) => io.observe(p));
    }
    // Draw each clip's still poster once its card has a size, and keep it right when the window changes.
    if ('ResizeObserver' in window) {
      sizer = new ResizeObserver((entries) => { for (const e of entries) { const ui = e.target.closest('.card')?._clip; if (ui && prepareClip(ui)) drawClip(ui); } });
      cards.forEach((el) => { if (el._clip) sizer.observe(el._clip.stage); });
    }
    fitter?.disconnect();
    if ('ResizeObserver' in window) {
      fitter = new ResizeObserver((entries) => { for (const e of entries) fitText(e.target); });
      cards.forEach((el) => el.querySelectorAll('.card-dek, .takeaways').forEach((t) => fitter.observe(t)));
    }
    // Resume where the reader left off today.
    const resumeAt = Math.min(d.index || 0, pages.length - 1);
    if (resumeAt > 0) { pages[resumeAt].scrollIntoView({ block: 'start' }); if (!d.done) ctx.toast('Picked up where you left off.'); }
    setActive(resumeAt);
  }

  /** A card counts as seen once it has been on screen for a moment. */
  function track(i) {
    clearTimeout(dwell);
    const c = d?.feed?.cards?.[i - 1];
    if (!c) return;
    dwell = setTimeout(() => {
      if (!d) return;
      seen.mark(c.storyId, 'scroll');
      if (!d.viewed.includes(c.storyId)) daily.update(d, { viewed: [...d.viewed, c.storyId] });
    }, 1500);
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
    top.count.textContent = i === 0 ? `${total} ${total === 1 ? 'story' : 'stories'}` : i > total ? 'Done' : `${i} of ${total}`;
    top.left.textContent = i > total ? '' : `${minutes(remaining)} left`;
    top.fill.style.width = Math.min(100, (Math.max(0, i) / (total + 1)) * 100) + '%';
    top.bar.setAttribute('aria-valuenow', String(Math.min(total, Math.max(0, i))));
    top.bar.setAttribute('aria-valuetext', top.count.textContent);
    track(i);
    if (cardIndex >= 0 && cardIndex < total) {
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
