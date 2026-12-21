import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Harness } from './harness.ts';

// A sent message stays near the end of the conversation with a small, fixed
// breathing space above the composer (never pushed to the top with a large
// empty void below it).

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const SHOTS = process.env.SHOTS;
const shot = async (name: string) => {
  if (!SHOTS) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${name}-${colorScheme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

const log = () => page.getByRole('log');
const message = () => page.getByLabel('Message', { exact: true });
const say = async (text: string) => {
  await message().fill(text);
  await message().press('Enter');
  await expect(message()).toHaveValue('');
};
const lines = (word: string, count: number) =>
  Array.from(
    { length: count },
    (_, i) => `${word} line ${i + 1} of the answer.`
  ).join('\n');

/** Where the last message of the person and the last row are in the log. */
const where = () =>
  log().evaluate((box) => {
    const b = box.getBoundingClientRect();
    const sent = [...box.querySelectorAll('[data-sent]')].at(-1)!;
    const rows = box.querySelectorAll('[data-key]');
    const last = rows[rows.length - 1]!;
    return {
      height: b.height,
      sentTop: sent.getBoundingClientRect().top - b.top,
      below: b.bottom - last.getBoundingClientRect().bottom,
      atEnd: box.scrollHeight - box.scrollTop - box.clientHeight < 2,
    };
  });

/** The end of a turn. The scripted agent answers word by word, which takes
 * longer than one wait on a busy machine (QA-48). */
const turnsEnded = (count: number) =>
  expect(log().getByText(/^Worked for/)).toHaveCount(count, {
    timeout: 45_000,
  });

test('keeps a sent message near the end with small breathing room below it', async () => {
  // Three turns that may each take long on a busy machine.
  test.setTimeout(150_000);
  const folder = join(h.folder, 'parser');
  mkdirSync(folder, { recursive: true });
  await h.call('POST', 'threads', {
    agent: 'fake',
    title: 'Fix the parser',
    folder,
    message: { text: lines('Earlier', 30) },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Fix the parser/ })
    .first()
    .click();
  await turnsEnded(1);
  await expect(
    log().getByText('Earlier line 30 of the answer.').nth(1)
  ).toBeVisible();

  // A short answer: stays near the bottom with only small breathing room below
  // it (not pushed up to the top of the viewport).
  await say('Short answer');
  await turnsEnded(2);
  await expect(log().getByText('Short answer').nth(1)).toBeVisible();
  await expect.poll(async () => (await where()).atEnd).toBe(true);
  const short = await where();
  expect(short.sentTop).toBeGreaterThan(short.height / 2);
  expect(short.below).toBeGreaterThanOrEqual(24);
  expect(short.below).toBeLessThanOrEqual(64);
  await shot('room-short');

  // A long answer: the end follows, and the same small room stays below it.
  await say(lines('Long', 40));
  await turnsEnded(3);
  await expect(
    log().getByText('Long line 40 of the answer.').nth(1)
  ).toBeVisible();
  await expect.poll(async () => (await where()).atEnd).toBe(true);
  const long = await where();
  expect(long.sentTop).toBeLessThan(0);
  expect(long.below).toBeGreaterThanOrEqual(24);
  expect(long.below).toBeLessThanOrEqual(64);
  await shot('room-long');

  // Reading back, and "Latest" brings the end again.
  await log().evaluate((box) => (box.scrollTop = 0));
  await page.getByRole('button', { name: 'Latest' }).click();
  await expect.poll(async () => (await where()).atEnd).toBe(true);
});
