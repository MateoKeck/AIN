// The private podcast feed: one address per reader, one fixed episode a day.
// The paid voice is a stand-in (see ai.test.js): nothing here touches a real service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

process.env.ACCESS_CODE = 'owner-only-code';
process.env.ADMIN_TOKEN = 'editor-token-123456';
process.env.OPENAI_API_KEY = 'test-openai-key';
process.env.TTS_PROVIDER = 'openai';
process.env.TTS_DAILY_CHAR_LIMIT = '1000000';

const real = globalThis.fetch;
let voiceCalls = 0;
let voiceStatus = 200;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1:')) return real(url, opts);
  if (u.startsWith('https://api.openai.com/')) {
    voiceCalls++;
    // Different text gives different bytes, so a rebuilt episode can be told from the first one.
    const fill = [...JSON.parse(opts.body).input].reduce((n, ch) => (n + ch.charCodeAt(0)) % 251, 1);
    return new Response(voiceStatus === 200 ? Buffer.alloc(2048, fill) : 'no', { status: voiceStatus });
  }
  throw new Error('unexpected request to ' + u);
};

const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles, getState } = await import('../src/pipeline.js');
const { start, server, publicOrigin, publicUrlWarning, cleanPublicUrl, sameOrigin } = await import('../src/server.js');
const { feedToken, feedOwner, resetAttempts } = await import('../src/auth.js');
const { createInvite, revokeInvite, listInvites } = await import('../src/invites.js');
const { dayOf, feedQuery, resetPodcast, plain } = await import('../src/podcast.js');
const { parseProfile } = await import('../src/editions.js');
const { DATA_DIR } = await import('../src/paths.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
const articles = () => sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now));
setArticles(articles(), now);
const { port } = await start(0, '127.0.0.1');
const base = `http://127.0.0.1:${port}`;
const admin = (p, body) => fetch(base + p, { method: 'POST', headers: { 'x-admin-token': 'editor-token-123456', 'content-type': 'application/json' }, body: JSON.stringify(body) });
const owner = (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'owner-only-code' }) })).headers.get('set-cookie').split(';')[0];
const Q = 'topics=world,business,health,science,tech&length=standard&tz=Europe/Berlin';
const feedPath = async (cookie = owner, q = Q) => (await (await fetch(`${base}/api/podcast?${q}`, { headers: { cookie } })).json()).feed;
const items = (xml) => [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, x]) => ({
  title: /<title>(.*?)<\/title>/.exec(x)[1], guid: /<guid[^>]*>(.*?)<\/guid>/.exec(x)[1],
  url: /<enclosure url="([^"]+)"/.exec(x)[1].replaceAll('&amp;', '&'), length: Number(/length="(\d+)"/.exec(x)[1]), type: /type="([^"]+)"/.exec(x)[1],
  chapters: /<podcast:chapters url="([^"]+)"/.exec(x)?.[1].replaceAll('&amp;', '&') || null, description: /<description>(.*?)<\/description>/.exec(x)[1],
}));
const feed = async (path) => { const res = await fetch(base + path); return { res, xml: await res.text() }; };
test.after(() => server.close());
test.beforeEach(() => { resetAttempts(); voiceStatus = 200; process.env.TTS_PROVIDER = 'openai'; });

test('a signed-in reader gets a feed address that needs no sign-in, and nothing is voiced until an app downloads', async () => {
  assert.equal((await fetch(base + '/api/podcast')).status, 401, 'the address itself is only given to someone signed in');
  const path = await feedPath();
  assert.match(path, /^\/podcast\/owner\.[A-Za-z0-9_-]{32}\/feed\.xml\?topics=/);
  assert.ok(!path.includes('skip='), 'what has been read in the app is not part of the address');
  voiceCalls = 0;
  const { res, xml } = await feed(path); // no cookie: a podcast app cannot sign in
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/rss\+xml/);
  assert.match(res.headers.get('cache-control'), /private/);
  assert.match(xml, /<itunes:block>Yes<\/itunes:block>/, 'directories are asked not to list it');
  assert.doesNotMatch(xml, /&(?!amp;|lt;|gt;|quot;|apos;)/, 'well-formed');
  const [item, ...rest] = items(xml);
  assert.equal(rest.length, 0, 'one episode a day');
  assert.match(item.title, /^AINA Daily: \w+, \w+ \d+$/);
  assert.ok(item.url.startsWith(`${base}/podcast/owner.`), 'an absolute address, as podcast apps need');
  assert.match(item.url, /\/episode\/\d{4}-\d{2}-\d{2}-1\.mp3\?topics=/);
  assert.equal(item.type, 'audio/mpeg');
  assert.ok(item.length > 0);
  assert.equal(item.chapters, null, 'no chapter marks before the file exists');
  assert.match(item.description, /Ceasefire/);
  assert.match(item.description, /synthetic voice/i);
  assert.equal(voiceCalls, 0, 'reading the feed costs nothing');
});

