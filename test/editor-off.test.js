// With no ADMIN_TOKEN there is no editor session to be had.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_TOKEN = ''; // set, not deleted: a developer's own .env must not switch it on for this test
const { start, server } = await import('../src/server.js');
const { adminCookie, validAdminSession } = await import('../src/auth.js');
const { port } = await start(0, '127.0.0.1');
const base = `http://127.0.0.1:${port}`;
test.after(() => server.close());

test('the editor session endpoints do not exist without ADMIN_TOKEN', async () => {
  assert.equal((await fetch(base + '/api/admin/session')).status, 404);
  assert.equal((await fetch(base + '/api/admin/session', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: '{"token":""}' })).status, 404);
  assert.equal(validAdminSession(adminCookie(false).split(';')[0]), false, 'a cookie signed with no token is worth nothing');
  assert.equal((await (await fetch(base + '/api/config')).json()).editor, false);
});
