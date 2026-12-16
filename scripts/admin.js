// Editorial controls for a RUNNING server. Needs ADMIN_TOKEN in .env (12+ characters).
//   npm run admin -- library
//   npm run admin -- correct <storyId> "Correction note" ["New summary"]
//   npm run admin -- lift-correction <storyId>     (show the newsroom text again)
//   npm run admin -- remove-story <storyId>        (stays removed across refreshes, with any later report on it)
//   npm run admin -- restore-story <storyId>
//   npm run admin -- remove-publisher <group>      (e.g. globalvoices: deletes its content and blocks re-ingestion)
//   npm run admin -- unblock-publisher <group>
//   npm run admin -- invite "Name"                 (a personal access code; shown once, here)
//   npm run admin -- invites                       (who has a code, and when they last opened the app)
//   npm run admin -- revoke-invite <inviteId>
//   npm run admin -- invites-confirm               (after a damaged invite file: the recovered list is complete)
import '../src/env.js';

const [cmd, a, b, c] = process.argv.slice(2);
const base = `http://127.0.0.1:${process.env.PORT || 3000}`;
const token = process.env.ADMIN_TOKEN || '';
if (token.length < 12) { console.error('Set ADMIN_TOKEN (12+ characters) in .env and restart the server.'); process.exit(1); }

const call = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { 'x-admin-token': token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};
const routes = {
  library: () => call('GET', '/api/admin/library'),
  correct: () => call('POST', '/api/admin/correct', { id: a, note: b, summary: c }),
  'lift-correction': () => call('POST', '/api/admin/correct', { id: a, clear: true }),
  'remove-story': () => call('POST', '/api/admin/remove-story', { id: a }),
  'restore-story': () => call('POST', '/api/admin/restore-story', { id: a }),
  'remove-publisher': () => call('POST', '/api/admin/remove-publisher', { group: a }),
  'unblock-publisher': () => call('POST', '/api/admin/unblock-publisher', { group: a }),
  invite: () => call('POST', '/api/admin/invite', { name: a }),
  invites: () => call('GET', '/api/admin/invites'),
  'revoke-invite': () => call('POST', '/api/admin/revoke-invite', { id: a }),
  'invites-confirm': () => call('POST', '/api/admin/invites-confirm', {}),
};
if (!routes[cmd]) { console.error('Commands: ' + Object.keys(routes).join(', ')); process.exit(1); }
try {
  const { status, data } = await routes[cmd]();
  console.log(status === 200 ? JSON.stringify(data, null, 2) : `Failed (${status}): ${data.error || 'unknown error'}`);
  process.exit(status === 200 ? 0 : 1);
} catch { console.error(`Could not reach the server at ${base}. Is it running?`); process.exit(1); }
