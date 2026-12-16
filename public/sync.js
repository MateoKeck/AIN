// Opt-in: this reader's settings and saved stories, kept the same on all their devices.
// Off until switched on in Settings. What is read, heard or watched is never sent: only the
// settings and the saved list. The server side, and how two devices are reconciled, is
// src/sync.js; this file is one device's part: send what it has, take back the agreed result.
import { prefs, saved, syncState, carried, SAVED_MAX } from './store.js';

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

// One request carries at most this much, so a long list can never make a request the server
// refuses: the newest stories go, as many as the server keeps and as fit in SEND_BYTES (the
// server takes 400 KB in all). The rest are not sent and stay on this device; they are only
// named (`held`: id and the server's stamp on the text), so an editor's removal still reaches them. If there are
// more of those than one request names, each visit names the next HELD_MAX, starting at `from`
// and going round, so every one of them is checked in turn.
const SEND_BYTES = 300000;
const HELD_MAX = 1000;
const GONE_MAX = 600;
const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length + 1;
export function outgoing(list = saved.list(), from = 0) {
  const send = [];
  const rest = [];
  let room = SEND_BYTES;
  for (const s of list) { // newest first
    const size = bytes(s);
    if (send.length < SAVED_MAX && size <= room) { send.push(s); room -= size; }
    else rest.push([s.id, s.asOf || 0]);
  }
  if (rest.length <= HELD_MAX) return { send, held: rest, next: 0 };
  const start = ((Number.isInteger(from) ? from : 0) % rest.length + rest.length) % rest.length;
  const held = Array.from({ length: HELD_MAX }, (_, i) => rest[(start + i) % rest.length]);
  return { send, held, next: (start + HELD_MAX) % rest.length };
}
const newestGone = (gone = {}) => Object.fromEntries(Object.entries(gone).sort((a, b) => b[1] - a[1]).slice(0, GONE_MAX));
// Every request says whose copy it means. If someone else has signed in on this browser since
// this page was opened, the cookie is theirs now, and the server refuses (409) rather than
// read, change or delete their copy with what was meant for another reader's.
const asMe = (headers = {}) => ({ ...headers, 'x-aina-reader': me || '' });
/** The server says this page belongs to a different reader than the one now signed in: sync stops here, nothing is sent again. */
function notMine(quiet) {
  syncState.set({ on: false, who: null, since: 0 });
  if (!quiet) tell({ stopped: true, other: true });
  return { stopped: true, other: true };
}

async function visit({ enable = false, quiet = false } = {}) {
  const st = syncState.get();
  if (!st.on && !enable) return null;
  if (!me || (!enable && st.who !== me)) return null; // not this reader's to send
  const mark = edits;
  const out = outgoing(saved.list(), st.heldFrom);
  const res = await fetch('/api/sync', {
    method: 'POST', headers: asMe({ 'content-type': 'application/json' }),
    body: JSON.stringify({ since: st.since, enable, prefs: carried(prefs.get()), prefsAt: st.prefsAt, saved: out.send, held: out.held, gone: newestGone(st.gone) }),
  });
  if (res.status === 409) return notMine(quiet);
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
  const savedChanged = saved.replace(doc.saved, doc.gone, Array.isArray(doc.withdrawn) ? doc.withdrawn : []) > 0;
  syncState.set({ gone: doc.gone, heldFrom: out.next });
  // What is on this device and not in the copy: worked out here, from what is actually kept,
  // so it holds whatever the reason (no room, not sent, not accepted).
  const kept = new Set(doc.saved.map((s) => s.id));
  const over = saved.list().filter((s) => !kept.has(s.id)).length;
  if ((prefsChanged || savedChanged || over) && !quiet) tell({ prefsChanged, savedChanged, over });
  return { prefsChanged, savedChanged, over };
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
      if (out.other) throw Object.assign(new Error('another reader is signed in'), { other: true });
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
  const res = await fetch('/api/sync', { method: 'DELETE', headers: asMe() });
  // Not this reader's copy to delete: this device stops, and the other reader's copy is untouched.
  if (res.status !== 409 && !res.ok) throw new Error(String(res.status));
  syncState.set({ on: false, who: null });
  return { other: res.status === 409 };
}

/**
 * A device that has never been set up, signed in by a reader who syncs: take their settings and
 * saved stories and join in. Resolves true when that happened.
 */
export async function adoptExisting() {
  const res = await fetch('/api/sync', { headers: asMe() });
  if (!res.ok) return false;
  const doc = await res.json();
  if (!me || !doc.on || !doc.prefs?.onboarded || !doc.prefs.topics?.length) return false;
  syncState.set({ on: true, who: me, since: Date.now() });
  prefs.adopt(doc.prefs, doc.prefsAt);
  saved.replace(doc.saved, doc.gone, Array.isArray(doc.withdrawn) ? doc.withdrawn : []);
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
