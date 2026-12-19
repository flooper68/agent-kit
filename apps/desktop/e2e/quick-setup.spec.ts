import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { Harness } from './harness.ts';

let h: Harness;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ app, page } = await h.openApp());
});
test.afterEach(() => h.close());

const shot = async (name: string) => {
  if (!process.env.SHOTS) return;
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(350);
    await page.screenshot({
      path: `${process.env.SHOTS}/${name}-${theme}.png`,
    });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

test('New thread Quick setup shows 10 recent configurations and loads more on demand', async () => {
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 900)
  );

  // Create 13 threads in 13 distinct folders so Quick setup has 13 recent configs.
  for (let i = 1; i <= 13; i++) {
    const dir = join(h.folder, `repo-${String(i).padStart(2, '0')}`);
    mkdirSync(dir, { recursive: true });
    await h.call('POST', 'threads', {
      agent: 'fake',
      folder: dir,
      permission: 'edits',
      message: { text: `Initialise repo ${i}` },
    });
  }

  // Open New thread view.
  await page.getByRole('button', { name: 'New thread' }).first().click();

  const section = page.getByRole('region', { name: 'Quick setup' });
  await expect(section).toBeVisible();
  const cards = section.locator('button.setup');
  await expect(cards).toHaveCount(10);

  const loadMore = section.getByRole('button', { name: /Load more \(3\)/ });
  await expect(loadMore).toBeVisible();
  await shot('quick-setup');

  await loadMore.click();
  await expect(cards).toHaveCount(13);
  await expect(loadMore).toHaveCount(0);
});
