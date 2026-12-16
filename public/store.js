// Everything the app remembers on this device: preferences, what you've already covered
// (in any format), saved stories, and today's pinned Scroll feed. No account needed.
const get = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable: app still works */ } };
const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));

export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// ---- Preferences -----------------------------------------------------------
const PREF_DEFAULTS = { topics: null, interests: [], mutes: [], described: '', general: 'balanced', count: 12, visual: 'balanced', autoplay: false, length: 'standard', skipSeen: true, speed: 1, theme: 'auto', textSize: 'default', onboarded: false };
export const prefs = {
  get() {
    const p = { ...PREF_DEFAULTS, ...get('de:prefs', {}) };
    if (!p.topics) { const old = get('daily-edition:topics', null); if (Array.isArray(old)) p.topics = old; } // carry over the earlier setting
    return p;
  },
  set(patch) {
    const before = this.get();
    const p = { ...before, ...patch };
    put('de:prefs', p);
    // When they last changed, so that across devices the most recent change wins (see sync.js).
    if (JSON.stringify(carried(before)) !== JSON.stringify(carried(p))) syncState.set({ prefsAt: Date.now() });
    emit('de:prefs', p);
    return p;
  },
  /** Settings arriving from the reader's other device: taken as they are, with the time they were changed there. */
  adopt(theirs, at) {
    const before = this.get();
    const p = { ...before, ...theirs };
    const changed = JSON.stringify(carried(before)) !== JSON.stringify(carried(p));
    if (changed) put('de:prefs', p);
    syncState.set({ prefsAt: at });
    return changed;
  },
  /** The part of the profile the server uses to build the edition, rundown and feed. */
  query(p = this.get(), extra = {}) {
    const q = new URLSearchParams({ topics: (p.topics || []).join(','), interests: (p.interests || []).join(','), general: p.general, ...extra });
    if (p.mutes?.length) q.set('mute', p.mutes.join(',')); // subjects the reader asked to see fewer stories about
    return q.toString();
  },
};

// ---- Sync across devices (opt-in; see sync.js) ------------------------------
// The settings that follow a reader to their other devices. The colour theme and the text size stay per device.
export const CARRIED = ['topics', 'interests', 'mutes', 'described', 'general', 'count', 'visual', 'autoplay', 'length', 'skipSeen', 'speed', 'onboarded'];
export const carried = (p) => Object.fromEntries(CARRIED.map((k) => [k, p[k]]));
// on: this device takes part. who: the tag of the reader who switched it on here (the browser's
// storage outlives a sign-in, so "on" alone would let the next person to sign in sync as the
// last). since: when it was switched on here. prefsAt: when the settings last changed.
// gone: saved stories removed here (id -> when), so another device does not bring them back.
export const syncState = {
  get() { return { on: false, who: null, since: 0, prefsAt: 0, gone: {}, heldFrom: 0, ...get('de:sync', {}) }; },
  set(patch) { const s = { ...this.get(), ...patch }; put('de:sync', s); return s; },
};

// ---- Overlapping requests ---------------------------------------------------
/**
 * Keeps answers to overlapping requests for the same page in order.
 *   start({ cleared })  a request goes out; returns its number. `cleared` says the page was
 *                       emptied for it, so it has to end with an answer or a notice.
 *   claim(n)            request n has an answer: may it draw? Yes, unless a request that started
 *                       later has drawn already. So the latest answer wins whichever arrives
 *                       first, and an earlier answer is still used while a later request is out,
 *                       or when that one fails.
 *   fail(n)             request n failed: what should the page do? Nothing (null) while it
 *                       shows an edition or another request is still out that could fill it
 *                       (one that started after the edition last drawn; an older one would be
 *                       dropped when it answers).
 *                       Otherwise 'restore' when an edition was drawn before the page was
 *                       cleared (put it back and say the update failed), or 'notice' when there
 *                       has never been one. A failure never replaces an edition for good, and
 *                       never hides one that is still on its way.
 */
