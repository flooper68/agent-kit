import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// Agents of a project write to each other (0.3 step 4).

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

const agent = (id: string, name: string, role: string, folder: string) => ({
  id,
  name,
  role,
  machine: 'test-mac',
  folder,
  agent: 'fake',
  model: null,
  effort: null,
  permission: 'full',
});

test('shows in the feeds who gave work to whom, and the answer', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_lead',
    members: [
      agent('m_lead', 'Lead', 'Plans the parser and hands out work.', work),
      agent('m_rev', 'Reviewer', 'Reads every change.', work),
    ],
    updated: 1_000,
  });
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Lead', exact: true }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill(
    'use agent_send {"agent":"Reviewer","message":"Read the new lexer and say what is missing."}\nAsked Reviewer.'
  );
  await message.press('Enter');
  const threads = async () =>
    (await h.call<{ threads: Thread[] }>('GET', 'threads')).threads;
  await expect
    .poll(async () => (await threads()).filter((t) => t.member).length)
    .toBe(2);
  await side.getByRole('button', { name: 'Reviewer', exact: true }).click();
  const reviewer = page.locator('section.topic').first();
  await expect(reviewer).toContainText('from Lead');
  await expect(
    reviewer.locator('.feed-entry b', { hasText: /^Reviewer$/ })
  ).toBeVisible();
  await shot('agent-send-reviewer');

  // Lead hears the answer back, in the topic that asked.
  await side.getByRole('button', { name: 'Lead', exact: true }).click();
  const lead = page.locator('section.topic').first();
  await expect(lead).toContainText('Lead to Reviewer');
  await expect(
    lead.locator('.feed-entry b', { hasText: /^Reviewer$/ })
  ).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(async () => (await threads()).every((t) => t.status === 'idle'))
    .toBe(true);
  await shot('agent-send-lead');
});

test('a message from an agent with less access waits in the queue for you', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_lead',
    members: [
      {
        ...agent('m_lead', 'Lead', 'Plans the parser.', work),
        permission: 'ask',
      },
      agent('m_rev', 'Reviewer', 'Reads every change.', work),
    ],
    updated: 1_000,
  });
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Lead', exact: true }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill(
    'use agent_send {"agent":"Reviewer","message":"Read the new lexer."}\nAsked Reviewer.'
  );
  await message.press('Enter');
  const threads = async () =>
    (await h.call<{ threads: Thread[] }>('GET', 'threads')).threads;
  await expect
    .poll(async () => (await threads()).filter((t) => t.member).length)
    .toBe(2);

  await side.getByRole('button', { name: 'Reviewer', exact: true }).click();
  const queue = page.getByRole('region', { name: 'Queue' });
  await expect(queue).toContainText('Lead');
  await expect(queue).toContainText('waits for you');
  await expect(queue).toContainText('An agent with less access wrote.');
  // The agent by its name, not the first words of its topic.
  expect(
    (await threads()).find((t) => t.member === 'm_rev')?.statusReason
  ).toBe('Lead may do less than this thread, so its message waits for you.');
  await expect(
    queue.getByRole('button', { name: 'Remove: Read the new lexer.' })
  ).toBeVisible();
  await shot('agent-queue-held');
  await queue
    .getByRole('button', { name: 'Send now: Read the new lexer.' })
    .click();
  await expect(queue).toHaveCount(0);
  // Its answer goes back to Lead, which was not held.
  await expect
    .poll(async () => (await threads()).every((t) => t.status === 'idle'), {
      timeout: 10_000,
    })
    .toBe(true);
  const reviewer = (await threads()).find((t) => t.member === 'm_rev')!;
  expect(reviewer.queued).toBe(0);
});

