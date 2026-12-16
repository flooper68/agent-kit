import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { Thread, ThreadList } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// A topic opens in a panel beside the feed of its agent: the whole thread,
// with its own box, in place of the details. Invented project and names.

let h: Harness;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ app, page } = await h.openApp());
});
test.afterEach(() => h.close());

const shot = async (name: string) => {
  if (!process.env.SHOTS) return;
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(400);
    await page.screenshot({
      path: `${process.env.SHOTS}/${name}-${theme}.png`,
    });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};
const resize = (width: number, height = 800) =>
  app.evaluate(
    ({ BrowserWindow }, size) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(size[0]!, size[1]!),
    [width, height]
  );
const side = () => page.getByRole('navigation', { name: 'Threads' });
const thread = async (id: string) =>
  (await h.call<ThreadList>('GET', 'threads')).threads.find(
    (t) => t.id === id
  )!;
const ended = (t: Thread) =>
  expect.poll(async () => (await thread(t.id)).status).toBe('idle');
const topic = (text: string) =>
  h.call<Thread>('POST', 'threads', {
    member: 'm_builder',
    message: { text },
  });
const panel = () => page.getByRole('complementary', { name: /^Topic: / });
const rail = () => page.getByRole('complementary', { name: 'Details' });
const cards = () => page.locator('section.topic');

/** Builder, an agent of an invented project, with two ended topics. */
const builder = async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_builder',
    members: [
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Builds the parser, one small change at a time.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'edits',
      },
    ],
    updated: 1_000,
  });
  const first = await topic('keep the last item');
  await ended(first);
  const second = await topic('faster tests');
  await ended(second);
  await side().getByRole('button', { name: 'Builder', exact: true }).click();
  await expect(cards()).toHaveCount(2);
  return { first, second };
};

test('opens a topic beside the feed, answers there, and closes it', async () => {
  await resize(1400);
  const { first } = await builder();
  await expect(rail()).toBeVisible();

  // A click on its head opens it in the panel, in place of the details.
  await cards().first().locator('.topic-head').click();
  await expect(panel()).toHaveAccessibleName('Topic: keep the last item');
  await expect(rail()).toHaveCount(0);
  await expect(cards().first()).toHaveAttribute('data-shown', 'true');
  await expect(panel().getByRole('heading')).toHaveText('keep the last item');
  await expect(panel()).toContainText('Ended');
  await expect(panel().locator('details.start-box')).toBeVisible();
  // The page keeps its own box for the newest topic.
  await expect(page.getByRole('button', { name: 'Where it goes' })).toHaveText(
    /In faster tests/
  );
  await shot('topic-panel');

  // Its own box answers this topic only.
  const reply = panel().getByRole('textbox', { name: 'Message' });
  await reply.fill('wait 3000\nanswered in the panel');
  await reply.press('Enter');
  await expect(panel()).toContainText(/Works · \d+s/);
  await expect(panel().getByLabel('Keys')).toHaveText(
    /^(Enter|↩) steers · (Ctrl\+Enter|⌘↩) queues$/
  );
  await shot('topic-panel-works');
  await expect(panel()).toContainText('answered in the panel', {
    timeout: 15_000,
  });
  await ended(first);

  // A second click on its head closes it, and the details come back.
  await cards().first().locator('.topic-head').click();
  await expect(panel()).toHaveCount(0);
  await expect(rail()).toBeVisible();
  await expect(cards().first()).not.toHaveAttribute('data-shown');

  // Escape closes it too.
  await cards().last().locator('.topic-head').click();
  await expect(panel()).toHaveAccessibleName('Topic: faster tests');
  await page.keyboard.press('Escape');
  await expect(panel()).toHaveCount(0);
  // The focus goes back to the head of its card.
  await expect(cards().last().locator('.topic-head')).toBeFocused();
});

test('keeps the open topic per agent, and opens it as a page', async () => {
  await resize(1400);
  await builder();
  await cards().first().locator('.topic-head').click();
  await expect(panel()).toHaveAccessibleName('Topic: keep the last item');

  // Away and back, the same topic is open.
  await side().getByRole('button', { name: 'Home', exact: true }).click();
  await side().getByRole('button', { name: 'Builder', exact: true }).click();
  await expect(panel()).toHaveAccessibleName('Topic: keep the last item');

  // Open as page leaves for the thread, and closes the panel.
  await panel().getByRole('button', { name: 'Open as page' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'keep the last item' })
  ).toBeVisible();
  await page
    .getByRole('main')
    .getByRole('button', { name: 'Builder', exact: true })
    .click();
  await expect(rail()).toBeVisible();
  await expect(panel()).toHaveCount(0);

  // Ctrl-click (⌘ on a Mac) on a head opens the page, as before.
  await cards()
    .last()
    .locator('.topic-head')
    .click({ modifiers: ['ControlOrMeta'] });
  await expect(
    page.getByRole('heading', { level: 1, name: 'faster tests' })
  ).toBeVisible();
});

