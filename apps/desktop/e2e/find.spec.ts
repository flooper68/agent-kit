import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Harness } from './harness.ts';

// ⌘F: the places in one thread where words stand, one after the other.

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const log = () => page.getByRole('log');
const bar = () => page.getByRole('search', { name: 'Find in this thread' });
const field = () => bar().getByRole('textbox');
const steps = () => log().getByRole('button', { name: /\d+ steps/ });
/** The words that are marked, and whether the first is in view. */
const marks = () =>
  page.evaluate(() => {
    const found = CSS.highlights.get('find');
    const ranges = [...(found ?? [])] as Range[];
    const first = ranges[0]?.getBoundingClientRect();
    const box = document.querySelector('[role="log"]')!.getBoundingClientRect();
    return {
      words: ranges.map((r) => r.toString()),
      seen: Boolean(
        first &&
          first.height &&
          first.top >= box.top &&
          first.bottom <= box.bottom
      ),
    };
  });

const start = async (text: string) => {
  const folder = join(h.folder, 'parser');
  mkdirSync(folder, { recursive: true });
  const { id } = await h.call<{ id: string }>('POST', 'threads', {
    agent: 'fake',
    title: 'Fix the parser',
    folder,
    permission: 'full',
    message: { text },
  });
  await expect
    .poll(async () => {
      const { threads } = await h.call<{
        threads: { id: string; status: string }[];
      }>('GET', 'threads');
      return threads.find((t) => t.id === id)?.status;
    })
    .not.toBe('working');
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Fix the parser/ })
    .first()
    .click();
};

test('goes through the places, from the newest, and around at the ends', async () => {
  await start(
    [
      'The Parser reads lists.',
      'think The loop ends early in the parser.',
      'run npm test',
      'run ls src',
      'Now the parser is fixed.',
    ].join('\n')
  );
  await expect(
    log().getByText('Now the parser is fixed.', { exact: true })
  ).toBeVisible();
  await h.menu('Find in Thread…');
  await expect(field()).toBeFocused();
  await field().fill('PARSER');
  // The newest first; the message that asked counts as a place too.
  await expect(bar()).toContainText('1 of 4');
  await expect(page.locator('.found-here')).toHaveText(
    'Now the parser is fixed.'
  );
  expect(await marks()).toEqual({ words: ['parser'], seen: true });

  // A thought inside folded steps: both open for it.
  await page.keyboard.press('Enter');
  await expect(bar()).toContainText('2 of 4');
  await expect(steps()).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.found-here')).toContainText(
    'The loop ends early in the parser.'
  );
  // And fold again when Find moves on.
  await page.keyboard.press('ArrowUp');
  await expect(bar()).toContainText('3 of 4');
  await expect(steps()).toHaveAttribute('aria-expanded', 'false');
  expect((await marks()).words).toEqual(['Parser']);

  await h.menu('Find Next');
  await expect(bar()).toContainText('4 of 4');
  await page.keyboard.press('Enter');
  await expect(bar()).toContainText('1 of 4');
  await page.keyboard.press('Shift+Enter');
  await expect(bar()).toContainText('4 of 4');
  await h.menu('Find Previous');
  await expect(bar()).toContainText('3 of 4');

  await field().fill('nowhere at all');
  await expect(bar()).toContainText('No results');
  await expect(page.locator('.found-here')).toHaveCount(0);

  // Esc goes back to the message, and nothing stays marked.
  await page.keyboard.press('Escape');
  await expect(bar()).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused();
  expect((await marks()).words).toEqual([]);
});

test('finds in the output of a step, and says what it cannot search', async () => {
  await start('print 400 0\nprint 300 0\nDone.');
  await expect(log().getByText('Done.', { exact: true })).toBeVisible();
  // Without the service it searches what the app has: the results came cut.
  await h.stopService();
  await h.menu('Find in Thread…');
  await field().fill('line 399');
  await expect(bar()).toContainText('No results');
  await expect(bar()).toContainText('Long results are not searched');

  // The service searches them whole. The rest comes, and the place is in
  // view inside its own box.
  await h.startService();
  await expect
    .poll(
      async () => {
        await field().press('Enter');
        return bar().textContent();
      },
      { timeout: 20_000 }
    )
    .toMatch(/^1 of 1/);
  await expect(steps()).toHaveAttribute('aria-expanded', 'true');
  await expect(
    log().getByRole('button', { name: /print 400/ })
  ).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(async () => (await marks()).words).toEqual(['line 399']);
  await expect.poll(async () => (await marks()).seen).toBe(true);
});
