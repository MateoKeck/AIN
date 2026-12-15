// Voice service: turns narration text into audio with OpenAI text-to-speech.
// - Audio is generated ON DEMAND (only when someone presses play) and cached on disk by
//   content hash, so each story is voiced once and reused by every reader and by Listen,
//   Watch and Scroll alike.
// - Clients can only request audio for text the server itself produced (no open TTS proxy).
// - A daily character cap bounds cost. Without a key, or over the cap, clients fall back
//   to the device's built-in voice.
import crypto from 'node:crypto';
import { readdirSync, statSync, unlinkSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { limiter } from './llm.js';
import { meter } from './meter.js';
import { DATA_DIR } from './paths.js';

const DIR = path.join(DATA_DIR, 'audio');
const MODEL = process.env.OPENAI_TTS_MODEL || 'gpt-4o-mini-tts';
const VOICE = process.env.OPENAI_TTS_VOICE || 'onyx';
const DAILY_CHAR_LIMIT = Number(process.env.TTS_DAILY_CHAR_LIMIT || 150000);
const STYLE = 'Speak as a calm, clear, trustworthy news presenter. Measured pace, neutral tone, no dramatization.';
const MAX_TEXTS = 3000;

const texts = new Map();    // id -> { text, purpose } (only text this server generated)
const inflight = new Map(); // id -> Promise<Buffer>
const limit = limiter(3);
let day = '';
let usedToday = 0;

export const ttsMode = () => (process.env.OPENAI_API_KEY ? 'openai' : 'device');
export const ttsUsage = () => ({ mode: ttsMode(), model: MODEL, voice: VOICE, usedToday, dailyLimit: DAILY_CHAR_LIMIT });

export function speechId(text) {
  return crypto.createHash('sha256').update(`${MODEL}|${VOICE}|${text}`).digest('hex').slice(0, 32);
}

/**
 * Remember narration text so its audio can be requested by id. Returns the id.
 * purpose: 'story' (shared, one per story), 'shared' (reusable links like "In Technology."),
 * or 'personal' (one reader's intro). Used only for cost reporting.
 */
export function registerSpeech(text, purpose = 'shared') {
  const id = speechId(text);
  texts.delete(id);
  texts.set(id, { text, purpose });
  if (texts.size > MAX_TEXTS) texts.delete(texts.keys().next().value);
  return id;
}

async function synthesize({ text, purpose }, file) {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; usedToday = 0; }
  if (usedToday + text.length > DAILY_CHAR_LIMIT) throw Object.assign(new Error('daily voice budget reached'), { code: 'BUDGET' });
  usedToday += text.length;
  const body = { model: MODEL, voice: VOICE, input: text, response_format: 'mp3' };
  if (MODEL.startsWith('gpt-4o')) body.instructions = STYLE;
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    signal: AbortSignal.timeout(60000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('OpenAI TTS ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 200) throw new Error('OpenAI TTS returned no audio');
  meter.tts({ purpose, chars: text.length, bytes: buf.length });
  await mkdir(DIR, { recursive: true });
  await writeFile(file + '.tmp', buf);
  await rename(file + '.tmp', file);
  return buf;
}

/** Audio for a registered id: from disk if present, otherwise synthesized once. null = not available. */
export async function audioFor(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) return null;
  const file = path.join(DIR, id + '.mp3');
  try { const buf = await readFile(file); meter.cache('audio', true); return buf; } catch { /* not cached yet */ }
  const entry = texts.get(id);
  if (!entry || ttsMode() !== 'openai') return null;
  if (inflight.has(id)) { meter.cache('audio', true); return inflight.get(id); }
  meter.cache('audio', false);
  inflight.set(id, limit(() => synthesize(entry, file)).finally(() => inflight.delete(id)));
  return inflight.get(id);
}

/** Delete one cached audio file (story removed, corrected or expired). */
export function deleteAudio(id) {
  texts.delete(id);
  if (!/^[a-f0-9]{32}$/.test(id)) return false;
  try { unlinkSync(path.join(DIR, id + '.mp3')); return true; } catch { return false; }
}

/** Delete cached audio older than maxAgeMs. It is regenerated on demand if ever needed again. */
export function pruneAudio(maxAgeMs, now = Date.now()) {
  let n = 0;
  try {
    for (const f of readdirSync(DIR)) {
      const p = path.join(DIR, f);
      if (now - statSync(p).mtimeMs > maxAgeMs) { unlinkSync(p); n++; }
    }
  } catch { /* no audio folder yet */ }
  return n;
}
