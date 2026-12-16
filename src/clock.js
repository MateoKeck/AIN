// The server's own time for the texts it serves and for editors' removals: the wall clock,
// except that no two readings are the same and none is earlier than one before it. "Which came
// first, this text or that removal?" then has one answer whatever the machine's clock does:
// two changes within one millisecond, or a clock that was set back.
let last = 0;

/** A new reading, later than every one before. */
export const tick = () => (last = Math.max(Date.now(), last + 1));

/** The latest reading there can have been so far: nothing here was stamped later than this. */
export const latest = () => Math.max(Date.now(), last);

/** Readings found in a file written before a restart: the clock carries on from after them. */
export function seen(...times) { for (const t of times) if (Number.isFinite(t) && t > last) last = Math.floor(t); }
