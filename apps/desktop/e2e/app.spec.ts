import { chmodSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type {
  AgentInfo,
  ItemList,
  Machine,
  ServerEvent,
  Thread,
} from '@agent-kit/protocol';
import { Harness, COMPUTER } from './harness.ts';

/** An image of one dot. */
const DOT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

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
/** What the dot of a row says. */
const dot = (name: string, says: string | RegExp) =>
  row(name).locator('.when').getByRole('img', { name: says });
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
  await expect(
    page.getByRole('button', { name: 'Copy reply' }).last()
  ).toBeVisible();
});

test('asks for approval, with the tool and its input', async () => {
  await start('run make build\nrun make clean');
  const card = page.getByRole('region', { name: 'Run a command?' });
  await expect(card).toContainText('make build');
  await expect(dot('run make build', 'Needs you: Run a command')).toBeVisible();
  await expect(log()).toContainText('Waiting for you');
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(card).toContainText('make clean');
  await card.getByRole('button', { name: 'Decline' }).click();
  await expect(card).toBeHidden();
  await log()
    .getByRole('button', { name: /2 steps/ })
    .click();
  await expect(log().getByText('Declined', { exact: true })).toBeVisible();
  await log()
    .getByRole('button', { name: /Ran make build Approved/ })
    .click();
  await expect(log()).toContainText('ran make build');
});

test('answers a request only with a click or key that was meant for it', async () => {
  await start('run make build\nrun make clean\nrun make again');
  const card = page.getByRole('region', { name: 'Run a command?' });
  const focused = () =>
    page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  await expect(card).toContainText('make build');
  // Somebody who writes is not disturbed.
  expect(await focused()).toBe('Message');
  await card.getByRole('button', { name: 'Approve' }).click();

  // The second half of a slow double click, right when the next one is there.
  await page.evaluate(async () => {
    const next = () =>
      [...document.querySelectorAll('.request')].find((r) =>
        r.textContent?.includes('make clean')
      );
    while (!next()) await new Promise(requestAnimationFrame);
    for (const button of next()!.querySelectorAll('button')) button.click();
  });
  // The card has the focus, not a button. So Enter does nothing, also later.
  expect(await focused()).toBe('Run a command?');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  await expect(card).toContainText('make clean');

  // A key that is held answers once at most.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.down('Enter');
  await expect(card).toContainText('make again');
  for (let i = 0; i < 20; i++) {
    await page.keyboard.down('Enter');
    await page.waitForTimeout(50);
  }
  await page.keyboard.up('Enter');
  await expect(card).toContainText('make again');
  await card.getByRole('button', { name: 'Decline' }).click();
  // Nothing more to answer: back to the message.
  await expect(card).toBeHidden();
  await expect.poll(focused).toBe('Message');
});