export function requestOrder() {
  let started = 0;
  let drawn = 0;
  let empty = false;
  const out = new Set();
  return {
    start({ cleared = false } = {}) { if (cleared) empty = true; out.add(++started); return started; },
    claim(n) { out.delete(n); if (n < drawn) return false; drawn = n; empty = false; return true; },
    fail(n) {
      out.delete(n);
      // A request that started before the edition last drawn can no longer claim the page, so it
      // is not something to wait for.
      if (!empty || [...out].some((m) => m > drawn)) return null;
      if (!drawn) return 'notice';
      empty = false; // the earlier edition goes back on the page
      return 'restore';
    },
  };
}

// ---- Story-level consumption across formats ---------------------------------
const WEEK = 7 * 24 * 3600 * 1000;
const SEEN_LABELS = { read: 'You read this', watch: 'You watched this', listen: 'You heard this', scroll: 'Seen in Scroll' };
// A data story ("d-markets") keeps its id while its figures change every day, so what you saw
// yesterday must not count as seen today: those are remembered per day.
const seenKey = (id) => (String(id).startsWith('d-') ? `${id}@${today()}` : id);
export const seen = {
  all() { return get('de:seen', {}); },
  mark(id, format) {
    id = seenKey(id);
    const all = this.all();
    if (all[id]?.[format]) return;
    const now = Date.now();
    for (const k of Object.keys(all)) if (now - Math.max(...Object.values(all[k])) > WEEK) delete all[k];
    all[id] = { ...all[id], [format]: now };
    put('de:seen', all);
    emit('de:seen', { id: id.split('@')[0], format });
  },
  formats(id) { return Object.keys(this.all()[seenKey(id)] || {}); },
  /** Ids of stories already covered in any format (used to leave them out of Listen, Watch and Scroll). */
  ids() { return Object.keys(this.all()); },
  /** "You read this" / "You heard this", ignoring the format the reader is in right now. */
  label(id, current) {
    const mine = this.all()[seenKey(id)];
    const f = ['read', 'watch', 'listen', 'scroll'].find((x) => x !== current && mine?.[x]);
    return f ? SEEN_LABELS[f] : null;
  },
};

// ---- Saved stories (kept across formats and days) ----------------------------
// How many stories a device takes before saving another is refused: the same number the server
// carries for a reader who syncs (SYNC.maxSaved in src/sync.js). Joining devices that hold more
// between them can leave a device above it; nothing is then deleted to get back under, the
// extras stay on that device only, and saving is refused until the reader has removed some.
export const SAVED_MAX = 100;
const CITED_MAX = 12; // sources kept with a saved story; the server keeps as many
export const saved = {
  all() { return get('de:saved', {}); },
  has(id) { return !!this.all()[id]; },
  list() { return Object.values(this.all()).sort((a, b) => b.savedAt - a.savedAt); },
  toggle(story) {
    const all = this.all();
    if (all[story.id]) {
      delete all[story.id];
      const gone = { ...syncState.get().gone, [story.id]: Date.now() };
      const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
      syncState.set({ gone: Object.fromEntries(Object.entries(gone).filter(([, at]) => at >= cutoff)) });
    }
    else if (Object.keys(all).length >= SAVED_MAX) { emit('de:saved-full', { max: SAVED_MAX }); return false; } // full: said out loud, nothing dropped to make room
    else all[story.id] = { id: story.id, headline: story.headline, summary: story.summary, topics: story.topics, status: story.status, leadSource: story.leadSource, independentSources: story.independentSources, citations: story.citations.slice(0, CITED_MAX).map((c) => ({ source: c.source, url: c.url })), savedAt: Date.now(),
      // Which text this is, in the server's own time: an editor's removal is checked against it, not against this device's clock.
      asOf: Number.isFinite(story.asOf) ? story.asOf : Number.isFinite(story.updatedAt) ? story.updatedAt : 0 };
    put('de:saved', all);
    emit('de:saved', { id: story.id, saved: !!all[story.id] });
    return !!all[story.id];
  },
  /**
   * The saved list as agreed with the reader's other devices: `list` is what the server carries,
   * `gone` what the reader removed on another device and when, `withdrawn` the stories an
   * editor removed. Says how many stories changed, so their buttons repaint.
   *
   * A story on this device leaves it for one reason only: it was removed. One the server does
   * not carry (no room for it, not sent, or not accepted) stays here as it is. The reader's own
   * removal gives way to a later save. An editor's does not, and does not depend on this
   * device's clock: such a story goes whenever it was saved.
   */
  replace(list, gone = {}, withdrawn = []) {
    const before = this.all();
    const all = Object.fromEntries(list.map((s) => [s.id, s]));
    const down = new Set(withdrawn);
    for (const [id, s] of Object.entries(before)) if (!all[id] && !down.has(id) && !(gone[id] >= s.savedAt)) all[id] = s;
    const changed = [...new Set([...Object.keys(before), ...Object.keys(all)])].filter((id) => !before[id] !== !all[id]);
    // Nothing to store only if every copy is the same save of the same text: another device may
    // have sent a newer text of a story this one holds (`asOf`), under the same save time.
    if (!changed.length && Object.keys(all).every((id) => before[id].savedAt === all[id].savedAt && (before[id].asOf || 0) === (all[id].asOf || 0))) return 0;
    put('de:saved', all);
    for (const id of changed) emit('de:saved', { id, saved: !!all[id], synced: true });
    return changed.length;
  },
};

