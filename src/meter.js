// Cost instrumentation. Records what generation actually costs so unit economics are measured,
// not guessed. Internal only: nothing here changes what readers get, and there is no billing.
//
// The key split is SHARED vs PERSONAL cost:
//   shared   = newsroom work done once per story (article text, narration script, narration audio)
//   personal = work done for one reader (their intro audio, their bandwidth)
// Shared cost is divided by the number of readers, which is why cost per user falls as users grow.
import crypto from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { PRICES, TARGETS } from './policy.js';

const FILE = path.join(DATA_DIR, 'metrics.json');
const KEEP_DAYS = 60;
const CHARS_PER_MINUTE = 900; // ~15 characters per second of speech; used to estimate audio minutes

const blankDay = () => ({
  llm: {},        // purpose -> { calls, inputTokens, outputTokens }
  tts: {},        // purpose -> { calls, chars, bytes }
  cache: {},      // kind -> { hit, miss }
  bytes: {},      // kind -> bytes served
  generated: [],  // unique story ids generated today
  impressions: 0, // stories delivered inside editions
  editions: 0,    // personalized editions assembled (incl. cached)
  users: [],      // hashed anonymous device ids seen today
});

let days = {};
try { days = JSON.parse(readFileSync(FILE, 'utf8')).days || {}; } catch { /* first run */ }
let timer = null;

const dayKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
function today() {
  const k = dayKey();
  if (!days[k]) {
    days[k] = blankDay();
    for (const old of Object.keys(days).sort().slice(0, -KEEP_DAYS)) delete days[old];
  }
  return days[k];
}
function touch() {
  if (timer) return;
  timer = setTimeout(flush, 5000);
  timer.unref?.();
}
export function flush() {
  clearTimeout(timer);
  timer = null;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE + '.tmp', JSON.stringify({ days }));
    renameSync(FILE + '.tmp', FILE);
  } catch (e) { console.warn('[meter] could not save metrics:', e.message); }
}
process.once('exit', () => { if (timer) flush(); }); // only write if something was recorded (read-only tools must not overwrite)

const bump = (obj, key, fields) => { const o = (obj[key] ||= {}); for (const [f, v] of Object.entries(fields)) o[f] = (o[f] || 0) + v; };

const MAX_USERS_PER_DAY = 20000;
/** Characters sent to a paid voice today, as recorded on disk (survives restarts). */
export const billedCharsToday = () => Object.values(today().tts).reduce((sum, t) => sum + (t.chars || 0), 0);

// ---- recording ----------------------------------------------------------------
export const meter = {
  llm({ purpose = 'other', inputTokens = 0, outputTokens = 0 }) { bump(today().llm, purpose, { calls: 1, inputTokens, outputTokens }); touch(); },
  tts({ purpose = 'shared', chars = 0, bytes = 0, freeChars = 0 }) { bump(today().tts, purpose, { calls: 1, chars, bytes, freeChars }); touch(); }, // chars = billed characters; freeChars = voiced locally at no cost
  cache(kind, hit) { bump(today().cache, kind, hit ? { hit: 1 } : { miss: 1 }); touch(); },
  bytes(kind, n) { if (n > 0) { bump(today().bytes, kind, { n }); touch(); } },
  generated(storyId) { const d = today(); if (!d.generated.includes(storyId)) d.generated.push(storyId); touch(); },
  edition({ uid, stories = 0 }) {
    const d = today();
    d.editions++;
    d.impressions += stories;
    // The device id is an unsigned cookie, so the list is capped: made-up ids cannot grow it (or the file) without limit.
    if (uid) { const h = crypto.createHash('sha256').update(String(uid)).digest('hex').slice(0, 12); if (d.users.length < MAX_USERS_PER_DAY && !d.users.includes(h)) d.users.push(h); }
    touch();
  },
};

// ---- reporting ----------------------------------------------------------------
function dirBytes(dir) {
  let total = 0;
  try { for (const e of readdirSync(dir, { withFileTypes: true })) total += e.isDirectory() ? dirBytes(path.join(dir, e.name)) : statSync(path.join(dir, e.name)).size; } catch { /* missing */ }
  return total;
}
const usd = (n) => Math.round(n * 1e6) / 1e6;
const rate = (c) => { const n = (c?.hit || 0) + (c?.miss || 0); return n ? Math.round(((c.hit || 0) / n) * 1000) / 10 : null; };

