// One personalized daily edition, four ways to follow it: Read, Listen, Watch, Scroll.
// This file loads the edition once and hands the SAME stories to every format.
import { $, h, api, ago } from './dom.js';
import { prefs, seen, saved } from './store.js';
import { Player } from './player.js';
import { renderRead, revealStory } from './read.js';
import { createListen } from './listen.js';
import { createWatch } from './watch.js';
import { createScroll } from './scroll.js';

const TABS = ['read', 'listen', 'watch', 'scroll'];
const state = { tab: 'read', topics: [], edition: null, stories: new Map(), rundown: null, rundownPromise: null };
const labels = { foryou: 'For You' };
const player = new Player();

const ctx = {
  player, labels,
  tab: () => state.tab,
  story: (id) => state.stories.get(id),
  notice: () => state.edition?.notice || null,
  inEpisode: (id) => !state.rundown || state.rundown.segments.some((s) => s.storyId === id),
  openStory, switchTab, toast, openSaved, skipIds,
};
const listen = createListen($('view-listen'), ctx);
const watch = createWatch($('view-watch'), ctx);
const scroll = createScroll($('view-scroll'), ctx);

/** Stories this reader already covered (any format), if they asked us to leave those out. */
function skipIds() {
  if (!prefs.get().skipSeen) return '';
  return seen.ids().filter((id) => /^c[a-z0-9]{1,12}$/.test(id)).slice(-80).join(',');
}

// ---- small UI pieces ----------------------------------------------------------
let toastTimer = null;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

function paintMini() {
  const show = (player.started || player.playing) && state.tab !== 'listen' && state.tab !== 'watch';
  $('miniPlayer').hidden = !show;
  if (!show) return;
  const seg = player.segment;
  $('miniTitle').textContent = (seg?.storyId && state.stories.get(seg.storyId)?.headline) || seg?.title || 'Your Daily Edition';
  $('miniToggle').textContent = player.playing ? 'Pause' : 'Play';
}

function paintMediaSession() {
  if (!('mediaSession' in navigator) || !player.segment) return;
  const seg = player.segment;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: (seg.storyId && state.stories.get(seg.storyId)?.headline) || seg.title || 'Your Daily Edition', artist: 'The Daily Edition', album: state.rundown?.date || '' });
  } catch { /* not supported */ }
}

// ---- tabs -------------------------------------------------------------------
function switchTab(tab, { push = true } = {}) {
  if (!TABS.includes(tab)) tab = 'read';
  state.tab = tab;
  document.body.dataset.tab = tab;
  for (const t of TABS) $('view-' + t).hidden = t !== tab;
  document.querySelectorAll('.modes a').forEach((a) => a.toggleAttribute('aria-current', a.dataset.tab === tab));
  if (push && location.hash !== '#' + tab) history.replaceState(null, '', '#' + tab);
  if (tab === 'listen' || tab === 'watch') ensureRundown();
  if (tab === 'scroll') scroll.show(); else scroll.hide();
  if (tab !== 'read') window.scrollTo(0, 0);
  paintMini();
}

// ---- data -------------------------------------------------------------------
async function loadEdition() {
  $('app').replaceChildren(h('p', { class: 'loading' }, 'Preparing your edition…'));
  state.rundown = null;
  state.rundownPromise = null;
  player.load({ segments: [] });
  try {
    const edition = await api('/api/edition?' + prefs.query());
    state.edition = edition;
    state.stories = new Map([...edition.front, ...edition.developing, ...edition.sections.flatMap((s) => s.stories)].map((s) => [s.id, s]));
    const built = edition.generatedAt || Date.now();
    $('dateline').textContent = new Date(built).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    $('updated').textContent = `Updated ${ago(built)}`;
    $('banner').hidden = !edition.stale;
    if (edition.stale) $('banner').textContent = `News sources are unreachable. Showing the last edition, built ${ago(built)}.`;
    renderRead(edition, ctx);
  } catch (e) {
    if (e.message !== 'sign in required') $('app').replaceChildren(h('p', { class: 'empty' }, 'Could not load your edition. Check your connection and try again.'));
  }
  listen.render(null);
  watch.render(null);
  if (state.tab === 'listen' || state.tab === 'watch') ensureRundown();
}

function ensureRundown() {
  if (!state.rundownPromise) {
    const loading = () => h('p', { class: 'loading' }, 'Preparing today’s narration…');
    $('view-listen').replaceChildren(loading());
    $('view-watch').replaceChildren(loading());
    let tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* default */ }
    state.rundownPromise = api('/api/rundown?' + prefs.query(undefined, { tz, length: prefs.get().length, skip: skipIds() })).then((r) => {
      state.rundown = r;
      player.load(r);
      listen.render(r);
      watch.render(r);
      return r;
    }).catch(() => {
      state.rundownPromise = null;
      const failed = () => h('p', { class: 'empty' }, 'Could not prepare the narration. Check your connection and try again.');
      $('view-listen').replaceChildren(failed());
      $('view-watch').replaceChildren(failed());
      return null;
    });
  }
  return state.rundownPromise;
}