test('searches the topics of an agent, and the feed comes back', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_lead',
    members: [agent('m_lead', 'Lead', 'Plans the parser.', work)],
    updated: 1_000,
  });
  const threads = async () =>
    (await h.call<{ threads: Thread[] }>('GET', 'threads')).threads;
  for (const text of [
    'Keep tabs as two spaces in the lexer.',
    'The reader takes files of any size.',
  ]) {
    await h.call('POST', 'threads', {
      agent: 'fake',
      member: 'm_lead',
      message: { text },
    });
    await expect
      .poll(async () => (await threads()).every((t) => t.status === 'idle'))
      .toBe(true);
  }
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Lead', exact: true }).click();
  const field = page.getByRole('searchbox', {
    name: 'Search the topics of Lead',
  });
  await field.fill('tabs');
  const found = page.getByRole('region', { name: 'Found' });
  const topic = found.getByRole('region', {
    name: 'Keep tabs as two spaces in the lexer.',
  });
  await expect(topic.getByRole('button')).toHaveCount(2);
  await expect(found.locator('mark').first()).toHaveText('tabs');
  await expect(found).not.toContainText('any size');
  await expect(found).toContainText('Lead has the same search as a tool.');
  await shot('agent-search');

  await field.press('Escape');
  await expect(found).toHaveCount(0);
  await expect(page.locator('section.topic')).toHaveCount(2);

  await field.fill('nothing like it');
  await expect(
    page.getByText('No topic of Lead has “nothing like it”.')
  ).toBeVisible();
  await field.fill('size');
  await found.getByRole('button').first().click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'The reader takes files of any size.'
  );
});

test('pauses an agent and the project, and lets them go on', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_lead',
    members: [
      agent('m_lead', 'Lead', 'Plans the parser and hands out work.', work),
      agent('m_rev', 'Reviewer', 'Reads every change.', work),
    ],
    updated: 1_000,
  });
  const project = async () =>
    (
      await h.call<{
        projects: {
          paused?: boolean;
          members: { name: string; paused?: boolean }[];
        }[];
      }>('GET', 'machine')
    ).projects[0]!;
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Parser', exact: true }).click();
  const agents = page.getByRole('region', { name: 'Agents' });
  await agents.getByRole('button', { name: 'Actions for Reviewer' }).click();
  await shot('agent-menu-pause');
  await page.getByRole('menuitem', { name: /^Pause the agent/ }).click();
  await expect
    .poll(async () => (await project()).members[1]!.paused)
    .toBe(true);
  await expect(agents.getByText('Paused', { exact: true })).toBeVisible();
  await expect(side.getByRole('img', { name: 'Paused' })).toHaveCount(1);

  // A message to it waits, and the agent page says why.
  await side.getByRole('button', { name: 'Reviewer', exact: true }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill('Read the new lexer.');
  await message.press('Enter');
  // Its new topic opens in the panel; closed, the details say why it waits.
  const topic = page.getByRole('complementary', { name: /^Topic: / });
  await expect(topic).toHaveAccessibleName('Topic: Read the new lexer.');
  await page.keyboard.press('Escape');
  await expect(topic).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Now' })).toContainText(
    'Idle · Paused'
  );
  await expect(page.getByText('Next when Reviewer is resumed.')).toBeVisible();
  await page.waitForTimeout(300);
  const threads = async () =>
    (await h.call<{ threads: Thread[] }>('GET', 'threads')).threads;
  expect((await threads())[0]!.queued).toBe(1);
  await shot('agent-paused');

  await page
    .getByRole('button', { name: 'Actions for Parser' })
    .first()
    .click();
  await page.getByRole('menuitem', { name: /^Pause the project/ }).click();
  await expect.poll(async () => (await project()).paused).toBe(true);
  await expect(side.getByRole('img', { name: 'Paused' })).toHaveCount(3);
  await side.getByRole('button', { name: 'Parser', exact: true }).click();
  await expect(agents.getByText('Paused', { exact: true })).toHaveCount(2);
  await shot('project-paused');

  // Resumed, the agent starts what waited, once the project goes on too.
  await page
    .getByRole('button', { name: 'Actions for Parser' })
    .first()
    .click();
  await page.getByRole('menuitem', { name: /^Resume the project/ }).click();
  // Reviewer stays paused on its own.
  await expect(side.getByRole('img', { name: 'Paused' })).toHaveCount(1);
  await agents.getByRole('button', { name: 'Actions for Reviewer' }).click();
  await page.getByRole('menuitem', { name: /^Resume the agent/ }).click();
  await expect.poll(async () => (await threads())[0]!.queued).toBe(0);
  await expect(side.getByRole('img', { name: 'Paused' })).toHaveCount(0);
});

