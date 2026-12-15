// LISTEN: the edition as a podcast episode with chapters. Same stories, same order as the paper.
import { h, clock, minutes, statusOf, saveButton, seenTag, setIcon } from './dom.js';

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
    const playBtn = h('button', { type: 'button', class: 'round-btn big', onclick: () => player.toggle() });
    const prevBtn = h('button', { type: 'button', class: 'round-btn', onclick: () => player.prev() });
    const nextBtn = h('button', { type: 'button', class: 'round-btn', onclick: () => player.next() });
    setIcon(prevBtn, 'prev', 'Previous');
    setIcon(nextBtn, 'next', 'Next');
    const fill = h('i');
    const bar = h('div', { class: 'ep-bar', role: 'progressbar', 'aria-label': 'Episode progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill);
    const elapsed = h('span', {}, '0:00');
    const now = h('p', { class: 'ep-now', 'aria-live': 'off' });
    const state = h('span', { class: 'ep-state' });

    const chapters = h('ol', { class: 'chapters' });
    const rows = [];
    rundown.segments.forEach((seg, i) => {
      if (seg.kind === 'bridge') { chapters.append(h('li', { class: 'ch-group' }, seg.title)); rows[i] = null; return; }
      const story = seg.storyId && ctx.story(seg.storyId);
      const title = story ? story.headline : seg.kind === 'intro' ? 'Introduction' : 'Sign-off';
      const row = h('li', { class: 'chapter' },
        h('button', { type: 'button', class: 'ch-main', onclick: () => player.seek(i, { play: true }) },
          h('span', { class: 'ch-title' }, title),
          h('span', { class: 'ch-meta' }, story ? h('span', { class: statusOf(story).kind }, statusOf(story).short) : null, h('span', {}, clock(seg.seconds)), story ? seenTag(story.id, 'listen') : null)),
        story ? h('div', { class: 'ch-actions' }, h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(story.id, 'read') }, 'Read'), saveButton(story)) : null);
      rows[i] = row;
      chapters.append(row);
    });

    root.append(h('div', { class: 'listen' },
      h('div', { class: 'ep-head' },
        h('div', { class: 'ep-cover', 'aria-hidden': 'true' }, h('span', {}, 'DE'), h('small', {}, rundown.date.split(', ')[1] || '')),
        h('div', { class: 'ep-info' },
          h('div', { class: 'kicker' }, 'Today’s episode'),
          h('h2', { class: 'ep-title' }, `Your Daily Edition: ${rundown.date}`),
          h('p', { class: 'ep-meta' }, `${rundown.storyCount} ${rundown.storyCount === 1 ? 'story' : 'stories'} · ${minutes(rundown.seconds)} · ${rundown.voice.mode === 'openai' ? 'Narrated by an AI voice' : 'Narrated by your device’s voice'}`),
          rundown.skipped ? h('p', { class: 'ep-meta' }, `Left out ${rundown.skipped} ${rundown.skipped === 1 ? 'story' : 'stories'} you already covered. You can change this in Preferences.`) : null,
          h('div', { class: 'ep-controls' }, prevBtn, playBtn, nextBtn, state))),
      bar,
      h('div', { class: 'ep-times' }, elapsed, h('span', {}, clock(rundown.seconds))),
      now,
      h('h3', { class: 'ch-heading' }, 'Chapters'),
      chapters,
      h('p', { class: 'ep-foot' }, 'The episode ends when today’s stories end. Nothing else plays afterwards.')));
    ui = { playBtn, fill, bar, elapsed, now, rows, state };
    paintSegment();
    paintState();
    paintProgress();
  }

  function paintSegment() {
    if (!ui) return;
    ui.rows.forEach((r, i) => r?.classList.toggle('active', i === player.index));
    ui.now.textContent = player.segment?.text || '';
    if (player.playing) ui.rows[player.index]?.scrollIntoView({ block: 'nearest' });
  }
  function paintState() {
    if (!ui) return;
    setIcon(ui.playBtn, player.playing ? 'pause' : 'play', player.playing ? 'Pause' : player.ended ? 'Play again' : 'Play');
    ui.state.textContent = player.playing && player.waiting ? 'Preparing narration…' : player.ended ? 'You’re up to date.' : '';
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