test('a press meant for the request before leaves the focus on the card', async () => {
  await start('run make build\nrun make clean');
  const card = page.getByRole('region', { name: 'Run a command?' });
  const focused = () =>
    page.evaluate(() => {
      const at = document.activeElement;
      return at?.getAttribute('aria-label') ?? at?.textContent;
    });
  const approve = card.getByRole('button', { name: 'Approve' });
  await expect(card).toContainText('make build');
  const box = (await approve.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.waitForTimeout(600);
  // A real mouse: the second press of a double click lands on the next card.
  await page.mouse.click(x, y);
  await page.evaluate(async () => {
    const next = () =>
      [...document.querySelectorAll('.request')].find((r) =>
        r.textContent?.includes('make clean')
      );
    while (!next()) await new Promise(requestAnimationFrame);
  });
  await page.mouse.click(x, y);
  await expect(card).toContainText('make clean');
  expect(await focused()).toBe('Run a command?');
  // So an Enter later, meant for anything else, answers nothing.
  await page.waitForTimeout(700);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  await expect(card).toContainText('make clean');
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(card).toBeHidden();
});

test('a press that began on a new card answers nothing when it ends', async () => {
  await start('run make build\nrun make clean');
  const card = page.getByRole('region', { name: 'Run a command?' });
  await expect(card).toContainText('make build');
  const box = (await card
    .getByRole('button', { name: 'Approve' })
    .boundingBox())!;
  await page.waitForTimeout(600);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.evaluate(async () => {
    const next = () =>
      [...document.querySelectorAll('.request')].find((r) =>
        r.textContent?.includes('make clean')
      );
    while (!next()) await new Promise(requestAnimationFrame);
  });
  // A slow double click: pressed while the card is new, let go after.
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await page.waitForTimeout(200);
  await expect(card).toContainText('make clean');
});

test('a click into a new question goes into its field', async () => {
  await start('ask What to drink?');
  const own = page.getByLabel('Your own answer');
  // Right away, while the card still takes no answer.
  await own.click({ force: true });
  await expect(own).toBeFocused();
  await page.waitForTimeout(600);
  await page.keyboard.type('Tea');
  await expect(own).toHaveValue('Tea');
});

test('goes from one thread that needs you to the next', async () => {
  await start('nothing to ask');
  const focused = () =>
    page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  await h.menu('Next Thread That Needs You');
  await expect(page.getByText('Nothing waits for you.')).toBeVisible();
  await expect(title()).toHaveText('nothing to ask');

  // A child that still works wakes its parent, so nobody has to.
  const child = JSON.stringify({ title: 'Worker', message: 'wait 60000' });
  await start(`Boss\ncall thread_start ${child}\nfail No luck`);
  await expect(dot('Boss', 'Failed: No luck')).toBeVisible();
  await start('Alone\nfail No luck');
  await expect(dot('Alone', 'Failed: No luck')).toBeVisible();
  await start('run make build');
  await expect(dot('run make build', /^Needs you/)).toBeVisible();
  await start('ask What to drink?');
  await expect(
    dot('ask What to drink?', 'Needs you: Has a question for you')
  ).toBeVisible();

  // In the order of the Inbox: the longest wait first, round and round. It
  // begins behind the open one.
  for (const name of ['Alone', 'run make build', 'ask What to drink?']) {
    await h.menu('Next Thread That Needs You');
    await expect(title()).toHaveText(name);
  }
  await expect.poll(focused).toBe('What to drink?');
  // The card has the focus and none of its buttons, so ↩ answers nothing.
  await page.keyboard.press('Enter');
  await expect(page.getByRole('radio', { name: /Tea/ })).toBeVisible();

  await page.getByRole('radio', { name: /Tea/ }).click();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(page.getByText('You chose Tea.')).toBeVisible();
  for (const name of ['Alone', 'run make build', 'Alone']) {
    await h.menu('Next Thread That Needs You');
    await expect(title()).toHaveText(name);
  }
  // Opened by hand, the focus is where it always is.
  await row('Alone').click();
  await expect(title()).toHaveText('Alone');
  await row('run make build').click();
  await expect.poll(focused).not.toBe('Run a command?');
});

test('says what waits while the sidebar is hidden, and leads there', async () => {
  await start('run make build');
  await expect(dot('run make build', /^Needs you/)).toBeVisible();
  const mark = page.getByRole('button', {
    name: /^\d+ waits? for your answer$/,
  });
  await expect(mark).toHaveCount(0);
  await page.getByRole('button', { name: 'Hide the sidebar' }).click();
  await expect(mark).toHaveText('1');
  await h.call('POST', 'threads', {
    agent: 'fake',
    permission: 'ask',
    folder: null,
    message: { text: 'ask What to drink?' },
  });
  await expect(mark).toHaveAccessibleName('2 wait for your answer');
  await mark.click();
  await expect(title()).toHaveText('ask What to drink?');
  await mark.click();
  await expect(title()).toHaveText('run make build');
  // It stays hidden.
  await expect(list()).toHaveCount(0);
  await page.getByRole('button', { name: 'Show the sidebar' }).click();
  await expect(mark).toHaveCount(0);
});

test('takes an answer in your own words', async () => {
  await start('ask What to drink?');
  await expect(
    page.getByRole('button', { name: 'Answer', exact: true })
  ).toBeDisabled();
  await page.getByLabel('Your own answer').fill('Coffee');
  await expect(
    page.getByRole('button', { name: 'Answer', exact: true })
  ).toBeEnabled();
  await page.getByLabel('Your own answer').press('Enter');
  await expect(page.getByText('You chose Coffee.')).toBeVisible();
});

test('keeps the whole composer in the smallest window while the service is away', async () => {
  await say(`run ${'make a-long-target '.repeat(60)}`);
  await expect(
    page.getByRole('region', { name: 'Run a command?' })
  ).toBeVisible();
  await page.setViewportSize({ width: 640, height: 400 });
  // A small window hides the sidebar by itself: a person opens it again.
  await page.getByRole('button', { name: 'Show the sidebar' }).click();
  await expect(page.getByRole('navigation', { name: 'Threads' })).toBeVisible();
  h.sleep();
  await expect(page.getByText(/is not running|does not answer/)).toBeVisible({
    timeout: 20_000,
  });
  for (const part of [
    message(),
    page.getByRole('button', { name: 'Permission' }),
    page.getByRole('button', { name: 'Model' }),
  ]) {
    const { y, height } = (await part.boundingBox())!;
    expect(y + height).toBeLessThanOrEqual(400);
  }
  // The note keeps all its lines.
  const note = page.getByRole('status').filter({ hasText: 'is not running' });
  expect(
    await note.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)
  ).toBe(true);
  // The question scrolls, and its buttons can still be reached.
  await expect(
    page.getByRole('button', { name: 'Approve', exact: true })
  ).toBeAttached();
  h.wake();
});

