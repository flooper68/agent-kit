import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { AgentKind, Thread } from '@agent-kit/protocol';
import { addMachine, Harness } from './harness.ts';

// Signing in to a provider from the window, with stand-ins for the programs.

let mac: Harness;
let linux: Harness;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  mac = new Harness('studio-mac', 'all');
  linux = new Harness('linux-box', 'all');
  await Promise.all([mac.startService(), linux.startService()]);
  ({ app, page } = await mac.openApp());
  // No test opens a page in the browser of the person.
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openExternal = async (url) => void opened.push(url);
  });
});
test.afterEach(async () => {
  for (const h of [mac, linux]) await h.close();
});

const opened = () =>
  app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
const panel = () => page.getByRole('dialog', { name: 'Settings' });
const button = (name: string) =>
  panel().getByRole('button', { name, exact: true });
const rows = (machine: string) =>
  panel().getByRole('list', { name: `Providers on ${machine}` });
const row = (machine: string, name: string) =>
  rows(machine).getByRole('listitem').filter({ hasText: name });
const open = async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await addMachine(page, linux, false);
  await button('Providers').click();
  await panel()
    .getByRole('radio', { name: /^linux-box/ })
    .click();
};
/** On the page of a provider. */
const signOut = async (name: string) => {
  await button(`Open ${name}`).click();
  await button('Sign out…').click();
  await page
    .getByRole('dialog', { name: `Sign out of ${name} on linux-box?` })
    .getByRole('button', { name: 'Sign out', exact: true })
    .click();
  await expect(panel()).toContainText('You sign in from here.');
};
const scripted = async (name: string, value: string) => {
  await button('Providers').last().click();
  await button(`Open ${name}`).click();
  await button('Add').click();
  const dialog = page.getByRole('dialog', { name: /^Add a variable/ });
  await dialog.getByLabel('Name').fill('FAKE_SIGN_IN');
  await dialog.getByLabel('Value').fill(value);
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).toBeHidden();
};
const start = (agent: AgentKind, title: string, text: string) =>
  linux.call<Thread>('POST', 'threads', {
    agent,
    permission: 'full',
    title,
    message: { text },
  });

test('signs in to Claude on another machine with a link and a code', async () => {
  await open();
  await signOut('Claude');
  await button('Providers').last().click();
  await expect(row('linux-box', 'Claude')).toContainText('Not signed in');
  await row('linux-box', 'Claude')
    .getByRole('button', { name: 'Sign in', exact: true })
    .click();
  await expect(panel()).toContainText('Sign in to Claude on linux-box');
  await expect(panel()).toContainText('Waiting for the code');
  await expect(button('Finish')).toBeDisabled();
  // Nothing opens by itself.
  expect(await opened()).toEqual([]);
  await button('Open the page').click();
  await expect.poll(opened).toEqual(['https://claude.example.com/sign-in']);

  await panel().getByLabel('Code').fill('half');
  await button('Finish').click();
  await expect(panel()).toContainText('Checking with Claude');
  await expect(panel()).toContainText('Claude did not accept this code');
  await button('Paste again').click();
  await panel().getByLabel('Code').fill('good#code');
  await button('Finish').click();
  await expect(panel()).toContainText('linux-box is signed in to Claude');
  await button('Done').click();
  await expect(panel()).toContainText('Claude on linux-box');
  await expect(button('Change account…')).toBeVisible();
});

test('shows the code for Codex and notices the end', async () => {
  await open();
  await signOut('Codex');
  await button('Sign in').click();
  await expect(panel()).toContainText('TEST-CODE');
  await expect(panel()).toContainText('Works for 15 more minutes');
  await expect(panel()).toContainText('linux-box is signed in to Codex');
  await button('Done').click();

  await scripted('Codex', 'devices');
  await button('Change account…').click();
  await expect(panel()).toContainText('ChatGPT does not allow device codes');
  await button('Open the settings').click();
  await expect.poll(opened).toEqual(['https://chatgpt.com/#settings/Security']);
});

test('asks before it changes an account that threads use', async () => {
  await start('claude', 'Fix the parser', 'hello');
  await open();
  await button('Open Claude').click();
  await expect(panel()).toContainText('1 thread uses this account.');
  await button('Change account…').click();
  await expect(panel()).toContainText('1 thread uses the old account');
  await button('Change account').click();
  await expect(panel()).toContainText('Waiting for the code');
  await panel().getByLabel('Code').fill('bad#code');
  await button('Finish').click();
  await expect(panel()).toContainText('Nothing changed on linux-box');
  await button('Start again').click();
  await expect(panel()).toContainText('Waiting for the code');
  await button('Cancel').click();
  await expect(panel()).toContainText('linux-box keeps its old account.');
  await button('Close').last().click();
  await expect(panel()).toContainText('1 thread uses this account.');
});

test('leaving the page ends the sign-in, and so does losing the machine', async () => {
  await open();
  await button('Open Antigravity').click();
  await button('Change account…').click();
  await expect(panel()).toContainText('Waiting for the code');
  // Leaving it and coming back begins a new one.
  await panel().getByRole('button', { name: 'Antigravity' }).click();
  await button('Change account…').click();
  await expect(panel()).toContainText('Waiting for the code');
  await linux.stopService('SIGKILL');
  await expect(panel()).toContainText('linux-box does not answer');
  await expect(button('Start again')).toBeDisabled();
  await linux.startService();
  await expect(panel()).toContainText('Sign-in cancelled', { timeout: 20_000 });
  await button('Sign in again').click();
  await button('Use an API key instead').click();
  await expect(panel()).toContainText('It has no API key');
});

test('a new thread leads to the sign-in', async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await button('Providers').click();
  for (const name of ['Claude', 'Codex', 'Antigravity']) {
    await button(`Open ${name}`).click();
    await button('Sign out…').click();
    await page
      .getByRole('dialog', { name: `Sign out of ${name}` })
      .getByRole('button', { name: 'Sign out', exact: true })
      .click();
    await expect(panel()).toContainText('You sign in from here.');
    await button('Providers').last().click();
  }
  await panel().getByRole('button', { name: 'Close' }).click();
  const banner = page.getByRole('alert').filter({ hasText: 'not signed in' });
  await banner.getByRole('button', { name: 'Sign in' }).click();
  await expect(panel()).toContainText('Sign in to Claude on studio-mac');
  await expect(panel()).toContainText('Waiting for the code');
});
