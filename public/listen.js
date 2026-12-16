// LISTEN: the edition as a podcast episode with chapters. Same stories, same order as the paper.
import { h, clock, minutes, statusOf, saveButton, seenTag, setIcon, icon } from './dom.js';
import { prefs } from './store.js';

const SPEEDS = [1, 1.25, 1.5, 0.85];

export function createListen(root, ctx) {
  const player = ctx.player;
  let ui = null;

  function render(rundown) {
    root.replaceChildren();
    ui = null;
    if (!rundown || !rundown.segments.length) {
      root.append(h('p', { class: 'empty' }, ctx.notice() || 'No stories to narrate yet.'));
      return;
    }
    const brand = ctx.brand;
    const playBtn = h('button', { type: 'button', class: 'round-btn big', onclick: () => player.toggle() });
    const prevBtn = h('button', { type: 'button', class: 'round-btn', onclick: () => player.prev() });
    const nextBtn = h('button', { type: 'button', class: 'round-btn', onclick: () => player.next() });
    setIcon(prevBtn, 'prev', 'Previous');
    setIcon(nextBtn, 'next', 'Next');
    const speedBtn = h('button', { type: 'button', class: 'pill-btn speed', 'aria-label': 'Playback speed', onclick: () => {
      const next = SPEEDS[(SPEEDS.indexOf(player.rate) + 1) % SPEEDS.length] || 1;
      player.setRate(next);
      prefs.set({ speed: next });
    } });
    const fill = h('i');
    const bar = h('div', { class: 'ep-bar', role: 'progressbar', 'aria-label': 'Episode progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill);
    const elapsed = h('span', {}, '0:00');
    const now = h('p', { class: 'ep-now', 'aria-live': 'off' });
    const nowTitle = h('p', { class: 'ep-now-title' });
    const state = h('span', { class: 'ep-state', role: 'status' });

    const chapters = h('ol', { class: 'chapters' });
    const rows = [];
    rundown.segments.forEach((seg, i) => {
      if (seg.kind === 'bridge') { chapters.append(h('li', { class: 'ch-group' }, seg.title)); rows[i] = null; return; }
      const story = seg.storyId && ctx.story(seg.storyId);
      // A story the paper on screen does not hold (the episode is a moment newer) still gets its own name.
      const title = story ? story.headline : seg.kind === 'intro' ? 'Introduction' : seg.kind === 'story' ? seg.title || 'Story' : seg.title || 'Sign-off';
      const row = h('li', { class: 'chapter' },
        h('button', { type: 'button', class: 'ch-main', onclick: () => player.seek(i, { play: true }) },
          h('span', { class: 'ch-title' }, title),
          h('span', { class: 'ch-meta' }, story ? h('span', { class: statusOf(story).kind }, statusOf(story).short) : null, h('span', {}, clock(seg.seconds)), story ? seenTag(story.id, 'listen') : null)),
        story ? h('div', { class: 'ch-actions' }, h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(story.id, 'read', story) }, 'Read'), saveButton(story)) : null);
      rows[i] = row;
      chapters.append(row);
    });

    // A real file exists only when the server voiced the episode (a device voice cannot be saved).
    const hasFile = rundown.voice.mode !== 'device' && rundown.segments.some((s) => s.audioUrl);
    const download = hasFile ? h('a', { class: 'pill-btn', href: `/api/episode?${rundown.query}&download=1`, download: '' }, icon('download'), 'Download episode') : null;
    // The feed is offered whenever the server voices the briefing, whether or not today's parts are made yet.
    const follow = rundown.voice.mode !== 'device' ? h('p', { class: 'ep-follow' }, h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openPodcast() }, 'Get this every day in your podcast app')) : null;
    const voiceLine = rundown.voice.mode === 'device' ? 'Narrated by your device’s voice' : `Synthetic voice: ${rundown.voice.label}`;

    root.append(h('div', { class: 'listen' },
      h('div', { class: 'ep-head' },
        h('div', { class: 'ep-cover', 'aria-hidden': 'true' }, h('span', { class: 'brand-mark big' }), h('strong', {}, brand.name), h('small', {}, rundown.date.split(', ').slice(1).join(', ') || rundown.date)),
        h('div', { class: 'ep-info' },
          h('div', { class: 'kicker' }, 'Today’s episode'),
          h('h2', { class: 'ep-title' }, `${brand.edition}: ${rundown.date}`),
          h('p', { class: 'ep-meta' }, `${rundown.storyCount} ${rundown.storyCount === 1 ? 'story' : 'stories'} · ${minutes(rundown.seconds)} · ${voiceLine}`),
          rundown.skipped ? h('p', { class: 'ep-meta' }, `Left out ${rundown.skipped} ${rundown.skipped === 1 ? 'story' : 'stories'} you already covered. You can change this in Preferences.`) : null)),
      h('div', { class: 'ep-player' },
        nowTitle,
        bar,
        h('div', { class: 'ep-times' }, elapsed, h('span', {}, clock(rundown.seconds))),
        h('div', { class: 'ep-controls' }, speedBtn, prevBtn, playBtn, nextBtn, h('span', { class: 'ep-controls-end' }, download)),
        state,
        now),
      follow,
      h('h3', { class: 'ch-heading' }, 'Chapters'),
      chapters,
      h('p', { class: 'ep-foot' }, 'The episode ends when today’s stories end. Nothing else plays afterwards.')));
    ui = { playBtn, speedBtn, fill, bar, elapsed, now, nowTitle, rows, state, rundown };
    paintSegment();
    paintState();
    paintProgress();
  }

  function paintSegment() {
    if (!ui) return;
    const seg = player.segment;
    ui.rows.forEach((r, i) => r?.classList.toggle('active', i === player.index));
    const story = seg?.storyId && ctx.story(seg.storyId);
    ui.nowTitle.textContent = story ? story.headline : seg?.title || ctx.brand.edition;
    ui.now.textContent = seg?.text || '';
    if (player.playing && ctx.tab() === 'listen') ui.rows[player.index]?.scrollIntoView({ block: 'nearest' });
  }
  function paintState() {
    if (!ui) return;
    setIcon(ui.playBtn, player.playing ? 'pause' : 'play', player.playing ? 'Pause' : player.ended ? 'Play again' : 'Play');
    ui.speedBtn.textContent = `${player.rate}×`;
    ui.speedBtn.setAttribute('aria-label', `Playback speed: ${player.rate} times. Press to change.`);
    ui.state.textContent = player.playing && player.waiting ? 'Preparing narration…' : player.ended ? 'You’re up to date. That’s today’s edition.' : '';
  }
  function paintProgress() {
    if (!ui) return;
    const total = player.totalSeconds || 1;
    const p = Math.min(100, (player.elapsedSeconds / total) * 100);
    ui.fill.style.width = p + '%';
    ui.bar.setAttribute('aria-valuenow', String(Math.round(p)));
    ui.elapsed.textContent = clock(player.elapsedSeconds);
  }

  player.addEventListener('segment', () => { paintSegment(); paintProgress(); });
  player.addEventListener('state', paintState);
  player.addEventListener('progress', paintProgress);
  return { render };
}