/** Open the same story in another format. `story` is a fallback copy for stories no longer in the paper. */
async function openStory(id, format, story) {
  if (format === 'read') {
    switchTab('read');
    if (revealStory(id)) return;
    const url = (story || state.stories.get(id))?.citations?.[0]?.url;
    if (url && /^https?:\/\//i.test(url)) { toast('This story has left today’s paper. Opening the original source.'); window.open(url, '_blank', 'noopener'); }
    return;
  }
  const r = await ensureRundown();
  if (r && player.seekStory(id, { play: true })) return switchTab(format);
  toast('That story is not in today’s episode. Here it is in Read.');
  openStory(id, 'read', story);
}

// ---- preferences / onboarding -------------------------------------------------
function openPrefs({ first = false } = {}) {
  const p = prefs.get();
  const selected = new Set(p.topics?.length ? p.topics : state.topics.slice(0, 3).map((t) => t.id));
  const chips = $('topicChips');
  const save = $('savePrefs');
  $('prefsIntro').hidden = !first;
  $('prefsTitle').textContent = first ? 'Your news. Your way.' : 'Preferences';
  save.textContent = first ? 'Build my edition' : 'Save';
  chips.replaceChildren();
  const sync = () => { save.disabled = selected.size === 0; };
  for (const t of state.topics) {
    const chip = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(selected.has(t.id)) }, t.label);
    chip.addEventListener('click', () => {
      if (selected.has(t.id)) selected.delete(t.id); else selected.add(t.id);
      chip.setAttribute('aria-pressed', String(selected.has(t.id)));
      sync();
    });
    chips.append(chip);
  }
  sync();
  $('interests').value = (p.interests || []).join(', ');
  $('general').value = p.general;
  $('count').value = String(p.count);
  $('countOut').textContent = String(p.count);
  $('visual').value = p.visual;
  $('autoplay').checked = !!p.autoplay;
  $('length').value = p.length;
  $('skipSeen').checked = p.skipSeen !== false;
  const dlg = $('prefsDialog');
  return new Promise((resolve) => {
    dlg.returnValue = ''; // otherwise Escape after an earlier save would count as "save"
    dlg.addEventListener('close', () => {
      if (dlg.returnValue !== 'save' && !first) return resolve(false);
      prefs.set({
        topics: [...selected],
        interests: $('interests').value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 12),
        general: $('general').value, count: Number($('count').value), visual: $('visual').value, autoplay: $('autoplay').checked, length: $('length').value, skipSeen: $('skipSeen').checked, onboarded: true,
      });
      resolve(true);
    }, { once: true });
    dlg.showModal();
  });
}

function openSaved() {
  const list = $('savedList');
  const paint = () => {
    const items = saved.list();
    list.replaceChildren(...(items.length ? items.map((s) => h('li', {},
      h('div', {}, h('strong', {}, s.headline), s.summary ? h('p', { class: 'muted' }, s.summary) : null,
        h('p', { class: 'attrib' }, 'Sources: ', s.citations.slice(0, 3).flatMap((c, i) => [i ? ', ' : '', h('a', { href: /^https?:\/\//i.test(c.url) ? c.url : '#', target: '_blank', rel: 'noopener noreferrer' }, c.source)]))),
      h('button', { type: 'button', class: 'text-btn', onclick: () => { saved.toggle(s); paint(); } }, 'Remove'))) : [h('li', { class: 'muted' }, 'Nothing saved yet. Save a story from any format and it appears here.')]));
  };
  paint();
  $('savedDialog').showModal();
}

// ---- start --------------------------------------------------------------------
async function main() {
  state.topics = await api('/api/topics');
  for (const t of state.topics) labels[t.id] = t.label;

  player.addEventListener('storydone', (e) => seen.mark(e.detail.storyId, state.tab === 'watch' ? 'watch' : 'listen'));
  player.addEventListener('state', paintMini);
  player.addEventListener('segment', () => { paintMini(); paintMediaSession(); });
  if ('mediaSession' in navigator) {
    for (const [action, fn] of [['play', () => player.play()], ['pause', () => player.pause()], ['previoustrack', () => player.prev()], ['nexttrack', () => player.next()]]) {
      try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* not supported */ }
    }
  }
  $('miniToggle').addEventListener('click', () => player.toggle());
  $('miniOpen').addEventListener('click', () => switchTab('listen'));
  $('savedBtn').addEventListener('click', openSaved);
  $('count').addEventListener('input', () => { $('countOut').textContent = $('count').value; });
  $('settingsBtn').addEventListener('click', async () => {
    if (await openPrefs()) { scroll.reset(); await loadEdition(); if (state.tab === 'scroll') scroll.show(); }
  });
  window.addEventListener('hashchange', () => { const t = location.hash.slice(1); if (TABS.includes(t)) switchTab(t, { push: false }); });

  const p = prefs.get();
  const known = new Set(state.topics.map((t) => t.id));
  if (!p.onboarded || !(p.topics || []).some((t) => known.has(t))) await openPrefs({ first: true });
  else if (p.topics.some((t) => !known.has(t))) prefs.set({ topics: p.topics.filter((t) => known.has(t)) }); // a topic lost its sources

  api('/api/sources').then((s) => { $('sourcesNote').textContent = s.length ? `Sources: ${s.map((x) => `${x.name} (${x.license})`).join(', ')}.` : 'No authorized sources are enabled yet.'; }).catch(() => {});
  const initial = location.hash.slice(1);
  await loadEdition();
  switchTab(TABS.includes(initial) ? initial : 'read', { push: false });
}

main();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
