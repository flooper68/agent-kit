import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, type Page } from '@playwright/test';
import type { Machine, Thread } from '@agent-kit/protocol';
import { addMachine, Harness } from './harness.ts';

// A machine gets another name from the app, and nothing loses it.

let mac: Harness;
let linux: Harness;
let page: Page;

test.beforeEach(async () => {
  [mac, linux] = [new Harness('studio-mac'), new Harness('linux-box')];
  await Promise.all([mac.startService(), linux.startService()]);
  ({ page } = await mac.openApp());
});
test.afterEach(async () => {
  await mac.close();
  await linux.close();
});

const panel = () => page.getByRole('dialog', { name: 'Settings' });
const button = (name: string) =>
  page.getByRole('button', { name, exact: true });
const dialog = (name: string) => page.getByRole('dialog', { name });
const machineOf = (h: Harness) => h.call<Machine>('GET', 'machine');

const openRename = async (name: string) => {
  await panel()
    .getByRole('button', { name: `Actions for ${name}` })
    .click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
};

test('renames a machine, keeps its threads, and the name after a restart', async () => {
  await linux.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'ask',
    message: { text: 'say Done.' },
    title: 'Review the list change',
  });
  await button('Settings').click();
  await addMachine(page, linux, true);
  await page.getByRole('radio', { name: 'List' }).click();
  await openRename('linux-box');
  const ask = dialog('Rename linux-box');
  const field = ask.getByLabel('Name');
  await expect(field).toHaveValue('linux-box');
  await field.fill('Build Box');
  await expect(field).toHaveValue('build-box');
  await field.fill('studio-mac');
  await expect(ask).toContainText(
    'studio-mac is already the name of another machine.'
  );
  await expect(ask.getByRole('button', { name: 'Rename' })).toBeDisabled();
  await field.fill('build-box');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await expect(ask).toBeHidden();

  await expect(
    panel().getByRole('button', { name: 'Actions for build-box' })
  ).toBeVisible();
  const row = page.locator('nav .row').filter({ hasText: 'Review the list' });
  await expect(row).toContainText('build-box');
  expect(await machineOf(linux)).toMatchObject({
    name: 'build-box',
    formerNames: ['linux-box'],
  });
  await expect
    .poll(async () => (await machineOf(mac)).peers)
    .toEqual(['build-box']);

  // The new name is kept, also while it is away.
  await linux.stopService();
  await expect(row).toContainText('build-box');
  await linux.startService();
  expect((await machineOf(linux)).name).toBe('build-box');
});

test('refuses while a linked machine would not follow', async () => {
  await button('Settings').click();
  await addMachine(page, linux, true);
  // As if the service on studio-mac were from before renaming.
  const db = new DatabaseSync(join(linux.folder, 'home', 'agent-kit.db'));
  db.prepare("UPDATE meta SET value = '[]' WHERE key = 'peerRenames'").run();
  db.close();
  await button('Close').click();
  await button('Settings').click();
  await page.getByRole('radio', { name: 'List' }).click();
  await openRename('linux-box');
  await expect(dialog('Rename linux-box')).toContainText(
    'Update Agent Kit on studio-mac first. Otherwise its threads lose the contact with this machine.'
  );
  await expect(dialog('Rename linux-box').getByLabel('Name')).toHaveCount(0);
});

test('allows an earlier name while a linked machine would not follow', async () => {
  await button('Settings').click();
  await addMachine(page, linux, true);
  await page.getByRole('radio', { name: 'List' }).click();
  await openRename('linux-box');
  await dialog('Rename linux-box').getByLabel('Name').fill('build-box');
  await dialog('Rename linux-box')
    .getByRole('button', { name: 'Rename' })
    .click();
  await expect
    .poll(async () => (await machineOf(mac)).peers)
    .toEqual(['build-box']);
  // Then studio-mac went back to a service from before renaming.
  const db = new DatabaseSync(join(linux.folder, 'home', 'agent-kit.db'));
  db.prepare("UPDATE meta SET value = '[]' WHERE key = 'peerRenames'").run();
  db.close();
  await button('Close').click();
  await button('Settings').click();
  await page.getByRole('radio', { name: 'List' }).click();
  await openRename('build-box');
  const ask = dialog('Rename build-box');
  await expect(ask).toContainText(
    'Until studio-mac has the update, this machine can only take back an earlier name: linux-box.'
  );
  const field = ask.getByLabel('Name');
  await expect(field).toHaveValue('linux-box');
  await field.fill('lab-box');
  await expect(ask).toContainText('Update Agent Kit on studio-mac first.');
  await expect(ask.getByRole('button', { name: 'Rename' })).toBeDisabled();
  await field.fill('linux-box');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await expect(ask).toBeHidden();
  expect((await machineOf(linux)).name).toBe('linux-box');
});
