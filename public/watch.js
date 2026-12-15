// WATCH: the edition as a TV-style broadcast. Graphics are drawn live in the app and timed to
// the same narration Listen uses, so there is no per-video generation cost.
import { h, clock, statusOf, sourceNames, captionAt, saveButton, seenTag, setIcon } from './dom.js';

const STATUS_COLOR = { confirmed: '#4cc38a', official: '#6cb4ff', developing: '#ffd166' };

/** The on-screen graphics for one story. Shared by the broadcast stage and Scroll's short clips. */
export function storyGraphics(story, topicLabel) {
  const st = statusOf(story);
  const names = [...new Set(story.citations.map((c) => c.source))];
  const caption = h('p', { class: 'st-caption' });
  const pane = h('div', { class: 'story-pane' },
    h('div', { class: 'st-kicker' }, topicLabel || 'News'),
    h('h2', { class: 'st-hed' }, story.headline),
    caption);
  const verify = h('aside', { class: 'verify-pane' },
    h('div', { class: 'vp-status' }, st.short),
    h('div', { class: 'vp-count' }, story.status === 'confirmed' ? `${story.independentSources} independent newsrooms` : story.status === 'official' ? 'Published by the source itself' : story.independentSources === 1 ? 'One newsroom so far' : `${story.independentSources} newsrooms, checks not passed`),
    h('ul', { class: 'vp-sources' }, names.slice(0, 4).map((n, i) => h('li', { style: `--i:${i}` }, n))),
    story.warnings?.length ? h('div', { class: 'vp-warn' }, story.warnings[0]) : null);
  return { pane, verify, caption, color: STATUS_COLOR[st.kind], status: st };
}

export function createWatch(root, ctx) {
  const player = ctx.player;
  let ui = null;
  let captionEl = null;

  function render(rundown) {
    root.replaceChildren();
    ui = null;
    if (!rundown || !rundown.segments.length) {
      root.append(h('p', { class: 'empty' }, ctx.notice() || 'No stories to broadcast yet.'));
      return;
    }
    const main = h('div', { class: 'stage-main' });
    const ltStatus = h('span', { class: 'lt-status' });
    const ltText = h('span', { class: 'lt-text' });
    const segFill = h('i');
    const headlines = rundown.segments.filter((s) => s.storyId).map((s) => ctx.story(s.storyId)?.headline).filter(Boolean);
    const track = h('div', { class: 'ticker-track', style: `--dur:${Math.max(30, headlines.join('   ').length / 4)}s` }, [...headlines, ...headlines].flatMap((t) => [h('span', {}, t), h('span', { class: 'dot' }, '•')]));
    const overlayBtn = h('button', { type: 'button', class: 'stage-play', onclick: () => player.toggle() });
    const stage = h('div', { class: 'stage paused', role: 'region', 'aria-label': 'Broadcast' },
      h('div', { class: 'stage-top' }, h('span', { class: 'bug' }, 'The Daily Edition'), h('span', { class: 'ai-tag' }, 'AI-generated broadcast'), h('span', { class: 'stage-date' }, rundown.date)),
      main,
      h('div', { class: 'lower-third' }, ltStatus, ltText, h('div', { class: 'seg-progress' }, segFill)),
      h('div', { class: 'ticker' }, h('span', { class: 'ticker-label' }, 'Today'), track),
      overlayBtn);

    const playBtn = h('button', { type: 'button', class: 'round-btn big', onclick: () => player.toggle() });
    const prevBtn = h('button', { type: 'button', class: 'round-btn', onclick: () => player.prev() });
    const nextBtn = h('button', { type: 'button', class: 'round-btn', onclick: () => player.next() });
    const fullBtn = h('button', { type: 'button', class: 'round-btn', onclick: () => (document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen?.().catch(() => {})) });
    setIcon(prevBtn, 'prev', 'Previous story');
    setIcon(nextBtn, 'next', 'Next story');
    setIcon(fullBtn, 'full', 'Full screen');
    const time = h('span', { class: 'watch-time' });
    const nowPanel = h('div', { class: 'now-panel' });

    root.append(h('div', { class: 'watch' },
      stage,
      h('div', { class: 'watch-controls' }, prevBtn, playBtn, nextBtn, time, h('span', { class: 'spacer' }), fullBtn),
      nowPanel,
      h('p', { class: 'ep-foot' }, `${rundown.storyCount} stories. The broadcast ends when today’s stories end.`)));
    ui = { stage, main, ltStatus, ltText, segFill, overlayBtn, playBtn, time, nowPanel, rundown };
    paintSegment();
    paintState();
    paintProgress();
  }

  function paintSegment() {
    if (!ui) return;
    const seg = player.segment;
    if (!seg) return;
    const story = seg.storyId && ctx.story(seg.storyId);
    ui.main.replaceChildren(); // replacing the nodes restarts the entrance animations
    ui.nowPanel.replaceChildren();
    ui.stage.dataset.kind = seg.kind;
    if (story) {
      const g = storyGraphics(story, ctx.labels[story.topics[0]]);
      captionEl = g.caption;
      ui.main.append(g.pane, g.verify);
      ui.stage.style.setProperty('--st', g.color);
      ui.ltStatus.textContent = g.status.short;
      ui.ltText.textContent = story.headline;
      ui.nowPanel.append(
        h('div', { class: 'meta' }, h('span', { class: g.status.kind }, g.status.text), seenTag(story.id, 'watch')),
        h('h3', { class: 'hed' }, story.headline),
        h('p', { class: 'attrib' }, `Sources: ${sourceNames(story, 4)}`),
        h('div', { class: 'story-actions' }, saveButton(story, { text: true }), h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(story.id, 'read') }, 'Read full story')));
    } else {
      captionEl = h('p', { class: 'tp-sub' }, seg.subtitle || seg.text);
      ui.main.append(h('div', { class: 'title-pane' }, h('div', { class: 'tp-rule' }), h('h2', { class: 'tp-title' }, seg.title || 'The Daily Edition'), captionEl));
      ui.stage.style.setProperty('--st', '#ffffff');
      ui.ltStatus.textContent = 'Today';
      ui.ltText.textContent = ui.rundown.date;
    }
    paintProgress();
  }

  function paintState() {
    if (!ui) return;
    ui.stage.classList.toggle('paused', !player.playing);
    setIcon(ui.playBtn, player.playing ? 'pause' : 'play', player.playing ? 'Pause' : 'Play');
    setIcon(ui.overlayBtn, 'play', player.ended ? 'Play again' : player.started ? 'Resume' : 'Play today’s broadcast');
    ui.overlayBtn.append(h('span', {}, player.ended ? 'Play again' : player.started ? 'Resume' : 'Play today’s broadcast'));
    ui.overlayBtn.hidden = player.playing;
  }

  function paintProgress() {
    if (!ui) return;
    const seg = player.segment;
    ui.segFill.style.width = player.fraction * 100 + '%';
    ui.time.textContent = `${clock(player.elapsedSeconds)} / ${clock(player.totalSeconds)}`;
    if (seg?.storyId && captionEl) captionEl.textContent = captionAt(seg.text, player.fraction);
  }

  player.addEventListener('segment', paintSegment);
  player.addEventListener('state', paintState);
  player.addEventListener('progress', paintProgress);
  return { render };
}
