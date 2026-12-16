// WATCH: the edition as a TV-style broadcast.
//
// The programme is motion graphics drawn on a canvas from each story's own data (headline,
// status, sources, chart, map, licensed photo), timed to the same narration Listen uses. So it
// costs nothing per video, and because it is a real canvas it can be recorded to a real video
// file in the browser (Save as video).
import { $, h, fill, clock, statusOf, sourceNames, captionAt, saveButton, seenTag, setIcon, icon, iconButton } from './dom.js';
import { Broadcast, sceneFor } from './broadcast.js';

const VIDEO_TYPES = [
  ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'mp4'], ['video/mp4', 'mp4'],
  ['video/webm;codecs=vp9,opus', 'webm'], ['video/webm;codecs=vp8,opus', 'webm'], ['video/webm', 'webm'],
];

export function createWatch(root, ctx) {
  const player = ctx.player;
  let ui = null;        // DOM of the current render
  let bc = null;        // the Broadcast renderer
  let raf = 0;
  let visible = false;
  let layoutPref = 'auto'; // auto | landscape | portrait
  let rec = null;       // an export in progress
  let audioGraph = null;

  const storyNumber = (i) => ui.rundown.segments.slice(0, i + 1).filter((s) => s.storyId).length;

  function render(rundown) {
    stopExport({ keep: false });
    cancelAnimationFrame(raf);
    root.replaceChildren();
    ui = null;
    bc = null;
    if (!rundown || !rundown.segments.length) {
      root.append(h('p', { class: 'empty' }, ctx.notice() || 'No stories to broadcast yet.'));
      return;
    }
    const canvas = h('canvas', { class: 'stage-canvas', role: 'img', 'aria-label': 'Today’s broadcast' });
    const overlayBtn = h('button', { type: 'button', class: 'stage-play', onclick: () => player.toggle() });
    const recBadge = h('span', { class: 'rec-badge', hidden: true }, 'REC');
    const stage = h('div', { class: 'stage paused' }, canvas, overlayBtn, recBadge);
    stage.addEventListener('click', (e) => { if (e.target === canvas) player.toggle(); });

    const playBtn = h('button', { type: 'button', class: 'round-btn big', onclick: () => player.toggle() });
    const prevBtn = iconButton('prev', 'Previous story', { cls: 'round-btn', onclick: () => player.prev() });
    const nextBtn = iconButton('next', 'Next story', { cls: 'round-btn', onclick: () => player.next() });
    const layoutBtn = iconButton('rotate', 'Switch between wide and vertical', { cls: 'round-btn', onclick: () => { layoutPref = bc.layout === 'portrait' ? 'landscape' : 'portrait'; fit(); } });
    const fullBtn = iconButton('full', 'Full screen', { cls: 'round-btn', onclick: () => (document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen?.().catch(() => {})) });
    fullBtn.hidden = !document.fullscreenEnabled;
    fullBtn.classList.add('phone-hide');
    const exportBtn = iconButton('download', 'Save as video', { cls: 'pill-btn', text: true });
    exportBtn.onclick = openExport; // a property, so recording can swap it for "Stop"
    const time = h('span', { class: 'watch-time' });
    const nowPanel = h('div', { class: 'now-panel' });

    const list = h('ol', { class: 'chapters compact' });
    const rows = [];
    rundown.segments.forEach((seg, i) => {
      const story = seg.storyId && ctx.story(seg.storyId);
      if (!story) { rows[i] = null; return; }
      const row = h('li', { class: 'chapter' }, h('button', { type: 'button', class: 'ch-main', onclick: () => player.seek(i, { play: true }) },
        h('span', { class: 'ch-title' }, story.headline),
        h('span', { class: 'ch-meta' }, h('span', { class: statusOf(story).kind }, statusOf(story).short), h('span', {}, clock(seg.seconds)), seenTag(story.id, 'watch'))));
      rows[i] = row;
      list.append(row);
    });

    root.append(h('div', { class: 'watch' },
      h('div', { class: 'watch-main' },
        stage,
        h('div', { class: 'watch-controls' }, prevBtn, playBtn, nextBtn, time, h('span', { class: 'spacer' }), layoutBtn, fullBtn, exportBtn),
        nowPanel),
      h('aside', { class: 'watch-side' },
        h('h3', { class: 'ch-heading' }, 'In this broadcast'),
        list,
        h('p', { class: 'ep-foot' }, `${rundown.storyCount} ${rundown.storyCount === 1 ? 'story' : 'stories'}. The broadcast ends when today’s stories end. Graphics are drawn from each story’s data; there is no AI-generated footage.`))));

    const headlines = rundown.segments.filter((s) => s.storyId).map((s) => ctx.story(s.storyId)?.headline).filter(Boolean);
    ui = { stage, canvas, overlayBtn, recBadge, playBtn, layoutBtn, exportBtn, time, nowPanel, rows, rundown, headlines };
    bc = new Broadcast(canvas, { brand: ctx.brand.name });
    fit();
    paintSegment();
    paintState();
    if (visible) loop();
  }

  // ---- layout: wide on a wide screen, vertical on a phone, or whatever the viewer picked -------
  function fit() {
    if (!ui || !bc) return;
    const fullscreen = document.fullscreenElement === ui.stage;
    const availW = fullscreen ? window.innerWidth : ui.stage.parentElement.clientWidth || window.innerWidth;
    // Vertical is for phones held upright; a narrow column on a desktop still gets the wide show.
    const phone = window.innerWidth < 640 && window.innerHeight > window.innerWidth;
    const layout = layoutPref !== 'auto' ? layoutPref : phone ? 'portrait' : 'landscape';
    if (layout === 'portrait') {
      // Fill the height that is left on the screen, between 4:5 and 9:16.
      const top = fullscreen ? 0 : ui.stage.getBoundingClientRect().top + window.scrollY;
      const availH = Math.max(320, (fullscreen ? window.innerHeight : window.innerHeight - Math.min(top, 140) - 150));
      const w = Math.min(availW, 480, availH * (720 / 900));
      const designH = Math.max(900, Math.min(1280, Math.round(720 * (availH / w))));
      bc.setSize('portrait', designH, 1);
      ui.canvas.style.width = `${Math.round(w)}px`;
      ui.canvas.style.height = `${Math.round((w * bc.H) / bc.W)}px`;
    } else {
      bc.setSize('landscape', 0, availW > 900 && (window.devicePixelRatio || 1) > 1 ? 1.5 : 1);
      const maxH = fullscreen ? window.innerHeight : Math.max(240, window.innerHeight - 230);
      const w = Math.min(availW, maxH * (16 / 9));
      ui.canvas.style.width = `${Math.round(w)}px`;
      ui.canvas.style.height = `${Math.round((w * 9) / 16)}px`;
    }
    ui.stage.dataset.layout = bc.layout;
    setIcon(ui.layoutBtn, 'rotate', bc.layout === 'portrait' ? 'Switch to wide (16:9)' : 'Switch to vertical (9:16)');
    draw();
  }

  // ---- drawing ------------------------------------------------------------------------------
  function draw() {
    if (!ui || !bc) return;
    const seg = player.segment;
    bc.draw(performance.now() / 1000, { caption: seg ? captionAt(seg.text, player.fraction) : '', progress: player.fraction, paused: !player.playing });
  }
  function loop() {
    cancelAnimationFrame(raf);
    if (!visible || !ui) return;
    draw();
    raf = requestAnimationFrame(loop);
  }

  function paintSegment() {
    if (!ui || !bc) return;
    const seg = player.segment;
    if (!seg) return;
    const story = seg.storyId && ctx.story(seg.storyId);
    const count = ui.rundown.segments.filter((s) => s.storyId).length;
    bc.setScene(sceneFor(seg, story, { labels: ctx.labels, statusOf, date: ui.rundown.date, ticker: ui.headlines, index: storyNumber(player.index), count, brand: ctx.brand.name }));
    ui.rows.forEach((r, i) => r?.classList.toggle('active', i === player.index));
    ui.nowPanel.replaceChildren();
    if (story) {
      const st = statusOf(story);
      ui.nowPanel.append(
        h('div', { class: 'meta' }, h('span', { class: st.kind }, st.text), seenTag(story.id, 'watch')),
        h('h3', { class: 'hed' }, story.headline),
        h('p', { class: 'attrib' }, `Sources: ${sourceNames(story, 4)}`),
        h('div', { class: 'story-actions' }, saveButton(story, { text: true }), h('button', { type: 'button', class: 'text-btn', onclick: () => ctx.openStory(story.id, 'read', story) }, 'Read full story')));
    } else {
      ui.nowPanel.append(h('p', { class: 'muted' }, seg.kind === 'outro' ? 'That’s today’s broadcast.' : seg.title || ctx.brand.edition));
    }
    // The picture is drawn on a canvas; the words being spoken are also here as text for screen readers.
    ui.nowPanel.append(h('p', { class: 'sr-only' }, seg.text));
    paintProgress();
  }

  function paintState() {
    if (!ui) return;
    ui.stage.classList.toggle('paused', !player.playing);
    setIcon(ui.playBtn, player.playing ? 'pause' : 'play', player.playing ? 'Pause' : 'Play');
    const label = player.ended ? 'Play again' : player.started ? 'Resume' : 'Play today’s broadcast';
    ui.overlayBtn.replaceChildren(icon('play'), h('span', {}, label));
    ui.overlayBtn.setAttribute('aria-label', label);
    ui.overlayBtn.hidden = player.playing;
    audioGraph?.actx.resume().catch(() => {});
    if (rec && player.ended) setTimeout(() => stopExport({ keep: true }), 700); // let the last frames land
  }

  function paintProgress() {
    if (!ui) return;
    ui.time.textContent = `${clock(player.elapsedSeconds)} / ${clock(player.totalSeconds)}`;
  }

  // ---- save as video ----------------------------------------------------------------------------
  // The canvas is recorded as it plays, with the narration mixed in. It runs in real time, so a
  // four-minute broadcast takes four minutes to record.
  const videoType = () => (window.MediaRecorder ? VIDEO_TYPES.find(([m]) => MediaRecorder.isTypeSupported(m)) : null);

  function narrationTrack() {
    try {
      if (!audioGraph) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        const actx = new AC();
        const node = actx.createMediaElementSource(player.voice.audio);
        const dest = actx.createMediaStreamDestination();
        node.connect(actx.destination); // still heard normally
        node.connect(dest);             // and recorded
        audioGraph = { actx, dest };
      }
      audioGraph.actx.resume().catch(() => {});
      return audioGraph.dest.stream.getAudioTracks()[0] || null;
    } catch { return null; }
  }

  function openExport() {
    if (!ui) return;
    const body = $('exportBody');
    const type = videoType();
    const dlg = $('exportDialog');
    if (!type || !ui.canvas.captureStream) {
      body.replaceChildren(h('p', {}, 'This browser cannot record video from a page. Try a current version of Chrome, Edge, Firefox or Safari on a computer.'));
      dlg.showModal();
      return;
    }
    const hasVoiceFile = ui.rundown.segments.some((s) => s.audioUrl);
    player.pause();
    let layout = bc.layout;
    const choices = h('div', { class: 'choice-row', role: 'radiogroup', 'aria-label': 'Video shape' });
    const paint = () => { for (const b of choices.children) b.setAttribute('aria-checked', String(b.dataset.id === layout)); };
    choices.append(
      h('button', { type: 'button', class: 'choice', role: 'radio', 'data-id': 'landscape', onclick: () => { layout = 'landscape'; paint(); } }, h('strong', {}, 'Wide (16:9)'), h('span', {}, 'For TV, laptop and YouTube')),
      h('button', { type: 'button', class: 'choice', role: 'radio', 'data-id': 'portrait', onclick: () => { layout = 'portrait'; paint(); } }, h('strong', {}, 'Vertical (9:16)'), h('span', {}, 'For phones and short-video apps')));
    paint();
    fill(body,
      h('p', {}, `Records today’s broadcast as ${type[1] === 'mp4' ? 'an MP4' : 'a WebM'} file on this device. It plays from the start and records as it goes, so it takes about ${clock(player.totalSeconds / (player.rate || 1))}.`),
      choices,
      hasVoiceFile ? null : h('p', { class: 'warn-note' }, 'This server has no voice of its own right now, so the video will have captions but no sound. (A device voice cannot be recorded.)'),
      h('p', { class: 'muted' }, 'Keep this tab open and on Watch while it records.'),
      h('div', { class: 'sheet-actions' }, h('button', { type: 'button', class: 'primary', onclick: () => { dlg.close(); startExport(layout, type); } }, icon('record'), 'Start recording')));
    dlg.showModal();
  }

  function startExport(layout, [mimeType, ext]) {
    if (!ui || rec) return;
    const previous = layoutPref;
    layoutPref = layout;
    fit();
    player.seek(0, { play: false });
    draw(); // the opening frame, so the file does not begin on whatever was showing before
    const stream = ui.canvas.captureStream(30);
    const audio = ui.rundown.segments.some((s) => s.audioUrl) ? narrationTrack() : null;
    if (audio) stream.addTrack(audio);
    let recorder;
    try { recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5_000_000, audioBitsPerSecond: 128_000 }); }
    catch { layoutPref = previous; fit(); ctx.toast('Recording could not start in this browser.'); return; }
    const chunks = [];
    rec = { recorder, chunks, ext, mimeType, previous, keep: true, startedAt: Date.now() };
    recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    recorder.onstop = () => finishExport();
    recorder.start(1000);
    ui.recBadge.hidden = false;
    ui.layoutBtn.disabled = true;
    ui.exportBtn.replaceChildren(icon('stop'), h('span', {}, 'Stop recording'));
    ui.exportBtn.onclick = () => stopExport({ keep: true });
    player.play();
    ctx.toast('Recording. The file is offered when the broadcast ends.');
  }

  function stopExport({ keep }) {
    if (!rec) return;
    rec.keep = keep;
    if (rec.recorder.state !== 'inactive') rec.recorder.stop(); else finishExport();
  }

  function finishExport() {
    const done = rec;
    if (!done) return;
    rec = null;
    done.recorder.stream.getVideoTracks().forEach((t) => t.stop());
    layoutPref = done.previous;
    if (ui) {
      ui.recBadge.hidden = true;
      ui.layoutBtn.disabled = false;
      ui.exportBtn.replaceChildren(icon('download'), h('span', {}, 'Save as video'));
      ui.exportBtn.onclick = openExport;
      fit();
    }
    if (!done.keep || !done.chunks.length) return;
    player.pause();
    const blob = new Blob(done.chunks, { type: done.mimeType.split(';')[0] });
    const url = URL.createObjectURL(blob);
    const name = `${ctx.brand.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-daily-${new Date().toISOString().slice(0, 10)}.${done.ext}`;
    const body = $('exportBody');
    const dlg = $('exportDialog');
    body.replaceChildren(
      h('p', {}, `Your video is ready: ${(blob.size / 1048576).toFixed(1)} MB, ${clock((Date.now() - done.startedAt) / 1000)} long.`),
      h('video', { class: 'export-preview', src: url, controls: true, playsinline: true }),
      h('div', { class: 'sheet-actions' }, h('a', { class: 'primary', href: url, download: name }, icon('download'), `Download ${done.ext.toUpperCase()}`)),
      h('p', { class: 'muted' }, 'The file stays on this device. Nothing is uploaded.'));
    dlg.addEventListener('close', () => setTimeout(() => URL.revokeObjectURL(url), 60000), { once: true });
    dlg.showModal();
  }

  // ---- lifecycle ---------------------------------------------------------------------------------
  function show() { visible = true; fit(); loop(); }
  function hide() {
    visible = false;
    cancelAnimationFrame(raf);
    if (rec) { stopExport({ keep: true }); ctx.toast('Recording stopped because you left Watch.'); }
  }

  player.addEventListener('segment', paintSegment);
  player.addEventListener('state', paintState);
  player.addEventListener('progress', paintProgress);
  // Closing the dialog ends the preview: a video left playing behind a closed dialog cannot be stopped.
  $('exportDialog').addEventListener('close', () => { $('exportBody').querySelector('video')?.pause(); $('exportBody').replaceChildren(); });
  window.addEventListener('resize', () => { if (visible && !rec) fit(); });
  document.addEventListener('fullscreenchange', () => { if (visible && !rec) fit(); }); // a recording keeps its size; the layout is refitted when it ends
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return; // leave the browser's own shortcuts alone
    if (!visible || ctx.tab() !== 'watch' || e.target.closest?.('input, textarea, select, button, a, dialog') || document.body.classList.contains('reading')) return;
    if (e.key === ' ' || e.key === 'k') { e.preventDefault(); player.toggle(); }
    else if (e.key === 'ArrowRight') player.next();
    else if (e.key === 'ArrowLeft') player.prev();
  });
  return { render, show, hide };
}
