// Where the app keeps its files (content library, audio cache, cost metrics).
// Under `npm test` each test process gets its own throwaway folder, so tests never touch real data.
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// The test check comes first: a DATA_DIR exported in the developer's shell must not point the
// tests (which clear the library and the metrics) at real data.
export const DATA_DIR = process.env.NODE_TEST_CONTEXT
  ? mkdtempSync(path.join(os.tmpdir(), 'daily-edition-test-'))
  : process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.join(ROOT, 'data');
