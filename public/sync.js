// Opt-in: this reader's settings and saved stories, kept the same on all their devices.
// Off until switched on in Settings. What is read, heard or watched is never sent: only the
// settings and the saved list. The server side, and how two devices are reconciled, is
// src/sync.js; this file is one device's part: send what it has, take back the agreed result.
import { prefs, saved, syncState, carried } from './store.js';

const QUIET_MS = 1500;          // wait for a burst of changes to finish before sending
const REVISIT_MS = 5 * 60000;   // coming back to the tab after this long checks for changes from elsewhere
let timer = null;
let running = null;
let lastAt = 0;
let edits = 0;                  // local changes, counted so an answer that raced one is not applied over it
let listeners = [];
let starting = null;            // a "switch it on" request that has not come back yet
let me = null;                  // the tag of whoever is signed in (from the server), so this device never syncs as someone else

/**
 * Say who is signed in. If sync was switched on in this browser by someone else (they signed
 * out, another reader signed in), it is switched off here before anything is sent: the new
 * reader's copy is theirs to start, and the settings and saved stories already in this browser
 * are not uploaded into it unasked. Returns true when that happened.
 */
export function syncAs(tag) {
  me = tag || null;
  const st = syncState.get();
  if (!st.on || (me && st.who === me)) return false;
  syncState.set({ on: false, who: null, since: 0 });
  return true;
}
/** Signing out: this browser stops taking part. The copy on the server, and the reader's other devices, are untouched. */
export function syncSignedOut() { syncState.set({ on: false, who: null, since: 0 }); }

/** fn({ prefsChanged, savedChanged, stopped }) after each visit that changed something here. */
export function onSynced(fn) { listeners.push(fn); }
const tell = (what) => { for (const fn of listeners) { try { fn(what); } catch { /* a listener's problem */ } } };

async function visit({ enable = false, quiet = false } = {}) {
  const st = syncState.get();
  if (!st.on && !enable) return null;
  if (!me || (!enable && st.who !== me)) return null; // not this reader's to send
  const mark = edits;
  const res = await fetch('/api/sync', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ since: st.since, enable, prefs: carried(prefs.get()), prefsAt: st.prefsAt, saved: saved.list(), gone: st.gone }),
  });
  if (!res.ok) throw new Error(String(res.status));
  const doc = await res.json();
  lastAt = Date.now();
  if (!doc.on) { // stopped from another device: this one stops too, and keeps what it has
    syncState.set({ on: false, who: null });
    tell({ stopped: true });
    return { stopped: true };
  }
  // Something changed here while the request was out: what came back is already stale. Send again.
  if (mark !== edits) { schedule(); return {}; }
  const prefsChanged = doc.prefs ? prefs.adopt(doc.prefs, doc.prefsAt) : false;
  const over = Array.isArray(doc.over) ? doc.over : [];
  const savedChanged = saved.replace(doc.saved, over) > 0;
  syncState.set({ gone: doc.gone });
  if ((prefsChanged || savedChanged || over.length) && !quiet) tell({ prefsChanged, savedChanged, over: over.length });
  return { prefsChanged, savedChanged, over: over.length };
}

/** One visit at a time; a failed visit is simply tried again at the next change or return to the tab. */
export function syncNow(opts) {
  if (!running) running = visit(opts).catch(() => null).finally(() => { running = null; });
  return running;
}
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => { syncNow(); }, QUIET_MS);
}

export const syncOn = () => syncState.get().on;

/** Switch it on here. Resolves to what changed on this device, or throws if the server could not be reached. */
export function startSync() {
  syncState.set({ on: true, who: me, since: Date.now() });
  const mine = starting = (async () => {
    try {
      const out = await visit({ enable: true, quiet: true }); // the caller redraws
      if (!out) throw new Error('not started');
      return out;
    } catch (e) { syncState.set({ on: false, who: null }); throw e; }
    finally { if (starting === mine) starting = null; }
  })();
  return mine;
}

/** Switch it off everywhere: the server deletes its copy and the reader's other devices stop at their next visit. */
export async function stopSync() {
  // A "switch it on" still on its way is let finish first. Otherwise the two could reach the
  // server in the other order, and the copy would be made again after it was deleted.
  if (starting) await starting.catch(() => {});
  const res = await fetch('/api/sync', { method: 'DELETE' });
  if (!res.ok) throw new Error(String(res.status));
  syncState.set({ on: false, who: null });
}

/**
 * A device that has never been set up, signed in by a reader who syncs: take their settings and
 * saved stories and join in. Resolves true when that happened.
 */
export async function adoptExisting() {
  const res = await fetch('/api/sync');
  if (!res.ok) return false;
  const doc = await res.json();
  if (!me || !doc.on || !doc.prefs?.onboarded || !doc.prefs.topics?.length) return false;
  syncState.set({ on: true, who: me, since: Date.now() });
  prefs.adopt(doc.prefs, doc.prefsAt);
  saved.replace(doc.saved);
  syncState.set({ gone: doc.gone });
  lastAt = Date.now();
  return true;
}

export function watchForChanges() {
  const changed = (e) => { if (e.detail?.synced) return; edits++; if (syncOn()) schedule(); };
  window.addEventListener('de:prefs', changed);
  window.addEventListener('de:saved', changed);
  // A change made in another tab arrives as a storage event, not as one of ours. It counts as a
  // local change too, so an answer that was already on its way is not applied over it.
  window.addEventListener('storage', (e) => { if (e.key === 'de:prefs' || e.key === 'de:saved') changed({}); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && syncOn() && Date.now() - lastAt > REVISIT_MS) syncNow(); });
}
