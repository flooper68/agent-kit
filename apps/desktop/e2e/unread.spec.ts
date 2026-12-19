import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Thread, ThreadList } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// What the person has not read: a bold name and a blue dot on the rows, a
// "New" line where the news begin, and "Mark as read".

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
const side = () => page.getByRole('navigation', { name: 'Threads' });
const row = (name: string) =>
  side()
    .locator('.row')
    .filter({ has: page.getByRole('button', { name, exact: true }) });
const thread = async (id: string) =>
  (await h.call<ThreadList>('GET', 'threads')).threads.find(
    (t) => t.id === id
  )!;
/** It ended its turn, and nobody read it. */
const unread = (t: Thread) =>
  expect
    .poll(async () => {
      const now = await thread(t.id);
      return now.status === 'idle' && now.unread;
    })
    .toBe(true);

test('marks a thread that is not read, and opens it at a "New" line', async () => {
  const folder = join(h.folder, 'work');
  mkdirSync(folder);
  const alpha = await h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    folder,
    title: 'Alpha',
    message: { text: 'first answer' },
  });
  await unread(alpha);
  await expect(row('Alpha')).toHaveAttribute('data-unread', 'true');
  await expect(row('Alpha').getByRole('img', { name: 'Not read' })).toHaveCount(
    1
  );
  await shot('unread-row');

  // "Mark as read" in its menu.
  await row('Alpha').hover();
  await row('Alpha').getByRole('button', { name: 'Actions for Alpha' }).click();
  await page.getByRole('menuitem', { name: 'Mark as read' }).click();
  await expect(row('Alpha')).not.toHaveAttribute('data-unread');
  const read = await thread(alpha.id);
  expect(read.unread).toBe(false);
  expect(read.readAt).toBeGreaterThan(0);

  // What comes after that is new: the line stands above the agent's answer,
  // under the person's own message.
  await h.call('POST', `threads/${alpha.id}/messages`, {
    text: 'second answer',
  });
  await unread(alpha);
  await expect(row('Alpha')).toHaveAttribute('data-unread', 'true');
  await side().getByRole('button', { name: 'Alpha', exact: true }).click();
  const line = page.getByRole('separator', { name: 'New' });
  await expect(line).toBeVisible();
  await expect(row('Alpha')).not.toHaveAttribute('data-unread');
  expect(await page.getByRole('main').innerText()).toMatch(
    /first answer[\s\S]*second answer[\s\S]*New[\s\S]*second answer/
  );
  await shot('new-line');
  // It stays while the thread is open, and is gone once it was left.
  await page.waitForTimeout(500);
  await expect(line).toBeVisible();
  await side().getByRole('button', { name: 'Home', exact: true }).click();
  await side().getByRole('button', { name: 'Alpha', exact: true }).click();
  await expect(page.getByRole('main')).toContainText('second answer');
  await expect(line).toHaveCount(0);
});

