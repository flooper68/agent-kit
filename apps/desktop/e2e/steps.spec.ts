import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Harness } from './harness.ts';

// What an agent does between two texts is one line.

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const log = () => page.getByRole('log');
const start = async (text: string, permission = 'full') => {
  const folder = join(h.folder, 'parser');
  mkdirSync(folder, { recursive: true });
  await h.call('POST', 'threads', {
    agent: 'fake',
    title: 'Fix the parser',
    folder,
    permission,
    message: { text },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Fix the parser/ })
    .first()
    .click();
};
const steps = () => log().getByRole('button', { name: /\d+ steps/ });

test('folds the steps between two texts into one line', async () => {
  await start(
    [
      'I look first.',
      'think The loop ends early.',
      'run npm test',
      'run ls src',
      'edit src/list.ts',
      'use thread_read {"thread":"nope"}',
      'Fixed.',
      'run git status',
      'Done.',
    ].join('\n')
  );
  await expect(log().getByText('Done.', { exact: true })).toBeVisible();
  await expect(steps()).toHaveText(
    /^5 steps\s*2 commands, 1 edit, 1 thought\s*1 failed$/
  );
  await expect(steps()).toHaveAttribute('aria-expanded', 'false');
  await expect(log().getByText('Ran npm test')).toHaveCount(0);
  // One step alone stays its own line.
  await expect(
    log().getByRole('button', { name: /Ran\s*git status/ })
  ).toBeVisible();

  await steps().focus();
  await page.keyboard.press('Enter');
  await expect(steps()).toHaveAttribute('aria-expanded', 'true');
  await expect(
    log().getByRole('button', { name: /Ran\s*npm test/ })
  ).toBeVisible();
  await expect(
    log().getByRole('button', { name: /Read thread\s*nope\s*Failed/ })
  ).toBeVisible();
  // Each step inside stays folded.
  await expect(
    log().getByText('The loop ends early.', { exact: true })
  ).toHaveCount(0);
  await page.keyboard.press(' ');
  await expect(steps()).toHaveAttribute('aria-expanded', 'false');
});

test('says what runs, and stays open when the turn ends', async () => {
  await start('First.\nrun ls\nrun npm test\nwait 1500\nrun git status\nDone.');
  await expect(steps()).toHaveText(/^Thinking\s*2 steps$/);
  await steps().click();
  await expect(steps()).toHaveText(/^2 steps\s*2 commands$/);
  await expect(log().getByText('Done.', { exact: true })).toBeVisible({
    timeout: 10_000,
  });
  // Nothing folded by itself.
  await expect(steps()).toHaveAttribute('aria-expanded', 'true');
  await expect(steps()).toHaveText(/^3 steps\s*3 commands$/);
});

test('says when it waits for you', async () => {
  await start('edit src/a.ts\nedit src/b.ts\nrun npm install', 'ask');
  await expect(steps()).toHaveText(
    /^Run\s*npm install\s*Waiting for you\s*3 steps$/
  );
  await page.getByRole('button', { name: 'Decline' }).click();
  await expect(steps()).toHaveText(/^3 steps\s*2 edits\s*1 declined$/);
});

test('shows how long a command runs, and follows its output', async () => {
  await start('print 120 50\nDone.');
  const line = log().getByRole('button', { name: /^Running\s*print 120/ });
  await expect(line).toHaveText(/\ds/, { timeout: 5000 });
  await line.click();
  const output = log().locator('.details pre').last();
  await expect(output).toContainText('line 60', { timeout: 10_000 });
  // At its end while it grows.
  const atEnd = () =>
    output.evaluate(
      (pre) => pre.scrollHeight - pre.scrollTop - pre.clientHeight
    );
  await expect.poll(atEnd).toBeLessThan(4);
  await expect(log().getByText('Done.', { exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await expect(output).toContainText('line 120');
});
