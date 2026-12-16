// One personalized daily edition, four ways to follow it: Read, Listen, Watch, Scroll.
// This file loads the edition once and hands the SAME stories to every format.
import { $, h, api, ago, icon, setIcon, statusOf, extLink, seenTag } from './dom.js';
import { prefs, seen, saved, requestOrder, visits, typedSubjects, newestCopy } from './store.js';
import { Player } from './player.js';
import { renderRead } from './read.js';
import { createReader } from './article.js';
import { createListen } from './listen.js';
import { createWatch } from './watch.js';
import { createScroll } from './scroll.js';
import { runWelcome, bindDescribe } from './welcome.js';
import { syncNow, startSync, stopSync, syncOn, adoptExisting, onSynced, watchForChanges, syncAs, syncSignedOut } from './sync.js';

const TABS = ['read', 'listen', 'watch', 'scroll'];
const FALLBACK_BRAND = { name: 'AINA', edition: 'AINA Daily', tagline: 'Your news. Your way.', promise: 'Stay informed, not addicted.', pitch: 'One personalized daily edition. Four ways to stay informed.', formats: [['Read', 'when you have time.'], ['Listen', 'when you’re on the move.'], ['Watch', 'when you want a broadcast.'], ['Scroll', 'when you have a few minutes.']] };
const state = { tab: 'read', config: { brand: FALLBACK_BRAND, topics: [], voice: { mode: 'device', label: 'your device’s voice' }, writer: 'extractive', signOut: false }, edition: null, stories: new Map(), extra: new Map(), followed: false, rundown: null, rundownPromise: null, rundownGen: 0, keep: new Set() };
const labels = { foryou: 'For You' };
const player = new Player();

const ctx = {
  player, labels,
  get brand() { return state.config.brand; },
  get config() { return state.config; },
  tab: () => state.tab,
  story: (id) => state.stories.get(id) || state.extra.get(id),
  notice: () => state.edition?.notice || null,
  inEpisode: (id) => !state.rundown || state.rundown.segments.some((s) => s.storyId === id),
  openStory, switchTab, toast, openSaved, skipIds, openPodcast, more, depth, following, follow, muting, mute, afterReading,
  openSettings: () => $('settingsBtn').click(),
};
const reader = createReader(ctx);
const listen = createListen($('view-listen'), ctx);
const watch = createWatch($('view-watch'), ctx);
const scroll = createScroll($('view-scroll'), ctx);

/** Stories this reader already covered (any format), if they asked us to leave those out. */
function skipIds() {
  if (!prefs.get().skipSeen) return '';
  // A story the reader has just asked to hear or watch is never left out for having been seen.
  return seen.ids().filter((id) => /^c[a-z0-9]{1,12}$/.test(id) && !state.keep.has(id)).slice(-80).join(',');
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

function applyTheme() {
  const t = prefs.get().theme;
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}

/** Larger text for reading, for those who want it. Kept on this device, like the theme. */
function applyTextSize() {
  const t = prefs.get().textSize;
  if (t === 'large' || t === 'larger') document.documentElement.dataset.text = t;
  else delete document.documentElement.dataset.text;
}

function applyBrand() {
  const b = state.config.brand;
  document.title = b.name;
  document.querySelectorAll('[data-brand]').forEach((el) => { if (b[el.dataset.brand]) el.textContent = b[el.dataset.brand]; });
}

const segmentTitle = (seg) => (seg?.storyId && state.stories.get(seg.storyId)?.headline) || seg?.title || state.config.brand.edition;

function paintMini() {
  const show = (player.started || player.playing) && !player.ended && state.tab !== 'listen' && state.tab !== 'watch';
  $('miniPlayer').hidden = !show;
  document.body.classList.toggle('has-mini', show);
  if (!show) return;
  $('miniTitle').textContent = segmentTitle(player.segment);
  setIcon($('miniToggle'), player.playing ? 'pause' : 'play', player.playing ? 'Pause' : 'Play');
  $('miniBar').style.width = `${Math.min(100, (player.elapsedSeconds / (player.totalSeconds || 1)) * 100)}%`;
}

function paintMediaSession() {
  if (!('mediaSession' in navigator) || !player.segment) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: segmentTitle(player.segment), artist: state.config.brand.edition, album: state.rundown?.date || '' });
  } catch { /* not supported */ }
}

function paintSavedCount() {
  const n = saved.list().length;
  $('savedCount').hidden = !n;
  $('savedCount').textContent = String(n);
}

