// The picture cache when a publisher is removed while one of its pictures is still downloading.
// Nothing here touches the network: the name lookup and the HTTP request are stand-ins, and the
// picture is a few bytes that start like a PNG.
import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { Readable } from 'node:stream';
import { DATA_DIR } from '../src/paths.js';
import { removePublisher, unblockPublisher } from '../src/library.js';

const DIR = path.join(DATA_DIR, 'images');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const cached = (id) => (existsSync(DIR) ? readdirSync(DIR).filter((f) => f.startsWith(id)) : []);
const owners = () => JSON.parse(readFileSync(path.join(DIR, 'owners.json'), 'utf8'));

/**
 * A stand-in picture server. Each request waits until the test lets it answer, so the test can
 * act while the download is under way. `asked` resolves when a request has gone out.
 */
function pictureServer(t) {
  let answer, sent;
  const asked = new Promise((r) => { sent = r; });
  const gate = new Promise((r) => { answer = r; });
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  t.mock.method(http, 'get', (_url, _opts, onResponse) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    gate.then(() => onResponse(Object.assign(Readable.from([PNG]), { statusCode: 200, headers: {} })));
    sent();
    return req;
  });
  return { asked, answer };
}

const images = await import('../src/images.js');

test('a picture is downloaded once, recorded against its publisher, and deleted with it', async (t) => {
  const server = pictureServer(t);
  const pic = images.registerImage({ url: 'http://pictures.example.org/kept.png', group: 'kept-publisher' });
  const pending = images.imageFor(pic.id);
  await server.asked;
  server.answer();
  const got = await pending;
  assert.equal(got?.type, 'image/png');
  assert.deepEqual(cached(pic.id), [`${pic.id}.png`]);
  await images.ownersSaved();
  assert.equal(owners()[pic.id], 'kept-publisher');

  assert.equal(http.get.mock.callCount(), 1);
  assert.equal((await images.imageFor(pic.id))?.type, 'image/png');
  assert.equal(http.get.mock.callCount(), 1, 'the second request is served from disk');

  assert.equal(images.dropImagesOf('kept-publisher'), 1);
  assert.deepEqual(cached(pic.id), []);
  await images.ownersSaved();
  assert.equal(owners()[pic.id], undefined);
  assert.equal(await images.imageFor(pic.id), null, 'and it is not fetched again');
  assert.equal(http.get.mock.callCount(), 1);
});

test('a publisher removed while its picture is downloading: the picture is not kept', async (t) => {
  const server = pictureServer(t);
  const pic = images.registerImage({ url: 'http://pictures.example.org/mid-download.png', group: 'removed-publisher' });
  const pending = images.imageFor(pic.id);
  await server.asked;                          // the request is out
  images.dropImagesOf('removed-publisher');    // the editor removes the publisher
  server.answer();                             // then the picture arrives
  assert.equal(await pending, null);
  assert.deepEqual(cached(pic.id), [], 'nothing was written');
  await images.ownersSaved();
  assert.equal(owners()[pic.id], undefined);

  // The interruption is not held against the picture: once it is listed again it is fetched
  // straight away, not after the ten-minute wait that follows a broken picture.
  images.registerImage({ url: 'http://pictures.example.org/mid-download.png', group: 'removed-publisher' });
  assert.equal((await images.imageFor(pic.id))?.type, 'image/png');
  assert.equal(http.get.mock.callCount(), 2);
});

test('a picture that is not an image is not asked for again straight away', async (t) => {
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  t.mock.method(http, 'get', (_url, _opts, onResponse) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    queueMicrotask(() => onResponse(Object.assign(Readable.from([Buffer.from('<html>not a picture</html>')]), { statusCode: 200, headers: {} })));
    return req;
  });
  const pic = images.registerImage({ url: 'http://pictures.example.org/broken.png', group: 'kept-publisher' });
  assert.equal(await images.imageFor(pic.id), null);
  assert.equal(await images.imageFor(pic.id), null);
  assert.equal(http.get.mock.callCount(), 1, 'the wait after a real failure still applies');
});

test('a blocked publisher: its pictures are neither listed nor fetched, until it is allowed back', async (t) => {
  const server = pictureServer(t);
  server.answer(); // nothing to wait for here: every request is answered at once
  const picture = { url: 'http://pictures.example.org/blocked.png', group: 'blocked-publisher' };
  t.after(() => unblockPublisher('blocked-publisher'));

  // Listed before the removal, asked for after it (the removal's own clean-up has not run yet).
  const pic = images.registerImage(picture);
  removePublisher('blocked-publisher');
  assert.equal(await images.imageFor(pic.id), null);
  assert.equal(http.get.mock.callCount(), 0, 'no request goes out for a blocked publisher');
  images.dropImagesOf('blocked-publisher');

  // A story that was being written when the publisher was removed finishes afterwards.
  assert.equal(images.registerImage(picture), null, 'its picture is not put back on the list');
  assert.equal(await images.imageFor(pic.id), null);
  assert.equal(http.get.mock.callCount(), 0);
  assert.deepEqual(cached(pic.id), []);

  unblockPublisher('blocked-publisher');
  assert.equal(images.registerImage(picture)?.id, pic.id, 'allowed back: listed again');
  assert.equal((await images.imageFor(pic.id))?.type, 'image/png', 'and fetched without a wait');
  assert.equal(http.get.mock.callCount(), 1);
});

