// The centralized newsroom's intake: ingest -> cluster (dedupe) -> assess.
// Runs once for everyone; readers never trigger ingestion or clustering of their own.
// There is no demo mode: if no authorized source can be reached, the edition is empty and says so.
import { ingestAll } from './ingest.js';
import { cluster } from './cluster.js';
import { assess } from './verify.js';
import { ACTIVE_SOURCES } from './sources.js';
import { maintain, isBlocked } from './library.js';
import { refreshData } from './datadesk.js';
import { pruneImages } from './images.js';
import { LIBRARY } from './policy.js';

const state = { articles: [], assessed: [], updatedAt: 0, lastAttemptAt: 0, stale: false, report: [], refreshing: null, lastMaintenance: null };

/** Replace the current story set. Used by refresh(), by publisher removal, and by tests. */
export function setArticles(articles, now = Date.now()) {
  state.articles = articles.filter((a) => !isBlocked(a.sourceGroup));
  state.assessed = cluster(state.articles).map((c) => assess(c, now));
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
      process.env.NODE_TEST_CONTEXT ? null : refreshData({ now, blocked: isBlocked }).catch((e) => console.warn('[data desk]', e.message)),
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
    setArticles(articles, now);
  })().finally(() => { state.refreshing = null; });
  return state.refreshing;
}

/** Take a publisher's reports out of the live story set immediately (after library.removePublisher). */
export function dropPublisher() {
  setArticles(state.articles, Date.now() + 1); // re-cluster without it; the new timestamp invalidates every assembled edition
}

export const getState = () => state;

/** Why the edition is empty, in words a reader can act on. */
export function emptyReason() {
  if (!ACTIVE_SOURCES.length) return 'No authorized news sources are enabled yet.';
  if (!state.updatedAt) return 'Our news sources could not be reached. Please try again shortly.';
  return null;
}
