import { expect, test, type Page } from '@playwright/test';
import type {
  AgentKind,
  Machine,
  Provider,
  ServerEvent,
  Thread,
} from '@agent-kit/protocol';
import { addMachine, Harness } from './harness.ts';

// How the providers of each machine are set up, with stand-ins for all three.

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
const button = (name: string | RegExp) =>
  panel().getByRole('button', { name, exact: true });
const field = (name: string) => panel().getByLabel(name, { exact: true });
const toggle = (name: string) =>
  panel().getByRole('switch', { name, exact: true });
const tab = (name: string | RegExp) =>
  panel().getByRole('radiogroup', { name: 'Machine' }).getByRole('radio', {
    name,
  });
const ask = (name: string) => page.getByRole('dialog', { name });
const choose = (name: string) => page.getByRole('menuitem', { name }).click();

const open = async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await button('Providers').click();
};
const provider = async (h: Harness, kind: AgentKind): Promise<Provider> =>
  (await h.call<Machine>('GET', 'machine')).providers![kind]!;
const start = (h: Harness, agent: AgentKind, title: string, text: string) =>
  h.call<Thread>('POST', 'threads', {
    agent,
    permission: 'full',
    title,
    message: { text },
  });

test('saves each setting on the chosen machine only', async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await addMachine(page, linux, false);
  await button('Providers').click();
  await expect(tab('studio-mac')).toBeChecked();
  await expect(panel()).toContainText('Checked just now');
  await tab('linux-box').click();
  await button('Open Claude').click();
  await expect(panel()).toContainText('Claude on linux-box');

  await field('Launch arguments').fill('--max-turns 5');
  await field('Auto-compact after').fill('300.000');
  await toggle('Show how much is used').click();
  await expect(field('Auto-compact after')).toHaveValue('300,000');
  await button('Compact idle threads: Never').click();
  await choose('When you return');
  await expect(button('Compact idle threads: When you return')).toBeVisible();
  await expect
    .poll(() => provider(linux, 'claude'))
    .toMatchObject({
      args: '--max-turns 5',
      compactAfter: 300_000,
      compactIdle: 'return',
      usage: false,
    });
  expect(await provider(mac, 'claude')).toMatchObject({
    args: '',
    compactAfter: null,
    compactIdle: 'never',
    usage: true,
  });

  // The other machine is the same page with its own values.
  await tab('studio-mac').click();
  await expect(panel()).toContainText('Claude on studio-mac');
  await expect(field('Launch arguments')).toHaveValue('');
  await panel().getByRole('button', { name: 'Providers' }).last().click();
  await expect(button('Open Codex')).toBeVisible();
});

test('says what is wrong with a value and keeps what was typed', async () => {
  await open();
  // With one machine there is nothing to choose.
  await expect(tab(/./)).toBeHidden();
  await button('Open Claude').click();
  await field('Launch arguments').fill('--permission-mode plan');
  await field('Launch arguments').press('Enter');
  await expect(panel().getByRole('alert')).toContainText('--permission-mode');
  await expect(field('Launch arguments')).toHaveValue('--permission-mode plan');

  // Neither a click beside the panel nor the first Escape closes it.
  await page.mouse.click(5, 300);
  await expect(panel()).toBeVisible();
  await field('Launch arguments').press('Escape');
  await expect(field('Launch arguments')).toHaveValue('');
  await expect(panel().getByRole('alert')).toBeHidden();

  await field('Binary path').fill('/nowhere/claude');
  await field('Auto-compact after').fill('5');
  await field('Launch arguments').focus();
  await expect(panel().getByRole('alert')).toHaveText([
    'There is no program at /nowhere/claude on studio-mac. Write the whole path.',
    'This must be a whole number from 100,000 to 1,000,000.',
  ]);
  expect(await provider(mac, 'claude')).toMatchObject({
    args: '',
    path: null,
    compactAfter: null,
  });
});

test('keeps a sensitive value to itself', async () => {
  await open();
  await button('Open Claude').click();
  await button('Add').click();
  const dialog = ask('Add a variable for Claude on studio-mac');
  await dialog.getByLabel('Name').fill('CLAUDE_CONFIG_DIR');
  await dialog.getByLabel('Value').fill('/tmp');
  await dialog.getByRole('button', { name: 'Add' }).click();
  await expect(dialog.getByRole('alert')).toContainText('has its own field');
  await dialog.getByLabel('Name').fill('REVIEW_TOKEN');
  await dialog.getByRole('switch', { name: 'Sensitive' }).click();
  await dialog.getByLabel('Value').fill('made-up-value');
  await dialog.getByRole('button', { name: 'Add' }).click();
  await expect(dialog).toBeHidden();
  await expect(panel()).toContainText('REVIEW_TOKEN');
  await expect(panel()).toContainText('Hidden');
  expect(JSON.stringify(await mac.call('GET', 'machine'))).not.toContain(
    'made-up-value'
  );

  // Sent in plain text on purpose now, and then removed.
  await button('Actions for REVIEW_TOKEN').click();
  await choose('Change…');
  const change = ask('Change REVIEW_TOKEN');
  await expect(change.getByLabel('Value')).toHaveValue('');
  await change.getByRole('switch', { name: 'Sensitive' }).click();
  await change.getByLabel('Value').fill('1');
  await change.getByRole('button', { name: 'Save' }).click();
  await expect
    .poll(async () => (await provider(mac, 'claude')).variables)
    .toEqual([{ name: 'REVIEW_TOKEN', value: '1' }]);
  await button('Actions for REVIEW_TOKEN').click();
  await choose('Remove…');
  await ask('Remove REVIEW_TOKEN?')
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(panel()).toContainText('None.');
});