// ---- tabs -------------------------------------------------------------------
function switchTab(tab, { push = true } = {}) {
  if (!TABS.includes(tab)) tab = 'read';
  // Leaving the reader for another tab: its history entry becomes the tab's entry (replaced below).
  // Stepping back instead would land on the previous tab and switch away again.
  const wasReading = reader.isOpen();
  const sameTab = tab === state.tab;
  // Back to the tab the reader was opened from: step back off the reader's history entry, as the Back button would.
  reader.close({ pop: wasReading && sameTab });
  state.tab = tab;
  document.body.dataset.tab = tab;
  for (const t of TABS) $('view-' + t).hidden = t !== tab;
  document.querySelectorAll('.tabs a').forEach((a) => { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if ((push && location.hash !== '#' + tab) || (wasReading && !sameTab && history.state?.reader)) history.replaceState(null, '', '#' + tab);
  if (tab === 'listen' || tab === 'watch') ensureRundown();
  if (tab === 'scroll') scroll.show(); else scroll.hide();
  if (tab === 'watch') watch.show(); else watch.hide();
  window.scrollTo(0, 0);
  paintMini();
}

// ---- data -------------------------------------------------------------------
/** Put an edition on the page: the dateline, the banner and the newspaper itself. */
function drawEdition(edition) {
  const built = edition.generatedAt || Date.now();
  $('dateline').textContent = new Date(built).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  $('updated').textContent = `Updated ${ago(built)}`;
  const offline = !!edition.savedCopy; // answered by the copy kept on this device, not by the server
  $('banner').hidden = !edition.stale && !offline;
  document.body.classList.toggle('stale', !!edition.stale || offline);
  if (offline) $('banner').textContent = `You’re offline. This is the edition saved on this device, built ${ago(built)}.`;
  else if (edition.stale) $('banner').textContent = `News sources are unreachable. Showing the last edition, built ${ago(built)}.`;
  paintSince(edition);
  renderRead(edition, ctx);
}

/**
 * "Since you were last here": what is new, updated or corrected since the previous visit. A
 * summary to read once, not a counter to clear: it is worked out on this device from when the
 * app was last opened, and nothing about it is sent anywhere.
 */
function paintSince(edition) {
  const el = $('since');
  const last = state.lastVisit;
  const stories = [...edition.front, ...(edition.developing || []), ...edition.sections.flatMap((s) => s.stories)];
  if (!last || !stories.length) { el.hidden = true; return; }
  const fresh = stories.filter((s) => (s.firstPublishedAt || s.publishedAt || 0) > last);
  const freshIds = new Set(fresh.map((s) => s.id));
  const corrected = stories.filter((s) => s.correction && s.correction.at > last);
  const correctedIds = new Set(corrected.map((s) => s.id));
  const updated = stories.filter((s) => !freshIds.has(s.id) && !correctedIds.has(s.id) && s.version > 1 && (s.updatedAt || 0) > last);
  const n = (count, one, many) => (count ? `${count} ${count === 1 ? one : many}` : null);
  const parts = [n(fresh.length, 'new story', 'new stories'), n(updated.length, 'updated', 'updated'), n(corrected.length, 'corrected', 'corrected')].filter(Boolean);
  const when = new Date(last);
  const sameDay = when.toDateString() === new Date().toDateString();
  const time = when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  // Today: the time. This past week: the weekday. Longer ago a weekday would be ambiguous, so the date.
  const recent = Date.now() - last < 6 * 86400000;
  const at = sameDay ? time : `${when.toLocaleDateString(undefined, recent ? { weekday: 'long' } : { day: 'numeric', month: 'long' })}, ${time}`;
  el.textContent = parts.length ? `Since you were last here (${at}): ${parts.join(', ')}.` : `Nothing in your edition has changed since you were last here (${at}).`;
  el.hidden = false;
}

/** Fetch the edition and draw the newspaper. Throws if it cannot be loaded. */
const editions = requestOrder();
async function fetchEdition({ cleared = false } = {}) {
  // Two requests can be out at once (a narration catching up, a Preferences save). Whichever
  // started later owns the page once it has answered; an older answer arriving after that is
  // dropped. An older answer is still used while the later request is out, or if it fails.
  const mine = editions.start({ cleared });
  let edition;
  try {
    edition = await api('/api/edition?' + prefs.query());
  } catch (e) {
    // The page reacts only when it was cleared and no other request can still fill it.
    const then = e.message === 'sign in required' ? null : editions.fail(mine);
    if (then === 'restore') {
      // The edition that was on the page comes back, with a line saying the update failed.
      drawEdition(state.edition);
      $('banner').replaceChildren('Could not update your edition. Showing the one you had. ', h('button', { type: 'button', class: 'text-btn', onclick: loadEdition }, 'Try again'));
      $('banner').hidden = false;
      document.body.classList.add('stale');
    } else if (then === 'notice') {
      $('app').replaceChildren(h('div', { class: 'empty' }, h('p', {}, 'Could not load your edition. Check your connection and try again.'), h('button', { type: 'button', class: 'primary', onclick: loadEdition }, 'Try again')));
    }
    e.request = true; // the request failed (as opposed to drawing its answer)
    throw e;
  }
  if (!editions.claim(mine)) return false;
  state.edition = edition;
  state.extra.clear(); // stories from beyond the last edition go with it
  state.stories = new Map([...edition.front, ...(edition.developing || []), ...(edition.data || []), ...edition.sections.flatMap((s) => s.stories)].map((s) => [s.id, s]));
  drawEdition(edition);
  return true;
}

function dropRundown() {
  state.rundownGen++; // a request still in flight belongs to the old edition and is ignored when it lands
  state.rundown = null;
  state.rundownPromise = null;
  player.load({ segments: [] });
}

async function loadEdition() {
  $('app').replaceChildren(h('p', { class: 'loading' }, 'Preparing your edition…'));
  dropRundown();
  state.keep.clear();
  // A failed request has been dealt with by fetchEdition: it puts the notice on the page when
  // nothing else can fill it. Anything else is a fault in drawing, and is reported.
  // Says whether this attempt put the live edition on the page: not a copy kept on the device,
  // not one the server marks as out of date, and not the page a failed request left behind.
  let live = false;
  try { live = (await fetchEdition({ cleared: true })) === true && !state.edition.savedCopy && !state.edition.stale; } catch (e) { if (!e.request) console.error(e); }
  // Listen or Watch may have been opened while the edition was loading. The narration asked for
  // then has drawn itself, or will when it arrives: clearing the views here would leave them
  // empty, since nothing asks for it a second time.
  if (!state.rundownPromise) { listen.render(null); watch.render(null); }
  if (state.tab === 'listen' || state.tab === 'watch') ensureRundown();
  return live;
}

function ensureRundown() {
  if (!state.rundownPromise) {
    const loading = () => h('p', { class: 'loading' }, 'Preparing today’s narration…');
    $('view-listen').replaceChildren(loading());
    $('view-watch').replaceChildren(loading());
    let tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* default */ }
    const query = prefs.query(undefined, { tz, length: prefs.get().length, skip: skipIds() });
    const gen = state.rundownGen;
    state.rundownPromise = api('/api/rundown?' + query).then(async (r) => {
      if (gen !== state.rundownGen) return state.rundownPromise; // superseded while loading
      // The newsroom may have moved on since this page loaded its edition: catch up first, so every
      // segment has its story (headline, sources, "Read full story").
      if (r.editionId && r.editionId !== state.edition?.id) {
        try { await fetchEdition(); } catch { /* keep what we have */ }
        if (gen !== state.rundownGen) return state.rundownPromise;
      }
      r.query = query; // the same request builds the downloadable episode
      state.rundown = r;
      player.load(r);
      player.setRate(prefs.get().speed);
      listen.render(r);
      watch.render(r);
      if (state.tab === 'watch') watch.show();
      return r;
    }).catch(() => {
      if (gen !== state.rundownGen) return state.rundownPromise;
      state.rundownPromise = null;
      const failed = () => h('div', { class: 'empty' }, h('p', {}, 'Could not prepare the narration. Check your connection and try again.'), h('button', { type: 'button', class: 'primary', onclick: ensureRundown }, 'Try again'));
      $('view-listen').replaceChildren(failed());
      $('view-watch').replaceChildren(failed());
      return null;
    });
  }
  return state.rundownPromise;
}

/** Open the same story in another format. `story` is a fallback copy for stories no longer in the paper. */
async function openStory(id, format, story) {
  // The latest text this page holds: the edition's copy, unless one fetched since is newer.
  const s = newestCopy(state.stories.get(id), state.extra.get(id), story);
  if (format === 'read') {
    if (s?.citations) { reader.open(s); return; }
    toast('That story is no longer in today’s edition.');
    return;
  }
  let r = await ensureRundown();
  if (r && player.seekStory(id, { play: true })) return switchTab(format);
  // Left out only because it was already seen? The reader is asking for it now: build the
  // episode again with this story kept in.
  if (r && state.stories.has(id) && prefs.get().skipSeen && seen.formats(id).length && !state.keep.has(id)) {
    state.keep.add(id);
    dropRundown();
    r = await ensureRundown();
    if (r && player.seekStory(id, { play: true })) return switchTab(format);
  }
  toast('That story is not in today’s episode. Here it is to read.');
  openStory(id, 'read', story);
}

// ---- preferences ------------------------------------------------------------------
function openPrefs() {
  const p = prefs.get();
  const known = new Set(state.config.topics.map((t) => t.id));
  const save = $('savePrefs');
  $('prefsDescribe').value = p.described || '';
  $('interests').value = (p.interests || []).join(', ');
  $('mutes').value = (p.mutes || []).join(', ');
  const describe = bindDescribe({
    input: $('prefsDescribe'), chipsEl: $('topicChips'), noteEl: $('prefsUnderstood'), available: state.config.topics,
    initial: { topics: (p.topics || []).filter((t) => known.has(t)), interests: p.interests || [] },
    onChange: ({ topics, interests, typed }) => {
      save.disabled = topics.length === 0;
      // Only re-derive the list while the reader is rewriting their description; opening the sheet
      // must not replace what they typed here by hand.
      // A rewritten description that yields none ("science, not politics") clears the old ones.
      if (typed && $('prefsDescribe').value.trim()) $('interests').value = interests.join(', ');
    },
  });
  $('general').value = p.general;
  $('count').value = String(p.count);
  $('countOut').textContent = String(p.count);
  $('visual').value = p.visual;
  $('autoplay').checked = !!p.autoplay;
  $('length').value = p.length;
  $('skipSeen').checked = p.skipSeen !== false;
  $('theme').value = p.theme || 'auto';
  $('textSize').value = ['large', 'larger'].includes(p.textSize) ? p.textSize : 'default';
  $('syncSection').hidden = !state.config.sync;
  $('syncOn').checked = syncOn();
  $('syncNote').textContent = 'A copy is kept on this server under your sign-in. What you read, hear or watch stays on this device. Whichever device changed its settings most recently sets them for all. Switching this off deletes the copy and stops it on your other devices.'
    + (state.config.reader ? '' : ' Anyone who signs in with the same access code shares it.');
  const dlg = $('prefsDialog');
  return new Promise((resolve) => {
    dlg.returnValue = ''; // otherwise Escape after an earlier save would count as "save"
    dlg.addEventListener('close', async () => {
      describe.unbind();
      if (dlg.returnValue !== 'save') return resolve(false);
      prefs.set({
        topics: describe.topics(), described: describe.text(),
        // A subject typed into both boxes is followed: asking for more of something outranks asking for less.
        ...typedSubjects($('interests').value, $('mutes').value),
        general: $('general').value, count: Number($('count').value), visual: $('visual').value, autoplay: $('autoplay').checked,
        length: $('length').value, skipSeen: $('skipSeen').checked, theme: $('theme').value, textSize: $('textSize').value, onboarded: true,
      });
      applyTheme();
      applyTextSize();
      const want = $('syncOn').checked;
      if (state.config.sync && want !== syncOn()) {
        try {
          if (want) { const out = await startSync(); toast(out.over ? overNote(out.over) : 'Your settings and saved stories now follow you to your other devices.'); }
          else { const out = await stopSync(); toast(out.other ? OTHER_READER : 'Sync is off and the copy on the server is deleted.'); }
        } catch (e) { toast(e?.other ? OTHER_READER : want ? 'Could not switch sync on. Check your connection and try again.' : 'Could not switch sync off. Check your connection and try again.'); }
      }
      resolve(true);
    }, { once: true });
    dlg.showModal();
  });
}

function openSaved() {
  const list = $('savedList');
  const paint = () => {
    const items = saved.list();
    list.replaceChildren(...(items.length ? items.map((s) => {
      const live = state.stories.get(s.id);
      const title = live ? h('button', { type: 'button', class: 'saved-open', onclick: () => { $('savedDialog').close(); openStory(s.id, 'read'); } }, s.headline) : h('strong', {}, s.headline);
      return h('li', {},
        h('div', {}, title, s.summary ? h('p', { class: 'muted' }, s.summary) : null,
          h('p', { class: 'attrib' }, live ? null : 'No longer in today’s edition. ', 'Sources: ', s.citations.slice(0, 3).flatMap((c, i) => [i ? ', ' : '', extLink(c.url, c.source)]))),
        h('button', { type: 'button', class: 'text-btn', onclick: () => { saved.toggle(s); paint(); } }, 'Remove'));
    }) : [h('li', { class: 'muted' }, 'Nothing saved yet. Save a story from any format and it appears here.')]));
  };
  paint();
  $('savedDialog').showModal();
}

async function openAbout() {
  const body = $('aboutBody');
  const c = state.config;
  const example = (status, extra = {}) => { const st = statusOf({ status, independentSources: 3, leadSource: 'the source', citations: [{ source: 'the source' }], ...extra }); return h('li', {}, h('span', { class: st.kind }, st.short), ' ', status === 'confirmed' ? 'At least two independent newsrooms reported this.' : st.detail); };
  body.replaceChildren(
    h('h3', {}, 'One edition, four formats'),
    h('p', {}, `${c.brand.name} builds one edition a day from sources it has permission to use. Read, Listen, Watch and Scroll are four views of those same stories. The facts are identical for every reader; only the selection and order follow your interests.`),
    h('h3', {}, 'What the labels mean'),
    h('ul', { class: 'legend' }, example('confirmed'), example('official'), example('analysis'), example('data'), example('developing', { independentSources: 1 })),
    h('p', {}, 'Stories are ranked by importance and how well they are verified. Clicks, watch time and engagement are never used.'),
    h('h3', {}, 'How the words and voice are made'),
    h('p', {}, c.writer === 'ai' ? 'Summaries are written by an AI model from the cited sources only, and each one lists those sources.' : 'AI writing is switched off on this server, so each story shows the source’s own words (where its licence allows) and a link to the original.'),
    h('p', {}, c.voice.mode === 'device' ? 'Narration is spoken by your device’s built-in voice.' : `Narration is a synthetic voice: ${c.voice.label}. It is not a recording of a person.`),
    h('p', {}, 'The Watch broadcast is motion graphics drawn from each story’s data. It contains no AI-generated footage.'),
    h('h3', {}, 'Sources and licences'),
    h('p', { class: 'loading' }, 'Loading sources…'));
  $('aboutDialog').showModal();
  try {
    const sources = await api('/api/sources');
    body.lastChild.replaceWith(sources.length
      ? h('ul', { class: 'source-list' }, sources.map((s) => h('li', {}, s.url ? extLink(s.url, s.name) : h('strong', {}, s.name), s.license ? h('span', { class: 'license' }, ' · ', s.licenseUrl ? extLink(s.licenseUrl, s.license) : s.license) : null)))
      : h('p', { class: 'muted' }, 'No authorized sources are enabled yet.'));
  } catch { body.lastChild.replaceWith(h('p', { class: 'muted' }, 'Could not load the source list.')); }
}

// ---- beyond the edition, when the reader asks ----------------------------------
/** A story from outside the edition, kept so it can be opened, saved and returned to. */
function keepExtra(stories) {
  for (const s of stories) {
    // The edition's own copy is the one to open, unless this is a later text: an editor has
    // corrected the story since the edition loaded. Then it is the later text that opens, for
    // the reasons the edition gave for showing the story.
    const mine = state.stories.get(s.id);
    if (newestCopy(mine, state.extra.get(s.id), s) !== s) continue;
    state.extra.set(s.id, mine ? { ...s, why: mine.why, placement: mine.placement, matched: mine.matched } : s);
  }
}
/** "Continue reading": the next page of today's other stories. */
async function more(seen) {
  const page = await api('/api/more?' + prefs.query(undefined, { seen: seen.join(',') }));
  keepExtra(page.stories);
  return page;
}
/** "Read more about this" and "More like this", for one story. */
async function depth(id) {
  const d = await api('/api/story/more?' + prefs.query(undefined, { id }));
  keepExtra(d.related);
  return d;
}
// Declared as functions (not constants) because `ctx`, built at the top of this file, names them.
function sameTerm(a, b) { return a.trim().toLowerCase() === b.trim().toLowerCase(); }
function following(name) { return (prefs.get().interests || []).some((i) => sameTerm(i, name)); }
/**
 * Follow or stop following a subject. This is the only way the edition learns what a reader
 * wants more of: something they chose, never something they clicked. Returns whether it is
 * followed now; the edition is rebuilt when the story is closed.
 */
function follow(name, on) {
  const now = (prefs.get().interests || []).filter((i) => !sameTerm(i, name));
  if (on) {
    if (now.length >= 12) { toast('You already follow 12 subjects. Remove one in Preferences first.'); return false; }
    now.push(name.trim().toLowerCase());
  }
  // Following a subject and asking for less of it cannot both hold: the newer choice stands.
  prefs.set({ interests: now, ...(on ? { mutes: (prefs.get().mutes || []).filter((i) => !sameTerm(i, name)) } : {}) });
  state.followed = true;
  toast(on ? `Following ${name}. Matching stories get their own section in your edition.` : `No longer following ${name}.`);
  return on;
}
function muting(name) { return (prefs.get().mutes || []).some((i) => sameTerm(i, name)); }
/**
 * See fewer stories about a subject, or stop doing so. Like following, it is something the reader
 * chose and can undo in Preferences. The front page is not affected: the day's most important
 * stories reach everyone.
 */
function mute(name, on) {
  const now = (prefs.get().mutes || []).filter((i) => !sameTerm(i, name));
  if (on) {
    if (now.length >= 12) { toast('You already see fewer of 12 subjects. Remove one in Preferences first.'); return false; }
    now.push(name.trim().toLowerCase());
  }
  prefs.set({ mutes: now, ...(on ? { interests: (prefs.get().interests || []).filter((i) => !sameTerm(i, name)) } : {}) });
  state.followed = true;
  toast(on ? `You’ll see fewer stories about ${name}. The day’s top stories still appear.` : `Stories about ${name} are no longer held back.`);
  return on;
}
/** After a story is closed: if the reader changed what they follow, their edition is built again. */
function afterReading() {
  if (!state.followed) return;
  state.followed = false;
  loadEdition();
}

// ---- search: today's verified stories, nothing else ---------------------------
const search = { timer: 0, run: 0, last: '' };
function openSearch() {
  const input = $('searchInput');
  input.value = '';
  search.last = '';
  search.run++; // an answer still on its way belongs to the search before this one
  $('searchResults').replaceChildren();
  $('searchStatus').textContent = 'Search covers the stories in today’s newsroom that passed the source checks. What you look for is not kept.';
  $('searchDialog').showModal();
  input.focus();
}
async function runSearch() {
  clearTimeout(search.timer);
  const q = $('searchInput').value.trim();
  if (q === search.last) return;
  search.last = q;
  const mine = ++search.run;
  const status = $('searchStatus'), list = $('searchResults');
  if (q.length < 2) { list.replaceChildren(); status.textContent = q ? 'Keep typing: at least two letters.' : 'Search covers the stories in today’s newsroom that passed the source checks. What you look for is not kept.'; return; }
  status.textContent = 'Looking…';
  let found;
  try { found = await api('/api/search?' + prefs.query(undefined, { q })); }
  catch {
    if (mine !== search.run) return;
    search.last = ''; // so the same words can be tried again
    list.replaceChildren();
    status.textContent = navigator.onLine === false ? 'Search needs a connection. Your saved edition is still here to read.' : 'Could not search just now. Try again in a moment.';
    return;
  }
  if (mine !== search.run) return; // a newer search has been asked for since
  keepExtra(found.stories);
  if (!found.stories.length) {
    list.replaceChildren();
    status.textContent = found.terms.length ? `Nothing in today’s newsroom mentions ${found.terms.length > 1 ? 'all of ' : ''}“${found.q}”. Search covers today’s verified stories, not the wider web.` : 'Type a name, a place or a subject.';
    return;
  }
  status.textContent = found.total > found.stories.length ? `The ${found.stories.length} closest of ${found.total} stories.` : `${found.total} ${found.total === 1 ? 'story' : 'stories'}.`;
  list.replaceChildren(...found.stories.map((r) => {
    const st = statusOf(r);
    return h('li', {},
      h('button', { type: 'button', class: 'related-open', onclick: () => { $('searchDialog').close(); openStory(r.id, 'read', r); } }, r.headline),
      r.summary ? h('p', { class: 'related-dek' }, r.summary) : null,
      h('div', { class: 'meta' }, h('span', { class: st.kind }, st.short), h('span', {}, labels[(r.topics || [])[0]] || 'News'), r.publishedAt ? h('span', {}, ago(r.publishedAt)) : null, seenTag(r.id, 'read')));
  }));
}

/** Said when the reader's devices hold more saved stories between them than sync carries. Nothing is deleted. */
// A tab left open while a different reader signed in on this browser: the server refuses its sync requests.
const OTHER_READER = 'Someone else has signed in on this browser, so sync is off in this tab. Nothing here was added to their copy, and theirs was not changed.';
function overNote(n) { return `Sync carries your 100 most recent saved stories. ${n} older ${n === 1 ? 'one stays' : 'ones stay'} on this device only.`; }

// ---- the record of what editors changed -------------------------------------------
const CHANGE_KIND = { correction: 'Correction', lifted: 'Correction lifted', removed: 'Story removed', publisher: 'Publisher removed' };
async function openCorrections() {
  const body = $('correctionsBody');
  body.replaceChildren(h('p', { class: 'loading' }, 'Getting the record…'));
  $('correctionsDialog').showModal();
  let log;
  try { log = await api('/api/corrections'); }
  catch { return body.replaceChildren(h('p', {}, 'Could not get the record. Check your connection and try again.')); }
  const intro = h('p', {}, `When an editor corrects a story, lifts a correction or removes something, it is recorded here for ${log.days} days. Automatic updates, when sources report something new, are marked on the story itself.`);
  if (!log.entries.length) return body.replaceChildren(intro, h('p', { class: 'muted' }, `No corrections or removals in the last ${log.days} days.`));
  const open = async (id) => {
    // Always the story as it stands now: the copy this page loaded may be from before the correction.
    let now;
    try { now = await api('/api/story?' + prefs.query(undefined, { id })); }
    catch (e) { return toast(e?.message === '404' ? 'That story is no longer in today’s newsroom.' : 'Could not get the story as it stands now. Check your connection and try again.'); }
    if (state.stories.has(id)) state.stories.set(id, now); else state.extra.set(id, now);
    $('correctionsDialog').close();
    openStory(id, 'read');
  };
  body.replaceChildren(intro, h('ol', { class: 'change-log' }, log.entries.map((e) => h('li', {},
    h('p', { class: 'change-meta' }, h('strong', {}, CHANGE_KIND[e.kind] || 'Change'), ' · ', h('time', { datetime: new Date(e.at).toISOString(), title: new Date(e.at).toLocaleString() }, ago(e.at)),
      e.kind === 'correction' && e.inForce === false ? ' · no longer in force' : ''),
    e.headline ? h('p', { class: 'change-headline' }, e.open ? h('button', { type: 'button', class: 'text-btn', onclick: () => open(e.id) }, e.headline) : e.headline) : null,
    e.note ? h('p', { class: 'change-note' }, e.note, e.kind === 'publisher' && e.count != null ? (e.count ? ` ${e.count} ${e.count === 1 ? 'story' : 'stories'} removed.` : ' No story relied on it alone.') : '') : null,
  ))));
}

// ---- the briefing in a podcast app ---------------------------------------------
async function openPodcast() {
  const body = $('podcastBody');
  const say = (text) => body.replaceChildren(h('p', {}, text));
  body.replaceChildren(h('p', { class: 'loading' }, 'Getting your feed address…'));
  $('podcastDialog').showModal();
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* default */ }
  let info;
  try { info = await api('/api/podcast?' + prefs.query(undefined, { tz, length: prefs.get().length })); }
  catch { return say('Could not get your feed address. Check your connection and try again.'); }
  if (!info.available) {
    return say(info.reason === 'off'
      ? 'The podcast feed is switched off on this server.'
      : 'There is no episode file to follow yet: this server has no narration voice, so your device reads the briefing aloud instead.');
  }
  const address = location.origin + info.feed;
  const field = h('input', { id: 'podcastUrl', type: 'text', readonly: true, value: address, onfocus: (e) => e.target.select() });
  const copy = async () => {
    try { await navigator.clipboard.writeText(address); toast('Feed address copied.'); }
    catch { field.focus(); field.select(); toast('Select the address and copy it.'); }
  };
  body.replaceChildren(
    h('p', {}, `One episode a day, made from your own edition, in any podcast app: on your phone, on a speaker or in the car. It ends when the day’s stories end.`),
    h('label', { class: 'field', for: 'podcastUrl' }, 'Your private feed address', field),
    h('div', { class: 'sheet-actions' }, h('button', { type: 'button', class: 'primary', onclick: copy }, 'Copy address')),
    h('h3', {}, 'How to add it'),
    h('ul', { class: 'legend' },
      h('li', {}, h('span', {}, 'Apple Podcasts: '), 'Library, then the ⋯ menu, then “Follow a Show by URL”.'),
      h('li', {}, h('span', {}, 'Overcast: '), 'the + button, then “Add URL”.'),
      h('li', {}, h('span', {}, 'Pocket Casts: '), 'paste the address into Search.')),
    h('h3', {}, 'Good to know'),
    h('ul', { class: 'plain-list' },
      h('li', {}, 'The address is your key. Anyone who has it can hear your briefing, so keep it to yourself.'),
      h('li', {}, 'It carries your topics and briefing length as they are now. If you change them, come back here for a new address.'),
      h('li', {}, 'The day’s episode is fixed when your podcast app first downloads it. The edition here keeps updating through the day.')));
}

