// The personal editor. The newsroom (pipeline + content library) produces shared stories; this
// file assembles ONE reader's daily edition from them, and the two things derived from it
// (rundown for Listen/Watch, feed for Scroll).
//
// What is personal: which stories, their order and layout, topic mix, briefing length, the intro,
// "why you're seeing this", and leaving out stories already covered. What is never personal:
// the facts and wording of a story. Assembly costs nothing; only the shared stories cost money.
import crypto from 'node:crypto';
import { getState, refresh, emptyReason } from './pipeline.js';
import { select } from './verify.js';
import { buildEdition, storiesOf } from './edition.js';
import { buildRundown } from './script.js';
import { buildFeed, clampCount, VISUAL_PREFS } from './feed.js';
import { ACTIVE_TOPICS } from './sources.js';
import { BRIEFING } from './policy.js';
import { countImpressions } from './library.js';
import { meter } from './meter.js';
import { dataFor, dataState } from './datadesk.js';

const MAX_CACHE = 300;
export const STORY_ID = /^(c[a-z0-9]{1,12}|d-[a-z]{2,16})$/;
const cache = new Map(); // key -> Promise
const GENERAL = { less: 2, balanced: 3, more: 5 }; // how many general-news front page stories

function memo(kind, key, make) {
  let p = cache.get(key);
  meter.cache(kind, !!p);
  if (!p) {
    p = make().catch((e) => { cache.delete(key); throw e; });
    cache.set(key, p);
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  }
  return p;
}

/** Validate and normalize everything a client may send. Unknown values fall back to defaults. */
export function parseProfile(params) {
  const valid = new Set(ACTIVE_TOPICS.map((t) => t.id));
  let topics = [...new Set((params.get('topics') || '').split(','))].filter((t) => valid.has(t));
  if (!topics.length) topics = ACTIVE_TOPICS.slice(0, 3).map((t) => t.id);
  const interests = [...new Set((params.get('interests') || '').split(',').map((s) => s.trim().toLowerCase().replace(/[^\p{L}\p{N} '&-]/gu, '')).filter((s) => s.length >= 3 && s.length <= 40))].slice(0, 12);
  // Object.hasOwn, not a plain lookup: "constructor" and "toString" exist on every object.
  const general = Object.hasOwn(GENERAL, params.get('general') || '') ? params.get('general') : 'balanced';
  const visual = VISUAL_PREFS.includes(params.get('visual')) ? params.get('visual') : 'balanced';
  const length = Object.hasOwn(BRIEFING, params.get('length') || '') ? params.get('length') : 'standard';
  const skip = [...new Set((params.get('skip') || '').split(',').filter((id) => STORY_ID.test(id)))].slice(0, 80).sort();
  const tz = (params.get('tz') || '').slice(0, 64);
  const data = params.get('data') !== '0'; // the daily data briefing (markets, earthquakes); on unless switched off
  return { topics, interests, general, visual, length, skip, count: clampCount(params.get('count')), tz, data };
}

/** uid: anonymous device id, used only to count active readers for cost reporting. */
export async function editionFor(profile, { uid } = {}) {
  // Nothing to show yet: wait for the first refresh, including one that is already under way
  // (otherwise everyone who arrives during start-up is told the sources could not be reached).
  const s0 = getState();
  if (!s0.updatedAt && (!s0.lastAttemptAt || s0.refreshing)) await refresh();
  const s = getState();
  const key = `e:${s.updatedAt}:${s.rev}:${dataState().updatedAt}:${s.stale}:${profile.topics.join(',')}:${profile.interests.join(',')}:${profile.general}:${profile.data}`;
  const edition = await memo('edition', key, () => buildEdition(
    select(s.assessed, { topics: profile.topics, interests: profile.interests, frontPage: GENERAL[profile.general] }),
    { id: crypto.createHash('sha256').update(key).digest('hex').slice(0, 16), generatedAt: s.updatedAt || Date.now(), stale: s.stale, notice: s.assessed.length ? null : emptyReason(), topics: profile.topics, interests: profile.interests,
      data: profile.data ? dataFor(profile.topics) : [] },
  ));
  if (uid !== undefined) { // a reader actually received this edition
    const ids = storiesOf(edition).map((x) => x.id);
    meter.edition({ uid, stories: ids.length });
    countImpressions(ids);
  }
  return edition;
}

export async function rundownFor(profile) {
  const edition = await editionFor(profile);
  return memo('rundown', `r:${edition.id}:${profile.tz}:${profile.length}:${profile.skip.join(',')}`, () => buildRundown(edition, { tz: profile.tz, length: profile.length, skip: new Set(profile.skip) }));
}

export async function feedFor(profile) {
  const edition = await editionFor(profile);
  return memo('feed', `f:${edition.id}:${profile.count}:${profile.visual}:${profile.skip.join(',')}`, () => buildFeed(edition, { count: profile.count, visual: profile.visual, skip: new Set(profile.skip) }));
}

/** Drop every assembled edition (after a correction or a publisher removal). */
export function invalidateEditions() { cache.clear(); }
