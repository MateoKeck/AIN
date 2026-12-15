// Writes docs/SOURCES.md from the source registry, so the published licence table can never
// drift from what the app actually ingests. Usage: npm run sources-doc
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCES, ACTIVE_SOURCES, REJECTED_SOURCES, TOPIC_LABELS, isAuthorized } from '../src/sources.js';
import { DATA_SOURCES } from '../src/datadesk.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
const topics = (s) => s.topics.map((t) => TOPIC_LABELS[t] || t).join(', ');
const label = (s) => (s.form === 'analysis' ? 'Analysis' : s.kind === 'official' ? 'Direct from source' : 'Newsroom');
const images = (p) => (p.images ? `Yes, credited: ${p.images.credit}` : 'No');

export function sourcesDoc() {
  const pending = SOURCES.filter((s) => s.permission?.status === 'pending');
  const blocked = SOURCES.filter((s) => !isAuthorized(s) && s.permission?.status !== 'pending');
  const lines = [
    '# Sources and licences',
    '',
    '_Generated from `src/sources.js` and `src/datadesk.js` by `npm run sources-doc`. Do not edit by hand._',
    '',
    'AINA only ingests a source after its reuse terms have been read and recorded. The date is the day',
    'the terms page was read. These are engineering notes on published terms; have counsel confirm them',
    'before a commercial launch.',
    '',
    `## Enabled feeds (${ACTIVE_SOURCES.length})`,
    '',
    '| Source | Shown as | Topics | Licence | Full text | Images | Terms read |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...ACTIVE_SOURCES.map((s) => `| [${cell(s.name)}](${s.permission.licenseUrl}) | ${label(s)} | ${cell(topics(s))} | ${cell(s.permission.license)} | ${s.permission.fullText === true ? 'Yes' : 'No'} | ${cell(images(s.permission))} | ${s.permission.checkedOn} |`),
    '',
    ...ACTIVE_SOURCES.filter((s) => s.disclosure).flatMap((s) => [`- **${s.name}**: ${s.disclosure}`]),
    '',
    `## Open data behind "By the Numbers" (${Object.keys(DATA_SOURCES).length})`,
    '',
    '| Source | Licence | Terms read |',
    '| --- | --- | --- |',
    ...Object.values(DATA_SOURCES).map((d) => `| [${cell(d.name)}](${d.licenseUrl}) | ${cell(d.license)} | ${d.checkedOn} |`),
    '',
    `## Waiting on a decision (${pending.length})`,
    '',
    'Configured but switched off. Each needs the decision or the work described.',
    '',
    '| Source | What is needed |',
    '| --- | --- |',
    ...pending.map((s) => `| ${cell(s.name)} | ${cell(s.permission.note)} |`),
    '',
    `## Looked at and not used (${REJECTED_SOURCES.length})`,
    '',
    '| Source | Why not |',
    '| --- | --- |',
    ...REJECTED_SOURCES.map(([name, why]) => `| ${cell(name)} | ${cell(why)} |`),
    '',
    `## No permission (${blocked.length} feeds)`,
    '',
    'Mainstream publisher feeds kept in the registry so they can be switched on the day a licence is',
    'signed. They are never fetched, and a test fails if one is enabled without a recorded licence.',
    '',
    [...new Set(blocked.map((s) => cell(s.name)))].join(', ') + '.',
    '',
  ];
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
  writeFileSync(path.join(ROOT, 'docs', 'SOURCES.md'), sourcesDoc());
  console.log('Wrote docs/SOURCES.md');
}
