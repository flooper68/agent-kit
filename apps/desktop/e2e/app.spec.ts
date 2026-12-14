import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Machine, Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const message = () => page.getByLabel('Message', { exact: true });
const say = async (text: string, key = 'Enter') => {
  await message().fill(text);
  await message().press(key);
};
const title = () => page.getByRole('heading', { level: 1 });
const start = async (text: string) => {
  await page.getByRole('button', { name: 'New thread' }).click();
  await say(text);
  await expect(title()).toHaveText(text.split('\n')[0]!);
};
const list = () => page.getByRole('navigation');
const row = (name: string) => list().locator('.row').filter({ hasText: name });
const menu = async (name: string, item: string) => {
  await row(name).click({ button: 'right' });
  await page.getByRole('menuitem', { name: item }).click();
};
const log = () => page.getByRole('log');
const threads = async () =>
  (await h.call<{ threads: Thread[] }>('GET', 'threads')).threads;

test('starts a thread and shows what the agent does', async () => {
  await expect(title()).toHaveText('Start your first thread');
  await start(
    'Look around\nthink about it\n| a | b |\n|---|---|\nhelper Read the notes'
  );
  await expect(log().getByText(/^Worked for/)).toBeVisible();
  await log()
    .getByRole('button', { name: /Thought for/ })
    .click();
  await expect(log().getByText('about it', { exact: true })).toBeVisible();
  await log()
    .getByRole('button', { name: /Read the notes/ })
    .click();
  await expect(title()).toHaveText('Read the notes');
  await expect(log().getByText('Helper result.')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Read notes.md' })
  ).toBeVisible();
  await page.getByRole('button', { name: 'Back to the thread' }).click();
  await expect(title()).toHaveText('Look around');
  await expect(page.getByRole('button', { name: 'Copy reply' })).toBeVisible();
});

test('asks for approval, with the tool and its input', async () => {
  await start('run make build\nrun make clean');
  const card = page.getByRole('region', { name: 'Run a command?' });
  await expect(card).toContainText('make build');
  await expect(row('run make build')).toContainText('Needs you');
  await expect(log()).toContainText('Waiting for you');
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(card).toContainText('make clean');
  await card.getByRole('button', { name: 'Decline' }).click();
  await expect(card).toBeHidden();
  await expect(log().getByText('Declined')).toBeVisible();
  await log()
    .getByRole('button', { name: /Ran make build Approved/ })
    .click();
  await expect(log()).toContainText('ran make build');
});

test('lists what needs you and opens it', async () => {
  await start('run make build');
  await start('ask What to drink?');
  await list().getByRole('button', { name: 'Needs you 2' }).click();
  const waiting = page.getByRole('main').getByRole('button');
  await expect(waiting.first()).toContainText('Run a command? make build');
  await waiting.nth(1).click();
  await page.getByRole('radio', { name: /Tea/ }).click();
  await page.getByRole('button', { name: 'Answer' }).click();
  await expect(page.getByText('You chose Tea.')).toBeVisible();
  await expect(
    list().getByRole('button', { name: 'Needs you 1' })
  ).toBeVisible();
});

test('takes an answer in your own words', async () => {
  await start('ask What to drink?');
  await expect(page.getByRole('button', { name: 'Answer' })).toBeDisabled();
  await page.getByLabel('Your own answer').fill('Coffee');
  await page.getByLabel('Your own answer').press('Enter');
  await expect(page.getByText('You chose Coffee.')).toBeVisible();
});

test('queues, steers and stops', async () => {
  await start('wait 3000\nfirst done');
  await expect(log().getByText(/^Working for/)).toBeVisible();
  await say('second message');
  await expect(page.getByLabel('Queued messages')).toContainText(
    'second message'
  );
  await say('look left', 'Meta+Enter');
  await expect(log().getByText('Steered', { exact: true })).toBeVisible();
  await expect(page.getByText('Steered: look left')).toBeVisible();
  await expect(page.getByText('second message')).toHaveCount(2);
  await say('wait 60000');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(log().getByText(/^Stopped after/)).toBeVisible();
  await expect(log().getByText('You stopped this turn')).toBeVisible();
  await say('back again');
  await expect(page.getByText('back again')).toHaveCount(2);
});