test('sets an API key for Antigravity', async () => {
  await open();
  await button('Open Antigravity').click();
  await expect(field('Launch arguments')).toBeHidden();
  await button('Sign-in method: Google plan').click();
  await choose('Gemini Enterprise');
  await field('GCP project').fill('parser-lab');
  await field('GCP location').fill('us-central1');
  await button('Sign-in method: Gemini Enterprise').click();
  await choose('Gemini API key');
  await expect(panel()).toContainText('It has no API key');
  await field('API key').fill('made-up-key-123');
  await button('Save').click();
  await expect(panel()).toContainText('Uses an API key');
  await expect(field('The key is set')).toBeVisible();
  expect(await provider(mac, 'antigravity')).toMatchObject({
    signIn: 'key',
    keySet: true,
    project: 'parser-lab',
    location: 'us-central1',
  });
  expect(JSON.stringify(await mac.call('GET', 'machine'))).not.toContain(
    'made-up-key'
  );
  await button('Remove').click();
  await expect(panel()).toContainText('It has no API key');
});

test('hides and adds models for new threads', async () => {
  await open();
  await button('Open Claude').click();
  await expect(panel()).toContainText('All 2 shown');
  await button('Choose…').click();
  await toggle('Show Small').click();
  await expect(panel()).toContainText('Hidden');
  await field('Model id').fill('large');
  await button('Add').click();
  await expect(panel().getByRole('alert')).toContainText('already');
  await field('Model id').fill('opus-review');
  await button('Add').click();
  await expect(panel()).toContainText('Added by you');
  await button('Claude').click();
  await expect(panel()).toContainText('2 shown, 1 hidden, 1 added by you');
  await button('Close').click();

  await page.getByRole('button', { name: 'Model', exact: true }).click();
  const models = page.getByRole('radiogroup', { name: 'Models' });
  await expect(models).toContainText('opus-review');
  await expect(models).not.toContainText('Small');
});

test('turns a provider off and on again', async () => {
  const { id } = await start(mac, 'codex', 'Review the list', 'wait 60000');
  await start(mac, 'codex', 'Rename the keys', 'done');
  await open();

  // Nobody works with this one, so it asks nothing.
  await toggle('Antigravity').click();
  await expect(toggle('Antigravity')).not.toBeChecked();
  await expect(panel()).toContainText('Off. Its threads can be read');

  await toggle('Codex').click();
  const question = ask('Turn off Codex on studio-mac?');
  await expect(question).toContainText('Working. Finishes this turn.');
  await expect(question).toContainText('Rename the keys');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(toggle('Codex')).toBeChecked();
  await toggle('Codex').click();
  await question.getByRole('button', { name: 'Turn off' }).click();
  await expect(toggle('Codex')).not.toBeChecked();

  // Seen on the list of machines too, and that leads back here.
  await button('Machines').click();
  await page.getByRole('radio', { name: 'List' }).click();
  await expect(
    panel().getByRole('img', { name: 'Codex: off on studio-mac' })
  ).toBeVisible();
  await button(/^Codex: off on studio-mac/).click();
  await expect(panel()).toContainText('Codex on studio-mac');
  await button('Close').click();

  // It is not offered, and its threads can only be read.
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await expect(page.getByRole('radiogroup', { name: 'Models' })).toContainText(
    'Default model'
  );
  await expect(page.getByRole('button', { name: 'Codex' })).toBeHidden();
  await page.keyboard.press('Escape');
  await page.getByText('Review the list', { exact: true }).click();
  const message = page.getByLabel('Message', { exact: true });
  await expect(message).toBeDisabled();
  await expect(page.getByText('This turn finishes')).toBeVisible();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(
    page.getByText('Codex is off on studio-mac. You can read this thread')
  ).toBeVisible();
  await expect(message).toHaveAttribute('placeholder', 'Codex is off');
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(message).toBeEnabled();
  expect((await mac.call<Thread>('GET', `threads/${id}`)).title).toBe(
    'Review the list'
  );
});

test('says why a machine cannot be set up', async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await addMachine(page, linux, false);
  await button('Providers').click();
  await linux.stopService();
  await expect(tab('linux-box is offline')).toBeVisible();
  await tab('linux-box is offline').click();
  await expect(panel()).toContainText(
    'Its providers appear here when it is back. Last seen today at'
  );
  await linux.startService();
  await expect(button('Open Claude')).toBeVisible({ timeout: 20_000 });

  // A service from before this: it says nothing about providers.
  const { port } = new URL(linux.address);
  await page.routeWebSocket(new RegExp(`:${port}/`), (socket) => {
    const server = socket.connectToServer();
    server.onMessage((data) => {
      const event = JSON.parse(String(data)) as ServerEvent;
      if (event.type === 'machine') delete event.machine.providers;
      socket.send(JSON.stringify(event));
    });
  });
  await page.reload();
  await open();
  await tab('linux-box needs a newer service').click();
  await expect(panel()).toContainText('agent-kit update --all');
  await tab('studio-mac').click();
  await expect(button('Open Claude')).toBeVisible();
});
