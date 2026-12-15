// Everything the app remembers on this device: preferences, what you've already covered
// (in any format), saved stories, and today's pinned Scroll feed. No account needed.
const get = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable: app still works */ } };
const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));

export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// ---- Preferences -----------------------------------------------------------
const PREF_DEFAULTS = { topics: null, interests: [], described: '', general: 'balanced', count: 12, visual: 'balanced', autoplay: false, length: 'standard', skipSeen: true, speed: 1, theme: 'auto', onboarded: false };
export const prefs = {
  get() {
    const p = { ...PREF_DEFAULTS, ...get('de:prefs', {}) };
    if (!p.topics) { const old = get('daily-edition:topics', null); if (Array.isArray(old)) p.topics = old; } // carry over the earlier setting
    return p;
  },
  set(patch) { const p = { ...this.get(), ...patch }; put('de:prefs', p); emit('de:prefs', p); return p; },
  /** The part of the profile the server uses to build the edition, rundown and feed. */
  query(p = this.get(), extra = {}) {
    const q = new URLSearchParams({ topics: (p.topics || []).join(','), interests: (p.interests || []).join(','), general: p.general, ...extra });
    return q.toString();
  },
};

// ---- Overlapping requests ---------------------------------------------------
/**
 * Keeps answers to overlapping requests in order. `start()` numbers a request as it goes out;
 * `claim(n)` is asked when request n has an answer (or a failure) to put on the page, and says
 * yes unless a request that started later has put its own there already. So the latest answer
 * wins whichever arrives first, and an earlier answer is still used when the later request is
 * slow or fails: a failed request never leaves the page with nothing.
 */
export function requestOrder() {
  let started = 0;
  let drawn = 0;
  return { start: () => ++started, claim: (n) => (n < drawn ? false : ((drawn = n), true)) };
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
export const saved = {
  all() { return get('de:saved', {}); },
  has(id) { return !!this.all()[id]; },
  list() { return Object.values(this.all()).sort((a, b) => b.savedAt - a.savedAt); },
  toggle(story) {
    const all = this.all();
    if (all[story.id]) delete all[story.id];
    else all[story.id] = { id: story.id, headline: story.headline, summary: story.summary, topics: story.topics, status: story.status, leadSource: story.leadSource, independentSources: story.independentSources, citations: story.citations.map((c) => ({ source: c.source, url: c.url })), savedAt: Date.now() };
    put('de:saved', all);
    emit('de:saved', { id: story.id, saved: !!all[story.id] });
    return !!all[story.id];
  },
};

// ---- Today's Scroll: pinned once per day so it is finite and resumable -------
export const daily = {
  /** Today's pinned feed, or null if there isn't one for this day and these preferences. */
  get(key) { const d = get('de:daily', null); return d && d.date === today() && d.key === key ? d : null; },
  pin(key, feed) { const d = { date: today(), key, feed, index: 0, viewed: [], ms: 0, done: false }; put('de:daily', d); return d; },
  update(d, patch) { Object.assign(d, patch); put('de:daily', d); return d; },
};