/**
 * Of the copies of one story a page holds (the edition's, one fetched since, one handed over
 * with a click), the one to show: the latest text, by the server's stamp on it (`asOf`). An
 * editor may have corrected the story since the edition loaded. The first given wins a tie.
 */
export function newestCopy(...copies) {
  return copies.filter(Boolean).reduce((best, s) => (!best || (s.asOf || 0) > (best.asOf || 0) ? s : best), undefined);
}

/** A link that can be passed on: a whole http(s) address, or nothing. A prefix alone ("https://[") is not one. */
export function webLink(url) {
  try { const u = new URL(String(url || '')); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : ''; } catch { return ''; }
}

/** Whether two typed subjects are the same one: case aside, and however an accent was typed (one letter, or a letter and a mark). */
export const sameSubject = (a, b) => String(a).trim().toLowerCase().normalize('NFC') === String(b).trim().toLowerCase().normalize('NFC');

/**
 * What Settings keeps of the two lists a reader types: at most `max` of each. A subject in both
 * is followed, since asking for more of something outranks asking for less. That is judged by
 * the interests that are kept, not by everything typed: an interest beyond the limit is not
 * followed, so it must not cancel its mute either.
 */
export function typedSubjects(interestsText, mutesText, max = 12) {
  const same = (a, b) => sameSubject(a, b);
  const interests = String(interestsText || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, max);
  const mutes = String(mutesText || '').split(',').map((s) => s.trim().toLowerCase()).filter((m) => m && !interests.some((i) => same(i, m))).slice(0, max);
  return { interests, mutes };
}

// ---- Visits: when the reader was last here, for "since you were last here" ----
const SAME_VISIT_MS = 30 * 60 * 1000; // coming back within half an hour is the same visit
export const visits = {
  /** Call once when the app opens. Returns when the previous visit was, or 0 if there was none. */
  open(now = Date.now()) {
    const v = get('de:visit', { at: 0, last: 0 });
    // A stored time ahead of the clock (the clock was changed) is not "just now" for ever: it is
    // dropped, and this visit starts the count again.
    if (v.at > now) v.last = 0;
    else if (now - v.at > SAME_VISIT_MS) v.last = v.at;
    v.at = now;
    put('de:visit', v);
    return v.last || 0;
  },
};

// ---- Today's Scroll: pinned once per day so it is finite and resumable -------
export const daily = {
  /** Today's pinned feed, or null if there isn't one for this day and these preferences. */
  get(key) { const d = get('de:daily', null); return d && d.date === today() && d.key === key ? d : null; },
  pin(key, feed) { const d = { date: today(), key, feed, index: 0, viewed: [], ms: 0, done: false }; put('de:daily', d); return d; },
  update(d, patch) { Object.assign(d, patch); put('de:daily', d); return d; },
};