test('leaves room for the message in the smallest window', async () => {
  await say(`run ${'make a-long-target '.repeat(60)}`);
  await page.setViewportSize({ width: 640, height: 400 });
  const card = page.getByRole('region', { name: 'Run a command?' });
  const inView = async (part: Locator) => {
    const { x, y, width, height } = (await part.boundingBox())!;
    return x >= 0 && y >= 48 && x + width <= 640 && y + height <= 400;
  };
  await expect(card).toBeVisible();
  for (const part of [
    card,
    card.getByRole('button', { name: 'Approve' }),
    message(),
    page.getByRole('button', { name: 'Permission' }),
  ])
    expect(await inView(part)).toBe(true);

  // A message about a problem does not lie over what one writes with.
  await page.route(/\/requests\//, (route) => route.abort());
  await card.getByRole('button', { name: 'Approve' }).click();
  const toast = (await page
    .getByText(/does not answer/)
    .last()
    .boundingBox())!;
  const { y } = (await message().boundingBox())!;
  expect(toast.y + toast.height).toBeLessThan(y);
});

test('keeps an answer that is not sent yet, like a draft', async () => {
  await start('hello');
  await start('ask What to drink?');
  const own = page.getByLabel('Your own answer');
  const answer = page.getByRole('button', { name: 'Answer', exact: true });
  await own.fill('Coff');
  await row('hello').click();
  await expect(own).toBeHidden();
  await row('ask What').click();
  await expect(own).toHaveValue('Coff');
  // The card stays while the machine is away, and what is written in it.
  h.sleep();
  await expect(page.getByPlaceholder('You can write now')).toBeVisible({
    timeout: 15_000,
  });
  await own.fill('Coffee');
  await expect(answer).toBeDisabled();
  h.wake();
  await expect(answer).toBeEnabled({ timeout: 30_000 });
  await answer.click();
  await expect(page.getByText('You chose Coffee.')).toBeVisible();
});

test('queues, steers and stops', async () => {
  await start('wait 3000\nfirst done');
  await expect(log().getByText(/^Working for/)).toBeVisible();
  await expect(message()).toHaveAttribute(
    'placeholder',
    /^Steer this turn, or (Ctrl\+Enter|⌘↩) for the next one$/
  );
  await say('second message', 'ControlOrMeta+Enter');
  await expect(page.getByLabel('Queued messages')).toContainText(
    'second message'
  );
  await say('look left');
  await expect(log().getByText('Steered', { exact: true })).toBeVisible();
  await expect(page.getByText('Steered: look left')).toBeVisible();
  await expect(page.getByText('second message')).toHaveCount(2);
  await say('wait 60000');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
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
  // Not "Up to home", which sounds like the folder that it is in.
  await expect(dialog.getByRole('option').first()).toHaveText(
    /^Up to (\/|the top)/
  );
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

const folderDialog = async () => {
  await page.getByRole('button', { name: 'Folder', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Choose another folder…' }).click();
  const dialog = page.getByRole('dialog', { name: /^Choose a folder on/ });
  await expect(dialog).toBeVisible();
  return dialog;
};
/** The folders of a service that behaves in another way. */
const FOLDERS = /\/api\/v1\/folders/;

test('takes any folder name, and works with keys alone', async () => {
  const name = 'a b #1 100% ~?&';
  const dialog = await folderDialog();
  const path = dialog.getByRole('combobox');
  await expect(path).toBeFocused();
  await path.fill(`${h.folder}/${name}`);
  const make = dialog.getByRole('option', { name: 'Make a new folder' });
  await expect(make).toBeVisible();
  await path.press('ArrowDown');
  await path.press('Enter');
  await expect(path).toHaveValue(`${h.folder}/${name}/`);
  // With nothing marked, Enter chooses where you are.
  await expect(dialog.getByText('There are no folders')).toBeVisible();
  await path.press('Enter');
  await expect(dialog).toBeHidden();
  await start('hello');
  expect((await threads())[0]!.folder).toBe(join(h.folder, name));
  // ⌘Enter chooses the marked folder without going into it.
  mkdirSync(join(h.folder, 'homework'));
  await page.getByRole('button', { name: 'New thread' }).click();
  await folderDialog();
  await path.fill(`${h.folder}/hom`);
  await expect(
    dialog.getByRole('option', { name: 'homework', selected: true })
  ).toBeVisible();
  await path.press('Meta+Enter');
  await expect(
    page.getByRole('button', { name: 'Folder', exact: true })
  ).toHaveText('homework');
});

test('keeps what is typed while the folders load, and says what failed', async () => {
  mkdirSync(join(h.folder, 'one/same'), { recursive: true });
  mkdirSync(join(h.folder, 'two/same'), { recursive: true });
  await page.route(FOLDERS, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.continue();
  });
  const dialog = await folderDialog();
  const path = dialog.getByRole('combobox');
  await expect(path).toBeFocused();
  await page.keyboard.type('zzz');
  await expect(dialog.getByRole('option')).toHaveText([/Make a new folder/]);
  await expect(path).toHaveValue('~/zzz');
  await path.fill(`${h.folder}/one/sa`);
  await expect(dialog.getByRole('option').first()).toHaveText('same');
  // The list is still the one of the last folder, so Enter waits.
  await path.fill(`${h.folder}/two/sa`);
  await path.press('Enter');
  await expect(path).toHaveValue(`${h.folder}/two/sa`);
  await expect(
    dialog.getByRole('button', { name: 'Choose same' })
  ).toBeEnabled();
  await path.press('Enter');
  await expect(path).toHaveValue(`${h.folder}/two/same/`);
  await page.unroute(FOLDERS);

  const closed = join(h.folder, 'closed');
  mkdirSync(closed);
  chmodSync(closed, 0o000);
  await path.fill(`${closed}/`);
  await expect(dialog.getByRole('alert')).toContainText('not allowed to use');
  chmodSync(closed, 0o500);
  await path.press('ArrowDown');
  await path.press('Enter');
  await expect(dialog.getByText('There are no folders')).toBeVisible();
  // A folder that cannot be made does not stop the rest.
  await path.fill(`${closed}/new`);
  await dialog.getByRole('option', { name: 'Make a new folder' }).click();
  await expect(dialog.getByRole('alert')).toContainText('not allowed to use');
  await path.fill(`${closed}/other`);
  await expect(dialog.getByRole('alert')).toBeHidden();
  await expect(
    dialog.getByRole('option', { name: 'Make a new folder' })
  ).toBeVisible();
  chmodSync(closed, 0o700);
});

test('asks for an update when the service knows no folders', async () => {
  await page.route(FOLDERS, (route) =>
    route.fulfill({
      status: 404,
      headers: { 'access-control-allow-origin': '*' },
      json: { error: 'There is nothing at this address.' },
    })
  );
  const dialog = await folderDialog();
  await expect(dialog.getByRole('alert')).toHaveText(
    'Update Agent Kit on test-mac to see its folders.'
  );
});

test('chooses a model with keys, and in a thread', async () => {
  const picker = page.getByRole('dialog', { name: 'Model and effort' });
  const search = picker.getByLabel('Search models');
  const radio = (name: string) =>
    picker.getByRole('radio', { name, exact: true });
  await page.getByLabel('Model').press('Enter');
  await expect(search).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(radio('Default model')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(radio('Small')).toBeChecked();
  await page.keyboard.press('ArrowRight');
  await expect(radio('Default')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(radio('Low')).toBeChecked();
  await page.keyboard.press('ArrowLeft');
  await expect(radio('Small')).toBeFocused();
  // The star is the next stop, and the arrows go on from there.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(picker.getByLabel('Favourite: Small')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await page.keyboard.press('ArrowDown');
  await expect(radio('Large')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Model')).toBeFocused();

  await start('hello');
  await page.getByLabel('Model').click();
  await expect(radio('Small')).toBeChecked();
  await expect(picker.getByLabel('Favourites')).toHaveCount(0);
  const above = (await picker.boundingBox())!;
  const button = (await page
    .getByLabel('Model', { exact: true })
    .boundingBox())!;
  expect(above.y + above.height).toBeLessThanOrEqual(button.y);
  await radio('Large').click();
  await expect(radio('Large')).toBeChecked();
  await expect
    .poll(async () => (await threads())[0])
    .toMatchObject({ model: 'large', effort: null });
});

test('asks the agents again, and the open list stays as it is', async () => {
  // Agents like the real ones: many models, a high limit, one signed out.
  let models = Array.from({ length: 12 }, (_, i) => ({
    id: `m${i}`,
    name: `Model ${i}`,
    efforts: ['low', 'high'],
  }));
  const agents = ([fake]: AgentInfo[]): AgentInfo[] => [
    {
      ...fake!,
      models,
      windows: [
        { name: '5 hours', percent: 86, resetsAt: Date.now() + 3_600_000 },
      ],
    },
    { ...fake!, kind: 'codex', models: [], problem: 'Codex is signed out.' },
  ];
  let asked = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('machine?refresh')) asked++;
  });
  await page.routeWebSocket(/\/events/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((data) => {
      const event = JSON.parse(String(data)) as ServerEvent;
      if (event.type === 'machine')
        event.machine.agents = agents(event.machine.agents);
      socket.send(JSON.stringify(event));
    });
  });
  await page.reload();
  await page.getByLabel('Model').click();
  const picker = page.getByRole('dialog', { name: 'Model and effort' });
  const list = picker.getByRole('radiogroup', { name: 'Models' });
  const names = list.getByRole('radio');
  await expect(names).toHaveCount(6);
  await expect(picker.getByText(/^5 hours 86% used, resets/)).toBeVisible();
  // More models came in the meantime. They show the next time.
  models = [{ id: 'new', name: 'Newest', efforts: [] }, ...models];
  await h.call('GET', 'machine?refresh');
  await page.waitForTimeout(300);
  await expect(names.nth(1)).toHaveText('Model 0');
  await picker.getByRole('button', { name: 'Show more' }).press('Enter');
  await expect(names).toHaveCount(13);
  await expect(names.nth(6)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(picker.getByRole('button', { name: 'Fake' })).toBeFocused();
  await picker.getByRole('button', { name: 'Codex' }).click();
  await expect(picker).toContainText('Codex is signed out.');
  await page.keyboard.press('Escape');
  await page.getByLabel('Model').click();
  await expect(names.nth(1)).toHaveText('Newest');
  expect(asked).toBe(1);
});

test('offers an earlier setup without a model that is gone', async () => {
  const own = (ownModels: string[]) =>
    h.call('PATCH', 'providers/fake', { ownModels });
  await own(['retired']);
  await h.call('POST', 'threads', {
    agent: 'fake',
    folder: h.folder,
    model: 'retired',
    permission: 'edits',
    message: { text: 'long ago' },
  });
  await own([]);
  // An image that is still on its way stays with the message.
  await page.route(/\/api\/v1\/files$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue();
  });
  await page.locator('input[type=file]').setInputFiles({
    name: 'dot.png',
    mimeType: 'image/png',
    buffer: DOT,
  });
  const card = page.locator('.setup');
  await expect(card).toContainText('Default model · Edit files');
  await card.click();
  await expect(message()).toBeFocused();
  await expect(page.getByAltText('dot.png')).toBeVisible();
  await say('again');
  await expect(title()).toHaveText('again');
  expect((await threads()).find((t) => t.title === 'again')).toMatchObject({
    model: null,
    effort: null,
    permission: 'edits',
    folder: h.folder,
  });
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
  await expect(log()).toContainText('The agent keeps a summary.');
});

test('sends a message once, and keeps what is written meanwhile', async () => {
  await start('hello');
  /** The service gets it, but its answer is lost. */
  const lose = (path: RegExp) =>
    page.route(
      path,
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 }
    );
  const said = (text: string) => log().getByText(text, { exact: true });
  await lose(/\/messages$/);
  await message().fill('only once');
  await message().press('Enter');
  await expect(page.getByRole('alert')).toContainText('does not answer');
  await expect(message()).toHaveValue('only once');
  await message().press('Enter');
  await expect(message()).toHaveValue('');
  await expect(page.getByRole('alert')).toBeHidden();

  // A slow one: the next message is written while it is on its way.
  await page.route(
    /\/messages$/,
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.continue();
    },
    { times: 1 }
  );
  await message().fill('slow one');
  await message().press('Enter');
  await message().pressSequentially('next one');
  await expect(said('slow one').first()).toBeVisible();
  await expect(message()).toHaveValue('next one');
  await message().fill('');
  const [{ id }] = (await threads()) as [Thread];
  const { items } = await h.call<ItemList>('GET', `threads/${id}/items`);
  expect(
    items.flatMap(({ content }) =>
      content.kind === 'user' ? content.text : []
    )
  ).toEqual(['hello', 'only once', 'slow one']);

  await page.getByRole('button', { name: 'New thread' }).click();
  await lose(/\/threads$/);
  await message().fill('one thread');
  await message().press('Enter');
  await expect(page.getByRole('alert')).toContainText('does not answer');
  await message().press('Enter');
  await expect(title()).toHaveText('one thread');
  await expect(row('one thread')).toHaveCount(1);
});

test('sends the same text again much later as a new message', async () => {
  await start('hello');
  // The service gets it, but its answer is lost.
  await page.route(
    /\/messages$/,
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 }
  );
  await message().fill('salt');
  await message().press('Enter');
  await expect(page.getByRole('alert')).toContainText('does not answer');
  // Much later the person sends it again: the service has the first one, and
  // would drop the second without a word if it had the same id (QA-63).
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('unanswered/')) continue;
      const way = JSON.parse(localStorage.getItem(key)!) as { at?: number };
      if (way.at) way.at -= 20 * 60_000;
      localStorage.setItem(key, JSON.stringify(way));
    }
  });
  await message().press('Enter');
  await expect(message()).toHaveValue('');
  const [{ id }] = (await threads()) as [Thread];
  await expect
    .poll(async () => {
      const { items } = await h.call<ItemList>('GET', `threads/${id}/items`);
      return items.flatMap(({ content }) =>
        content.kind === 'user' ? content.text : []
      );
    })
    .toEqual(['hello', 'salt', 'salt']);
});

