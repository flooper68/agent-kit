import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// An agent of a project writes to the person (0.3 step 3).

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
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

/** A project with one agent, Builder, on the stand-in agent. */
async function builder() {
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
        permission: 'full',
      },
    ],
    updated: 1_000,
  });
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Builder', exact: true }).click();
  return side;
}

const ASK =
  'use ask_owner {"text":"The lexer passes. Merge it now, or wait for the parser?","answers":["Merge now","Wait"]}\nI asked.';

const write = async (text: string) => {
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill(text);
  await message.press('Enter');
};

const threads = async () =>
  (await h.call<{ threads: Thread[] }>('GET', 'threads')).threads;

test('shows in the feed what an agent asked the person', async () => {
  await builder();
  await write(ASK);
  const topic = page.locator('section.topic').first();
  await expect(topic).toContainText('Builder to you');
  await expect(topic).toContainText('waits for you');
  await expect(topic).toContainText('The lexer passes.');
  const [asked] = await threads();
  expect(asked!.ask).toMatchObject({ answers: ['Merge now', 'Wait'] });
  await shot('agent-ask');
});

test('lists what waits in the Inbox, and an answer goes into the topic', async () => {
  const side = await builder();
  await write(ASK);
  await expect.poll(async () => (await threads())[0]?.ask).toBeTruthy();
  const [topic] = await threads();
  await h.call('PATCH', `threads/${topic!.id}`, { title: 'Lexer review' });
  const inbox = side.getByRole('button', { name: /^Inbox/ });
  await expect(inbox).toHaveAccessibleName('Inbox, 1 waits for your answer');

  // Home says it first.
  await side.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(
    page.getByText(/^1 message waits for your answer, the oldest since today/)
  ).toBeVisible();
  const waiting = page.getByLabel('Waiting for you');
  await expect(waiting).toContainText('The lexer passes.');
  await expect(page.getByText('1 wait for you')).toHaveCount(0);
  await expect(page.getByText('1 waits for you')).toBeVisible();
  await shot('home-waiting');

  // ⌘⇧J opens the message beside the list.
  await h.menu('Next Thread That Needs You');
  const open = page.getByRole('article', { name: 'From Builder' });
  await expect(open).toContainText('Builder to you');
  await expect(open).toContainText('Builder is idle.');
  await expect(page.getByText('1 waits for your answer')).toBeVisible();
  await shot('inbox-open');

  // The same question is a card in its thread.
  await open.getByRole('button', { name: /^In / }).click();
  const card = page.getByLabel('To you');
  await expect(card).toContainText('To you · Also in your Inbox');
  await expect(card.getByRole('button', { name: 'Merge now' })).toBeVisible();
  await shot('thread-ask');

  // An answer from the Inbox is your message in the topic.
  await inbox.click();
  await page
    .getByRole('list', { name: 'Waiting for you' })
    .getByRole('button')
    .first()
    .click();
  await open.getByRole('button', { name: 'Merge now' }).click();
  await expect(page.getByText(/^Sent at/)).toBeVisible();
  await expect(inbox).toHaveAccessibleName('Inbox');
  await expect.poll(async () => (await threads())[0]!.ask ?? null).toBeNull();
  await page.getByRole('button', { name: 'Home' }).click();
  await expect(page.getByText(/^Nothing waits for you\./)).toBeVisible();
});

test('a failed topic of an agent starts again from the Inbox', async () => {
  const side = await builder();
  await write('fail No luck');
  await side.getByRole('button', { name: /^Inbox/ }).click();
  await page.getByRole('button', { name: /^From the app/ }).click();
  const open = page.getByRole('article', { name: 'From the app' });
  await expect(open).toContainText('failed');
  await shot('inbox-failed');
  await open.getByRole('button', { name: 'Start the topic again' }).click();
  await expect.poll(async () => (await threads()).length).toBe(2);
  await expect
    .poll(async () => (await threads()).filter((t) => t.archived).length)
    .toBe(1);
  const again = (await threads()).find((t) => !t.archived)!;
  expect(again.member).toBe('m_builder');

  // It fails again: Leave it only settles it.
  await page.getByRole('button', { name: /^From the app/ }).click();
  await open.getByRole('button', { name: 'Leave it' }).click();
  await expect
    .poll(async () => (await threads()).filter((t) => t.archived).length)
    .toBe(2);
  await expect(page.getByText('Nothing waits for you')).toBeVisible();
});

test('a message that only tells stays while it is read, and goes after', async () => {
  const side = await builder();
  await write(
    'use ask_owner {"text":"The lexer is merged.","wanted":false}\nTold.'
  );
  await expect.poll(async () => (await threads())[0]?.ask).toBeTruthy();
  const [topic] = await threads();
  const inbox = side.getByRole('button', { name: /^Inbox/ });
  // It waits for no answer, so it is not counted.
  await expect(inbox).toHaveAccessibleName('Inbox');
  await inbox.click();
  await expect(page.getByText('1 only tells you something')).toBeVisible();
  await page
    .getByRole('list', { name: 'Waiting for you' })
    .getByRole('button')
    .first()
    .click();
  const open = page.getByRole('article', { name: 'From Builder' });
  await expect(open).toContainText('The lexer is merged.');
  // A change of the thread draws the page again; the message stays.
  await h.call('PATCH', `threads/${topic!.id}`, { title: 'Lexer merged' });
  await expect(open).toContainText('In Lexer merged');
  expect((await threads())[0]!.ask).toBeTruthy();
  await side.getByRole('button', { name: 'Home', exact: true }).click();
  await expect.poll(async () => (await threads())[0]!.ask ?? null).toBeNull();
});
