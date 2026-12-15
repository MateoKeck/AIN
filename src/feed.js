// Scroll: a FINITE feed built from the same edition as Read, Listen and Watch.
// No separate ingestion, ranking or personalization: this file only decides (a) which of the
// edition's stories go in, in what order, and (b) which format suits each story.
// Ordering uses editorial importance. Nothing here looks at clicks, watch time or engagement.
import { POLICY } from './policy.js';
import { storySegment } from './script.js';

const F = POLICY.feed;
export const clampCount = (n) => Math.min(F.maxCount, Math.max(F.minCount, Math.round(Number(n) || F.defaultCount)));
export const VISUAL_PREFS = Object.keys(F.videoShare);

/** Pick the feed's stories: general news first, then the reader's sections interleaved so no topic dominates. */
export function pickStories(edition, count, skip = new Set()) {
  const fresh = (s) => s && !skip.has(s.id); // leave out what the reader already covered elsewhere
  // General news first, then the day's data briefing, then the reader's sections.
  const picks = [...edition.front, ...edition.developing, ...(edition.data || [])].filter(fresh);
  for (let round = 0; picks.length < count; round++) {
    const row = edition.sections.map((sec) => sec.stories.filter(fresh)[round]).filter(Boolean);
    if (!row.length) break;
    picks.push(...row);
  }
  return picks.slice(0, count);
}

/**
 * Choose a format per story. Rules, in order:
 *  chart / map - data stories are always shown as their chart or map (that IS the story)
 *  photo       - only if we hold imagery we are licensed to show
 *  video       - the lead story and major stories, while the reader's video share allows
 *  numbers     - stories whose key facts are figures
 *  written     - everything else, and the fallback whenever a richer format is unavailable
 */
export function chooseFormats(stories, { visual = 'balanced' } = {}) {
  const share = F.videoShare[visual] ?? F.videoShare.balanced;
  let videoLeft = Math.floor(stories.length * share);
  const textOnly = visual === 'text';
  return stories.map((story, i) => {
    const v = story.media?.visual?.type;
    // "Mostly reading" means no graphics at all: data stories then fall through to a written card.
    if (!textOnly && v === 'chart') return { story, format: 'chart', why: 'Best shown as a chart' };
    if (!textOnly && v === 'map') return { story, format: 'map', why: 'Best shown on a map' };
    if (videoLeft > 0 && (i === 0 || story.major)) { videoLeft--; return { story, format: 'video', why: i === 0 ? 'Today’s top story' : 'A major story' }; }
    if (story.media?.image && !textOnly) return { story, format: 'photo', why: 'Licensed imagery is available for this story' };
    if (!textOnly && story.media?.numbers?.length) return { story, format: 'numbers', why: 'The key facts are figures' };
    return { story, format: 'written', why: 'Best told in words' };
  });
}

export async function buildFeed(edition, { count, visual, skip } = {}) {
  const n = clampCount(count);
  const chosen = chooseFormats(pickStories(edition, n, skip), { visual });
  const cards = await Promise.all(chosen.map(async ({ story, format, why }) => {
    if (format === 'video') {
      // Reuse the exact narration segment (and cached audio) that Listen and Watch use.
      try {
        const clip = await storySegment(story);
        if (clip.seconds >= F.clipSeconds[0] && clip.seconds <= F.clipSeconds[1]) return { storyId: story.id, format, why, clip };
      } catch { /* fall through to a written card */ }
      return { storyId: story.id, format: 'written', why: 'Video unavailable for this story' };
    }
    return { storyId: story.id, format, why };
  }));
  const stories = Object.fromEntries(chosen.map(({ story }) => [story.id, story]));
  const seconds = cards.reduce((s, c) => s + (c.clip ? c.clip.seconds : F.readSecondsPerCard), 0);
  return { editionId: edition.id, generatedAt: edition.generatedAt, count: cards.length, seconds, cards, stories, finite: true };
}
