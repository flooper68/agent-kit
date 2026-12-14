import { expect, test, type Page } from '@playwright/test';
import type { AgentKind, Thread } from '@agent-kit/protocol';
import { addMachine, Harness } from './harness.ts';

// Installing and updating the programs, with small scripts in their place.

let mac: Harness;
let linux: Harness;
let page: Page;

test.beforeEach(async () => {
  mac = new Harness('studio-mac', 'all');
  linux = new Harness('linux-box', 'all');
  await Promise.all([mac.startService(), linux.startService()]);
  ({ page } = await mac.openApp());
});
test.afterEach(async () => {
  for (const h of [mac, linux]) await h.close();
});

const panel = () => page.getByRole('dialog', { name: 'Settings' });
const button = (name: string) =>
  panel().getByRole('button', { name, exact: true });
const tab = (name: string) =>
  panel().getByRole('radio', { name: new RegExp(`^${name}`) });
const row = (name: string) =>
  panel()
    .getByRole('list', { name: /^Providers on/ })
    .getByRole('listitem')
    .filter({ hasText: name });
const inRow = (name: string, label: string) =>
  row(name).getByRole('button', { name: label, exact: true });
/** Opens the list of linux-box, with what its makers offer now. */
const open = async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await addMachine(page, linux, false);
  for (const h of [mac, linux]) await h.call('GET', 'machine?refresh');
  await button('Providers').click();
  await tab('linux-box').click();
};
const variable = async (name: string, value: string) => {
  await button(`Open ${name}`).click();
  await button('Add').click();
  const dialog = page.getByRole('dialog', { name: /^Add a variable/ });
  await dialog.getByLabel('Name').fill('FAKE_UPDATE');
  await dialog.getByLabel('Value').fill(value);
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).toBeHidden();
  await button('Providers').last().click();
};
const start = (agent: AgentKind, text: string) =>
  linux.call<Thread>('POST', 'threads', {
    agent,
    permission: 'full',
    title: 'Fix the parser',
    message: { text },
  });

test('updates all machines, and waits for threads that work', async () => {
  linux.programs({ claude: '2.1.350', codex: '1.2.0', antigravity: '1.0.0' });
  mac.programs({ codex: '1.2.0' });
  const { id } = await start('claude', 'wait 60000');
  await open();
  await expect(panel()).toContainText('3 updates on 2 machines');
  await expect(tab('linux-box')).toHaveAccessibleName(
    'linux-box has an update for Claude and Codex'
  );
  await expect(inRow('Antigravity', 'Update')).toBeHidden();
  await button('Update all').click();
  await expect(row('Claude')).toContainText(
    '2.1.350 waits until 1 thread finishes'
  );
  await expect(row('Codex')).toContainText('1.2.0');
  await expect(inRow('Codex', 'Update')).toBeHidden();
  await inRow('Claude', 'Cancel').click();
  await expect(panel()).toContainText('1 update on 1 machine');
  await inRow('Claude', 'Update').click();
  await expect(row('Claude')).toContainText('waits until');
  await linux.call('POST', `threads/${id}/stop`);
  await expect(row('Claude')).not.toContainText('waits until');
  await expect(row('Claude')).toContainText('2.1.350');
  await tab('studio-mac').click();
  await expect(row('Codex')).toContainText('1.2.0');
});

test('installs a program, which then can be signed in', async () => {
  linux.programs({ antigravity: '1.5.0' }, 'antigravity');
  await open();
  await expect(row('Antigravity')).toContainText('Not installed');
  await variable('Antigravity', 'slow');
  await button('Open Antigravity').click();
  await expect(panel()).toContainText('Then you sign in to Antigravity');
  await button('Install').click();
  await expect(panel()).toContainText('You can close this, it goes on.');
  await button('Cancel').click();
  await expect(panel()).toContainText('Antigravity is not installed');
  await button('Actions for FAKE_UPDATE').click();
  await page.getByRole('menuitem', { name: 'Remove…' }).click();
  await page
    .getByRole('dialog', { name: /FAKE_UPDATE/ })
    .getByRole('button', { name: 'Remove', exact: true })
    .click();
  await button('Providers').last().click();
  await inRow('Antigravity', 'Install').click();
  await expect(row('Antigravity')).toContainText('1.5.0');
  await expect(row('Antigravity')).toContainText('Signed in');
});

test('says what went wrong, and tries again', async () => {
  linux.programs({ claude: '2.1.350' });
  await open();
  await variable('Claude', 'disk');
  await inRow('Claude', 'Update').click();
  await expect(panel()).toContainText(
    'Claude on linux-box was not updated, its disk is full'
  );
  await expect(button('Try again')).toBeVisible();
  await button('Open Claude').click();
  await expect(panel()).toContainText('its disk is full.');
  await expect(button('Try again')).toBeVisible();
});

test('shows the command for a program that came another way', async () => {
  linux.programs({ codex: '1.2.0' });
  linux.otherWay('codex');
  await open();
  await expect(button('Update all')).toBeHidden();
  await inRow('Codex', 'Update…').click();
  await expect(panel()).toContainText('1.2.0 is available.');
  await expect(panel()).toContainText(
    'Run this in a terminal on linux-box:codex update'
  );
  await expect(button('Update')).toBeHidden();
});
