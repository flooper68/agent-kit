import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// The card above the composer: the threads that this one started, and its
// helpers, while they work or need you and the activity panel is closed.

let h: Harness;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  h = new Harness('studio-mac');
  await h.startService();
  ({ app, page } = await h.openApp());
});
test.afterEach(() => h.close());

const SHOTS = process.env.SHOTS;
const card = () => page.getByRole('region', { name: 'Threads' }).first();
const panel = () => page.getByRole('complementary', { name: 'Activity' });
const title = () => page.getByRole('heading', { level: 1 });
const child = (of: object) => `call thread_start ${JSON.stringify(of)}`;
const resize = (width: number, height = 800) =>
  app.evaluate(
    ({ BrowserWindow }, size) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(size[0]!, size[1]!),
    [width, height]
  );
const boss = (lines: string[]) =>
  h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    title: 'Plan the release',
    message: { text: [...lines, 'wait 60000'].join('\n') },
  });
const open = async (name: string) => {
  await page.locator('nav .row').filter({ hasText: name }).first().click();
  await expect(title()).toHaveText(name);
};

test('shows what works or needs you, stops a thread, and leads to the panel', async () => {
  await boss([
    child({ title: 'Write the notes', message: 'hi' }),
    child({ title: 'Build packages', message: 'wait 60000' }),
    child({ title: 'Check the upgrade', message: 'ask Which version?' }),
    'behind 60000 Read the old notes',
  ]);
  await resize(1200);
  await open('Plan the release');
  const rows = card().getByRole('listitem');
  await expect(card().getByRole('heading')).toHaveText(
    'Threads · 1 needs you · 2 running'
  );
  // What needs you first, then what works, the oldest on top; then what ended.
  await expect(rows).toHaveText(
    [
      /^Check the upgradeHas a question for you$/,
      /^Build packages\d+s$/,
      /^Read the old notes\d+s$/,
      /^Finished1$/,
    ],
    { timeout: 10_000 }
  );
  await expect(
    rows.first().getByRole('img', { name: 'Needs you' })
  ).toBeVisible();
  await expect(rows.nth(1).getByRole('img', { name: 'Working' })).toBeVisible();
  if (SHOTS)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(300);
      await page.screenshot({
        path: `${SHOTS}/thread-card-${colorScheme}.png`,
      });
    }

  // A helper has no Stop; a thread has, and it asks nothing.
  await expect(rows.nth(2).getByRole('button', { name: /^More/ })).toHaveCount(
    0
  );
  await rows.nth(1).hover();
  await rows
    .nth(1)
    .getByRole('button', { name: 'More for Build packages' })
    .click();
  if (SHOTS) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/thread-card-menu.png` });
  }
  await page.getByRole('menuitem', { name: 'Stop', exact: true }).click();
  await expect(rows).toHaveText([
    /^Check the upgrade/,
    /^Read the old notes/,
    /^Finished2$/,
  ]);
  await expect(card().getByRole('heading')).toHaveText(
    'Threads · 1 needs you · 1 running'
  );

  // Finished opens the panel there, and the card goes while it is open.
  await rows.last().getByRole('button').click();
  const threads = panel().getByRole('region', { name: 'Threads' });
  await expect(threads.getByRole('listitem')).toHaveText([
    /^Check the upgradeHas a question for you/,
    /^Read the old notes/,
    /^Finished2$/,
    /^Build packages/,
    /^Write the notes/,
  ]);
  await expect(page.getByRole('region', { name: 'Threads' })).toHaveCount(1);
  if (SHOTS)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(300);
      await page.screenshot({
        path: `${SHOTS}/thread-card-panel-${colorScheme}.png`,
      });
    }
  await threads.getByRole('button', { name: /^Finished/ }).click();
  await expect(threads.getByRole('listitem')).toHaveCount(3);
  await page.getByRole('button', { name: 'Hide activity' }).click();

  // A row opens its thread, which started none.
  await rows.first().getByRole('button').click();
  await expect(title()).toHaveText('Check the upgrade');
  await expect(page.getByRole('region', { name: 'Threads' })).toHaveCount(0);
});

test('shows four rows at most, and the rest in the panel', async () => {
  await boss(
    ['One', 'Two', 'Three', 'Four', 'Five'].map((title) =>
      child({ title, message: 'wait 60000' })
    )
  );
  await resize(1200);
  await open('Plan the release');
  const rows = card().getByRole('listitem');
  await expect(rows).toHaveText([/^One/, /^Two/, /^Three/, /^2 more$/]);
  await rows.last().getByRole('button').click();
  await expect(
    panel().getByRole('region', { name: 'Threads' }).getByRole('listitem')
  ).toHaveCount(5);
  // Stopping all ends the card.
  await page.getByRole('button', { name: 'Hide activity' }).click();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  const { threads } = await h.call<{ threads: Thread[] }>('GET', 'threads');
  for (const { id, title } of threads)
    if (title !== 'Plan the release')
      await h.call('POST', `threads/${id}/stop`);
  await expect(page.getByRole('region', { name: 'Threads' })).toHaveCount(0);
});
