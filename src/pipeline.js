// The centralized newsroom's intake: ingest -> cluster (dedupe) -> assess.
// Runs once for everyone; readers never trigger ingestion or clustering of their own.
// There is no demo mode: if no authorized source can be reached, the edition is empty and says so.
import { ingestAll } from './ingest.js';
import { cluster } from './cluster.js';
import { assess } from './verify.js';
import { ACTIVE_SOURCES } from './sources.js';
import { maintain, isBlocked, isRemoved, removedUrls, removeStory, extendRemoval, announceLive } from './library.js';
import { refreshData, dataState, dropDataStory } from './datadesk.js';
import { pruneImages } from './images.js';
import { LIBRARY } from './policy.js';

// rev: counts every change to the story set, including editors' removals that fetch nothing new.
const state = { articles: [], assessed: [], updatedAt: 0, lastAttemptAt: 0, stale: false, rev: 0, report: [], refreshing: null, lastMaintenance: null };

/** Replace the current story set. Used by refresh(), by publisher removal, and by tests. */
export function setArticles(articles, now = Date.now()) {
  // Publishers an editor removed stay out. A story an editor took down stays down: its reports are
  // still clustered (so a later report on the same event joins them rather than starting a "new"
  // story), and then every cluster that holds one of them is dropped whole.
  const gone = removedUrls();
  state.articles = articles.filter((a) => !isBlocked(a.sourceGroup));
  state.assessed = cluster(state.articles).filter((c) => {
    const held = c.articles.some((a) => gone.has(a.url));
    if (held) extendRemoval(c.articles.map((a) => a.url)); // the reports that joined it are removed with it, for good
    return !held && !isRemoved(c.id);
  }).map((c) => assess(c, now));
  // What is published now, removals already left out (see onLive in library.js).
  announceLive(state.assessed.map((c) => c.id));
  state.rev++;
  state.updatedAt = now;
  state.lastAttemptAt = now;
  state.stale = false;
}

export async function refresh() {
  if (state.refreshing) return state.refreshing;
  state.refreshing = (async () => {
    const now = Date.now();
    state.lastAttemptAt = now;
    const [{ articles, report }] = await Promise.all([
      ingestAll({ now }),
      process.env.NODE_TEST_CONTEXT ? null : refreshData({ now, blocked: isBlocked, removed: isRemoved, live: announceLive }).catch((e) => console.warn('[data desk]', e.message)),
    ]);
    state.report = report;
    pruneImages(LIBRARY.audioRetentionDays * 86400000, now);
    // Library housekeeping: drop content from sources that are no longer licensed, and expired stories.
    state.lastMaintenance = maintain({ allowedGroups: new Set(ACTIVE_SOURCES.map((s) => s.group)), now });
    if (!articles.length) {
      // Sources unreachable: keep the last real edition (marked stale) rather than show nothing.
      if (state.updatedAt) state.stale = true;
      return;
    }
    setArticles([...articles, ...carryForward(state.articles, articles, report, now)], now);
  })().finally(() => { state.refreshing = null; });
  return state.refreshing;
}

/**
 * A feed that fails for one refresh has not retracted its reports. Without them, stories would
 * lose a source for half an hour: a confirmed story would be relabelled, rewritten, and could
 * even change its id. So the reports we already hold from a source that failed THIS time are
 * kept, for as long as they are still inside that source's own age limit.
 */
export function carryForward(previous, fresh, report, now, sources = ACTIVE_SOURCES) {
  const failed = new Set(report.filter((r) => !r.ok).map((r) => r.id));
  if (!failed.size) return [];
  const maxAge = new Map(sources.map((s) => [s.id, (s.maxAgeHours || 72) * 3600 * 1000])); // a source no longer authorized is not in this list
  const have = new Set(fresh.map((a) => a.url));
  return previous.filter((a) => failed.has(a.sourceId) && maxAge.has(a.sourceId) && now - a.publishedAt <= maxAge.get(a.sourceId) && !have.has(a.url));
}

/**
 * Take one story down everywhere, now and for later refreshes. Returns false if there is no such story.
 */
export function takeDownStory(id, now = Date.now()) {
  const live = state.assessed.find((c) => c.id === id);
  const data = dataState().stories.some((s) => s.id === id);
  // A data story keeps one id from day to day: its removal covers today's figures, not next week's.
  const had = removeStory(id, { urls: live ? live.articles.map((a) => a.url) : [], exists: data, now, until: data && !live ? now + 24 * 3600 * 1000 : null });
  if (!had) return false;
  if (data) dropDataStory(id);
  if (live) recluster(now);
  return true;
}

/**
 * Assess the reports we hold again (after an editor removed or restored something). Nothing new
 * was fetched, so the edition's "updated" time and its out-of-date notice stay as they were;
 * `rev` is what tells the personal editor to assemble editions afresh.
 */
export function recluster(now = Date.now()) {
  const { updatedAt, lastAttemptAt, stale } = state;
  setArticles(state.articles, now);
  Object.assign(state, { updatedAt: updatedAt || now, lastAttemptAt: lastAttemptAt || now, stale });
}

/** Take a publisher's reports out of the live story set immediately (after library.removePublisher). */
export function dropPublisher() {
  recluster();
}

export const getState = () => state;

/** Why the edition is empty, in words a reader can act on. */
export function emptyReason() {
  if (!ACTIVE_SOURCES.length) return 'No authorized news sources are enabled yet.';
  if (!state.updatedAt) return 'Our news sources could not be reached. Please try again shortly.';
  return null;
}