test('sends a message once also when a turn starts or ends before it is sent again', async () => {
  await start('hello');
  const lose = () =>
    page.route(
      /\/messages$/,
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 }
    );
  const working = log().getByText(/^Working for/);
  // Sent while idle, sent again while the turn it started runs: it would steer.
  await expect(page.getByLabel('Send', { exact: true })).toBeVisible();
  await lose();
  await message().fill('wait 3000\nstarted once');
  await message().press('Enter');
  await expect(page.getByRole('alert')).toContainText('does not answer');
  await expect(page.getByLabel('Steer', { exact: true })).toBeVisible();
  await message().press('Enter');
  await expect(message()).toHaveValue('');
  await expect(working).toBeHidden({ timeout: 10_000 });

  // Steered, sent again after the turn ended: it would start a turn.
  await say('wait 3000\nfirst done');
  await expect(working).toBeVisible();
  await lose();
  await message().fill('steered once');
  await message().press('Enter');
  await expect(page.getByRole('alert')).toContainText('does not answer');
  await expect(page.getByLabel('Send', { exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await message().press('Enter');
  await expect(message()).toHaveValue('');
  await expect(page.getByRole('alert')).toBeHidden();

  const [{ id }] = (await threads()) as [Thread];
  const { items } = await h.call<ItemList>('GET', `threads/${id}/items`);
  expect(
    items.flatMap(({ content }) =>
      content.kind === 'user' ? content.text : []
    )
  ).toEqual([
    'hello',
    'wait 3000\nstarted once',
    'wait 3000\nfirst done',
    'steered once',
  ]);
});

test('attaches an image', async () => {
  await start('hello');
  await page.locator('input[type=file]').setInputFiles({
    name: 'dot.png',
    mimeType: 'image/png',
    buffer: DOT,
  });
  await expect(page.getByAltText('dot.png')).toBeVisible();
  await say('what is this');
  await expect(page.getByText('I see 1 image(s).')).toBeVisible();
  await expect(page.getByAltText('dot.png')).toBeVisible();
});

test('renames, pins, settles and deletes', async () => {
  await start('one');
  await start('two');
  await menu('one', 'Rename');
  await page.getByLabel('Title').fill('uno');
  await page.getByLabel('Title').press('Enter');
  await menu('uno', 'Pin');
  await expect(list().locator('.row').first()).toContainText('uno');
  await menu('two', 'Settle');
  await expect(row('two')).toHaveCount(0);
  await page.getByRole('button', { name: 'Settled' }).click();
  await expect(row('two')).toBeVisible();
  await expect(page.getByText('brings it back')).toHaveCount(0);
  await row('two').click();
  await say('here again');
  await expect(page.getByText('here again').last()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Settled' })).toHaveCount(0);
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
  // The report woke it, so this waits for that turn to end.
  await say(
    `${call('thread_start', { title: 'Endless', message: 'wait 60000' })}\nwait 60000`,
    'ControlOrMeta+Enter'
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

test('mentions two threads with the same title', async () => {
  for (const name of ['shop', 'blog']) {
    const folder = join(h.folder, name);
    mkdirSync(folder);
    await h.call('POST', 'threads', {
      agent: 'fake',
      folder,
      title: 'Fix @login',
      message: { text: name },
    });
  }
  await start('hello');
  const idOf = async (folder: string) =>
    (await threads()).find((t) => basename(t.folder) === folder)!.id;
  const take = async (folder: string) => {
    await message().press('End');
    await message().pressSequentially('@fix');
    await page.getByRole('option', { name: `${folder} · test-mac` }).click();
  };
  await take('shop');
  await take('blog');
  // The "@" of the title stays as it is.
  await expect(message()).toHaveValue('@Fix @login @Fix @login ');
  // The words before them move both.
  await message().press('Home');
  await message().pressSequentially('see ');
  await message().press('Enter');
  const chips = log().getByRole('button', { name: '@Fix @login' });
  await expect(chips).toHaveCount(2);
  const [{ id }] = (await threads()).filter((t) => t.title === 'hello') as [
    Thread,
  ];
  const { items } = await h.call<ItemList>('GET', `threads/${id}/items`);
  const sent = items.findLast((i) => i.content.kind === 'user')!;
  expect((sent.content as { text: string }).text.trim()).toBe(
    `see @Fix @login (test-mac/${await idOf('shop')}) @Fix @login (test-mac/${await idOf('blog')})`
  );
  await chips.nth(1).click();
  await expect(log()).toContainText('blog');
});

test('mentions another thread and opens it from there', async () => {
  await start('Critic');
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
  await expect(dot('Boss', /^Needs you/)).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(log()).toContainText('Worker finished');
});

test('goes on after the service restarts and after the app closes', async () => {
  await start('wait 60000');
  await h.stopService();
  await expect(
    page.getByText(`The service on this ${COMPUTER} is not running.`)
  ).toBeVisible();
  await expect(page.locator('nav .section').last()).toHaveText(
    'ThreadsOffline'
  );
  await expect(page.getByLabel('Stop', { exact: true })).toBeDisabled();
  await message().fill('kept');
  await expect(page.getByLabel('Steer', { exact: true })).toBeDisabled();
  await expect(page.getByLabel('More ways to send')).toBeDisabled();
  await h.startService();
  await expect(
    page.getByText('The service restarted during this turn')
  ).toBeVisible({ timeout: 20_000 });
  // It was interrupted, so it goes on once by itself.
  await expect(log()).toContainText('After a restart of the service');
  await expect(page.locator('.dot[data-kind="needs"]')).toHaveCount(0);
  await expect(message()).toHaveValue('kept');
  // The turn that goes on by itself may still run: this waits for it.
  await say('wait 2000\nfinished meanwhile', 'ControlOrMeta+Enter');
  await h.closeApp();
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  expect((await threads())[0]).toMatchObject({ status: 'idle', unread: true });
  ({ page } = await h.openApp());
  await expect(page.getByText('finished meanwhile').last()).toBeVisible();
});

/** For a person to look at, only when a folder for them is given. */
const shots = async (name: string) => {
  if (!process.env.SHOTS) return;
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({
      path: `${process.env.SHOTS}/${name}-${colorScheme}.png`,
    });
  }
};

test('says what a restart did, and what the agent was told about it', async () => {
  // Someone who works for nobody is told about itself, and a parent about more.
  await start('Alone\nwait 60000');
  const child = (title: string) =>
    `call thread_start ${JSON.stringify({ title, message: 'wait 60000' })}`;
  await start(`Boss\n${child('Parser')}\n${child('Links')}`);
  await expect
    .poll(async () =>
      (await threads()).map((t) => `${t.title} ${t.status}`).sort()
    )
    .toEqual(['Alone working', 'Boss idle', 'Links working', 'Parser working']);
  await start(`Lead\n${child('Notes')}\n${child('Types')}\nwait 60000`);
  await expect
    .poll(async () =>
      (await threads())
        .filter((t) => t.status === 'working')
        .map((t) => t.title)
        .sort()
    )
    .toEqual(['Alone', 'Lead', 'Links', 'Notes', 'Parser', 'Types']);
  await h.stopService();
  await h.startService();
  const card = log().locator('.card').filter({ hasText: 'After a restart' });
  const told = card.getByRole('button', { name: 'What the agent was told' });
  await expect(card).toContainText(
    'The restart interrupted this thread and 2 that it had started. The agent checks first what is done, and then goes on.',
    { timeout: 20_000 }
  );
  await shots('restart');

  await row('Boss').click();
  await expect(card).toContainText(
    'The restart interrupted threads that this one had started. The agent decides which go on.',
    { timeout: 20_000 }
  );
  await expect(told).toHaveAttribute('aria-expanded', 'false');
  await expect(card).not.toContainText('thread_send');
  await told.click();
  await expect(told).toHaveAttribute('aria-expanded', 'true');
  await expect(card).toContainText('thread_send');

  await row('Alone').click();
  await expect(card).toContainText(
    'The restart interrupted this thread. The agent checks first what is done, and then goes on.'
  );
  await expect(card).not.toContainText('interrupted you');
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

test('says when a settled thread comes back, and can undo it', async () => {
  await start('Remind me');
  const { id } = (await threads()).find((t) => t.title === 'Remind me')!;
  await h.call('PATCH', `threads/${id}`, { pinned: true });
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 30, 0, 0);
  await h.call('POST', `threads/${id}/schedules`, {
    text: 'How is it?',
    when: { kind: 'once', at: tomorrow.getTime() },
  });
  await menu('Remind me', 'Settle');
  await expect(row('Remind me')).toHaveCount(0);
  await expect(
    page.getByText(
      /^Settled\. Its next scheduled message brings it back tomorrow at .*30/
    )
  ).toBeVisible();
  await page.getByRole('button', { name: 'Settled' }).click();
  await expect(
    row('Remind me').getByRole('img', { name: /^Sends a message / })
  ).toBeVisible();
  if (process.env.SHOTS) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOTS}/settled.png` });
  }
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Settled' })).toHaveCount(0);
  expect((await threads()).find((t) => t.id === id)).toMatchObject({
    archived: false,
    pinned: true,
  });
  await h.call('DELETE', `threads/${id}`);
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
  await expect(row('hello').getByLabel(/^Sends a message /)).toBeVisible();

  await page.locator('[data-tip="Scheduled messages"]').click();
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

test('says who scheduled a message through a tool', async () => {
  await start('hello');
  const [{ id }] = (await threads()) as [Thread];
  const schedule = (args: object) =>
    h.call('POST', 'outside', {
      client: 'Claude Code',
      request: {
        id: 1,
        method: 'tools/call',
        params: {
          name: 'thread_schedule',
          arguments: { thread: id, ...args },
        },
      },
    });
  await schedule({ message: 'say every hour', every: 60 });
  await page.locator('[data-tip="Scheduled messages"]').click();
  const dialog = page.getByRole('dialog', { name: 'Scheduled messages' });
  const list = dialog.getByRole('list', { name: 'Scheduled' });
  await expect(list).toContainText('say every hour');
  await expect(list).toContainText('Every hour');
  await expect(list).toContainText('set by Claude Code');
  if (process.env.SHOTS) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOTS}/schedule-by.png` });
  }
  await dialog
    .getByRole('button', { name: 'Close', exact: true })
    .first()
    .click();
  await schedule({ message: 'say now', at: new Date().toISOString() });
  // The service looks every 15 seconds.
  await expect(log()).toContainText(/Scheduled by\s*Claude Code/, {
    timeout: 20_000,
  });
  if (process.env.SHOTS) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOTS}/scheduled-by.png` });
  }
});

test('continues after a limit, when asked or by itself', async () => {
  await start('limit');
  await page.getByRole('button', { name: 'Continue after the reset' }).click();
  await expect(
    page.getByText(/This thread continues by itself (today|tomorrow) at/)
  ).toBeVisible();
  // The time stands where the list said that it failed.
  await expect(row('limit')).toContainText(/Continues (tomorrow )?at \d+:\d\d/);
  await expect(dot('limit', /^Failed/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Do not continue' }).click();
  await expect(dot('limit', /^Failed/)).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Continue after the reset' })
  ).toBeVisible();

  await list().getByRole('button', { name: 'Settings' }).click();
  const panel = page.getByRole('dialog', { name: 'Settings' });
  await panel.getByRole('button', { name: 'Working alone' }).click();
  const setting = panel.getByRole('switch', { name: /after a limit/ });
  await setting.click();
  await expect(setting).toBeChecked();
  await page.keyboard.press('Escape');
  // It opens where it was left, until the app quits.
  await list().getByRole('button', { name: 'Settings' }).click();
  await expect(setting).toBeVisible();
  await page.keyboard.press('Escape');
  await start('limit 7200000');
  await expect(page.getByText(/This thread continues/)).toBeVisible();
});

test('finds a message and opens the thread there', async () => {
  await start(`say Žluťoučký kůň\n${'say and more\n'.repeat(60)}`);
  await expect(log().getByText(/^Worked for/)).toBeVisible();
  await start('another thread');
  await list().getByRole('button', { name: 'Search' }).click();
  await page.getByRole('combobox', { name: 'Search' }).fill('zlutoucky');
  // Only the messages, behind Tab twice.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const found = page.getByRole('option');
  await expect(found).toHaveCount(1);
  await expect(found.locator('mark')).toHaveText('Žluťoučký');
  await found.click();
  await expect(log().locator('.found')).toBeInViewport();
  await page.getByRole('button', { name: 'Latest' }).click();
});

test('puts a short folder name right before the title', async () => {
  const folder = join(h.folder, 'rc');
  mkdirSync(folder);
  await h.call('POST', 'threads', {
    agent: 'fake',
    folder,
    title: 'Bg real',
    message: { text: 'say Done.' },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Bg real/ })
    .first()
    .click();
  const head = page.getByRole('heading', { name: 'Bg real' }).locator('..');
  const name = head.getByText('rc', { exact: true });
  const slash = head.getByText('/', { exact: true });
  // Where its letters end, not its box.
  const end = await name.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().right;
  });
  expect((await slash.boundingBox())!.x - end).toBeLessThan(8);
});

test('shows copy and timestamp controls on agent messages only on hover or focus', async () => {
  await start(
    'say First reply here.\nthink checking details\nsay Second reply here.'
  );
  const msgs = log().locator('[data-agent-message]');
  await expect(msgs).toHaveCount(2);
  const first = msgs.first();
  const controls = first.locator('[data-agent-controls]');
  await expect(controls).toHaveCSS('opacity', '0');

  // Hovering an agent message reveals Copy reply and timestamp, even above a tool row.
  await first.hover();
  await expect(controls).toHaveCSS('opacity', '1');
  const copyBtn = controls.getByRole('button', { name: 'Copy reply' });
  await expect(copyBtn).toBeVisible();
  await expect(controls.locator('span[data-tip]')).toBeVisible();
  if (process.env.SHOTS) {
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await first.hover();
      await page.waitForTimeout(250);
      await page.screenshot({
        path: `${process.env.SHOTS}/hover-agent-controls-${theme}.png`,
      });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }

  // Clicking Copy reply works and shows Copied feedback.
  await copyBtn.click();
  const copiedBtn = controls.getByRole('button', { name: 'Copied' });
  await expect(copiedBtn).toBeVisible();

  // Moving focus and cursor away hides controls again.
  await page.locator('h1').click();
  await page.mouse.move(0, 0);
  await expect(controls).toHaveCSS('opacity', '0');

  // Keyboard focus inside the controls reveals them for accessibility.
  await controls.locator('button').first().focus();
  await expect(controls).toHaveCSS('opacity', '1');
});