test('a publisher removed while its picture is being written: the file is taken back out', async (t) => {
  const server = pictureServer(t);
  const pic = images.registerImage({ url: 'http://pictures.example.org/mid-write.png', group: 'removed-while-writing' });
  // The removal lands between the bytes reaching disk and the file getting its final name.
  const realWrite = fsp.writeFile;
  t.mock.method(fsp, 'writeFile', async (file, ...rest) => {
    await realWrite(file, ...rest);
    if (String(file).endsWith(`${pic.id}.png.tmp`)) images.dropImagesOf('removed-while-writing');
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const pending = images.imageFor(pic.id);
  await server.asked;
  server.answer();
  assert.equal(await pending, null);
  assert.deepEqual(cached(pic.id), [], 'neither the picture nor its temporary file is left behind');
});

test('a publisher removed just as its picture gets its final name: the file is deleted again', async (t) => {
  const server = pictureServer(t);
  const pic = images.registerImage({ url: 'http://pictures.example.org/mid-rename.png', group: 'removed-while-renaming' });
  const realRename = fsp.rename;
  t.mock.method(fsp, 'rename', async (from, to) => {
    await realRename(from, to);
    if (String(to).endsWith(`${pic.id}.png`)) images.dropImagesOf('removed-while-renaming');
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const pending = images.imageFor(pic.id);
  await server.asked;
  server.answer();
  assert.equal(await pending, null);
  assert.deepEqual(cached(pic.id), []);
  await images.ownersSaved();
  assert.equal(owners()[pic.id], undefined);
});

test('a publisher removed while its cached picture is being read: the bytes are not sent', async (t) => {
  const server = pictureServer(t);
  server.answer();
  const pic = images.registerImage({ url: 'http://pictures.example.org/mid-read.png', group: 'removed-while-reading' });
  assert.equal((await images.imageFor(pic.id))?.type, 'image/png', 'downloaded and cached');
  assert.equal((await images.imageFor(pic.id))?.type, 'image/png', 'and served from disk');

  // The removal lands after the file has been read and before it is sent.
  const realRead = fsp.readFile;
  t.mock.method(fsp, 'readFile', async (file, ...rest) => {
    const buf = await realRead(file, ...rest);
    if (String(file).endsWith(`${pic.id}.png`)) images.dropImagesOf('removed-while-reading');
    return buf;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  assert.equal(await images.imageFor(pic.id), null);
  assert.deepEqual(cached(pic.id), []);
});

test('a second request during a download waits for it instead of reading the file early', async (t) => {
  const server = pictureServer(t);
  const pic = images.registerImage({ url: 'http://pictures.example.org/twice.png', group: 'kept-publisher' });
  // The second request arrives when the file has its final name but its owner is not recorded yet.
  let second;
  const realRename = fsp.rename;
  t.mock.method(fsp, 'rename', async (from, to) => {
    await realRename(from, to);
    if (String(to).endsWith(`${pic.id}.png`)) second = images.imageFor(pic.id);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const first = images.imageFor(pic.id);
  await server.asked;
  server.answer();
  const got = await first;
  assert.equal(got?.type, 'image/png');
  assert.equal(await second, got, 'the same result as the download, not a separate read of the file');
  assert.equal(http.get.mock.callCount(), 1);
});

test('a cached picture with no recorded owner yet is still checked against the publisher it is listed under', async (t) => {
  const pic = images.registerImage({ url: 'http://pictures.example.org/unrecorded.png', group: 'listed-publisher' });
  mkdirSync(DIR, { recursive: true });
  writeFileSync(path.join(DIR, `${pic.id}.png`), PNG); // on disk, but nothing in the record
  assert.equal(owners()[pic.id], undefined);
  assert.equal((await images.imageFor(pic.id))?.type, 'image/png', 'served while the publisher stands');

  const realRead = fsp.readFile;
  t.mock.method(fsp, 'readFile', async (file, ...rest) => {
    const buf = await realRead(file, ...rest);
    if (String(file).endsWith(`${pic.id}.png`)) images.dropImagesOf('listed-publisher');
    return buf;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.equal(await images.imageFor(pic.id), null, 'removed during the read: the bytes are not sent');
  assert.deepEqual(cached(pic.id), []);
});
