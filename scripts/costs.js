// Prints the unit-economics report from the metrics the app has recorded.
// Usage: npm run costs            (last 30 days)
//        npm run costs -- 7       (last 7 days)
//        npm run costs -- --json  (raw numbers)
import '../src/env.js';
import { report } from '../src/meter.js';

const args = process.argv.slice(2);
const r = report({ window: Number(args.find((a) => /^\d+$/.test(a))) || 30 });
if (args.includes('--json')) { console.log(JSON.stringify(r, null, 2)); process.exit(0); }

const $ = (n) => (n == null ? 'n/a' : '$' + (n < 0.01 && n > 0 ? n.toFixed(5) : n.toFixed(2)));
const line = (k, v) => console.log(`  ${k.padEnd(38)} ${v}`);
console.log(`\nUNIT ECONOMICS  (${r.window.days} day(s) of data${r.window.from ? `, ${r.window.from} to ${r.window.to}` : ''})`);
if (!r.window.days) { console.log('  No usage recorded yet. Run the app with your API keys, use it, then run this again.\n'); process.exit(0); }

console.log('\nUsage');
line('AI text calls', r.usage.llm.calls);
line('AI input / output tokens', `${r.usage.llm.inputTokens.toLocaleString()} / ${r.usage.llm.outputTokens.toLocaleString()}`);
line('Audio generated', `${r.usage.audio.minutes} min (${r.usage.audio.characters.toLocaleString()} characters)`);
line('Video rendering', '0 min on servers (rendered in the browser)');
line('Storage used', `${(r.usage.storageBytes / 1e6).toFixed(1)} MB`);
line('Data served', `${(r.usage.servedBytes / 1e6).toFixed(1)} MB`);

console.log('\nCost');
for (const k of ['text', 'audio', 'video', 'storage', 'bandwidth']) line(k[0].toUpperCase() + k.slice(1), $(r.cost[k]));
line('TOTAL', $(r.cost.total));
line('  shared newsroom work', $(r.cost.shared));
line('  per-reader work', $(r.cost.personal));

console.log('\nReuse');
line('Unique stories generated', r.reuse.uniqueStoriesGenerated);
line('Story impressions', r.reuse.storyImpressions);
line('Impressions per generated story', r.reuse.impressionsPerGeneratedStory ?? 'n/a');
for (const [k, v] of Object.entries(r.cacheHitRatePct)) line(`Cache hit rate: ${k}`, v == null ? 'n/a' : v + '%');

console.log('\nUnit costs');
line('Cost per story', $(r.unit.costPerStory));
line('Active reader-days', r.unit.activeUserDays);
line('Cost per daily edition', $(r.unit.costPerDailyEdition));
line('Est. monthly cost per active reader', $(r.unit.estMonthlyCostPerActiveUser));

if (r.projection) {
  console.log('\nProjected monthly cost per reader as the audience grows (from the measured shared/personal split)');
  line('100 readers', $(r.projection.users100));
  line('1,000 readers', $(r.projection.users1k));
  line('10,000 readers', $(r.projection.users10k));
  line('100,000 readers', $(r.projection.users100k));
  line('Targets (provisional)', `${$(r.targets.freeUserMonthly)} free, ${$(r.targets.premiumUserMonthly)} premium`);
}
console.log('\nWhere to optimize next');
r.opportunities.forEach((o) => console.log('  - ' + o));
console.log('\nPrices used are provisional list prices (see PRICES in src/policy.js). Check them against real invoices.\n');