test('finds, makes and chooses a folder', async () => {
  const at = join(h.folder, 'work');
  mkdirSync(join(at, 'site'), { recursive: true });
  mkdirSync(join(at, '.hidden'));
  await page.getByRole('button', { name: 'Folder', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Choose another folder…' }).click();
  const dialog = page.getByRole('dialog', {
    name: 'Choose a folder on test-mac',
  });
  const path = dialog.getByRole('combobox');
  await expect(path).toHaveValue('~/');
  await path.fill(`${at}/`);
  await expect(dialog.getByRole('option')).toHaveText([
    `Up to ${basename(h.folder)}`,
    'site',
  ]);
  await path.press('ArrowDown');
  await path.press('ArrowDown');
  await path.press('Enter');
  await expect(path).toHaveValue(`${at}/site/`);
  await path.fill(`${at}/site/new`);
  await dialog.getByRole('option', { name: 'Make a new folder' }).click();
  await expect(path).toHaveValue(`${at}/site/new/`);
  await dialog.getByRole('button', { name: 'Choose new' }).click();
  await expect(title()).toHaveText('Start your first thread');
  await start('hello');
  expect((await threads())[0]!.folder).toBe(join(at, 'site/new'));

  // A folder that is gone is said, and cannot be chosen.
  await page.getByRole('button', { name: 'New thread' }).click();
  await page.getByRole('button', { name: 'Folder', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Choose another folder…' }).click();
  await expect(path).toHaveValue(`${at}/site/`);
  await path.fill(`${at}/nothing/`);
  await expect(dialog.getByRole('alert')).toContainText('There is no folder');
  await expect(
    dialog.getByRole('button', { name: 'Choose', exact: true })
  ).toBeDisabled();
});

test('keeps drafts and choices, lists commands', async () => {
  await page.getByLabel('Model').click();
  const picker = page.getByRole('dialog', { name: 'Model and effort' });
  await picker.getByRole('radio', { name: 'Small' }).click();
  await picker.getByRole('radio', { name: 'High' }).click();
  await expect(page.getByText('SmallHigh')).toBeVisible();
  // An effort that the next model does not have goes away. The panel stays.
  await picker.getByLabel('Search models').fill('lar');
  await page.keyboard.press('Enter');
  await expect(picker.getByRole('radio', { name: 'Large' })).toBeChecked();
  await expect(picker).toContainText('This model has one effort only.');
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await page.getByLabel('Permission').click();
  await page.getByRole('menuitem', { name: /Edit files/ }).click();
  await start('hello');
  await message().fill('half a thou');
  await page.getByRole('button', { name: 'New thread' }).click();
  await expect(message()).toHaveValue('');
  await expect(page.getByLabel('Model')).toHaveText('Large');
  await expect(page.getByLabel('Permission')).toHaveText('Edit files');
  await row('hello').click();
  await expect(message()).toHaveValue('half a thou');
  await message().fill('/gr');
  await expect(page.getByRole('option', { name: '/greet' })).toBeVisible();
  await message().press('Enter');
  await expect(message()).toHaveValue('/greet ');
  // A command typed in full goes out with one press.
  await message().fill('/compact');
  await expect(page.getByRole('option', { name: '/compact' })).toBeVisible();
  await message().press('Enter');
  await expect(log()).toContainText('Conversation compacted');
});

test('attaches an image', async () => {
  await start('hello');
  await page.locator('input[type=file]').setInputFiles({
    name: 'dot.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    ),
  });
  await expect(page.getByAltText('dot.png')).toBeVisible();
  await say('what is this');
  await expect(page.getByText('I see 1 image(s).')).toBeVisible();
  await expect(page.getByAltText('dot.png')).toBeVisible();
});

test('renames, pins, archives and deletes', async () => {
  await start('one');
  await start('two');
  await menu('one', 'Rename');
  await page.getByLabel('Title').fill('uno');
  await page.getByLabel('Title').press('Enter');
  await menu('uno', 'Pin');
  await expect(list().locator('.row').first()).toContainText('uno');
  await menu('two', 'Archive');
  await expect(row('two')).toHaveCount(0);
  await page.getByRole('button', { name: 'Archived' }).click();
  await expect(row('two')).toBeVisible();
  await menu('uno', 'Delete');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Delete' })
    .click();
  await expect(row('uno')).toHaveCount(0);
});

test('shows threads that threads started, and their reports', async () => {
  const call = (name: string, input: object) =>
    `call ${name} ${JSON.stringify(input)}`;
  await start(
    `Plan it\n${call('thread_start', { title: 'Build it', message: 'wait 2500\nBuilt.' })}`
  );
  const child = list().locator('.kids .row');
  await expect(child).toContainText('Build it');
  await expect(log()).toContainText('Build it finished', { timeout: 15_000 });
  await child.click();
  await expect(log()).toContainText(/From\s*Plan it/);
  await page.getByRole('button', { name: 'Back to Plan it' }).click();
  await expect(title()).toHaveText('Plan it');
  await say(
    `${call('thread_start', { title: 'Endless', message: 'wait 60000' })}\nwait 60000`
  );
  await expect(row('Endless')).toBeVisible();
  await page
    .getByRole('main')
    .getByRole('button', { name: 'Actions for Plan it' })
    .click();
  await page.getByRole('menuitem', { name: /Stop with all/ }).click();
  await expect
    .poll(async () => (await threads()).map((t) => t.status))
    .toEqual(['idle', 'idle', 'idle']);
});

test('creates a named agent, edits it and mentions it', async () => {
  await page.getByRole('button', { name: 'New agent' }).click();
  await page.getByLabel('Name').fill('Review/er');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('alert')).toContainText('cannot contain');
  await page.getByLabel('Name').fill('Reviewer');
  await page.getByLabel('Instructions').fill('Be kind');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(title()).toHaveText('Reviewer');
  await menu('Reviewer', 'Edit name');
  await expect(page.getByLabel('Instructions')).toHaveValue('Be kind');
  await page.getByLabel('Name').fill('Critic');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(title()).toHaveText('Critic');
  await start('hello');
  await message().pressSequentially('ask @cri');
  await expect(page.getByRole('option', { name: /Critic/ })).toBeVisible();
  await message().press('Enter');
  // Typed on at once, the words follow the mention.
  await message().pressSequentially('now');
  await expect(message()).toHaveValue('ask @Critic now');
  await message().press('Enter');
  await log().getByRole('button', { name: '@Critic' }).first().click();
  await expect(title()).toHaveText('Critic');
});

test('pauses threads that run on alone, until you continue', async () => {
  await list().getByRole('button', { name: 'Settings' }).click();
  const panel = page.getByRole('dialog', { name: 'Settings' });
  await expect(panel).toContainText('Signed in');
  await panel.getByRole('button', { name: 'Working alone' }).click();
  await panel.getByLabel('Turns').fill('1');
  // A click beside the panel saves what was typed, and only the next one closes it.
  await page.mouse.click(10, 300);
  await expect(panel).toBeVisible();
  await expect
    .poll(
      async () =>
        (await h.call<Machine>('GET', 'machine')).settings.maxTurnsAlone
    )
    .toBe(1);
  await expect(async () => {
    await page.mouse.click(10, 300);
    await expect(panel).toBeHidden({ timeout: 500 });
  }).toPass();
  const other = JSON.stringify({ title: 'Worker', message: 'done' });
  await start(`Boss\ncall thread_start ${other}`);
  await expect(
    page.getByText('These threads ran 1 turns without you.')
  ).toBeVisible();
  await expect(row('Boss')).toContainText('Needs you');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(log()).toContainText('Worker finished');
});

test('goes on after the service restarts and after the app closes', async () => {
  await start('wait 60000');
  await h.stopService();
  await expect(
    page.getByText('The service on this Mac is not running.')
  ).toBeVisible();
  await message().fill('kept');
  await expect(page.getByLabel('Send')).toHaveCount(0);
  await expect(page.getByLabel('Stop', { exact: true })).toBeDisabled();
  await h.startService();
  await expect(
    page.getByText('The service restarted during this turn')
  ).toBeVisible({ timeout: 20_000 });
  await expect(row('wait 60000')).toContainText('Failed');
  await expect(message()).toHaveValue('kept');
  await say('wait 2000\nfinished meanwhile');
  await h.closeApp();
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  expect((await threads())[0]).toMatchObject({ status: 'idle', unread: true });
  ({ page } = await h.openApp());
  await expect(page.getByText('finished meanwhile').last()).toBeVisible();
});

test('follows new output until you scroll up', async () => {
  await start(Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n'));
  const distance = () =>
    log().evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await expect(page.getByText('line 59').last()).toBeVisible({
    timeout: 20_000,
  });
  await expect.poll(distance).toBeLessThan(5);
  await log().hover();
  await page.mouse.wheel(0, -600);
  await expect.poll(distance).toBeGreaterThan(300);
  const before = await distance();
  await h.call('POST', `threads/${(await threads())[0]!.id}/messages`, {
    text: 'from elsewhere',
  });
  await expect.poll(distance).toBeGreaterThan(before);
  await page.getByRole('button', { name: 'Latest' }).click();
  await expect.poll(distance).toBeLessThan(5);
});

test('schedules a message and takes it back', async () => {
  await start('hello');
  await page
    .getByRole('button', { name: /^Actions for hello/ })
    .last()
    .click();
  await page.getByRole('menuitem', { name: 'Schedule a message…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('New message').fill('say good morning');
  await dialog.getByLabel('How often').click();
  await page.getByRole('menuitem', { name: 'On days' }).click();
  await dialog.getByLabel('Time').fill('08:30');
  await dialog.getByRole('button', { name: 'Friday' }).click();
  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
  const list = dialog.getByRole('list', { name: 'Scheduled' });
  await expect(list).toContainText('say good morning');
  await expect(list).toContainText('Mon, Tue, Wed and Thu at 08:30');
  await dialog
    .getByRole('button', { name: 'Close', exact: true })
    .first()
    .click();
  await expect(row('hello').getByLabel('Scheduled')).toBeVisible();

  await page.getByTitle('Scheduled messages').click();
  await dialog.getByRole('button', { name: /^Remove/ }).click();
  await expect(list).toBeHidden();
});

test('shows a scheduled message and one from outside as such', async () => {
  await start('hello');
  const [{ id }] = (await threads()) as [Thread];
  await h.call('POST', `threads/${id}/schedules`, {
    text: 'say scheduled',
    when: { kind: 'once', at: Date.now() },
  });
  await h.call('POST', 'outside', {
    client: 'Claude Code',
    request: {
      id: 1,
      method: 'tools/call',
      params: {
        name: 'thread_send',
        arguments: { thread: id, message: 'say outside' },
      },
    },
  });
  await expect(log()).toContainText('outside Agent Kit');
  // The service looks every 15 seconds.
  await expect(log()).toContainText('Scheduled message', { timeout: 20_000 });
});

test('continues after a limit, when asked or by itself', async () => {
  await start('limit');
  await page.getByRole('button', { name: 'Continue then' }).click();
  await expect(page.getByText(/This thread continues/)).toBeVisible();
  await page.getByRole('button', { name: 'Do not continue' }).click();
  await expect(
    page.getByRole('button', { name: 'Continue then' })
  ).toBeVisible();

  await list().getByRole('button', { name: 'Settings' }).click();
  const panel = page.getByRole('dialog', { name: 'Settings' });
  await panel.getByRole('button', { name: 'Limits' }).click();
  await expect(panel.getByText('40% used')).toBeVisible();
  await panel.getByRole('button', { name: 'Working alone' }).click();
  const setting = panel.getByRole('switch', { name: /after a limit/ });
  await setting.click();
  await expect(setting).toBeChecked();
  await page.keyboard.press('Escape');
  await start('limit 7200000');
  await expect(page.getByText(/This thread continues/)).toBeVisible();
});

test('finds a message and opens the thread there', async () => {
  await start(`say Žluťoučký kůň\n${'say and more\n'.repeat(60)}`);
  await expect(log().getByText(/^Worked for/)).toBeVisible();
  await start('another thread');
  await list().getByRole('button', { name: 'Search' }).click();
  await page.getByLabel('Search', { exact: true }).last().fill('zlutoucky');
  const found = page.getByRole('main').getByRole('button');
  await expect(found).toHaveCount(1);
  await expect(found.locator('mark').first()).toHaveText('Žluťoučký');
  // One in the title, which the app knows, and one in the message.
  await expect(found.locator('mark')).toHaveCount(2);
  await found.click();
  await expect(log().locator('.found')).toBeInViewport();
  await page.getByRole('button', { name: 'Latest' }).click();
});
