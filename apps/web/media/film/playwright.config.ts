import { defineConfig } from '@playwright/test';

const port = Number(process.env.FILM_PORT || 8896);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error('Invalid FILM_PORT');
const baseURL = 'http://127.0.0.1:' + port;
export default defineConfig({
  testDir: '../../tmp/film',
  testMatch: '**/*.film.ts',
  workers: 1,
  reporter: 'list',
  outputDir:
    process.env.E2E_RECORD === '1'
      ? '../../tmp/film-takes'
      : '../../tmp/film-rehearsal',
  timeout: 120000,
  expect: { timeout: 20000 },
  use: { baseURL, trace: 'off' },
});