test('marks agents and a folded project, reads a topic on screen, and marks all as read', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  const agent = (id: string, name: string) => ({
    id,
    name,
    role: `${name} of the parser.`,
    machine: 'test-mac',
    folder: work,
    agent: 'fake',
    model: null,
    effort: null,
    permission: 'edits',
  });
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_builder',
    members: [agent('m_builder', 'Builder'), agent('m_tester', 'Tester')],
    updated: 1_000,
  });
  const topic = (member: string, text: string) =>
    h.call<Thread>('POST', 'threads', { member, message: { text } });
  const older = await topic('m_builder', 'older topic');
  await unread(older);
  const newer = await topic('m_builder', 'newer topic');
  await unread(newer);
  // The agent shows it, also for a topic that is not its newest.
  await h.call('PATCH', `threads/${newer.id}`, { unread: false });
  const builder = row('Builder');
  await expect(builder).toHaveAttribute('data-unread', 'true');
  // Slack-style bold unread: no blue unread dot on agent rows.
  await expect(builder.getByRole('img', { name: 'Not read' })).toHaveCount(0);
  await expect(row('Tester')).not.toHaveAttribute('data-unread');

  // Clicking the collapse chevron toggles fold/unfold; folded, the project turns bold.
  const project = side().locator('.project-row').filter({ hasText: 'Parser' });
  const projectChevron = project.locator('.project-fold-chevron');
  await expect(project).not.toHaveAttribute('data-unread');
  await expect(projectChevron).toHaveAttribute('aria-expanded', 'true');
  await projectChevron.click();
  await expect(projectChevron).toHaveAttribute('aria-expanded', 'false');
  await expect(project).toHaveAttribute('data-unread', 'true');
  await shot('unread-project');

  // "Mark as read" in the project's right-click menu reads all its topics.
  await project.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as read' }).click();
  await expect(project).not.toHaveAttribute('data-unread');
  expect((await thread(older.id)).unread).toBe(false);
  await projectChevron.click();
  await expect(projectChevron).toHaveAttribute('aria-expanded', 'true');
  await builder.click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Mark as read' })
  ).toBeDisabled();
  await page.keyboard.press('Escape');

  // A topic card on screen with the window in front is read, and keeps its
  // "New" line while the page is open.
  const third = await topic('m_builder', 'third topic');
  await unread(third);
  await expect(builder).toHaveAttribute('data-unread', 'true');
  await side().getByRole('button', { name: 'Builder', exact: true }).click();
  const main = page.getByRole('main');
  await expect(main.getByRole('separator', { name: 'New' })).toBeVisible();
  await expect.poll(async () => (await thread(third.id)).unread).toBe(false);
  await expect(builder).not.toHaveAttribute('data-unread');
  await expect(main.getByRole('separator', { name: 'New' })).toBeVisible();
  expect(await main.innerText()).toMatch(/New[\s\S]*You[\s\S]*third topic/);
  // Manual Mark unread on the message marks it unread and stays unread (no auto-revert).
  const thirdRow = main
    .locator('article.channel-msg')
    .filter({ hasText: 'third topic' });
  await thirdRow.hover();
  await thirdRow.getByRole('button', { name: 'Mark unread' }).click();
  await expect.poll(async () => (await thread(third.id)).unread).toBe(true);
  await expect(builder).toHaveAttribute('data-unread', 'true');
  await shot('topic-new');

  // Floating Slack-style unread jump pill: appears when an unread item is off-screen,
  // scrolls straight to it on click, and closes on ×.
  const fillers: { id: string }[] = [];
  for (let i = 0; i < 6; i++) {
    fillers.push(
      await topic(
        'm_builder',
        `Filler topic ${i + 1}\n\nLine two of filler topic ${i + 1}\n\nLine three of filler topic ${i + 1}`
      )
    );
  }
  for (const f of fillers) {
    await expect.poll(async () => (await thread(f.id)).status).toBe('idle');
    await h.call('PATCH', `threads/${f.id}`, { unread: false });
  }
  await h.call('PATCH', `threads/${third.id}`, { unread: false });
  // Open Inbox so multiple topic cards overflow vertically, with an unread card scrolled off-screen.
  await side()
    .getByRole('button', { name: /^Inbox/ })
    .click();
  const inboxCards = main.locator('article.inbox-topic-card');
  await expect.poll(() => inboxCards.count()).toBeGreaterThanOrEqual(6);
  await expect(
    main.locator('article.inbox-topic-card[data-unread="true"]')
  ).toHaveCount(0);
  // Mark the bottom-most card unread, then scroll to the top so it sits off-screen below.
  const lastCard = inboxCards.last();
  await lastCard.scrollIntoViewIfNeeded();
  await lastCard.hover();
  await lastCard.getByRole('button', { name: 'Mark as unread' }).click();
  await expect(lastCard).toHaveAttribute('data-unread', 'true');
  await main
    .locator('.overflow-y-auto')
    .first()
    .evaluate((el) => {
      el.scrollTop = 0;
    });
  const belowPill = main.getByRole('region', { name: 'Unread items below' });
  await expect(belowPill).toBeVisible();
  await expect(belowPill).toContainText(/1 unread thread/);
  await shot('unread-pill');

  // Clicking × closes the pill without losing the unread state.
  await belowPill
    .getByRole('button', { name: 'Dismiss unread indicator' })
    .click();
  await expect(belowPill).toHaveCount(0);
  await expect(lastCard).toHaveAttribute('data-unread', 'true');

  // Marking another card unread updates the unread set and restores the pill; clicking jumps to it.
  const secondLast = inboxCards.nth((await inboxCards.count()) - 2);
  await secondLast.scrollIntoViewIfNeeded();
  await secondLast.hover();
  await secondLast.getByRole('button', { name: 'Mark as unread' }).click();
  await main
    .locator('.overflow-y-auto')
    .first()
    .evaluate((el) => {
      el.scrollTop = 0;
    });
  await expect(belowPill).toBeVisible();
  await expect(belowPill).toContainText(/2 unread threads/);
  await belowPill.getByRole('button', { name: /2 unread threads/ }).click();
  await expect
    .poll(async () => {
      const box = await secondLast.boundingBox();
      const vp = await main.locator('.overflow-y-auto').first().boundingBox();
      if (!box || !vp) return false;
      return box.y < vp.y + vp.height && box.y + box.height > vp.y;
    })
    .toBe(true);

  // Right-clicking Inbox in the sidebar offers "Mark all as read" and clears all unread items.
  const inboxNav = side().getByRole('button', { name: /^Inbox/ });
  await inboxNav.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark all as read' }).click();
  await expect(
    main.locator('article.inbox-topic-card[data-unread="true"]')
  ).toHaveCount(0);
  await expect(builder).not.toHaveAttribute('data-unread');
});
