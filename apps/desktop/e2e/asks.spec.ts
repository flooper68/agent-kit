import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { ChannelMessage, Project, Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// T-11 Boards 4.1 (Slack-like Inbox of topics) and 4.2 (Home project cards).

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
    await page.waitForTimeout(350);
    await page.screenshot({
      path: `${process.env.SHOTS}/${name}-${theme}.png`,
    });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

const resize = (width: number, height = 840) =>
  app.evaluate(
    ({ BrowserWindow }, size) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(size[0]!, size[1]!),
    [width, height]
  );

const ASK =
  'use ask_owner {"text":"Unit 6 is ready: all 214 tests pass. May I merge unit 6?","answers":["Merge now","Wait"]}\nI asked.';

const threads = async () =>
  (await h.call<{ threads: Thread[] }>('GET', 'threads')).threads;

async function setupProjects() {
  const work1 = join(h.folder, 'parser');
  const work2 = join(h.folder, 'letters');
  mkdirSync(work1);
  mkdirSync(work2);
  const p1: Project = {
    id: 'p_parser',
    name: 'Parser 3',
    description: 'Expression parser with clear spans.',
    head: 'm_lead',
    members: [
      {
        id: 'm_lead',
        name: 'Lead',
        role: 'Plans units and coordinates work.',
        machine: 'test-mac',
        folder: work1,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'full',
      },
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Builds the parser, one small change at a time.',
        machine: 'test-mac',
        folder: work1,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'full',
      },
    ],
    channels: [
      {
        id: 'c_general',
        name: 'general',
        description: 'Whole project.',
        createdAt: 1_000,
      },
      {
        id: 'c_unit8',
        name: 'unit-8',
        description: 'Join unit 8 with unit 4?',
        createdAt: 1_100,
      },
    ],
    updated: 1_000,
  };
  const p2: Project = {
    id: 'p_letters',
    name: 'Weekly letter',
    description: 'Short weekly summary for subscribers.',
    head: 'm_editor',
    members: [
      {
        id: 'm_editor',
        name: 'Editor',
        role: 'Drafts and checks each issue.',
        machine: 'test-mac',
        folder: work2,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'full',
      },
    ],
    channels: [
      {
        id: 'c_letters_general',
        name: 'general',
        description: 'Editorial notes.',
        createdAt: 1_200,
      },
    ],
    updated: 1_200,
  };
  await h.call('PUT', `projects/${p1.id}`, p1);
  await h.call('PUT', `projects/${p2.id}`, p2);
  return { p1, p2 };
}

test('Inbox shows unified Slack-like topic cards with full composers and replies in place; Home shows project cards', async () => {
  await resize(1380, 840);
  const { p1 } = await setupProjects();

  // Seed a channel topic with @you mention in #unit-8.
  const { message: root } = await h.call<{ message: ChannelMessage }>(
    'POST',
    'channels/c_unit8/messages',
    {
      projectId: p1.id,
      text: 'Unit 8 reads numbers inside lists, and unit 4 is the list. I would join them.',
      author: { kind: 'member', id: 'm_builder', name: 'Builder' },
      wake: false,
    }
  );
  await h.call('POST', 'channels/c_unit8/messages', {
    projectId: p1.id,
    replyTo: root.id,
    text: 'If you say yes, I plan 4 and 8 as one unit for Builder.\n\n@you Join unit 8 with unit 4?',
    author: { kind: 'member', id: 'm_lead', name: 'Lead' },
    wake: false,
  });

  // Seed a direct question from Builder via ask_owner.
  await h.call('POST', 'threads', {
    member: 'm_builder',
    message: { text: ASK },
  });
  await expect.poll(async () => (await threads())[0]?.ask).toBeTruthy();

  const side = page.getByRole('navigation', { name: 'Threads' });

  // Board 4.2: Home is a project-cards dashboard (no duplicated Inbox list, no summaries).
  await side.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.getByText('2 projects · 0 agents work')).toBeVisible();
  await expect(
    page.getByRole('button', { name: /2 mention you in the Inbox/ })
  ).toBeVisible();
  await expect(page.locator('article.home-project-card')).toHaveCount(2);
  await expect(page.getByLabel('Waiting for you')).toHaveCount(0);
  const parserCard = page.locator('article[data-project-card="p_parser"]');
  await expect(parserCard).toContainText('Parser 3');
  await expect(parserCard).toContainText('mention you');
  await expect(parserCard).toContainText('work now');
  await expect(parserCard).toContainText('new messages');
  await expect(parserCard).toContainText('Builder');
  await expect(parserCard).toContainText('unit-8');
  await shot('home-projects');

  // Board 4.1: Unified Slack-like Inbox combining topics and mentions with full composers.
  await side.getByRole('button', { name: /^Inbox/ }).click();
  await expect(page.getByRole('tablist', { name: 'Inbox filter' })).toHaveCount(
    0
  );

  const cards = page.locator('article.inbox-topic-card');
  await expect(cards).toHaveCount(2);
  const unit8Card = page.getByRole('article', { name: 'Topic in #unit-8' });
  const builderCard = page.getByRole('article', { name: 'Topic in Builder' });
  await expect(unit8Card).toContainText('Join unit 8 with unit 4?');
  await expect(builderCard).toContainText('May I merge unit 6?');
  // Opening Inbox must not auto-focus the bottom card's composer.
  await expect(
    unit8Card.getByPlaceholder('Reply in the topic…')
  ).not.toBeFocused();
  await shot('inbox-topics');

  // Mention popup inside an Inbox card renders unclipped above the composer.
  await unit8Card.getByRole('button', { name: 'Mention an agent' }).click();
  await expect(page.getByRole('option', { name: /Lead/ })).toBeVisible();
  await page.keyboard.press('Escape');

  // Reply in place inside the #unit-8 topic card -> marks read and posts reply into the channel topic!
  await expect(unit8Card).toHaveAttribute('data-unread', 'true');
  const replyInput = unit8Card.getByPlaceholder('Reply in the topic…');
  await replyInput.fill('Yes, join unit 8 with unit 4.');
  await replyInput.press('Enter');
  await expect(unit8Card).toContainText('Yes, join unit 8 with unit 4.');
  await expect(unit8Card).not.toHaveAttribute('data-unread');

  // Answer Builder's direct question right inside its Inbox card.
  await builderCard.getByRole('button', { name: 'Merge now' }).click();
  await expect.poll(async () => (await threads())[0]!.ask ?? null).toBeNull();
});

test('a failed topic of an agent starts again or is left from the Inbox', async () => {
  await resize(1380, 840);
  await setupProjects();
  await h.call('POST', 'threads', {
    member: 'm_builder',
    message: { text: 'fail No luck' },
  });
  await expect.poll(async () => (await threads())[0]?.status).toBe('failed');

  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: /^Inbox/ }).click();
  const card = page.getByRole('article', { name: 'Topic in Builder' });
  await expect(card).toContainText('failed');
  await card.getByRole('button', { name: 'Start the topic again' }).click();
  await expect.poll(async () => (await threads()).length).toBe(2);
  await expect
    .poll(async () => (await threads()).filter((t) => t.archived).length)
    .toBe(1);

  await expect(card).toContainText('failed');
  await card.getByRole('button', { name: 'Leave it' }).click();
  await expect
    .poll(async () => (await threads()).filter((t) => t.archived).length)
    .toBe(2);
});
