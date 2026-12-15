import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// A day without the mouse: what has the focus after each step, and never nothing.

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness('studio-mac');
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const SHOTS = process.env.SHOTS;
const message = () => page.getByLabel('Message', { exact: true });
const log = () => page.getByRole('log');
const scrollTop = () => log().evaluate((el) => el.scrollTop);
/** What has the focus, in words. Never the page itself. */
const focused = async () => {
  const what = () =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return 'nothing';
      return (
        el.getAttribute('aria-label') ??
        el.getAttribute('role') ??
        el.textContent?.trim().slice(0, 40) ??
        el.tagName
      );
    });
  await expect.poll(what).not.toBe('nothing');
  return what();
};
/** Waits until the panel has the focus, as a person sees it open. */
const inPanel = () =>
  expect
    .poll(() =>
      page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))
    )
    .toBe(true)
    // Radix listens for Esc a moment after the focus came.
    .then(() => page.waitForTimeout(300));
const command = process.platform === 'darwin' ? 'Meta' : 'Control';

test('walks the window with keys only', async () => {
  const folder = join(h.folder, 'parser');
  mkdirSync(folder, { recursive: true });
  const long = Array.from({ length: 120 }, (_, i) => `Line-${i + 1}.`);
  const { id } = await h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    folder,
    title: 'Fix the parser',
    message: { text: long.join('\n') },
  });
  await expect
    .poll(async () => (await h.call<Thread>('GET', `threads/${id}`)).status, {
      timeout: 30_000,
    })
    .not.toBe('working');
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Fix the parser/ })
    .first()
    .click();
  await message().focus();
  await expect(log()).toContainText('Line-120.', { timeout: 30_000 });
  await expect.poll(scrollTop).toBeGreaterThan(0);

  // The conversation scrolls from the message.
  const end = await scrollTop();
  await page.keyboard.press('PageUp');
  await expect.poll(scrollTop).toBeLessThan(end);
  await expect(message()).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect.poll(scrollTop).toBeGreaterThan(end - 5);
  await page.keyboard.press(`${command}+ArrowUp`);
  await expect.poll(scrollTop).toBe(0);
  // What is seen is the first row of the thread.
  await expect(log().locator('[data-key]').first()).toBeInViewport();
  await page.keyboard.press(`${command}+ArrowDown`);
  await expect.poll(scrollTop).toBeGreaterThan(end - 5);
  // With text the keys move the cursor, as everywhere.
  await message().fill('a\nb');
  await page.keyboard.press(`${command}+ArrowUp`);
  await expect.poll(scrollTop).toBeGreaterThan(end - 5);
  await message().fill('');

  // F6 goes around: sidebar, conversation, message, and back.
  await page.keyboard.press('F6');
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest('nav')))
    .toBe(true);
  await focused();
  await page.keyboard.press('F6');
  await expect(log()).toBeFocused();
  await page.keyboard.press('F6');
  await expect(message()).toBeFocused();
  await page.keyboard.press('Shift+F6');
  await expect(log()).toBeFocused();
  await page.keyboard.press('Shift+F6');
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest('nav')))
    .toBe(true);

  // Settings give the focus back, also when the place is gone.
  await message().focus();
  await h.menu('Settings…');
  await inPanel();
  await page.keyboard.press('Escape');
  await expect(message()).toBeFocused();
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  await settings.focus();
  await page.keyboard.press('Enter');
  await inPanel();
  await page.keyboard.press('Escape');
  await expect(settings).toBeFocused();

  // Search, while Settings are open, comes in their place.
  await h.menu('Settings…');
  await h.menu('Search…');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeHidden();
  await inPanel();
  await page.keyboard.press('Escape');
  await focused();

  // The line beside the sidebar is a stop, and ← → change the width.
  const line = page.getByRole('separator', { name: 'Resize the sidebar' });
  await line.focus();
  const width = Number(await line.getAttribute('aria-valuenow'));
  await page.keyboard.press('ArrowRight');
  await expect(line).toHaveAttribute('aria-valuenow', String(width + 16));
  if (SHOTS)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SHOTS}/1-line-${colorScheme}.png` });
    }
  await page.keyboard.press('ArrowLeft');
  await expect(line).toHaveAttribute('aria-valuenow', String(width));
});

test('the files of a message are one stop, and ⌫ removes one', async () => {
  const text = (name: string) => ({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from('One line.\n'),
  });
  await page
    .locator('input[type=file]')
    .setInputFiles([text('notes.txt'), text('plan.txt'), text('todo.txt')]);
  const chips = page.locator('.attached .file-chip');
  await expect(chips).toHaveCount(3);
  const stops = page.locator('.attached button[tabindex="0"]');
  await expect(stops).toHaveCount(1);

  await message().focus();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('.attached')).toContainText('todo.txt');
  // Into the list from the message, then along it.
  const inList = () =>
    page.evaluate(() => !!document.activeElement?.closest('.attached'));
  await expect.poll(inList).toBe(true);
  await page.keyboard.press('Home');
  const first = page.getByRole('button', { name: 'notes.txt', exact: true });
  await first.focus();
  // Past its other buttons to the next file.
  await page.keyboard.press('ArrowRight');
  await expect(first).not.toBeFocused();
  for (let i = 0; i < 3; i++)
    if (
      !(await page
        .getByRole('button', { name: 'plan.txt', exact: true })
        .evaluate((el) => el === document.activeElement))
    )
      await page.keyboard.press('ArrowRight');
  await expect(
    page.getByRole('button', { name: 'plan.txt', exact: true })
  ).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(chips).toHaveCount(2);
  await expect(page.locator('.attached')).not.toContainText('plan.txt');
  await expect(
    page.getByRole('button', { name: 'todo.txt', exact: true })
  ).toBeFocused();
  await expect(stops).toHaveCount(1);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Delete');
  await expect(chips).toHaveCount(0);
  await expect(message()).toBeFocused();
});

test('F6 reaches the activity panel at its first fold, and goes on', async () => {
  await h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    message: { text: 'Nowhere in particular' },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Nowhere in particular/ })
    .first()
    .click();
  const show = page.getByRole('button', { name: 'Show activity' });
  if (await show.isVisible()) await show.click();
  const panel = page.getByRole('complementary', { name: 'Activity' });
  await expect(panel).toBeVisible();
  const inNav = () =>
    page.evaluate(() => !!document.activeElement?.closest('nav'));
  await message().focus();
  await page.keyboard.press('F6');
  await expect(
    panel.getByRole('button', { name: 'Setup', exact: true })
  ).toBeFocused();
  await page.keyboard.press('F6');
  await expect.poll(inNav).toBe(true);
  await page.keyboard.press('Shift+F6');
  await expect(
    panel.getByRole('button', { name: 'Setup', exact: true })
  ).toBeFocused();
  await page.keyboard.press('Shift+F6');
  await expect(message()).toBeFocused();
});
