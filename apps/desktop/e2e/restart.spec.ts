import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Harness } from './harness.ts';

// Restart agent: its program ends, the conversation stays.

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const RESTARTED =
  'You restarted the agent. It starts again with your next message.';
const log = () => page.getByRole('log');
const start = async (text: string) => {
  const folder = join(h.folder, 'parser');
  mkdirSync(folder, { recursive: true });
  await h.call('POST', 'threads', {
    agent: 'fake',
    title: 'Fix the parser',
    folder,
    permission: 'full',
    message: { text },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Fix the parser/ })
    .first()
    .click();
};
const menu = async () => {
  // The one in the header, after the sidebar's.
  await page
    .getByRole('button', { name: 'Actions for Fix the parser' })
    .last()
    .click();
  return page.getByRole('menu');
};

test('restarts at once when nothing runs', async () => {
  await start('Done.');
  await expect(log().getByText('Done.', { exact: true })).toHaveCount(2);
  await (await menu())
    .getByRole('menuitem', { name: 'Restart agent', exact: true })
    .click();
  await expect(log().getByText(RESTARTED)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('asks first when it stops work, and the next message goes on', async () => {
  await start('wait 600000');
  await expect(
    page.getByRole('button', { name: 'Stop', exact: true })
  ).toBeVisible();
  await (await menu())
    .getByRole('menuitem', { name: 'Restart agent…' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Restart Fake?' });
  await expect(dialog).toContainText(
    'It stops what it does now. The conversation stays.'
  );
  await dialog.getByRole('button', { name: 'Restart' }).click();
  await expect(log().getByText(RESTARTED)).toBeVisible();
  await expect(log().getByText('You stopped this turn')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Stop', exact: true })
  ).toBeHidden();

  const field = page.getByRole('textbox', { name: 'Message' });
  await field.fill('Go on.');
  await field.press('Enter');
  await expect(log().getByText('Go on.', { exact: true })).toHaveCount(2);
});

test('ends what runs in the background after a stop', async () => {
  await start('background\nwait 600000');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  const line = page.getByText(
    'A command still runs in the background. Restarting the agent ends it.'
  );
  await expect(line).toBeVisible();
  await page.getByRole('button', { name: 'Restart agent' }).click();
  await expect(line).toBeHidden();
  await expect(log().getByText(RESTARTED)).toBeVisible();
});
