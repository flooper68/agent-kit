import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Project, Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// Project UX & Channels (T-4 centered Project Home, T-10 channels vs 1:1 sessions).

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
    await page.waitForTimeout(350);
    await page.screenshot({
      path: `${process.env.SHOTS}/${name}-${theme}.png`,
    });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

test('centers Project Home on wide screens and runs multi-agent channels alongside 1:1 sessions', async () => {
  await page.setViewportSize({ width: 1520, height: 920 });
  const work = join(h.folder, 'parser-work');
  mkdirSync(work);

  const project: Project = {
    id: 'p_parser',
    name: 'Parser 3',
    description:
      'Next version of a small expression parser.\n\nKeep changes small and test each grammar rule.',
    head: 'm_lead',
    members: [
      {
        id: 'm_lead',
        name: 'Lead',
        role: 'Keeps the parser plan and coordinates work.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: 'large',
        effort: null,
        permission: 'auto',
      },
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Implements lexer and AST changes with tests.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: 'large',
        effort: null,
        permission: 'auto',
      },
    ],
    channels: [
      {
        id: 'c_general',
        name: 'general',
        description: 'Project-wide coordination and release notes.',
        createdAt: 1_000,
      },
    ],
    updated: 1_000,
  };
  await h.call('PUT', `projects/${project.id}`, project);

  const side = page.getByRole('navigation', { name: 'Threads' });
  await expect(
    side.getByRole('button', { name: 'Parser 3', exact: true })
  ).toBeVisible();

  // Open Project Home and verify centered max-width container (T-4).
  await side.getByRole('button', { name: 'Parser 3', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Parser 3' })).toBeVisible();
  const shell = page.locator('.project-shell');
  const main = page.locator('main');
  const [shellBox, mainBox] = await Promise.all([
    shell.boundingBox(),
    main.boundingBox(),
  ]);
  expect(shellBox).not.toBeNull();
  expect(mainBox).not.toBeNull();
  expect(shellBox!.width).toBeLessThanOrEqual(1041);
  // Centered horizontally inside main.
  const leftMargin = shellBox!.x - mainBox!.x;
  const rightMargin =
    mainBox!.x + mainBox!.width - (shellBox!.x + shellBox!.width);
  expect(Math.abs(leftMargin - rightMargin)).toBeLessThan(8);

  // Create a new channel from the Project Home Channels card.
  const channelsSection = page.getByRole('region', { name: 'Channels' });
  await expect(channelsSection).toContainText('general');
  await channelsSection.getByRole('button', { name: 'New channel' }).click();
  const dialog = page.getByRole('dialog', { name: 'New channel in Parser 3' });
  await dialog.getByLabel('Name').fill('#parser-rewrite');
  await dialog
    .getByLabel('Description')
    .fill('Rewrite the expression parser with clear error spans.');
  await dialog.getByRole('button', { name: 'Create' }).click();

  // Lands directly on #parser-rewrite channel page.
  await expect(
    page.getByRole('heading', { level: 1, name: 'parser-rewrite' })
  ).toBeVisible();
  await expect(
    side.locator('.channel-row').filter({ hasText: 'parser-rewrite' })
  ).toBeVisible();

  // Post a message to the default agent (Lead) in #parser-rewrite.
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill('Outline the AST node layout for binary operators.');
  await message.press('Enter');
  await expect(
    page.locator('section.topic').filter({ hasText: 'Lead' })
  ).toBeVisible();

  // Route a second message directly to @Builder via interactive @mention autocomplete.
  await message.click();
  await page.keyboard.type('@Buil');
  await expect(page.getByRole('option', { name: /@Builder/ })).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.type('verify the tokenizer span fixtures.');
  await page.keyboard.press('Enter');
  await expect(
    page.locator('section.topic').filter({ hasText: 'Builder' })
  ).toBeVisible();

  // Wait for both turns to settle so replies appear cleanly in the unified channel feed.
  await expect
    .poll(async () => {
      const { threads } = await h.call<{ threads: Thread[] }>('GET', 'threads');
      return (
        threads.length === 2 &&
        threads.every(
          (t) => t.status === 'idle' && t.channel === threads[0]!.channel
        )
      );
    })
    .toBe(true);
  await expect(page.locator('section.topic')).toHaveCount(2);
  await shot('channel-page');

  // Clicking a channel topic card opens it in the right-hand thread panel beside the feed.
  await page.locator('section.topic .topic-head').first().click();
  await expect(page.locator('.agent-page')).toHaveAttribute(
    'data-panel',
    'beside'
  );
  const panel = page.getByRole('complementary', { name: /^Topic:/ });
  await expect(panel).toBeVisible();
  await shot('channel-thread-panel');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  // Go back to Project Home and capture centered wide layout with channels + agents + lately.
  await side.getByRole('button', { name: 'Parser 3', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Channels' })).toContainText(
    'parser-rewrite'
  );
  await shot('project-home');

  // All threads tab shows #parser-rewrite in the Kind column.
  await page.getByRole('tab', { name: 'All threads' }).click();
  const rows = page.locator('.all-threads tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('parser-rewrite');

  // Clicking an agent row directly on Project Home opens its 1:1 AgentPage.
  await page.getByRole('tab', { name: 'Overview' }).click();
  await page
    .getByRole('region', { name: 'Agents' })
    .locator('.member-open', { hasText: 'Lead' })
    .click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Lead' })
  ).toBeVisible();

  // AgentPage shows #parser-rewrite pill and All / 1:1 / Channels filter.
  await expect(page.locator('section.topic .channel-pill')).toContainText(
    'parser-rewrite'
  );
  const filter = page.getByRole('tablist', { name: 'Topic filter' });
  await expect(filter).toBeVisible();

  // Writing directly on Lead's 1:1 AgentPage starts a fresh 1:1 topic (not in #parser-rewrite).
  await message.fill('Quick 1:1 check on release checklist.');
  await message.press('Enter');
  await expect
    .poll(async () => {
      const { threads } = await h.call<{ threads: Thread[] }>('GET', 'threads');
      return threads.length === 3 && threads.every((t) => t.status === 'idle');
    })
    .toBe(true);
  // Close the auto-opened topic panel so the feed is fully visible.
  await page.keyboard.press('Escape');

  await filter.getByRole('tab', { name: '1:1' }).click();
  await expect(page.locator('section.topic')).toHaveCount(1);
  await expect(page.locator('section.topic')).toContainText(
    'Quick 1:1 check on release checklist.'
  );
  await filter.getByRole('tab', { name: 'Channels' }).click();
  await expect(page.locator('section.topic')).toHaveCount(1);
  await expect(page.locator('section.topic .channel-pill')).toContainText(
    'parser-rewrite'
  );
  await filter.getByRole('tab', { name: 'All' }).click();
  await expect(page.locator('section.topic')).toHaveCount(2);

  // Back in #parser-rewrite: multi-agent @mention sends to both Lead and Builder,
  // and removing the channel navigates cleanly back to Project Home.
  await side.locator('.channel-row', { hasText: 'parser-rewrite' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'parser-rewrite' })
  ).toBeVisible();
  const chMessage = page.getByRole('textbox', { name: 'Message' });
  await chMessage.fill('@Lead @Builder sync on grammar precedence tests.');
  await chMessage.press('Enter');
  await expect
    .poll(async () => {
      const { threads } = await h.call<{ threads: Thread[] }>('GET', 'threads');
      return threads.length === 5 && threads.every((t) => t.status === 'idle');
    })
    .toBe(true);
  await expect(page.locator('section.topic')).toHaveCount(4);

  // Remove the channel while viewing it -> returns to Project Home cleanly.
  await page
    .getByRole('button', { name: 'Actions for #parser-rewrite' })
    .click();
  await page.getByRole('menuitem', { name: 'Remove channel…' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Parser 3' })
  ).toBeVisible();
  await expect(
    side.locator('.channel-row', { hasText: 'parser-rewrite' })
  ).toHaveCount(0);
});