// ---- start --------------------------------------------------------------------
async function main() {
  document.querySelectorAll('[data-icon]').forEach((el) => el.replaceWith(icon(el.dataset.icon)));
  applyTheme();
  applyTextSize();
  try { state.config = { ...state.config, ...(await api('/api/config')) }; }
  catch (e) { if (e.message === 'sign in required') return; }
  for (const t of state.config.topics) labels[t.id] = t.label;
  applyBrand();
  $('signOutLine').hidden = !state.config.signOut;
  $('editorLine').hidden = !state.config.editor;
  $('readerName').textContent = state.config.reader ? `Signed in as ${state.config.reader}. ` : '';

  player.addEventListener('storydone', (e) => seen.mark(e.detail.storyId, state.tab === 'watch' ? 'watch' : 'listen'));
  player.addEventListener('state', paintMini);
  player.addEventListener('progress', paintMini);
  player.addEventListener('segment', () => { paintMini(); paintMediaSession(); });
  if ('mediaSession' in navigator) {
    for (const [action, fn] of [['play', () => player.play()], ['pause', () => player.pause()], ['previoustrack', () => player.prev()], ['nexttrack', () => player.next()]]) {
      try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* not supported */ }
    }
  }
  $('miniToggle').addEventListener('click', () => player.toggle());
  $('miniOpen').addEventListener('click', () => switchTab('listen'));
  $('miniClose').addEventListener('click', () => player.stop());
  // Close buttons are plain buttons, so Enter in a field can never trigger "cancel".
  document.querySelectorAll('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close(b.dataset.close)));
  $('signOut')?.addEventListener('click', async (e) => {
    // Signing out also removes the edition kept for offline reading on this device.
    e.preventDefault();
    try { for (const k of await caches.keys()) if (k.startsWith('data-')) await caches.delete(k); } catch { /* no cache storage */ }
    syncSignedOut(); // whoever signs in here next starts their own sync, if they want it
    location.href = '/logout';
  });
  $('savedBtn').addEventListener('click', openSaved);
  $('searchBtn').addEventListener('click', openSearch);
  $('searchInput').addEventListener('input', () => { clearTimeout(search.timer); search.timer = setTimeout(runSearch, 280); });
  // Enter searches at once. The sheet is a form, and without this Enter would close it.
  $('searchForm').addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
  $('searchDialog').addEventListener('close', () => { clearTimeout(search.timer); search.run++; });
  $('aboutBtn').addEventListener('click', openAbout);
  $('correctionsBtn').addEventListener('click', openCorrections);
  $('count').addEventListener('input', () => { $('countOut').textContent = $('count').value; });
  $('settingsBtn').addEventListener('click', async () => {
    if (await openPrefs()) { scroll.reset(); await loadEdition(); if (state.tab === 'scroll') scroll.show(); }
  });
  document.querySelectorAll('.tabs a, .brand').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); switchTab(a.dataset.tab || 'read'); }));
  window.addEventListener('hashchange', () => { const t = location.hash.slice(1); if (TABS.includes(t) && t !== state.tab) switchTab(t, { push: false }); });
  window.addEventListener('de:saved', paintSavedCount);
  window.addEventListener('de:saved-full', (e) => toast(`You’ve reached the limit of ${e.detail.max} saved stories. Remove one to save another.`));
  paintSavedCount();

  // Settings and saved stories that follow the reader between devices, if they switched that on.
  if (state.config.sync) {
    // Sync was on in this browser for a different sign-in: it is off for this one until they choose it.
    if (syncAs(state.config.syncAs)) toast('Sync is off on this device: it was switched on under a different sign-in. You can switch it on in Preferences.');
    watchForChanges();
    onSynced(async ({ prefsChanged, stopped, over, other }) => {
      if (stopped) return toast(other ? OTHER_READER : 'Sync was switched off from another device. This device keeps its own settings.');
      if (over && !state.toldOver) { state.toldOver = true; toast(overNote(over)); } // once a visit to the app, not at every sync
      if (!prefsChanged) return;
      // Before the first edition is on the page: if it is already being built, it is from the settings as they were.
      if (!state.started) { state.lateSync = true; return; }
      scroll.reset();
      await loadEdition();
      if (state.tab === 'scroll') scroll.show();
      toast('Your settings were updated from another device.');
    });
    try {
      if (!prefs.get().onboarded) { if (await adoptExisting()) toast('Your settings and saved stories from your other device are here.'); }
      // A moment for changes made elsewhere to arrive, so the first edition is built once; a slow answer is applied when it comes.
      else if (syncOn()) await Promise.race([syncNow(), new Promise((r) => setTimeout(r, 1500))]);
    } catch { /* offline or unavailable: this device carries on with what it has */ }
  }

  const p = prefs.get();
  const known = new Set(state.config.topics.map((t) => t.id));
  if (state.config.topics.length && (!p.onboarded || !(p.topics || []).some((t) => known.has(t)))) await runWelcome({ topics: state.config.topics, brand: state.config.brand });
  else if (known.size && (p.topics || []).some((t) => !known.has(t))) prefs.set({ topics: p.topics.filter((t) => known.has(t)) }); // a topic lost its sources

  // Coming back online brings the live edition back; going offline says what still works.
  window.addEventListener('online', async () => {
    // A live edition already on the page is left as it is: loading it again would clear the page
    // and stop the narration mid-sentence for a connection that only blinked. Anything else is
    // loaded afresh: a copy kept on the device, an edition whose update failed, or none at all.
    if (state.edition && !state.edition.savedCopy && !document.body.classList.contains('stale')) return;
    // Said only when it is true: a request that fails again leaves its own notice on the page.
    if (await loadEdition()) toast('Back online. Your edition is up to date.');
  });
  window.addEventListener('offline', () => toast('You’re offline. What is already on this device still works.'));

  state.lastVisit = visits.open();
  const initial = location.hash.slice(1);
  state.lateSync = false; // whatever arrived up to here is in the settings this edition is built from
  await loadEdition();
  state.started = true;
  // Settings from another device arrived while that was loading: the page shows what they now say.
  if (state.lateSync) { state.lateSync = false; scroll.reset(); await loadEdition(); toast('Your settings were updated from another device.'); }
  switchTab(TABS.includes(initial) ? initial : 'read', { push: false });
}

main();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
