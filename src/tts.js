// Voice service: turns narration text into audio files.
//
// Providers (TTS_PROVIDER, default "auto"):
//   openai      - OpenAI text-to-speech (needs OPENAI_API_KEY). Production voice.
//   elevenlabs  - ElevenLabs text-to-speech (needs ELEVENLABS_API_KEY). Production voice.
//   macos       - the Mac's built-in `say` voice. Free and instant, for DEVELOPMENT ONLY:
//                 Apple's licence limits system voices to personal, non-commercial use.
//   device      - no server audio; the reader's own device speaks the text.
//   auto        - openai if a key is set, else elevenlabs, else macos on a Mac, else device.
//
// - Audio is generated ON DEMAND (only when someone presses play) and cached on disk by
//   content hash, so each story is voiced once and reused by every reader and by Listen,
//   Watch and Scroll alike.
// - Clients can only request audio for text the server itself produced (no open TTS proxy).
// - A daily character cap bounds paid usage. Over the cap, clients fall back to the device voice.
// - Each file's real duration is recorded, so captions, the broadcast and exported video stay in sync.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { limiter } from './llm.js';
import { meter, billedCharsToday } from './meter.js';
import { DATA_DIR } from './paths.js';

const run = promisify(execFile);
const DIR = path.join(DATA_DIR, 'audio');
const DAILY_CHAR_LIMIT = Number(process.env.TTS_DAILY_CHAR_LIMIT || 150000);
const STYLE = 'Speak as a calm, clear, trustworthy news presenter. Measured pace, neutral tone, no dramatization.';
const MAX_TEXTS = 3000;
const PCM_RATE = 22050; // macOS voice is rendered as 16-bit mono PCM at this rate, then encoded to AAC

