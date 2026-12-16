import { expect, test, type Page } from '@playwright/test';
import type { ItemList, ServerEvent, Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// What a person does with messages that wait for the next turn.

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
const say = async (text: string) => {
  await message().fill(text);
  // While a turn runs Enter steers; these wait.
  await message().press('ControlOrMeta+Enter');
  // While one is on its way, Enter does nothing for the next.
  await expect(message()).toHaveValue('');
};
const start = async (text: string) => {
  await page.getByRole('button', { name: 'New thread' }).click();
  await say(text);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    text.split('\n')[0]!
  );
};
const queue = () => page.getByLabel('Queued messages');
const lines = () => queue().getByRole('listitem');
const line = (text: string) => lines().filter({ hasText: text });
const press = async (text: string, button: string) => {
  await line(text).hover();
  await line(text)
    .getByRole('button', { name: new RegExp(`^${button}`) })
    .click();
};
const stop = () =>
  page.getByRole('button', { name: 'Stop', exact: true }).click();
const log = () => page.getByRole('log');

test('sends now, edits and removes what waits', async () => {
  await start('wait 60000');
  for (const text of ['one', 'two', 'three']) await say(text);
  await expect(lines()).toHaveText(['one', 'two', 'three']);
  // At rest there are only the words.
  await expect(queue().getByRole('button')).toHaveCount(0);

  await line('two').hover();
  await line('two').getByRole('button', { name: 'Edit' }).hover();
  const tip = page.getByTestId('tip');
  await expect(tip).toHaveText('Edit');
  const under = (await line('two').boundingBox())!;
  const { y, height } = (await tip.boundingBox())!;
  expect(y + height).toBeLessThan(under.y + 4);

  await press('one', 'Send now');
  await expect(log().getByText('Steered', { exact: true })).toBeVisible();
  await expect(lines()).toHaveText(['two', 'three']);

  await message().fill('a draft');
  await press('two', 'Edit');
  await expect(message()).toHaveValue('two\n\na draft');
  await expect(message()).toBeFocused();
  await page.keyboard.type('!');
  await expect(message()).toHaveValue('two\n\na draft!');
  await expect(lines()).toHaveText(['three']);
  await message().press('ControlOrMeta+Enter');
  await expect(lines()).toHaveText(['three', 'two']);

  await press('two', 'Remove');
  await expect(lines()).toHaveText(['three']);

  // After Stop one sees what they wait for. Any of them can be next.
  const note = page.getByText('These wait for your next message.');
  await expect(note).toBeHidden();
  await say('four');
  await stop();
  await expect(note).toBeVisible();
  await press('four', 'Send now');
  await expect(note).toBeHidden();
  await expect(queue()).toBeHidden();
  await expect(log().locator('.bubble').last()).toContainText('three');
  // What was removed leaves nothing in the conversation.
  await expect(log().locator('.bubble')).toHaveCount(4);
});

