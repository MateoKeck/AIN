// The keys that sign sessions and podcast feed addresses never rest on ACCESS_CODE alone:
// without SESSION_SECRET, a random secret is made once and kept in the data folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, statSync, existsSync, chmodSync, readdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';

process.env.ACCESS_CODE = 'a-guessable-phrase';
delete process.env.SESSION_SECRET;

const { serverSecret, feedToken, feedOwner, sessionCookie, validSession } = await import('../src/auth.js');
const { DATA_DIR } = await import('../src/paths.js');
const fresh = () => mkdtempSync(path.join(os.tmpdir(), 'aina-secret-'));

test('with no SESSION_SECRET a random secret is made once, kept private, and used again', () => {
  const dir = fresh();
  const first = serverSecret(dir, '');
  assert.match(first, /^[a-f0-9]{64}$/);
  const file = path.join(dir, 'server-secret');
  assert.equal(readFileSync(file, 'utf8').trim(), first);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600, 'readable by the server’s own user only');
  assert.equal(serverSecret(dir, ''), first, 'the same after a restart, so sign-ins and feed addresses survive it');
  assert.deepEqual(readdirSync(dir), ['server-secret'], 'no working file is left beside it');
  assert.notEqual(serverSecret(fresh(), ''), first, 'and different for every installation');
});

test('a secret file that came back readable by others is made owner-only before it is used', { skip: process.platform === 'win32' }, () => {
  const dir = fresh();
  const file = path.join(dir, 'server-secret');
  const mode = () => statSync(file).mode & 0o777;
  const secret = serverSecret(dir, '');
  chmodSync(file, 0o644); // restored from a backup, or copied by hand
  assert.equal(serverSecret(dir, ''), secret, 'the same secret');
  assert.equal(mode(), 0o600);
  // A damaged file with loose permissions: replaced, and the replacement is owner-only too.
  writeFileSync(file, 'damaged\n');
  chmodSync(file, 0o666);
  const next = serverSecret(dir, '');
  assert.match(next, /^[a-f0-9]{64}$/);
  assert.notEqual(next, secret);
  assert.equal(readFileSync(file, 'utf8'), next + '\n', 'nothing of the damaged file is left behind');
  assert.deepEqual(readdirSync(dir), ['server-secret']);
  assert.equal(mode(), 0o600);
});

test('servers that start at the same moment all end up signing with the same secret', async () => {
  const shared = fresh();
  const auth = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'auth.js')).href;
  // Each child is a server starting for the first time on the same data folder.
  const script = `const { serverSecret } = await import(${JSON.stringify(auth)}); process.stdout.write(serverSecret(${JSON.stringify(shared)}, ''));`;
  const env = { ...process.env, DATA_DIR: fresh(), ACCESS_CODE: 'a-guessable-phrase' };
  delete env.NODE_TEST_CONTEXT; delete env.SESSION_SECRET;
  const start = () => new Promise((resolve, reject) => execFile(process.execPath, ['--input-type=module', '-e', script], { env }, (err, out) => (err ? reject(err) : resolve(out))));
  const secrets = await Promise.all(Array.from({ length: 12 }, start));
  assert.match(secrets[0], /^[a-f0-9]{64}$/);
  assert.equal(new Set(secrets).size, 1, 'one secret between them');
  assert.equal(readFileSync(path.join(shared, 'server-secret'), 'utf8').trim(), secrets[0], 'and it is the one on disk');
  assert.deepEqual(readdirSync(shared), ['server-secret']);
});

test('SESSION_SECRET, when set, is used as it is and nothing is written', () => {
  const dir = fresh();
  assert.equal(serverSecret(dir, 'chosen-by-the-operator'), 'chosen-by-the-operator');
  assert.ok(!existsSync(path.join(dir, 'server-secret')));
});

test('a damaged secret file is replaced; a folder that cannot be written still gets a random secret', () => {
  const dir = fresh();
  writeFileSync(path.join(dir, 'server-secret'), 'not a secret\n');
  const made = serverSecret(dir, '');
  assert.match(made, /^[a-f0-9]{64}$/);
  assert.equal(serverSecret(dir, ''), made);

  const blocked = path.join(dir, 'server-secret', 'nested'); // a folder cannot be made inside a file
  const warn = console.warn; let said = '';
  console.warn = (m) => { said += m; };
  try {
    const a = serverSecret(blocked, ''), b = serverSecret(blocked, '');
    assert.match(a, /^[a-f0-9]{64}$/);
    assert.notEqual(a, b, 'never a fixed fallback');
  } finally { console.warn = warn; }
  assert.match(said, /SESSION_SECRET/, 'and the operator is told');
});

test('a feed address or a session cannot be used to test guesses at the access code', () => {
  assert.ok(existsSync(path.join(DATA_DIR, 'server-secret')), 'this server made its own secret at startup');
  const token = feedToken();
  assert.deepEqual(feedOwner(token), { invite: null });
  // What someone holding the address could compute if the key came from the code alone.
  const guessKey = crypto.createHash('sha256').update('aina-podcast-feed||a-guessable-phrase').digest();
  const guess = 'owner.' + crypto.createHmac('sha256', guessKey).update('owner').digest('base64url').slice(0, 32);
  assert.notEqual(token, guess);
  assert.equal(feedOwner(guess), null);

  const real = sessionCookie(false, Date.now(), null).split(';')[0]; // "de_session=<expiry>.<mac>"
  const [name, value] = real.split('=');
  const expiry = value.split('.')[0];
  const oldKey = crypto.createHash('sha256').update('daily-edition-session||a-guessable-phrase').digest();
  const forged = `${name}=${expiry}.${crypto.createHmac('sha256', oldKey).update(expiry).digest('base64url')}`;
  assert.ok(validSession(real), 'the real one is accepted');
  assert.ok(!validSession(forged), 'one signed with the code alone is not');
});
