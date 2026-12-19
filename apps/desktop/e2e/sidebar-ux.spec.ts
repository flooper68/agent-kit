import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Project, Thread } from '@agent-kit/protocol';
import { expect, test, type Page } from '@playwright/test';
import { Harness } from './harness.ts';

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness('studio-mac');
  await h.startService();
  ({ page } = await h.openApp());
});

test.afterEach(async () => {
  await h.close();
});

async function shot(name: string) {
  if (!process.env.SHOTS) return;
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(150);
    await page.screenshot({
      path: `${process.env.SHOTS}/${name}-${theme}.png`,
    });
  }
  await page.emulateMedia({ colorScheme: null });
}

test('calm Slack sidebar: project toggle, bold unread, merged status, hover card, right-click menus, and unified Inbox count', async () => {
  const work = join(h.folder, 'parser');
  mkdirSync(work);
  const project: Project = {
    id: 'p_parser',
    name: 'Parser 3',
    description: 'Next-gen expression parser.',
    color: 'rose',
    icon: 'mail',
    head: 'm_lead',
    channels: [
      {
        id: 'ch_general',
        name: 'general',
        description: 'Whole project updates.',
        createdAt: 1_000,
      },
      {
        id: 'ch_unit8',
        name: 'unit-8',
        description: 'Keep unit 8 separate from 4?',
        createdAt: 1_000,
      },
    ],
    members: [
      {
        id: 'm_lead',
        name: 'Lead',
        role: 'Plans milestones.',
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'full',
        machine: 'studio-mac',
        folder: work,
        color: 'amber',
      },
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Builds units.',
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'full',
        machine: 'studio-mac',
        folder: work,
        color: 'emerald',
      },
      {
        id: 'm_docs',
        name: 'Docs',
        role: 'Writes guides.',
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'full',
        machine: 'studio-mac',
        folder: work,
        color: 'indigo',
        paused: true,
      },
    ],
    updated: 1_000,
  };
  await h.call('PUT', `projects/${project.id}`, project);

  // Seed a channel message mentioning @you in #unit-8, plus an unread DM ask from Builder.
  await h.call('POST', 'channels/ch_unit8/messages', {
    projectId: project.id,
    text: '@you should we merge unit 8 into unit 4?',
    author: { kind: 'member', id: 'm_lead', name: 'Lead' },
    wake: false,
  });
  const dm = await h.call<Thread>('POST', 'threads', {
    member: 'm_builder',
    message: {
      text: 'use ask_owner {"text":"Unit 6 is ready — may I merge?","answers":["Merge now","Wait"]}\nUnit 6 ready.',
    },
  });
  await expect
    .poll(async () => (await h.call<Thread>('GET', `threads/${dm.id}`)).ask)
    .toBeTruthy();
  await h.call('PATCH', `threads/${dm.id}`, { unread: true });

  const side = page.getByRole('navigation', { name: 'Threads' });
  const projectBtn = side.getByRole('button', {
    name: 'Parser 3',
    exact: true,
  });
  await expect(projectBtn).toBeVisible();

  // Unified Inbox count includes both the DM ask (1) and the channel @you mention (1) = 2.
  await expect(
    side.getByRole('button', { name: /Inbox, 2 wait for your answer/ })
  ).toBeVisible();

  // No ••• action buttons on sidebar project/channel/agent rows.
  await expect(side.getByRole('button', { name: /^Actions for / })).toHaveCount(
    0
  );

  // Bold unread on #unit-8 and Builder; idle Lead has no unread state and no status indicator.
  const unit8Row = side.locator('.channel-row', { hasText: 'unit-8' });
  const generalRow = side.locator('.channel-row', { hasText: 'general' });
  const leadRow = side.locator('.member-row', { hasText: 'Lead' });
  const builderRow = side.locator('.member-row', { hasText: 'Builder' });
  const docsRow = side.locator('.member-row', { hasText: 'Docs' });

  await expect(unit8Row).toHaveAttribute('data-unread', 'true');
  await expect(generalRow).not.toHaveAttribute('data-unread');
  await expect(builderRow).toHaveAttribute('data-unread', 'true');
  await expect(leadRow).not.toHaveAttribute('data-unread');

  // Merged status slot: Docs shows Paused, idle Lead/Builder show no status icons.
  await expect(docsRow.getByRole('img', { name: 'Paused' })).toHaveCount(1);
  await expect(leadRow.locator('.row-status')).toHaveCount(0);
  await expect(builderRow.locator('.row-status')).toHaveCount(0);

  // Hovering Builder shows the T3-Code-style detail card with project, machine, and folder.
  await builderRow.hover();
  const hoverCard = page.getByTestId('hover-card');
  await expect(hoverCard).toBeVisible();
  await expect(hoverCard).toContainText('Builder');
  await expect(hoverCard).toContainText('Parser 3');
  await expect(hoverCard).toContainText('studio-mac · online');
  await shot('sidebar-hover-card');

  // Clicking ONLY the collapse chevron collapses/expands without navigating to or selecting the project.
  const projectRow = side
    .locator('.project-row')
    .filter({ hasText: 'Parser 3' });
  const projectChevron = projectRow.locator('.project-fold-chevron');
  await expect(projectChevron).toHaveAttribute('aria-expanded', 'true');
  await expect(projectRow).not.toHaveAttribute('data-selected');
  await projectChevron.click();
  await expect(projectChevron).toHaveAttribute('aria-expanded', 'false');
  await expect(unit8Row).toHaveCount(0);
  await expect(projectRow).not.toHaveAttribute('data-selected');
  await projectChevron.click();
  await expect(projectChevron).toHaveAttribute('aria-expanded', 'true');
  await expect(unit8Row).toBeVisible();

  // Clicking the project name opens the Project page and keeps an already-expanded project open (never collapses).
  await projectBtn.click();
  await expect(projectRow).toHaveAttribute('data-selected', 'true');
  await expect(projectChevron).toHaveAttribute('aria-expanded', 'true');
  await expect(unit8Row).toBeVisible();

  // Collapsing via the chevron and then clicking the project name expands it again.
  await projectChevron.click();
  await expect(projectChevron).toHaveAttribute('aria-expanded', 'false');
  await expect(unit8Row).toHaveCount(0);
  await projectBtn.click();
  await expect(projectChevron).toHaveAttribute('aria-expanded', 'true');
  await expect(unit8Row).toBeVisible();
  await expect(unit8Row).toBeVisible();

  // Empty Threads section stays hidden when active projects exist with no standalone threads.
  await expect(side.getByRole('button', { name: 'Threads' })).toHaveCount(0);
  await expect(side.getByText('No threads yet')).toHaveCount(0);

  // Quick + affordance on a project row opens New channel / Add an agent / Open the project.
  await projectBtn.hover();
  await side.getByRole('button', { name: 'Add to Parser 3' }).click();
  await expect(
    page.getByRole('menuitem', { name: 'New channel…' })
  ).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'Add an agent…' })
  ).toBeVisible();
  await page.keyboard.press('Escape');

  // Right-click on sidebar project, channel, and agent opens context menus; hovering menu actions must NOT trigger the hover card.
  await builderRow.click({ button: 'right' });
  const pauseItem = page.getByRole('menuitem', { name: /Pause|Resume/ });
  await expect(pauseItem).toBeVisible();
  await pauseItem.hover();
  await page.waitForTimeout(400);
  await expect(hoverCard).toHaveCount(0);
  await page.keyboard.press('Escape');

  await projectBtn.click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Open the project' })
  ).toBeVisible();
  await shot('sidebar-right-click');
  await page.keyboard.press('Escape');

  // Shift+F10 -> Escape on a sidebar project restores focus to the project button.
  await projectBtn.focus();
  await page.keyboard.press('Shift+F10');
  await expect(
    page.getByRole('menuitem', { name: 'Open the project' })
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('menuitem', { name: 'Open the project' })
  ).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
    )
    .toBe('Parser 3');

  // Right-click on bold-unread #unit-8 -> Mark as read clears bold unread & Inbox count.
  await unit8Row.click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Open channel' })
  ).toBeVisible();
  await page.getByRole('menuitem', { name: 'Mark as read' }).click();
  await expect(unit8Row).not.toHaveAttribute('data-unread');
  await expect(
    side.getByRole('button', { name: /Inbox, 1 waits for your answer/ })
  ).toBeVisible();

  await builderRow.click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Edit the agent' })
  ).toBeVisible();
  await page.keyboard.press('Escape');

  // Right-click on a channel message opens the message context menu.
  await unit8Row.click();
  const msg = page.locator('.channel-msg').first();
  await expect(msg).toBeVisible();
  await msg.click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Reply in topic' })
  ).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'Copy message' })
  ).toBeVisible();
  await page.keyboard.press('Escape');

  // Right-click on an Inbox card opens the card menu, while right-clicking its reply input does not.
  await side.getByRole('button', { name: /^Inbox/ }).click();
  const inboxCard = page.locator('.inbox-topic-card').first();
  await expect(inboxCard).toBeVisible();
  const replyInput = inboxCard.getByRole('textbox').first();
  await replyInput.click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Copy latest message' })
  ).toHaveCount(0);
  await inboxCard.locator('header').click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Copy latest message' })
  ).toBeVisible();
  await page.keyboard.press('Escape');
});