test('goes through the waiting messages with the keys', async () => {
  await start('wait 60000');
  for (const text of ['one', 'two', 'three']) await say(text);
  await page.keyboard.press('Shift+Tab');
  await expect(line('one')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(line('two')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const button = (name: string) => queue().getByRole('button', { name });
  await expect(button('Send now: two')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(button('Remove: two')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(line('three')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(line('three')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(message()).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(line('three')).toBeFocused();
  for (const name of ['three', 'one']) {
    await expect(line(name)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(button(`Remove: ${name}`)).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await expect(queue()).toBeHidden();
  await expect(message()).toBeFocused();
});

test('brings back the mentions and the images', async () => {
  // Two threads with the same title.
  await start('Same');
  await start('Same');
  await start('wait 60000');
  const refs = () =>
    h
      .call<{ threads: Thread[] }>('GET', 'threads')
      .then((l) => l.threads.filter((t) => t.title === 'Same'));
  const same = await refs();
  const id = (
    await h.call<{ threads: Thread[] }>('GET', 'threads')
  ).threads.find((t) => t.title !== 'Same')!.id;
  const text = same.map((t) => `@Same (test-mac/${t.id})`).join(' and ');
  await page.locator('input[type=file]').setInputFiles({
    name: 'dot.png',
    mimeType: 'image/png',
    buffer: DOT,
  });
  await expect(page.getByAltText('dot.png')).toBeVisible();
  await message().press('ControlOrMeta+Enter');
  await expect(line('dot.png')).toBeVisible();
  await h.call('POST', `threads/${id}/messages`, { text });
  await press('dot.png', 'Edit');
  await expect(page.getByAltText('dot.png')).toBeVisible();
  await press('Same', 'Edit');
  await expect(message()).toHaveValue('@Same and @Same');
  await message().press('ControlOrMeta+Enter');
  await expect(line('Same')).toBeVisible();
  const { items } = await h.call<ItemList>('GET', `threads/${id}/items`);
  const waits = items.filter((i) => i.state === 'queued');
  expect(waits).toHaveLength(1);
  expect(waits[0]!.content).toMatchObject({
    text,
    attachments: [{ name: 'dot.png' }],
  });
});

test('shows many, and nothing to press where nothing is possible', async () => {
  await start('wait 60000');
  for (let i = 1; i <= 7; i++) await say(`message ${i}`);
  await expect(lines()).toHaveCount(7);
  const { height } = (await queue().boundingBox())!;
  expect(height).toBe(165);
  const sixth = (await lines().nth(5).boundingBox())!;
  const top = (await queue().boundingBox())!.y;
  expect(sixth.y - top).toBe(150);

  // An older service knows nothing of this.
  await page.route(/\/queue\//, (route) =>
    route.fulfill({ status: 404, json: { error: 'Not found' } })
  );
  await press('message 1', 'Remove');
  await expect(
    page.getByText('Update Agent Kit on test-mac to change waiting messages.')
  ).toBeVisible();
  await expect(lines()).toHaveCount(7);
  await page.unroute(/\/queue\//);

  // Edit without an answer: the list says later that it is out of the queue.
  await page.route(/\/queue\//, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await press('message 2', 'Edit');
  await expect(message()).toHaveValue('message 2');
  await expect(lines()).toHaveCount(6);
  await page.unroute(/\/queue\//);

  h.sleep();
  await expect(page.getByPlaceholder('You can write now')).toBeVisible({
    timeout: 15_000,
  });
  await line('message 1').hover();
  await expect(queue().getByRole('button')).toHaveCount(0);
  h.wake();
  await expect(page.getByPlaceholder('You can write now')).toBeHidden({
    timeout: 30_000,
  });
  await h.call('PATCH', 'providers/fake', { enabled: false });
  await expect(page.getByText('Fake is off on test-mac.')).toBeVisible();
  await line('message 1').hover();
  await expect(line('message 1').getByRole('button')).toHaveCount(1);
  await press('message 1', 'Remove');
  await expect(lines()).toHaveCount(5);
});

test('asks before a thread that may do less gets its message through', async () => {
  const begin = (title: string, permission: string, text: string) =>
    h.call<Thread>('POST', 'threads', {
      agent: 'fake',
      permission,
      folder: h.folder,
      title,
      message: { text },
    });
  const write = (to: Thread, text: string) =>
    `use thread_send ${JSON.stringify({ thread: to.id, message: text })}`;
  const builder = await begin('Builder', 'full', 'wait 60000');
  const reviewer = await begin(
    'Reviewer',
    'ask',
    ['first', 'second', 'third'].map((text) => write(builder, text)).join('\n')
  );
  const open = (title: string) =>
    page
      .getByRole('navigation')
      .getByRole('button', { name: new RegExp(`^${title}`) })
      .first()
      .click();
  const why =
    'Reviewer may do less than this thread, so its message waits for you.';

  // At work it is a line whose buttons are always there.
  await open('Builder');
  await expect(lines()).toHaveCount(3);
  await expect(line('first')).toContainText(why);
  await expect(queue().getByRole('button')).toHaveCount(6);
  await expect(line('first').getByRole('button')).toHaveCount(2);
  const height = (await line('first').boundingBox())!.height;
  expect(height).toBe(48);
  await expect(page.getByText('Let a message from')).toBeHidden();

  await open('Reviewer');
  await expect(
    log().getByText('Waits there until you let it through')
  ).toHaveCount(3);
  await open('Builder');
  await stop();
  // Then it is a card, and not a line as well.
  const card = page.getByRole('region', {
    name: 'Let a message from Reviewer through?',
  });
  await expect(card).toContainText('1 of 3');
  await expect(card).toContainText('first');
  await expect(card).toContainText(why);
  await expect(queue()).toBeHidden();
  const thread = () => h.call<Thread>('GET', `threads/${builder.id}`);
  expect(await thread()).toMatchObject({ status: 'needs_you', queued: 3 });

  await card.getByRole('button', { name: 'Remove' }).click();
  await expect(card).toContainText('1 of 2');
  await expect(card).toContainText('second');
  await card.getByRole('button', { name: 'Send now' }).click();
  await expect(log().locator('.card')).toContainText('second');
  await expect(card).toContainText('third');
  await card.getByRole('button', { name: 'Remove' }).click();
  await expect(card).toBeHidden();
  expect(await thread()).toMatchObject({ status: 'idle', queued: 0 });

  await open('Reviewer');
  await expect(log().getByText('Not sent to Builder')).toHaveCount(2);
  await expect(log().getByText('You removed it there.')).toHaveCount(2);
  await expect(log().getByText('Waits there until')).toHaveCount(0);
  expect(reviewer.permission).toBe('ask');
});

test('says once that an older service cannot change waiting messages', async () => {
  // A service from before 0.2 does not say its former names.
  await page.routeWebSocket(/\/events/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((data) => {
      const event = JSON.parse(String(data)) as ServerEvent;
      if (event.type === 'machine') delete event.machine.formerNames;
      socket.send(JSON.stringify(event));
    });
  });
  await page.reload();
  await start('wait 60000');
  await say('message 1');
  await expect(lines()).toHaveCount(1);
  await expect(queue().locator('..')).toContainText(
    'Update Agent Kit on test-mac to change waiting messages.'
  );
  await expect(line('message 1').getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('says to update an older service instead of letting a message through', async () => {
  await page.routeWebSocket(/\/events/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((data) => {
      const event = JSON.parse(String(data)) as ServerEvent;
      if (event.type === 'machine') delete event.machine.formerNames;
      socket.send(JSON.stringify(event));
    });
  });
  await page.reload();
  const begin = (title: string, permission: string, text: string) =>
    h.call<Thread>('POST', 'threads', {
      agent: 'fake',
      permission,
      folder: h.folder,
      title,
      message: { text },
    });
  const builder = await begin('Builder', 'full', 'wait 60000');
  await begin(
    'Reviewer',
    'ask',
    `use thread_send ${JSON.stringify({ thread: builder.id, message: 'first' })}`
  );
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Builder/ })
    .first()
    .click();
  await expect(lines()).toHaveCount(1);
  await stop();
  const card = page.getByRole('region', {
    name: 'Let a message from Reviewer through?',
  });
  await expect(card).toContainText(
    'Update Agent Kit on test-mac to let it through or remove it.'
  );
  await expect(card.getByRole('button')).toHaveCount(0);
  if (process.env.SHOTS)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: `${process.env.SHOTS}/qa36-${colorScheme}.png`,
      });
    }
});
