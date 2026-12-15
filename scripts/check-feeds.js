// Checks every feed in src/sources.js and prints which ones work.
// Usage: npm run check-feeds
import { ACTIVE_SOURCES as SOURCES } from '../src/sources.js';
import { fetchFeed } from '../src/ingest.js';

const results = await Promise.allSettled(SOURCES.map((s) => fetchFeed(s, 15000)));
let bad = 0;
results.forEach((r, i) => {
  const s = SOURCES[i];
  if (r.status === 'fulfilled') {
    const dated = r.value.filter((x) => x.publishedAt).length;
    console.log(`OK    ${s.id.padEnd(18)} ${String(r.value.length).padStart(3)} items (${dated} dated)  e.g. "${r.value[0].title.slice(0, 60)}"`);
  } else {
    bad++;
    console.log(`FAIL  ${s.id.padEnd(18)} ${r.reason?.message || r.reason}\n      ${s.url}`);
  }
});
console.log(`\n${SOURCES.length - bad}/${SOURCES.length} feeds working.` + (bad ? ' Fix or remove the failing URLs in src/sources.js.' : ''));
process.exit(bad === SOURCES.length ? 1 : 0);
