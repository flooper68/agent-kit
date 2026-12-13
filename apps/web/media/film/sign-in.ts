import { type Page, expect } from '@playwright/test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Only the fresh simulator's fictional mailbox is used. Finish before capture.
export async function signInForFilm(page: Page) {
  const port = Number(process.env.FILM_PORT || 8896);
  const base = 'http://127.0.0.1:' + port;
  await page.goto(base + '/app');
  await expect(page).toHaveURL(base + '/sign-in');
  await page.getByLabel('Email address').fill('owner@example.test');
  await page.getByRole('button', { name: /Email me a code/ }).click();
  await page.getByLabel('Sign-in code').waitFor();
  const tmp = fileURLToPath(new URL('../../tmp/', import.meta.url));
  const folder = readFileSync(join(tmp, 'film-mail-' + port), 'utf8');
  if (
    !folder.startsWith(join(tmp, 'film-state-')) ||
    !folder.endsWith('/server/.wrangler/tmp/email')
  )
    throw new Error('Expected local film mailbox');
  const files = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.txt'))
    .map((f) => join(folder, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  const code =
    files[0] && readFileSync(files[0], 'utf8').match(/\b\d{8}\b/)?.[0];
  if (!code) throw new Error('No synthetic sign-in message');
  await page.getByLabel('Sign-in code').fill(code);
  await page.getByRole('button', { name: /Open console/ }).click();
  await expect(page).toHaveURL(base + '/app');
}
