// The server's own time for the texts it serves and for editors' removals: the wall clock,
// except that no two readings are the same and none is earlier than one before it. "Which came
// first, this text or that removal?" then has one answer whatever the machine's clock does:
// two changes within one millisecond, or a clock that was set back.
//
// That has to hold across a restart too, so the clock keeps a mark on disk (`data/clock.json`):
// no reading later than the mark has been given out. The mark is written ahead, about once a
// minute while readings are taken, and a new process starts from it. The stores that hold
// stamps (the library, sync) also show the clock what they hold when they load, which covers a
// mark that was lost or could not be written.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';

const FILE = path.join(DATA_DIR, 'clock.json');
const AHEAD_MS = 60 * 1000;
let last = 0;   // the latest reading given out
let marked = 0; // on disk: no reading later than this has been given out
let warned = false;

function recall() {
  try { const t = JSON.parse(readFileSync(FILE, 'utf8')).upTo; return Number.isFinite(t) && t > 0 ? Math.floor(t) : 0; } catch { return 0; }
}
function mark(upTo) {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(FILE + '.tmp', JSON.stringify({ upTo }));
    renameSync(FILE + '.tmp', FILE);
    marked = upTo;
    warned = false;
  } catch (e) {
    // Readings are still given out, in order; only a restart with the clock set back could
    // then start below them, and the stores' own stamps cover most of that.
    if (!warned) { warned = true; console.warn('[clock] could not save:', e.message); }
  }
}
last = marked = recall();

/** A new reading, later than every one before. */
export function tick() {
  last = Math.max(Date.now(), last + 1);
  if (last > marked) mark(last + AHEAD_MS);
  return last;
}

/** The latest reading there can have been so far: nothing here was stamped later than this. */
export const latest = () => Math.max(Date.now(), last);

/** Readings found in a file written before a restart: the clock carries on from after them. */
export function seen(...times) { for (const t of times) if (Number.isFinite(t) && t > last) last = Math.floor(t); }

/** Test helper: as a new process would start, with nothing in memory and whatever is on disk. */
export function restartClock() { last = marked = recall(); warned = false; }
export const clockFile = FILE;
