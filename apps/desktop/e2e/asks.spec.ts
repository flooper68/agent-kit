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

test('shows in the feed what an agent asked the person', async () => {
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
  await side.getByRole('button', { name: 'Builder' }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill(
    'use ask_owner {"text":"The lexer passes. Merge it now, or wait for the parser?","answers":["Merge now","Wait"]}\nI asked.'
  );
  await message.press('Enter');
  const topic = page.locator('section.topic').first();
  await expect(topic).toContainText('Builder to you');
  await expect(topic).toContainText('waits for you');
  await expect(topic).toContainText('The lexer passes.');
  const [asked] = (await h.call<{ threads: Thread[] }>('GET', 'threads'))
    .threads;
  expect(asked!.ask).toMatchObject({ answers: ['Merge now', 'Wait'] });
  await shot('agent-ask');
});