test('a wrong, altered or borrowed token finds nothing', async () => {
  const path = await feedPath();
  const token = /\/podcast\/([^/]+)\//.exec(path)[1];
  const swap = (t) => path.replace(token, t);
  assert.equal((await feed(swap(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')))).res.status, 404);
  assert.equal((await feed(swap('owner.' + 'A'.repeat(32)))).res.status, 404);
  assert.equal((await feed(swap('abcdef0123.' + token.split('.')[1]))).res.status, 404, 'the owner’s signature does not open someone else’s feed');
  assert.equal((await fetch(base + swap(token).replace('feed.xml', 'episode/2026-01-01-1.mp3'))).status, 404, 'no such day');
  assert.equal(feedOwner(token).invite, null);
  for (const bad of [null, '', 'owner', 'owner.', 'owner.short', `${token}.x`, 'constructor.' + 'A'.repeat(32)]) assert.equal(feedOwner(bad), null, String(bad));
});

test('the day’s episode is fixed by its first download and stays the same file all day', async () => {
  resetPodcast();
  const path = await feedPath();
  const [pending] = items((await feed(path)).xml);
  voiceCalls = 0;
  const first = await fetch(pending.url);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'audio/mpeg');
  assert.equal(first.headers.get('accept-ranges'), 'bytes');
  const bytes = Buffer.from(await first.arrayBuffer());
  assert.ok(bytes.length > 2048 && voiceCalls > 0);

  const [fixed] = items((await feed(path)).xml);
  assert.equal(fixed.guid, pending.guid, 'the same episode a podcast app was promised');
  assert.equal(fixed.url, pending.url);
  assert.equal(fixed.length, bytes.length, 'now with its real size');
  const chapters = await (await fetch(fixed.chapters)).json();
  assert.equal(chapters.version, '1.2.0');
  assert.equal(chapters.chapters[0].startTime, 0);
  assert.ok(chapters.chapters.some((c) => /Ceasefire/.test(c.title)), 'stories are named by their headlines');

  // The newsroom moves on: a new story arrives and the edition in the app changes.
  const later = Date.now() + 1000;
  setArticles([...articles(), toArticle({ title: 'Parliament passes sweeping data privacy law after marathon session', summary: 'Lawmakers approved the bill by 312 votes to 201 after a 14-hour debate.', url: 'https://x.test/privacy', publishedAt: later - 1000 }, src('bbc-world'), later)], later);
  voiceCalls = 0;
  const again = Buffer.from(await (await fetch(fixed.url)).arrayBuffer());
  assert.ok(again.equals(bytes), 'the episode does not change under a podcast app that is part-way through it');
  assert.equal(voiceCalls, 0, 'and is not voiced again');
  const part = await fetch(fixed.url, { headers: { range: 'bytes=100-199' } });
  assert.equal(part.status, 206);
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(100, 200)));
  assert.equal(items((await feed(path)).xml).length, 1, 'still one episode for the day');
  assert.equal((await fetch(fixed.url.replace('-1.mp3', '-2.mp3'))).status, 404, 'there is no second version to ask for');
  assert.equal((await fetch(fixed.url.replace('.mp3', '.m4a'))).status, 404);
  setArticles(articles(), Date.now() + 2000);
});

test('a corrected story takes its episode out of the feed, and the next download is a new version', async () => {
  resetPodcast();
  const feedAt = await feedPath();
  const before = Buffer.from(await (await fetch(items((await feed(feedAt)).xml)[0].url)).arrayBuffer());
  const [v1] = items((await feed(feedAt)).xml); // as listed once it is fixed, chapter marks included
  const edition = await (await fetch(`${base}/api/edition?${Q}`, { headers: { cookie: owner } })).json();
  const target = [...edition.front, ...edition.developing, ...edition.sections.flatMap((s) => s.stories)].find((s) => /Ceasefire/.test(s.headline));
  const spoken = (await (await fetch(`${base}/api/rundown?${Q}`, { headers: { cookie: owner } })).json()).segments.find((x) => x.storyId === target.id).id;
  const filesWith = (id) => readdirSync(join(DATA_DIR, 'audio')).filter((f) => /^ep-.*\.json$/.test(f)).filter((f) => JSON.parse(readFileSync(join(DATA_DIR, 'audio', f), 'utf8')).ids.includes(id)).length;
  assert.ok(filesWith(spoken) >= 1);
  assert.equal((await admin('/api/admin/correct', { id: target.id, note: 'Wrong start time.', summary: 'The truce begins at noon, not midnight.' })).status, 200);
  assert.equal(filesWith(spoken), 0, 'no whole-episode file on disk still carries the withdrawn narration');

  assert.equal((await fetch(v1.url)).status, 404, 'the episode with the uncorrected story is gone');
  assert.equal((await fetch(v1.chapters)).status, 404);
  const [v2, ...rest] = items((await feed(feedAt)).xml);
  assert.equal(rest.length, 0);
  assert.notEqual(v2.guid, v1.guid, 'a podcast app sees a new episode, not the old one again');
  assert.match(v2.url, /-2\.mp3\?/);
  const after = Buffer.from(await (await fetch(v2.url)).arrayBuffer());
  assert.ok(!after.equals(before), 'built from the corrected text');
  assert.equal((await admin('/api/admin/correct', { id: target.id, clear: true })).status, 200);
});

test('an invited reader has a feed of their own, and revoking the invite ends it', async () => {
  resetPodcast();
  const { code, invite } = createInvite('Podcast Listener');
  const cookie = (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).headers.get('set-cookie').split(';')[0];
  const path = await feedPath(cookie);
  assert.ok(path.startsWith(`/podcast/${invite.id}.`));
  assert.notEqual(path, await feedPath(), 'not the owner’s address');
  assert.equal(feedToken(invite.id), /\/podcast\/([^/]+)\//.exec(path)[1]);
  const [item] = items((await feed(path)).xml);
  assert.equal(listInvites().find((i) => i.id === invite.id).lastOpenedAt, null, 'an app checking the feed is not someone listening');
  assert.equal((await fetch(item.url)).status, 200);
  assert.ok(listInvites().find((i) => i.id === invite.id).lastOpenedAt, 'the download is');
  revokeInvite(invite.id);
  assert.equal((await feed(path)).res.status, 404);
  assert.equal((await fetch(item.url)).status, 404);
  assert.equal((await fetch(item.url.replace('.mp3', '.json'))).status, 404);
});

test('different settings are a different feed; the same settings in another order are the same one', async () => {
  resetPodcast();
  const a = await feedPath(owner, 'topics=world,science&length=short&tz=UTC&skip=c1,c2&count=9');
  const b = await feedPath(owner, 'length=short&tz=UTC&topics=world,science,world');
  assert.equal(a, b);
  const short = items((await feed(a)).xml)[0];
  const long = items((await feed(await feedPath(owner, 'topics=world,science&length=long&tz=UTC'))).xml)[0];
  assert.notEqual(short.guid, long.guid);
  assert.equal(feedQuery(parseProfile(new URLSearchParams('topics=world&data=0&interests=Space,%20ai%20rules'))), 'topics=world&interests=space%2Cai+rules&general=balanced&length=standard&data=0');
});

test('with no server voice there is nothing to follow, and a voice outage is reported as temporary', async () => {
  resetPodcast();
  const path = await feedPath(owner, 'topics=health&length=short&tz=Asia/Tokyo'); // an introduction nobody has voiced yet
  const [item] = items((await feed(path)).xml);
  voiceStatus = 500;
  const down = await fetch(item.url);
  assert.equal(down.status, 503);
  assert.equal(down.headers.get('retry-after'), '3600');
  voiceStatus = 200;
  assert.equal((await fetch(item.url)).status, 200, 'the same address works once the voice is back');

  process.env.TTS_PROVIDER = 'device';
  assert.deepEqual(await (await fetch(`${base}/api/podcast?${Q}`, { headers: { cookie: owner } })).json(), { available: false, reason: 'no-voice' });
  const { res, xml } = await feed(path);
  assert.equal(res.status, 200, 'the feed still answers, so a podcast app does not drop it');
  assert.equal(items(xml).length, 0);
  assert.match(xml, /no server voice is configured/);
  assert.equal((await fetch(item.url)).status, 404);
});

test('a rebuild that fails for a passing reason keeps the day’s episode; the app is told to come back', async () => {
  resetPodcast();
  const feedAt = await feedPath();
  const first = Buffer.from(await (await fetch(items((await feed(feedAt)).xml)[0].url)).arrayBuffer());
  const [fixed] = items((await feed(feedAt)).xml);
  // The whole-episode file is cleared out, and putting it together again cannot finish: where
  // its working file would go there is a folder. Every part of the episode is still on disk.
  const dir = join(DATA_DIR, 'audio');
  const keys = readdirSync(dir).filter((f) => /^ep-[a-f0-9]{32}\.json$/.test(f)).map((f) => f.slice(0, 35));
  assert.ok(keys.length >= 1);
  for (const k of keys) { rmSync(join(dir, k + '.mp3'), { force: true }); rmSync(join(dir, k + '.json'), { force: true }); mkdirSync(join(dir, k + '.mp3.tmp')); }
  const failed = await fetch(fixed.url);
  assert.equal(failed.status, 503, 'temporary, not gone');
  assert.ok(Number(failed.headers.get('retry-after')) > 0);
  const [still, ...others] = items((await feed(feedAt)).xml);
  assert.equal(others.length, 0);
  assert.equal(still.guid, fixed.guid, 'the episode keeps its place in the feed: no second copy appears in the app');
  assert.equal(still.url, fixed.url);
  // The trouble passes.
  for (const k of keys) rmSync(join(dir, k + '.mp3.tmp'), { recursive: true, force: true });
  const again = await fetch(fixed.url);
  assert.equal(again.status, 200);
  assert.ok(Buffer.from(await again.arrayBuffer()).equals(first), 'and it is the same episode as before');
  assert.equal(items((await feed(feedAt)).xml)[0].guid, fixed.guid);
});

test('a headline is plain text in the episode description, whatever a source put in it', async () => {
  assert.equal(plain('Rates held <img src=x onerror=alert(1)> again'), 'Rates held again');
  assert.equal(plain('<script>alert(1)</script>Quake'), 'alert(1) Quake');
  assert.equal(plain('5 < 7 and 9 > 2'), '5 7 and 9 2', 'stray brackets cannot open a tag later');
  assert.equal(plain('<<b>>bold<</b>>'), 'bold');
  assert.equal(plain('AT&T and "quotes" stay'), 'AT&T and "quotes" stay');
  assert.equal(plain(null), '');
  // In the feed itself: what a podcast app decodes from <description> holds no tag.
  for (const item of items((await feed(await feedPath())).xml)) {
    const decoded = item.description.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
    assert.doesNotMatch(decoded, /[<>]/);
  }
});

test('a PUBLIC_URL that cannot be used is reported, not silently dropped', () => {
  assert.equal(cleanPublicUrl('https://news.example.com'), 'https://news.example.com');
  assert.equal(cleanPublicUrl('https://news.example.com/'), 'https://news.example.com', 'a trailing slash is fine');
  assert.equal(cleanPublicUrl(' http://10.0.0.5:3000 '), 'http://10.0.0.5:3000');
  assert.equal(cleanPublicUrl('https://News.Example.com:443//'), 'https://news.example.com', 'kept in the form a browser sends as Origin');
  assert.equal(cleanPublicUrl('http://[::1]:8080'), 'http://[::1]:8080');
  for (const bad of ['https://news.example.com/app', 'https://news.example.com?x=1', 'https://news.example.com#top', 'news.example.com', 'ftp://news.example.com', 'https://a b.example',
    'https://news.example.com:99999', 'https://news.example.com:port', 'https://user:pw@news.example.com', 'https://user@news.example.com', 'https://', 'https://exa mple', 'https://[::1', 'https://news.example.com\\x']) {
    assert.equal(cleanPublicUrl(bad), '', bad);
    assert.match(publicUrlWarning(bad), /PUBLIC_URL is set but not used/, bad);
  }
  for (const fine of ['', undefined, '   ', 'https://news.example.com', 'https://news.example.com/']) assert.equal(publicUrlWarning(fine), '', String(fine));
});

test('the day is the reader’s own, and the site address is never taken from a strange Host header', () => {
  const t = Date.UTC(2026, 11, 15, 23, 30);
  assert.equal(dayOf(t, 'UTC'), '2026-12-15');
  assert.equal(dayOf(t, 'Europe/Berlin'), '2026-12-16');
  assert.equal(dayOf(t, 'America/Los_Angeles'), '2026-12-15');
  assert.equal(dayOf(t, 'Not/AZone'), '2026-12-15', 'an unknown zone falls back to UTC');
  assert.equal(dayOf(t, ''), '2026-12-15');
  const r = (host, proto) => ({ headers: { host, ...(proto ? { 'x-forwarded-proto': proto } : {}) } });
  assert.equal(publicOrigin(r('news.example.com', 'https'), ''), 'https://news.example.com');
  assert.equal(publicOrigin(r('127.0.0.1:3000'), ''), 'http://127.0.0.1:3000');
  assert.equal(publicOrigin(r('[::1]:3000'), ''), 'http://[::1]:3000');
  assert.match(publicOrigin(r('evil.example/"><x'), ''), /^http:\/\/localhost:\d+$/);
  assert.match(publicOrigin(r(''), ''), /^http:\/\/localhost:\d+$/);
  assert.equal(publicOrigin(r('whatever'), 'https://aina.example'), 'https://aina.example', 'PUBLIC_URL settles it');
  // Whatever PUBLIC_URL is accepted as, the same-site check can use it: a browser's Origin matches it exactly.
  const post = (origin) => ({ headers: { host: 'internal:3000', origin } });
  assert.equal(sameOrigin(post('https://news.example.com'), false, cleanPublicUrl('https://News.Example.com:443/')), true);
  assert.equal(sameOrigin(post('https://other.example.com'), false, cleanPublicUrl('https://News.Example.com:443/')), false);
  assert.ok(getState().updatedAt > 0);
});