test('changes the width of the panel, and covers the feed in a narrow window', async () => {
  await resize(1400);
  await builder();
  await cards().first().locator('.topic-head').click();
  const edge = page.getByRole('separator', { name: 'Resize the topic' });
  const width = async () => (await panel().boundingBox())!.width;
  await expect.poll(width).toBe(430);

  // Dragged to the left it grows, and keeps its width for the next topic.
  const at = (await edge.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + 200);
  await page.mouse.down();
  await page.mouse.move(at.x - 100, at.y + 200, { steps: 5 });
  await page.mouse.up();
  await expect.poll(width).toBeGreaterThan(500);
  await page.keyboard.press('Escape');
  await cards().last().locator('.topic-head').click();
  await expect.poll(width).toBeGreaterThan(500);
  // ← widens by keys, a double click goes back to the first width.
  const before = await width();
  await edge.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(width).toBe(before + 16);
  await edge.dblclick();
  await expect.poll(width).toBe(430);

  // Too narrow for both: it covers the feed, and "Topics" goes back.
  await resize(860);
  await expect(page.locator('.agent-feed')).toBeHidden();
  await expect(edge).toHaveCount(0);
  await shot('topic-panel-narrow');
  await panel().getByRole('button', { name: 'Topics' }).click();
  await expect(panel()).toHaveCount(0);
  await expect(page.locator('.agent-feed')).toBeVisible();
});

test('reads a topic that opens in the panel, and sending opens it there', async () => {
  await resize(1400);
  const { first } = await builder();
  // Folded, the older topic is not read on screen; open in the panel, it is.
  await expect(cards().first()).toHaveAttribute('data-folded', 'true');
  await page.waitForTimeout(1500);
  expect((await thread(first.id)).unread).toBe(true);
  await cards().first().locator('.topic-head').click();
  await expect(panel()).toHaveAccessibleName('Topic: keep the last item');
  await expect.poll(async () => (await thread(first.id)).unread).toBe(false);
  await page.keyboard.press('Escape');

  // The box below goes on in the newest topic, and opens it in the panel.
  const message = page
    .locator('.agent-feed')
    .getByRole('textbox', { name: 'Message' });
  await message.fill('more of the tests');
  await message.press('Enter');
  await expect(panel()).toHaveAccessibleName('Topic: faster tests');
  await expect(panel()).toContainText('more of the tests');
  await expect(cards().last()).toHaveAttribute('data-shown', 'true');
});

test('opens a topic that a message from the feed starts in the panel', async () => {
  await resize(1400);
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_builder',
    members: [
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Builds the parser, one small change at a time.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'edits',
      },
    ],
    updated: 1_000,
  });
  await side().getByRole('button', { name: 'Builder', exact: true }).click();
  await expect(page.getByText('No topic yet.')).toBeVisible();
  const message = page
    .locator('.agent-feed')
    .getByRole('textbox', { name: 'Message' });

  // The first message to an agent starts its first topic, open in the panel.
  await message.fill('read the grammar');
  await message.press('Enter');
  await expect(panel()).toHaveAccessibleName('Topic: read the grammar');
  await expect(rail()).toHaveCount(0);
  await expect(cards()).toHaveCount(1);
  await expect(cards().first()).toHaveAttribute('data-shown', 'true');
  await expect(panel()).toContainText('Ended');

  // Alt+Enter starts another, which takes the panel's place.
  await message.fill('write the lexer');
  await message.press('Alt+Enter');
  await expect(panel()).toHaveAccessibleName('Topic: write the lexer');
  await expect(cards()).toHaveCount(2);
  await expect(cards().last()).toHaveAttribute('data-shown', 'true');
  await expect(panel()).toHaveCount(1);
  await shot('topic-panel-started');

  // In a narrow window the new topic covers the feed, and Topics goes back.
  await page.keyboard.press('Escape');
  await resize(860);
  await message.fill('test the lexer');
  await message.press('Alt+Enter');
  await expect(panel()).toHaveAccessibleName('Topic: test the lexer');
  await expect(page.locator('.agent-feed')).toBeHidden();
  await panel().getByRole('button', { name: 'Topics' }).click();
  await expect(panel()).toHaveCount(0);
  await expect(page.locator('.agent-feed')).toBeVisible();
  await expect(cards()).toHaveCount(3);
});