test('the project page tells lately who wrote to whom', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_lead',
    members: [
      agent('m_lead', 'Lead', 'Plans the parser and hands out work.', work),
      agent('m_rev', 'Reviewer', 'Reads every change.', work),
    ],
    updated: 1_000,
  });
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Parser', exact: true }).click();
  const lately = page.getByRole('region', { name: 'Lately' });
  await expect(lately).toContainText('Nothing yet.');

  // What is written to the project goes to the head, which hands it on.
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill(
    'use agent_send {"agent":"Reviewer","message":"Read the new lexer and say what is missing."}\nAsked Reviewer.'
  );
  await message.press('Enter');
  const threads = async () =>
    (await h.call<{ threads: Thread[] }>('GET', 'threads')).threads;
  await expect
    .poll(async () => {
      const all = await threads();
      return all.length === 2 && all.every((t) => t.status === 'idle');
    })
    .toBe(true);
  await side.getByRole('button', { name: 'Parser', exact: true }).click();
  const rows = lately.getByRole('listitem');
  await expect(rows.locator('b')).toHaveText(
    ['Reviewer to Lead', 'Lead to Reviewer', 'You to Lead'],
    { timeout: 10_000 }
  );
  await expect(rows.nth(1)).toContainText(
    'Read the new lexer and say what is missing.'
  );
  await shot('project-lately');

  // A row opens its topic.
  await rows.nth(1).getByRole('button').click();
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'Read the new lexer and say what is missing.',
    })
  ).toBeVisible();
});

test('all threads of a project, helpers too', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_lead',
    members: [
      agent('m_lead', 'Lead', 'Plans the parser and hands out work.', work),
      agent('m_rev', 'Reviewer', 'Reads every change.', work),
    ],
    updated: 1_000,
  });
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Parser', exact: true }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill(
    'Plan the lexer\nuse thread_start {"message":"Count the lines of the grammar.","agent":"fake"}'
  );
  await message.press('Enter');
  const threads = async () =>
    (await h.call<{ threads: Thread[] }>('GET', 'threads')).threads;
  await expect
    .poll(async () => {
      const all = await threads();
      return all.length === 2 && all.every((t) => t.status === 'idle');
    })
    .toBe(true);
  await side.getByRole('button', { name: 'Parser', exact: true }).click();
  await page.getByRole('tab', { name: 'All threads' }).click();
  const rows = page.locator('.all-threads tbody tr');
  await expect(rows).toHaveCount(2);
  // The topic heard from its helper last, so it is on top.
  await expect(rows.nth(0)).toContainText('Plan the lexer');
  await expect(rows.nth(0)).toContainText('Topic');
  await expect(rows.nth(0)).not.toContainText('—');
  await expect(page.locator('.all-threads th').nth(3)).toHaveText('Helps');
  const helper = rows.nth(1);
  await expect(helper).toContainText('Count the lines of the grammar.');
  await expect(helper).toContainText('Helper');
  await expect(helper).toContainText('Lead');
  await expect(helper).toContainText('Plan the lexer');
  await shot('project-threads');

  // A row opens its thread.
  await helper.click();
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'Count the lines of the grammar.',
    })
  ).toBeVisible();
});

test('a long feed scrolls in itself, not the window', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_lead',
    members: [agent('m_lead', 'Lead', 'Plans the parser.', work)],
    updated: 1_000,
  });
  const threads = async () =>
    (await h.call<{ threads: Thread[] }>('GET', 'threads')).threads;
  for (let i = 1; i <= 10; i++) {
    await h.call('POST', 'threads', {
      agent: 'fake',
      member: 'm_lead',
      message: {
        text: `Task ${i}: read the lexer.\nsay Read part ${i} of the lexer.\nsay It has no tabs.`,
      },
    });
    await expect
      .poll(async () => (await threads()).every((t) => t.status === 'idle'))
      .toBe(true);
  }
  await page.setViewportSize({ width: 1000, height: 600 });
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Lead', exact: true }).click();
  await expect(page.locator('section.topic')).toHaveCount(10);
  // What scrolled: only the feed, to its end.
  const scrolled = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('*')]
        .filter((e) => e.scrollTop > 0)
        .map((e) =>
          e.scrollHeight - e.scrollTop - e.clientHeight < 2 ? 'at end' : 'away'
        )
    );
  await expect.poll(scrolled).toEqual(['at end']);
  await expect(side).toBeInViewport();
  const message = page.getByRole('textbox', { name: 'Message' });
  await expect(message).toBeInViewport({ ratio: 1 });
  await expect(page.locator('section.topic').last()).toBeInViewport();
  await shot('agent-long-feed');
});
