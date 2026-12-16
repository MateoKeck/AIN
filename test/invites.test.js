// Personal invite codes: one code per reader, withdrawn one at a time.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

process.env.ACCESS_CODE = 'owner-only-code';      // must be set before the server modules load
process.env.ADMIN_TOKEN = 'editor-token-123456';
const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles } = await import('../src/pipeline.js');
const { start, server } = await import('../src/server.js');
const { resetAttempts, sessionCookie, sessionOf } = await import('../src/auth.js');
const { createInvite, inviteForCode, listInvites, noteOpened, reloadInvitesFromDisk, resetInvites, revokeInvite, flushInvites } = await import('../src/invites.js');
const { DATA_DIR } = await import('../src/paths.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
setArticles(sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)), now);
const { port } = await start(0, '127.0.0.1');
const base = `http://127.0.0.1:${port}`;
const admin = (p, body) => fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-admin-token': 'editor-token-123456', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const login = (code) => fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
const get = (p, cookie) => fetch(base + p, { redirect: 'manual', headers: cookie ? { cookie } : {} });
const cookieOf = (res) => res.headers.get('set-cookie').split(';')[0];
test.after(() => server.close());
test.beforeEach(() => resetAttempts());

test('an invited reader signs in with their own code, and the owner can see that they opened it', async () => {
  const made = await (await admin('/api/admin/invite', { name: '  Dana   Okafor ' })).json();
  assert.equal(made.invite.name, 'Dana Okafor');
  assert.match(made.code, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  assert.doesNotMatch(made.code, /[01loi]/, 'no characters that are easy to misread');
  assert.equal(made.invite.lastOpenedAt, null);

  const res = await login(made.code);
  assert.equal(res.status, 200);
  const cookie = cookieOf(res);
  assert.equal((await get('/', cookie)).status, 200);
  assert.equal((await (await get('/api/config', cookie)).json()).reader, 'Dana Okafor');
  // Signing in is not opening the edition.
  assert.equal((await (await admin('/api/admin/invites')).json()).invites.find((i) => i.id === made.invite.id).lastOpenedAt, null);
  assert.equal((await get('/api/edition?topics=world', cookie)).status, 200);
  const listed = (await (await admin('/api/admin/invites')).json()).invites.find((i) => i.id === made.invite.id);
  assert.ok(listed.lastOpenedAt >= now);
  assert.equal(listed.daysOpened, 1);
  assert.deepEqual(Object.keys(listed).sort(), ['createdAt', 'days', 'daysOpened', 'id', 'lastOpenedAt', 'name', 'revokedAt'], 'never the code or its hash');
});

test('a code can be typed in capitals, with spaces or without the dashes', async () => {
  const { code } = createInvite('Typist');
  for (const typed of [code.toUpperCase(), code.replaceAll('-', ''), ` ${code.replaceAll('-', ' ')} `]) assert.equal((await login(typed)).status, 200, typed);
  assert.equal((await login(code.slice(0, -1))).status, 401);
  assert.equal((await login(code + 'a')).status, 401);
});

test('revoking one invite ends that reader’s access at once and leaves everyone else alone', async () => {
  const a = createInvite('Reader A');
  const b = createInvite('Reader B');
  const cookieA = cookieOf(await login(a.code));
  const cookieB = cookieOf(await login(b.code));
  const owner = cookieOf(await login('owner-only-code'));
  assert.equal((await get('/api/edition?topics=world', cookieA)).status, 200);

  assert.equal((await admin('/api/admin/revoke-invite', { id: a.invite.id })).status, 200);
  assert.equal((await get('/api/edition?topics=world', cookieA)).status, 401, 'the session they already had stops working');
  assert.equal((await get('/', cookieA)).status, 302);
  assert.equal((await login(a.code)).status, 401, 'and the code no longer signs in');
  assert.equal((await get('/api/edition?topics=world', cookieB)).status, 200);
  assert.equal((await get('/api/edition?topics=world', owner)).status, 200);
  assert.equal((await admin('/api/admin/revoke-invite', { id: a.invite.id })).status, 404, 'nothing left to revoke');
  assert.equal((await admin('/api/admin/revoke-invite', { id: 'nope' })).status, 404);
  const listed = (await (await admin('/api/admin/invites')).json()).invites;
  assert.ok(listed.find((i) => i.id === a.invite.id).revokedAt, 'the record is kept');
  assert.ok(listed.findIndex((i) => i.id === a.invite.id) > listed.findIndex((i) => i.id === b.invite.id), 'active invites are listed first');
});

test('a session cannot be moved to another invite or outlive its expiry', () => {
  const a = createInvite('Signed A');
  const b = createInvite('Signed B');
  const t = 1_800_000_000_000;
  const cookie = sessionCookie(false, t, a.invite.id).split(';')[0];
  assert.deepEqual(sessionOf(cookie, t), { invite: a.invite.id });
  assert.equal(sessionOf(cookie.replace(a.invite.id, b.invite.id), t), null, 'the signature covers whose session it is');
  const [name, value] = cookie.split('=');
  const [exp, , mac] = value.split('.');
  assert.equal(sessionOf(`${name}=${exp}.${mac}`, t), null, 'an invite session cannot be passed off as the owner’s');
  assert.equal(sessionOf(`${name}=${exp}.${a.invite.id}.extra.${mac}`, t), null);
  assert.equal(sessionOf(cookie, t + 31 * 24 * 3600 * 1000), null, 'expired');
  const owner = sessionCookie(false, t).split(';')[0];
  assert.deepEqual(sessionOf(owner, t), { invite: null });
  const [, ownerValue] = owner.split('=');
  assert.equal(sessionOf(`${name}=${ownerValue.split('.')[0]}.${a.invite.id}.${ownerValue.split('.')[1]}`, t), null, 'nor the owner’s signature reused for an invite');
});

test('codes are never written to disk, and invites survive a restart', async () => {
  const { code, invite } = createInvite('Kept');
  noteOpened(invite.id, Date.UTC(2026, 0, 5));
  noteOpened(invite.id, Date.UTC(2026, 0, 5, 9));
  noteOpened(invite.id, Date.UTC(2026, 0, 6));
  flushInvites();
  const raw = readFileSync(path.join(DATA_DIR, 'invites.json'), 'utf8');
  assert.ok(!raw.includes(code) && !raw.includes(code.replaceAll('-', '')), 'only a hash is stored');
  reloadInvitesFromDisk();
  assert.equal(inviteForCode(code).id, invite.id);
  assert.deepEqual(listInvites().find((i) => i.id === invite.id).days, ['2026-01-05', '2026-01-06'], 'one entry per day, whatever the number of visits');
  revokeInvite(invite.id);
  reloadInvitesFromDisk();
  assert.equal(inviteForCode(code), null, 'a revocation survives a restart too');
});

test('activity that could not be saved is tried again, and a failed invite or revocation is undone', (t) => {
  const { code, invite } = createInvite('Unlucky disk');
  const onDisk = () => JSON.parse(readFileSync(path.join(DATA_DIR, 'invites.json'), 'utf8')).invites.find((i) => i.id === invite.id);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const write = t.mock.method(fs, 'writeFileSync', () => { throw new Error('disk full'); });
  syncBuiltinESMExports();
  t.after(() => { write.mock.restore(); syncBuiltinESMExports(); });
  const warn = t.mock.method(console, 'warn', () => {});

  noteOpened(invite.id, Date.UTC(2026, 2, 1));
  t.mock.timers.tick(2000);                 // the save fails
  assert.equal(onDisk().lastOpenedAt, null);
  assert.equal(write.mock.callCount(), 1);
  t.mock.timers.tick(3999);
  assert.equal(write.mock.callCount(), 1, 'the retry waits');
  t.mock.timers.tick(1);
  assert.equal(write.mock.callCount(), 2, 'and then happens without anyone touching the invites again');

  // While the disk is failing, nothing is handed out or withdrawn that a restart would undo.
  const before = listInvites().length;
  assert.throws(() => createInvite('Never saved'), { code: 'STORAGE' });
  assert.equal(listInvites().length, before);
  assert.throws(() => revokeInvite(invite.id), { code: 'STORAGE' });
  assert.equal(inviteForCode(code).id, invite.id, 'still active');

  write.mock.restore();
  syncBuiltinESMExports();
  t.mock.timers.tick(5 * 60 * 1000);
  assert.equal(onDisk().lastOpenedAt, Date.UTC(2026, 2, 1), 'saved once the disk is back');
  assert.ok(warn.mock.callCount() >= 2);
});

test('a name is required, and the admin API says so', async () => {
  for (const name of [undefined, '', '   ', '\n\t']) assert.equal((await admin('/api/admin/invite', { name })).status, 400, JSON.stringify(name));
  const long = await (await admin('/api/admin/invite', { name: 'x'.repeat(500) })).json();
  assert.equal(long.invite.name.length, 60);
  assert.equal((await fetch(base + '/api/admin/invites')).status, 403, 'the list needs the admin token');
  assert.equal((await fetch(base + '/api/admin/invite', { method: 'POST', body: '{"name":"x"}' })).status, 403);
});

test('there is a ceiling on active invites', () => {
  resetInvites();
  for (let i = 0; i < 500; i++) createInvite('Reader ' + i);
  assert.throws(() => createInvite('One too many'), { code: 'FULL' });
  revokeInvite(listInvites()[0].id);
  assert.ok(createInvite('Fits now').code);
  resetInvites();
});
