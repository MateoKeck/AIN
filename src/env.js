// Loads settings from a local .env file if there is one (see .env.example).
// Imported first by server.js so every other module sees the values.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

try {
  process.loadEnvFile?.(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env'));
} catch { /* no .env file: use the real environment */ }
