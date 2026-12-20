import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { ChannelMessage, Project, Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// Slack-like Project Channels: centered Project Home (T-4), linear multi-agent
// discussion stream, @Agent auto-joining discussions, emoji reactions, right-hand
// Slack Thread Panel, and clean 1:1 session separation.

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

test('runs Slack-like channels with @mentions, multi-agent replies, reactions, and threaded discussions', async () => {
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

  // Create #parser-rewrite via the sidebar quick-add + button on Parser 3.
  const projectBtn = side.getByRole('button', {
    name: 'Parser 3',
    exact: true,
  });
  await projectBtn.hover();
  await side.getByRole('button', { name: 'Add to Parser 3' }).click();
  await page.getByRole('menuitem', { name: 'New channel…' }).click();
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

  // Seed a clean multi-agent discussion + reactions via channel API and interactive composer.
  const updatedProjects = (
    await h.call<{ projects: Project[] }>('GET', 'machine')
  ).projects;
  const parser = updatedProjects.find((p) => p.id === 'p_parser')!;
  const rewriteChannel = parser.channels!.find(
    (c) => c.name === 'parser-rewrite'
  )!;

  // Composer uses mention-only routing (no "Default responder" dropdown).
  await expect(
    page.getByRole('button', { name: 'Default responder' })
  ).toHaveCount(0);

  // Posting without @mention logs a channel note and wakes nobody (no seen-by, no reaction).
  const composer = page.getByRole('textbox', { name: 'Message' });
  await composer.fill('Standing note: keep AST nodes immutable.');
  await composer.press('Enter');
  const stream = page.getByRole('log', { name: 'Messages in #parser-rewrite' });
  const noteCard = stream
    .locator('article.channel-msg')
    .filter({ hasText: 'keep AST nodes immutable' });
  await expect(noteCard).toBeVisible();
  await expect(noteCard.locator('.seen-by')).toHaveCount(0);
  await expect(noteCard.locator('.reaction-pill')).toHaveCount(0);

  // Attach a file in the channel composer and mention @Lead via autocomplete.
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: 'grammar.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('expr := term ("+" term)*\n'),
    });
  await expect(
    page.locator('.file-chip').filter({ hasText: 'grammar.txt' })
  ).toBeVisible();
  await composer.click();
  await page.keyboard.type('@Le');
  await expect(page.getByRole('option', { name: /@Lead/ })).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.type('outline the AST node layout for binary operators.');
  await page.keyboard.press('Enter');

  // Person message appears with its attachment; once Lead finishes, seen-by and 1 reply appear (transient 👀 cleared, no lingering ✅).
  const rootMsg = stream
    .locator('article.channel-msg')
    .filter({ hasText: 'outline the AST node layout' });
  await expect(rootMsg).toBeVisible();
  await expect(
    rootMsg.locator('.file-chip').filter({ hasText: 'grammar.txt' })
  ).toBeVisible();
  await expect
    .poll(async () => {
      const { messages } = await h.call<{ messages: ChannelMessage[] }>(
        'GET',
        `channels/${rewriteChannel.id}/messages`
      );
      return messages.some(
        (m) => m.author.kind === 'member' && m.author.id === 'm_lead'
      );
    })
    .toBe(true);
  await expect(rootMsg.getByRole('button', { name: /1 reply/ })).toBeVisible();
  await expect(rootMsg.getByLabel('Seen by Lead')).toBeVisible();
  await expect(
    rootMsg.locator('.reaction-pill').filter({ hasText: '✅' })
  ).toHaveCount(0);
  await expect(
    rootMsg.locator('.reaction-pill').filter({ hasText: '👀' })
  ).toHaveCount(0);
  await expect(rootMsg.locator('.mention-agent')).toContainText('@Lead');

  // Builder joins the channel stream with a follow-up note.
  const { message: builderMsg } = await h.call<{ message: ChannelMessage }>(
    'POST',
    `channels/${rewriteChannel.id}/messages`,
    {
      projectId: project.id,
      text: 'Lexer spans are ready — binary precedence table passes all 24 grammar cases. @Lead ready for review!',
      author: { kind: 'member', id: 'm_builder', name: 'Builder' },
      wake: false,
    }
  );

  const builderCard = stream.locator(
    `article.channel-msg[data-message-id="${builderMsg.id}"]`
  );
  await expect(builderCard).toBeVisible();

  // Interactive Channel members popover lists You + channel agents and Edit channel members.
  await page.getByRole('button', { name: 'Channel members' }).click();
  const membersPopover = page.getByRole('dialog', {
    name: 'Members of #parser-rewrite',
  });
  await expect(membersPopover).toBeVisible();
  await expect(membersPopover).toContainText('3 members in #parser-rewrite');
  await expect(
    membersPopover.getByRole('button', { name: 'Edit channel members' })
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(membersPopover).toBeHidden();

  // Hover Builder's message: edge-to-edge zero-gap row with inline Slack action icons (no ⋮ overflow menu).
  await builderCard.hover();
  await expect(builderCard).toHaveCSS('border-radius', '0px');
  await expect(
    builderCard.getByRole('button', { name: 'React with 👍' })
  ).toHaveCount(0);
  await expect(
    builderCard.getByRole('button', { name: 'More message actions' })
  ).toHaveCount(0);
  await expect(
    builderCard.getByRole('button', { name: 'Copy message' })
  ).toBeVisible();
  await expect(
    builderCard.getByRole('button', { name: /Mark (read|unread)/ })
  ).toBeVisible();
  await builderCard.getByRole('button', { name: 'Add reaction' }).click();
  const emojiSearch = page.getByRole('searchbox', { name: 'Search all emoji' });
  await expect(emojiSearch).toBeVisible();
  await emojiSearch.fill('thumbs up');
  await page.getByRole('button', { name: 'React with 👍' }).click();
  const thumbsPill = builderCard
    .locator('.reaction-pill')
    .filter({ hasText: '👍' });
  await expect(thumbsPill).toBeVisible();
  await expect(thumbsPill).toHaveAttribute('aria-pressed', 'true');

  // Day divider pill collapses and expands the day's messages cleanly.
  const todayPill = stream.getByRole('button', { name: /Today/ });
  await expect(todayPill).toHaveAttribute('aria-expanded', 'true');
  await todayPill.click();
  await expect(todayPill).toHaveAttribute('aria-expanded', 'false');
  await expect(builderCard).toHaveCount(0);
  await todayPill.click();
  await expect(todayPill).toHaveAttribute('aria-expanded', 'true');
  await expect(builderCard).toBeVisible();
  // Explicit @ mention button works even when inserting before existing text.
  const mainComposer = page.getByRole('textbox', { name: 'Message' }).first();
  await mainComposer.fill('check logs');
  await mainComposer.evaluate((el: HTMLTextAreaElement) =>
    el.setSelectionRange(0, 0)
  );
  await page.getByRole('button', { name: 'Mention an agent' }).click();
  await expect(page.getByRole('option', { name: /Lead/ })).toBeVisible();
  await mainComposer.fill('');
  await shot('channel-stream');

  // Open a Topic panel on Builder's message via "Reply in topic" — runs full height to the top bar.
  await builderCard.hover();
  await builderCard.getByRole('button', { name: 'Reply in topic' }).click();
  const topicPanel = page.getByRole('complementary', {
    name: 'Topic in #parser-rewrite',
  });
  await expect(topicPanel).toBeVisible();
  await expect(builderCard).toHaveAttribute('data-shown', 'true');
  const [panelBox, mainBox] = await Promise.all([
    topicPanel.boundingBox(),
    page.getByRole('main').boundingBox(),
  ]);
  expect(Math.abs(panelBox!.y - mainBox!.y)).toBeLessThanOrEqual(2);
  // Themed checkbox in Topic composer toggles cleanly.
  const alsoBox = topicPanel.getByRole('checkbox', {
    name: /Also send to #parser-rewrite/,
  });
  await expect(alsoBox).toHaveAttribute('aria-checked', 'false');
  await alsoBox.click();
  await expect(alsoBox).toHaveAttribute('aria-checked', 'true');
  await alsoBox.click();
  await expect(alsoBox).toHaveAttribute('aria-checked', 'false');

  // Reply inside the topic mentioning @Builder -> composer highlights @Builder live as a chip, then Builder replies!
  const topicComposer = topicPanel.getByRole('textbox', { name: 'Message' });
  await topicComposer.fill(
    '@Builder please double-check right-associative exponentiation.'
  );
  await expect(
    topicPanel.locator('.chip').filter({ hasText: '@Builder' })
  ).toBeVisible();
  await topicComposer.press('Enter');
  await expect(topicPanel).toContainText(
    'please double-check right-associative exponentiation.'
  );
  await expect
    .poll(async () => {
      const { messages } = await h.call<{ messages: ChannelMessage[] }>(
        'GET',
        `channels/${rewriteChannel.id}/messages`
      );
      return messages.filter(
        (m) => m.replyTo === builderMsg.id && m.author.kind === 'member'
      ).length;
    })
    .toBeGreaterThanOrEqual(1);
  await expect(topicPanel.getByLabel('Seen by Builder')).toBeVisible();

  // Inline topic summary bar appears beneath Builder's message with PersonAvatar (no "you" text pill).
  await expect(builderCard.locator('.thread-bar')).toContainText(/2 replies/);
  await expect(builderCard.locator('.thread-bar')).not.toContainText(/\byou\b/);
  await shot('channel-topic-panel');

  // Toggle 👍 off cleanly.
  await thumbsPill.click();
  await expect(thumbsPill).toHaveCount(0);

  // Close topic panel with Escape.
  await page.keyboard.press('Escape');
  await expect(topicPanel).toBeHidden();

  // Manual Mark read on Lead's unread topic clears channel bold state; Mark unread / Mark read on Builder's message toggles it back and forth.
  const rewriteRow = side.locator('.channel-row').filter({
    hasText: 'parser-rewrite',
  });
  await rootMsg.hover();
  await rootMsg.getByRole('button', { name: 'Mark read' }).click();
  await expect(rewriteRow).not.toHaveAttribute('data-unread');
  await builderCard.hover();
  await builderCard.getByRole('button', { name: 'Mark unread' }).click();
  await expect(rewriteRow).toHaveAttribute('data-unread', 'true');
  await builderCard.hover();
  await builderCard.getByRole('button', { name: 'Mark read' }).click();
  await expect(rewriteRow).not.toHaveAttribute('data-unread');

  // On Builder's agent page, channel work appears under Work -> Channels (not cluttering the DM Messages stream).
  await side.getByRole('button', { name: 'Builder', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Builder' })).toBeVisible();
  await page.getByRole('tab', { name: 'Work' }).click();
  await page.getByRole('button', { name: 'Channels', exact: true }).click();
  await expect(page.getByLabel('Work', { exact: true })).toContainText(
    '#parser-rewrite'
  );
});

test('keeps Slack-like channels full width while centering standalone threads with max-width on wide screens', async () => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const leadDir = join(h.folder, 'wide-lead');
  const soloDir = join(h.folder, 'wide-solo');
  mkdirSync(leadDir, { recursive: true });
  mkdirSync(soloDir, { recursive: true });

  const project: Project = {
    id: 'p_wide',
    name: 'Wide Screen',
    description: 'Layout verification',
    head: 'm_lead',
    members: [
      {
        id: 'm_lead',
        name: 'Lead',
        role: 'Coordinates layout checks.',
        machine: 'test-mac',
        folder: leadDir,
        agent: 'fake',
        model: 'large',
        effort: null,
        permission: 'auto',
      },
    ],
    channels: [
      {
        id: 'c_wide_general',
        name: 'general',
        description: 'Channel stream width check.',
        createdAt: 1_000,
      },
    ],
    updated: 1_000,
  };
  await h.call('PUT', `projects/${project.id}`, project);
  await h.call('POST', `channels/c_wide_general/messages`, {
    projectId: project.id,
    text: 'Slack-like channel streams should stay edge-to-edge on wide screens.',
  });

  // Start a standalone thread with tool activity so the single-thread UI renders full timeline + composer.
  const standalone = await h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    model: 'large',
    folder: soloDir,
    permission: 'full',
    message: {
      text: 'step Inspect layout width and keep single threads centered.',
    },
  });
  await expect
    .poll(async () => {
      const t = await h.call<Thread>('GET', `threads/${standalone.id}`);
      return t.status;
    })
    .toBe('idle');

  const side = page.getByRole('navigation', { name: 'Threads' });

  // 1. Slack-like channel page stays full width (> 1000 px on a 1600 px window).
  await side.getByRole('button', { name: /general/i }).click();
  const chanMsg = page.locator('.channel-msg').first();
  await expect(chanMsg).toBeVisible();
  const chanBox = await chanMsg.boundingBox();
  expect(chanBox).not.toBeNull();
  expect(chanBox!.width).toBeGreaterThan(1000);
  await shot('wide-channel-full');

  // 2. Standalone single-thread UI centers both the conversation column and composer at max-w-[752px].
  await side
    .locator('button.row-open', { hasText: /Inspect layout width/i })
    .click();
  const log = page.getByRole('log', { name: 'Conversation' });
  await expect(log).toBeVisible();
  const logCol = log.locator('.column').first();
  const composerCol = page.locator('main .column').nth(1);
  const [logBox, logColBox, compColBox] = await Promise.all([
    log.boundingBox(),
    logCol.boundingBox(),
    composerCol.boundingBox(),
  ]);
  expect(logBox!.width).toBeGreaterThan(1000);
  expect(logColBox!.width).toBeGreaterThanOrEqual(740);
  expect(logColBox!.width).toBeLessThanOrEqual(753);
  expect(compColBox!.width).toBeLessThanOrEqual(753);
  expect(Math.abs(compColBox!.x - logColBox!.x)).toBeLessThanOrEqual(2);
  const leftMargin = logColBox!.x - logBox!.x;
  const rightMargin =
    logBox!.x + logBox!.width - (logColBox!.x + logColBox!.width);
  expect(leftMargin).toBeGreaterThan(100);
  expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(20);
  await shot('wide-thread-centered');
});