const PROVIDERS = {
  openai: { ext: 'mp3', mime: 'audio/mpeg', paid: true, label: 'OpenAI voice', model: () => process.env.OPENAI_TTS_MODEL || 'gpt-4o-mini-tts', voice: () => process.env.OPENAI_TTS_VOICE || 'onyx' },
  elevenlabs: { ext: 'mp3', mime: 'audio/mpeg', paid: true, label: 'ElevenLabs voice', model: () => process.env.ELEVENLABS_MODEL || 'eleven_turbo_v2_5', voice: () => process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb' },
  macos: { ext: 'm4a', mime: 'audio/mp4', paid: false, label: 'Mac system voice (development only)', model: () => 'say', voice: () => process.env.MACOS_TTS_VOICE || 'Samantha' },
  device: { ext: null, mime: null, paid: false, label: 'Your device’s voice', model: () => null, voice: () => null },
};
export const AUDIO_MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4' };

/** Which provider is in use. Tests default to "device" so they never shell out or call an API. */
export function ttsMode() {
  const want = (process.env.TTS_PROVIDER || 'auto').toLowerCase();
  if (want !== 'auto') {
    if (want === 'openai' && !process.env.OPENAI_API_KEY) return 'device';
    if (want === 'elevenlabs' && !process.env.ELEVENLABS_API_KEY) return 'device';
    if (want === 'macos' && process.platform !== 'darwin') return 'device';
    return PROVIDERS[want] ? want : 'device';
  }
  if (process.env.OPENAI_API_KEY) return 'openai';
  if (process.env.ELEVENLABS_API_KEY) return 'elevenlabs';
  if (process.platform === 'darwin' && !process.env.NODE_TEST_CONTEXT && existsSync('/usr/bin/say') && existsSync('/usr/bin/afconvert')) return 'macos';
  return 'device';
}
const provider = () => PROVIDERS[ttsMode()];
/** The kind of file the voice in use makes ('mp3', 'm4a'), or null when the reader's device does the speaking. */
export const voiceExt = () => provider().ext;

const texts = new Map();     // id -> { text, purpose } (only text this server generated)
const inflight = new Map();  // id -> Promise<Buffer>
const durations = new Map(); // id -> seconds (real, measured)
const limitPaid = limiter(3);
const limitLocal = limiter(2);
let day = '';
let usedToday = 0;

// Real durations of everything already on disk (so a restart keeps timing exact).
try { for (const [id, sec] of Object.entries(JSON.parse(readFileSync(path.join(DIR, 'durations.json'), 'utf8')))) durations.set(id, sec); } catch { /* none yet */ }
let durTimer = null;
/** Written whole to a side file and renamed into place, so a crash mid-write cannot leave half a file. */
function writeDurations() {
  clearTimeout(durTimer);
  durTimer = null;
  const file = path.join(DIR, 'durations.json');
  try { mkdirSync(DIR, { recursive: true }); writeFileSync(file + '.tmp', JSON.stringify(Object.fromEntries(durations))); renameSync(file + '.tmp', file); } catch { /* best effort */ }
}
function saveDurations() {
  if (durTimer) return;
  durTimer = setTimeout(writeDurations, 1500);
  durTimer.unref?.();
}
process.once('exit', () => { if (durTimer) writeDurations(); });

export const ttsUsage = () => ({ mode: ttsMode(), label: provider().label, model: provider().model(), voice: provider().voice(), paid: provider().paid, usedToday, dailyLimit: DAILY_CHAR_LIMIT });

export function speechId(text) {
  const p = provider();
  return crypto.createHash('sha256').update(`${ttsMode() === 'device' ? 'openai' : ttsMode()}|${p.model() || PROVIDERS.openai.model()}|${p.voice() || PROVIDERS.openai.voice()}|${text}`).digest('hex').slice(0, 32);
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

/** URL a client should play for a registered id, or null when the device must speak it. */
export function audioUrlFor(id) {
  const p = provider();
  return p.ext ? `/api/audio/${id}.${p.ext}` : null;
}
/** Measured length of a voiced segment in seconds, if it has been voiced. */
export const durationOf = (id) => durations.get(id) ?? null;

// ---- providers ---------------------------------------------------------------------
function spend(text) {
  const today = new Date().toISOString().slice(0, 10);
  // The day's count starts from what the usage file already records, so a restart (or a crash
  // loop) cannot hand out a fresh daily allowance.
  if (today !== day) { day = today; usedToday = billedCharsToday(); }
  if (usedToday + text.length > DAILY_CHAR_LIMIT) throw Object.assign(new Error('daily voice budget reached'), { code: 'BUDGET' });
  usedToday += text.length;
}

async function openaiSpeech(text) {
  const p = PROVIDERS.openai;
  const body = { model: p.model(), voice: p.voice(), input: text, response_format: 'mp3' };
  if (p.model().startsWith('gpt-4o')) body.instructions = STYLE;
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    signal: AbortSignal.timeout(60000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('OpenAI TTS ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

async function elevenlabsSpeech(text) {
  const p = PROVIDERS.elevenlabs;
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(p.voice())}?output_format=mp3_44100_128`, {
    method: 'POST',
    signal: AbortSignal.timeout(60000),
    headers: { 'content-type': 'application/json', 'xi-api-key': process.env.ELEVENLABS_API_KEY },
    body: JSON.stringify({ text, model_id: p.model() }),
  });
  if (!res.ok) throw new Error('ElevenLabs TTS ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

/** Make the text easier for a basic synthesizer to say naturally. */
export function forSystemVoice(text) {
  return text
    .replace(/\[\[|\]\]/g, ' ') // "[[ ]]" is how `say` takes embedded commands: text from a feed must never reach it as one
    .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/\bU\.S\./g, 'U S').replace(/\bU\.K\./g, 'U K').replace(/\bE\.U\./g, 'E U')
    .replace(/(\d)%/g, '$1 percent')
    .replace(/\s[–—]\s/g, ', ')
    .replace(/…/g, '.');
}

/** Render with the Mac's voice to PCM. Returns { pcm: Buffer (16-bit LE mono @ PCM_RATE) }. */
async function macosPcm(text) {
  const tmp = path.join(os.tmpdir(), 'aina-tts-' + crypto.randomBytes(8).toString('hex'));
  await mkdir(tmp, { recursive: true });
  try {
    await writeFile(path.join(tmp, 'in.txt'), forSystemVoice(text));
    const args = ['-v', PROVIDERS.macos.voice(), '-r', process.env.MACOS_TTS_RATE || '176', '-f', path.join(tmp, 'in.txt'), '-o', path.join(tmp, 'out.wav'), `--data-format=LEI16@${PCM_RATE}`];
    await run('/usr/bin/say', args, { timeout: 120000 });
    const wav = await readFile(path.join(tmp, 'out.wav'));
    return wavData(wav);
  } finally { rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}

/** The raw sample bytes of a WAV file (finds the "data" chunk; ignores any other chunks). */
export function wavData(wav) {
  let off = 12;
  while (off + 8 <= wav.length) {
    const id = wav.toString('ascii', off, off + 4);
    const size = wav.readUInt32LE(off + 4);
    if (id === 'data') return wav.subarray(off + 8, Math.min(wav.length, off + 8 + size));
    off += 8 + size + (size % 2);
  }
  return Buffer.alloc(0);
}

export function wavFile(pcm, rate = PCM_RATE) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Encode PCM to AAC in an .m4a container with the Mac's own encoder. */
async function encodeM4a(pcm, outFile) {
  const tmpWav = outFile + '.wav';
  await writeFile(tmpWav, wavFile(pcm));
  try { await run('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '64000', tmpWav, outFile + '.tmp.m4a'], { timeout: 120000 }); }
  finally { rm(tmpWav, { force: true }).catch(() => {}); }
  await rename(outFile + '.tmp.m4a', outFile);
  return readFile(outFile);
}

const pcmSeconds = (pcm) => pcm.length / (PCM_RATE * 2);
/** Length of a constant-bitrate-ish MP3 by its frame headers (good to a few milliseconds). */
export function mp3Seconds(buf) {
  const BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const RATES = [44100, 48000, 32000];
  let off = 0, seconds = 0;
  if (buf.length > 10 && buf.toString('ascii', 0, 3) === 'ID3') off = 10 + ((buf[6] & 0x7f) << 21 | (buf[7] & 0x7f) << 14 | (buf[8] & 0x7f) << 7 | (buf[9] & 0x7f));
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff || (buf[off + 1] & 0xe0) !== 0xe0) { off++; continue; }
    const version = (buf[off + 1] >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
    const layer = (buf[off + 1] >> 1) & 3;   // 1 = Layer III
    const br = buf[off + 2] >> 4, sr = (buf[off + 2] >> 2) & 3, pad = (buf[off + 2] >> 1) & 1;
    if (layer !== 1 || br === 0 || br === 15 || sr === 3 || version === 1) { off++; continue; }
    const mpeg1 = version === 3;
    const rate = RATES[sr] / (mpeg1 ? 1 : version === 2 ? 2 : 4);
    const kbps = mpeg1 ? BITRATES[br] : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160][br];
    const samples = mpeg1 ? 1152 : 576;
    const size = Math.floor((samples / 8) * kbps * 1000 / rate) + pad;
    if (size < 24) { off++; continue; }
    seconds += samples / rate;
    off += size;
  }
  return seconds;
}

async function synthesize({ text, purpose }, id) {
  const mode = ttsMode();
  const p = PROVIDERS[mode];
  const file = path.join(DIR, `${id}.${p.ext}`);
  await mkdir(DIR, { recursive: true });
  let buf, seconds;
  if (mode === 'macos') {
    const pcm = await macosPcm(text);
    if (pcm.length < 2000) throw new Error('system voice returned no audio');
    seconds = pcmSeconds(pcm);
    buf = await encodeM4a(pcm, file);
  } else {
    spend(text);
    buf = mode === 'openai' ? await openaiSpeech(text) : await elevenlabsSpeech(text);
    if (buf.length < 200) throw new Error('voice service returned no audio');
    seconds = mp3Seconds(buf) || null;
    await writeFile(file + '.tmp', buf);
    await rename(file + '.tmp', file);
  }
  if (seconds) { durations.set(id, Math.round(seconds * 100) / 100); saveDurations(); }
  meter.tts({ purpose, chars: p.paid ? text.length : 0, bytes: buf.length, freeChars: p.paid ? 0 : text.length });
  return buf;
}

const ID_RE = /^[a-f0-9]{32}$/;

/** Audio for a registered id: from disk if present, otherwise synthesized once. null = not available. */
export async function audioFor(id, ext) {
  if (!ID_RE.test(id)) return null;
  const p = provider();
  const wantExt = ext || p.ext;
  if (!wantExt || !AUDIO_MIME[wantExt]) return null;
  try { const buf = await readFile(path.join(DIR, `${id}.${wantExt}`)); meter.cache('audio', true); return buf; } catch { /* not cached yet */ }
  const entry = texts.get(id);
  if (!entry || !p.ext || wantExt !== p.ext) return null;
  if (inflight.has(id)) { meter.cache('audio', true); return inflight.get(id); }
  meter.cache('audio', false);
  const limit = p.paid ? limitPaid : limitLocal;
  inflight.set(id, limit(() => synthesize(entry, id)).finally(() => inflight.delete(id)));
  return inflight.get(id);
}

// ---- whole-episode files ------------------------------------------------------------
/** The name a whole-episode file is kept under: the voice and the exact parts, in order. */
export const episodeKey = (segments, mode = ttsMode()) => crypto.createHash('sha256').update(mode + '|' + segments.map((s) => s.id).join(',')).digest('hex').slice(0, 32);
/** True while a voiced part is still on disk. It is deleted when its story is corrected, removed or expires. */
export function segmentVoiced(id) {
  const p = provider();
  return !!p.ext && ID_RE.test(id) && existsSync(path.join(DIR, `${id}.${p.ext}`));
}
function dropEpisode(key) {
  for (const ext of [...Object.keys(AUDIO_MIME), 'json']) { try { unlinkSync(path.join(DIR, `ep-${key}.${ext}`)); } catch { /* not there */ } }
}
// When each part was last withdrawn, on a counter rather than the wall clock, so "after this
// episode started" is exact even within one millisecond.
let clock = 0;
const withdrawnAt = new Map(); // segment id -> counter value
const withdrawnSince = (id, since) => (withdrawnAt.get(id) || 0) > since;
/** Delete every whole-episode file that contains any of these parts, so a withdrawn story is not served inside one. */
function dropEpisodesWith(gone) {
  let names = [];
  try { names = readdirSync(DIR).filter((f) => /^ep-[a-f0-9]{32}\.json$/.test(f)); } catch { return; }
  for (const name of names) {
    let ids = null;
    try { ids = JSON.parse(readFileSync(path.join(DIR, name), 'utf8')).ids; } catch { /* unreadable: treated like one made before parts were recorded */ }
    // A file made before its parts were recorded cannot be shown to be free of this one.
    if (!Array.isArray(ids) || ids.some((id) => gone.has(id))) dropEpisode(name.slice(3, 35));
  }
}

/**
 * One continuous audio file for a list of segments (the downloadable podcast episode).
 * Built from the same per-segment audio the player uses, so nothing is voiced twice.
 * Returns { buf, ext, mime, seconds, chapters: [{ start, title }] } or null if no server voice.
 */
export async function episodeFor(segments, gapSeconds = 0.45) {
  const mode = ttsMode();
  const p = PROVIDERS[mode];
  if (!p.ext || !segments.length) return null;
  const key = episodeKey(segments, mode);
  const file = path.join(DIR, `ep-${key}.${p.ext}`);
  const metaFile = path.join(DIR, `ep-${key}.json`);
  try {
    const [buf, meta] = await Promise.all([readFile(file), readFile(metaFile, 'utf8')]);
    const { seconds, chapters } = JSON.parse(meta);
    return { buf, ext: p.ext, mime: p.mime, seconds, chapters };
  } catch { /* build it */ }
  if (inflight.has('ep-' + key)) return inflight.get('ep-' + key);
  const startedAt = ++clock;
  const job = (async () => {
    const chapters = [];
    let seconds = 0;
    let buf;
    if (mode === 'macos') {
      // Decode each cached segment back to PCM, join with short pauses, encode once.
      const gap = Buffer.alloc(Math.round(gapSeconds * PCM_RATE) * 2);
      const parts = [];
      for (const seg of segments) {
        const audio = await audioFor(seg.id);
        if (!audio) throw new Error('segment audio unavailable');
        // Shared segments (bridges, the outro) have the same id in every reader's rundown, so two
        // episodes built at once must not decode into one file.
        const wavPath = path.join(DIR, `${seg.id}.${crypto.randomUUID()}.dec.wav`);
        let pcm;
        try {
          await run('/usr/bin/afconvert', ['-f', 'WAVE', '-d', `LEI16@${PCM_RATE}`, path.join(DIR, `${seg.id}.m4a`), wavPath], { timeout: 60000 });
          pcm = wavData(await readFile(wavPath));
        } finally {
          await rm(wavPath, { force: true }).catch(() => {});
        }
        chapters.push({ start: Math.round(seconds * 10) / 10, title: seg.title || '', storyId: seg.storyId || null });
        parts.push(pcm, gap);
        seconds += pcmSeconds(pcm) + gapSeconds;
      }
      buf = await encodeM4a(Buffer.concat(parts), file);
    } else {
      // MP3 frames can be joined directly; players treat the result as one stream.
      const parts = [];
      for (const seg of segments) {
        const audio = await audioFor(seg.id);
        if (!audio) throw new Error('segment audio unavailable');
        chapters.push({ start: Math.round(seconds * 10) / 10, title: seg.title || '', storyId: seg.storyId || null });
        parts.push(stripId3(audio));
        seconds += durationOf(seg.id) || mp3Seconds(audio) || seg.seconds;
      }
      buf = Buffer.concat(parts);
      await writeFile(file + '.tmp', buf);
      await rename(file + '.tmp', file);
    }
    const meta = { seconds: Math.round(seconds * 10) / 10, chapters };
    // `ids` is kept beside the timings so the file can be found again when one of its parts is withdrawn.
    await writeFile(metaFile, JSON.stringify({ ...meta, ids: segments.map((s) => s.id) }));
    // A part was withdrawn (a story corrected or removed) while this was being put together:
    // the finished file would carry it, so it is not kept and not served.
    if (segments.some((s) => withdrawnSince(s.id, startedAt))) {
      dropEpisode(key);
      throw new Error('segment audio unavailable');
    }
    pruneEpisodes();
    return { buf, ext: p.ext, mime: p.mime, ...meta };
  })().finally(() => inflight.delete('ep-' + key));
  inflight.set('ep-' + key, job);
  return job;
}

const MAX_EPISODES = Math.max(4, Number(process.env.EPISODE_FILES_KEPT || 40));
/**
 * Episode files are one per combination of stories, so every reader with different settings makes
 * a new one. Only the most recent are kept; an older one is simply rebuilt from the cached
 * per-story audio if someone asks for it again.
 */
export function pruneEpisodes(keep = MAX_EPISODES) {
  let n = 0;
  try {
    const eps = readdirSync(DIR).filter((f) => /^ep-[a-f0-9]{32}\.(mp3|m4a)$/.test(f)).map((f) => ({ f, t: statSync(path.join(DIR, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { f } of eps.slice(keep)) {
      for (const name of [f, f.replace(/\.(mp3|m4a)$/, '.json')]) { try { unlinkSync(path.join(DIR, name)); } catch { /* already gone */ } }
      n++;
    }
  } catch { /* no audio folder yet */ }
  return n;
}

function stripId3(buf) {
  if (buf.length > 10 && buf.toString('ascii', 0, 3) === 'ID3') return buf.subarray(10 + ((buf[6] & 0x7f) << 21 | (buf[7] & 0x7f) << 14 | (buf[8] & 0x7f) << 7 | (buf[9] & 0x7f)));
  return buf;
}

// ---- housekeeping -------------------------------------------------------------------
/**
 * Delete cached audio (story removed, corrected or expired): one id, or all of a story's parts
 * at once, so the episode files are looked through once for the whole batch.
 */
export function deleteAudio(idOrIds) {
  const all = Array.isArray(idOrIds) ? idOrIds : [idOrIds];
  for (const id of all) { texts.delete(id); durations.delete(id); }
  const ids = all.filter((id) => ID_RE.test(id));
  if (!ids.length) return false;
  for (const id of ids) { withdrawnAt.delete(id); withdrawnAt.set(id, ++clock); } // each part keeps its own mark: a build in progress checks it
  while (withdrawnAt.size > 5000) withdrawnAt.delete(withdrawnAt.keys().next().value);
  dropEpisodesWith(new Set(ids));
  let removed = false;
  for (const id of ids) for (const ext of Object.keys(AUDIO_MIME)) { try { unlinkSync(path.join(DIR, `${id}.${ext}`)); removed = true; } catch { /* not there */ } }
  if (removed) saveDurations();
  return removed;
}

/** Delete cached audio older than maxAgeMs. It is regenerated on demand if ever needed again. */
export function pruneAudio(maxAgeMs, now = Date.now()) {
  let n = 0;
  try {
    for (const f of readdirSync(DIR)) {
      if (f === 'durations.json') continue;
      const p = path.join(DIR, f);
      if (now - statSync(p).mtimeMs > maxAgeMs) { unlinkSync(p); durations.delete(f.split('.')[0]); n++; }
    }
  } catch { /* no audio folder yet */ }
  return n;
}
