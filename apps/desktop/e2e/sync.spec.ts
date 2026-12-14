import { expect, test, type Page } from '@playwright/test';
import type { AgentKind, Machine, Provider } from '@agent-kit/protocol';
import { addMachine, Harness } from './harness.ts';

// Copying the provider settings of one machine to the others, once.

let mac: Harness;
let linux: Harness;
let attic: Harness;
let page: Page;

test.beforeEach(async () => {
  [mac, linux, attic] = ['studio-mac', 'linux-box', 'attic-box'].map(
    (name) => new Harness(name, 'all')
  ) as [Harness, Harness, Harness];
  await Promise.all([mac, linux, attic].map((h) => h.startService()));
  ({ page } = await mac.openApp());
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await addMachine(page, linux, false);
  await addMachine(page, attic, false);
  await button('Providers').click();
});
test.afterEach(async () => {
  for (const h of [mac, linux, attic]) await h.close();
});

const panel = () => page.getByRole('dialog', { name: 'Settings' });
const button = (name: string | RegExp) =>
  panel().getByRole('button', { name, exact: true });
const field = (name: string) => panel().getByLabel(name, { exact: true });
const tab = (name: RegExp) => panel().getByRole('radio', { name });
const provider = async (h: Harness, kind: AgentKind): Promise<Provider> =>
  (await h.call<Machine>('GET', 'machine')).providers![kind]!;

const addVariable = async (name: string, value: string, sensitive = false) => {
  await button('Add').click();
  const dialog = page.getByRole('dialog', { name: /^Add a variable/ });
  await dialog.getByLabel('Name').fill(name);
  if (sensitive) await dialog.getByRole('switch').click();
  await dialog.getByLabel('Value').fill(value);
  await dialog.getByRole('button', { name: 'Add' }).click();
  await expect(dialog).toBeHidden();
};
const setArgs = async (args: string) => {
  await field('Launch arguments').fill(args);
  await field('Launch arguments').press('Enter');
  await expect(field('Launch arguments')).not.toHaveAttribute('data-typed');
};

test('copies everything that may be copied, after showing it', async () => {
  // linux-box has its own things, and some of them have to stay.
  await tab(/^linux-box/).click();
  await button('Open Claude').click();
  await setArgs('--no-chrome');
  await field('Binary path').fill(process.execPath);
  await field('Binary path').press('Enter');
  await addVariable('LOG_LEVEL', 'debug');
  await addVariable('SAME', 'made-up-there', true);
  await addVariable('OLD_TOKEN', 'made-up-old', true);
  await tab(/^studio-mac/).click();
  await setArgs('--chrome');
  await addVariable('REVIEW_TOKEN', 'made-up-here', true);
  await addVariable('SAME', 'plain');
  await expect(panel()).toContainText('Different from 2 machines');
  await button('Providers').last().click();
  await panel().getByRole('switch', { name: 'Codex' }).click();
  await attic.stopService();
  await expect(tab(/^attic-box is offline/)).toBeVisible();
  await expect(panel()).toContainText('Different from linux-box');

  await button('Sync all…').click();
  const question = page.getByRole('dialog', {
    name: 'Use all provider settings of studio-mac on the other machines?',
  });
  const there = question.getByRole('region', { name: 'linux-box' });
  await expect(there.locator('dl > div')).toHaveText([
    /^Claude, launch arguments--no-chrome--chrome$/,
    /^Claude, REVIEW_TOKENAdded, you type its value there$/,
    /^Claude, LOG_LEVELdebugRemoved$/,
    /^CodexOnOff$/,
  ]);
  await expect(there).toContainText('SAME keeps its hidden value there');
  await expect(question).not.toContainText('OLD_TOKEN');
  await expect(question).toContainText('Skipped, it is offline');
  await question.getByRole('button', { name: 'Cancel' }).click();
  expect((await provider(linux, 'claude')).args).toBe('--no-chrome');

  await button('Sync all…').click();
  await question.getByRole('button', { name: 'Sync 1 machine' }).click();
  await expect(panel().getByRole('status')).toHaveText(
    'Synced to linux-box. attic-box is offline, sync again when it is ready. On linux-box, type the value of REVIEW_TOKEN.'
  );
  await expect(panel()).not.toContainText('Different from');
  const claude = await provider(linux, 'claude');
  expect(claude).toMatchObject({ args: '--chrome', path: process.execPath });
  expect(claude.variables).toEqual([
    { name: 'SAME', sensitive: true, set: true },
    { name: 'OLD_TOKEN', sensitive: true, set: true },
    { name: 'REVIEW_TOKEN', sensitive: true, set: false },
  ]);
  expect((await provider(linux, 'codex')).enabled).toBe(false);

  // The missing value is typed there.
  await tab(/^linux-box needs a value for REVIEW_TOKEN/).click();
  await button('Open Claude').click();
  await field('REVIEW_TOKEN').fill('made-up-value');
  await button('Save').click();
  await expect(panel()).not.toContainText('has no value');

  // Nothing is sent later by itself.
  await attic.startService();
  await expect(tab(/^attic-box$/)).toBeVisible({ timeout: 20_000 });
  expect((await provider(attic, 'claude')).args).toBe('');
});

test('copies one provider, and tries again only where it failed', async () => {
  await panel().getByRole('switch', { name: 'Antigravity' }).click();
  await button('Open Claude').click();
  await button('Sync Claude…').click();
  await expect(
    page.getByRole('dialog', { name: 'Nothing to sync' })
  ).toContainText(
    'linux-box and attic-box already have the Claude settings of studio-mac.'
  );
  await page.getByRole('button', { name: 'Done' }).click();
  await setArgs('--chrome');

  const { port } = new URL(attic.address);
  const route = `http://127.0.0.1:${port}/api/v1/providers`;
  await page.route(route, (r) => r.abort());
  await button('Sync Claude…').click();
  const question = page.getByRole('dialog', {
    name: 'Use the Claude settings of studio-mac on the other machines?',
  });
  await expect(question).not.toContainText('Antigravity');
  await question.getByRole('button', { name: 'Sync 2 machines' }).click();
  const failed = panel().getByRole('alert');
  await expect(failed).toContainText('attic-box was not synced.');
  await expect(failed).toContainText('linux-box is synced.');
  await expect(panel()).toContainText('Different from attic-box');
  expect((await provider(linux, 'claude')).args).toBe('--chrome');
  expect((await provider(attic, 'claude')).args).toBe('');

  // What linux-box changed for itself since then is left alone.
  await tab(/^linux-box/).click();
  await setArgs('--no-chrome');
  await page.unroute(route);
  await panel().getByRole('button', { name: 'Try again' }).click();
  await expect(panel().getByRole('status')).toContainText(
    'Synced to linux-box and attic-box.'
  );
  expect((await provider(attic, 'claude')).args).toBe('--chrome');
  expect((await provider(linux, 'claude')).args).toBe('--no-chrome');
  expect((await provider(linux, 'antigravity')).enabled).toBe(true);
  await button('Close this message').click();
  await expect(panel().getByRole('status')).toBeHidden();
});
