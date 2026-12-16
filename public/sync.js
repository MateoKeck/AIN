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

/** fn({ prefsChanged, savedChanged, stopped }) after each visit that changed something here. */
export function onSynced(fn) { listeners.push(fn); }
const tell = (what) => { for (const fn of listeners) { try { fn(what); } catch { /* a listener's problem */ } } };

async function visit({ enable = false, quiet = false } = {}) {
  const st = syncState.get();
  if (!st.on && !enable) return null;
  const mark = edits;
  const res = await fetch('/api/sync', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ since: st.since, enable, prefs: carried(prefs.get()), prefsAt: st.prefsAt, saved: saved.list(), gone: st.gone }),
  });
  if (!res.ok) throw new Error(String(res.status));
  const doc = await res.json();
  lastAt = Date.now();
  if (!doc.on) { // stopped from another device: this one stops too, and keeps what it has
    syncState.set({ on: false });
    tell({ stopped: true });
    return { stopped: true };
  }
  // Something changed here while the request was out: what came back is already stale. Send again.
  if (mark !== edits) { schedule(); return {}; }
  const prefsChanged = doc.prefs ? prefs.adopt(doc.prefs, doc.prefsAt) : false;
  const savedChanged = saved.replace(doc.saved) > 0;
  syncState.set({ gone: doc.gone });
  if ((prefsChanged || savedChanged) && !quiet) tell({ prefsChanged, savedChanged });
  return { prefsChanged, savedChanged };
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
export async function startSync() {
  syncState.set({ on: true, since: Date.now() });
  try {
    const out = await visit({ enable: true, quiet: true }); // the caller redraws
    if (!out) throw new Error('not started');
    return out;
  } catch (e) { syncState.set({ on: false }); throw e; }
}

/** Switch it off everywhere: the server deletes its copy and the reader's other devices stop at their next visit. */
export async function stopSync() {
  const res = await fetch('/api/sync', { method: 'DELETE' });
  if (!res.ok) throw new Error(String(res.status));
  syncState.set({ on: false });
}

/**
 * A device that has never been set up, signed in by a reader who syncs: take their settings and
 * saved stories and join in. Resolves true when that happened.
 */
export async function adoptExisting() {
  const res = await fetch('/api/sync');
  if (!res.ok) return false;
  const doc = await res.json();
  if (!doc.on || !doc.prefs?.onboarded || !doc.prefs.topics?.length) return false;
  syncState.set({ on: true, since: Date.now() });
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
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && syncOn() && Date.now() - lastAt > REVISIT_MS) syncNow(); });
}