export function report({ window = 30, now = Date.now() } = {}) {
  const keys = Object.keys(days).sort().slice(-window);
  const sum = blankDay();
  const users = new Set();
  const generated = new Set();
  for (const k of keys) {
    const d = days[k];
    for (const [p, v] of Object.entries(d.llm || {})) bump(sum.llm, p, v);
    for (const [p, v] of Object.entries(d.tts || {})) bump(sum.tts, p, v);
    for (const [p, v] of Object.entries(d.cache || {})) bump(sum.cache, p, v);
    for (const [p, v] of Object.entries(d.bytes || {})) bump(sum.bytes, p, v);
    sum.impressions += d.impressions || 0;
    sum.editions += d.editions || 0;
    (d.users || []).forEach((u) => users.add(k + u)); // user-days
    (d.generated || []).forEach((g) => generated.add(g));
  }
  const llmCost = (v) => ((v.inputTokens || 0) * PRICES.llmInputPerMTok + (v.outputTokens || 0) * PRICES.llmOutputPerMTok) / 1e6;
  const ttsMinutes = (v) => (v.chars || 0) / CHARS_PER_MINUTE;
  const ttsCost = (v) => ttsMinutes(v) * PRICES.ttsPerMinute;
  const all = (obj, fn) => Object.values(obj).reduce((s, v) => s + fn(v), 0);

  const text = all(sum.llm, llmCost);
  const audio = all(sum.tts, ttsCost);
  const storageBytes = dirBytes(DATA_DIR);
  const storage = (storageBytes / 1e9) * PRICES.storagePerGBMonth * (keys.length / 30);
  const servedBytes = all(sum.bytes, (v) => v.n || 0);
  const bandwidth = (servedBytes / 1e9) * PRICES.bandwidthPerGB;
  const video = 0; // broadcast and clips are rendered in the viewer's browser: no server rendering cost
  const total = text + audio + storage + bandwidth + video;

  // Shared (newsroom) vs personal (per reader).
  const personalAudio = ttsCost(sum.tts.personal || {});
  const personalText = llmCost(sum.llm.personal || {});
  const personal = personalAudio + personalText + bandwidth;
  const shared = total - personal;
  const dayCount = Math.max(1, keys.length);
  const userDays = users.size;
  const sharedPerDay = shared / dayCount;
  const personalPerUserDay = userDays ? personal / userDays : 0;
  const project = (n) => usd((sharedPerDay * 30) / n + personalPerUserDay * 30);

  const stories = generated.size;
  const storyCost = llmCost(sum.llm.story || {}) + llmCost(sum.llm.narration || {}) + ttsCost(sum.tts.story || {});
  const audioShare = total ? audio / total : 0;
  const opportunities = [
    audioShare > 0.5 && 'Audio is over half of spend. Options: keep AI voice for premium and use the device voice for free users; shorten narration; voice only stories that are actually played (already on demand).',
    rate(sum.cache.story) !== null && rate(sum.cache.story) < 80 && 'Story text cache hit rate is under 80%. Check whether stories are being regenerated for minor source changes (see materialOf in library.js).',
    (sum.llm.story?.calls || 0) > 0 && 'Text: summaries could move to a smaller model (set ANTHROPIC_MODEL) with the same number-grounding check; measure rejection rate first.',
    (sum.llm.story?.calls || 0) > 0 && 'Text: enable prompt caching for the fixed instruction block, or batch overnight generation at batch rates.',
    'Personal intros are short but unique per reader. Assemble them from cached phrase audio (date, counts, topics) to make them free.',
    'Serve audio from a CDN with long cache lifetimes; audio files are immutable and identical for every reader.',
    'Pre-generate only the top stories per topic each morning; leave the long tail on demand.',
  ].filter(Boolean);

  return {
    window: { days: keys.length, from: keys[0] || null, to: keys.at(-1) || null },
    prices: { ...PRICES, note: 'Provisional list prices. Verify against your invoices.' },
    usage: {
      llm: { calls: all(sum.llm, (v) => v.calls || 0), inputTokens: all(sum.llm, (v) => v.inputTokens || 0), outputTokens: all(sum.llm, (v) => v.outputTokens || 0), byPurpose: sum.llm },
      audio: { calls: all(sum.tts, (v) => v.calls || 0), characters: all(sum.tts, (v) => v.chars || 0), minutes: Math.round(all(sum.tts, ttsMinutes) * 10) / 10, byPurpose: sum.tts },
      video: { renderMinutes: 0, note: 'Rendered in the browser from story data and narration; no generative video.' },
      storageBytes, servedBytes,
    },
    cost: { text: usd(text), audio: usd(audio), video, storage: usd(storage), bandwidth: usd(bandwidth), total: usd(total), shared: usd(shared), personal: usd(personal) },
    cacheHitRatePct: Object.fromEntries(Object.entries(sum.cache).map(([k, v]) => [k, rate(v)])),
    reuse: {
      uniqueStoriesGenerated: stories,
      storyImpressions: sum.impressions,
      impressionsPerGeneratedStory: stories ? Math.round((sum.impressions / stories) * 10) / 10 : null,
      editionsAssembled: sum.editions,
    },
    unit: {
      costPerStory: stories ? usd(storyCost / stories) : null,
      activeUserDays: userDays,
      costPerDailyEdition: userDays ? usd(total / userDays) : null,
      estMonthlyCostPerActiveUser: userDays ? usd((total / userDays) * 30) : null,
      sharedCostPerDay: usd(sharedPerDay),
      personalCostPerUserDay: usd(personalPerUserDay),
    },
    // What a reader costs per month at different audience sizes, from the measured split above.
    projection: userDays || shared ? { users100: project(100), users1k: project(1000), users10k: project(10000), users100k: project(100000) } : null,
    targets: { ...TARGETS, note: 'Provisional engineering targets, excluding content licensing.' },
    opportunities,
  };
}

/** Test helper: start from empty metrics. */
export function resetMeter() { days = {}; }
