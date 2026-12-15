import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// What the context of a thread holds, from the composer's ring and from the
// activity panel.

let h: Harness;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  h = new Harness('studio-mac', 'all');
  await h.startService();
  ({ app, page } = await h.openApp());
});
test.afterEach(() => h.close());

const SHOTS = process.env.SHOTS;
const card = () => page.getByRole('dialog', { name: 'Context' });
const ring = () => page.getByRole('button', { name: /^Context \d+% full$/ });
const resize = (width: number, height = 900) =>
  app.evaluate(
    ({ BrowserWindow }, size) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(size[0]!, size[1]!),
    [width, height]
  );
const start = (agent: string, title: string, text: string) =>
  h.call<Thread>('POST', 'threads', {
    agent,
    title,
    permission: 'full',
    folder: h.folder,
    message: { text },
  });
const open = async (title: string) => {
  await page.locator('nav .row').filter({ hasText: title }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
};
const shoot = async (name: string) => {
  if (!SHOTS) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/${name}-${colorScheme}.png` });
  }
};

test('shows what Claude holds, sets where it compacts, and compacts', async () => {
  const { id } = await start('claude', 'Fix the parser', 'full 116500');
  await resize(1200);
  await open('Fix the parser');
  await ring().click();
  await expect(card()).toContainText('29% used');
  await expect(card()).toContainText('116.5K / 400K');
  const rows = card().locator('.part');
  await expect(rows.filter({ hasText: 'Messages' })).toHaveText(
    /Messages48\.2K12\.0%/
  );
  await expect(rows.filter({ hasText: 'MCP tools, not loaded' })).toHaveText(
    /702\.4K–/
  );
  await expect(
    card().getByText('Not loaded, not in the context')
  ).toBeVisible();
  await shoot('context-claude');

  // A list opens to one row each, a server with its number of tools.
  await card()
    .getByRole('button', { name: /^MCP tools/ })
    .click();
  await expect(rows.filter({ hasText: 'issues' })).toHaveText(
    /issues18 tools9\.8K/
  );
  await shoot('context-list-open');

  // Where it compacts counts for this thread, from its next session.
  await card()
    .getByRole('button', { name: 'Auto-compact at: Auto (400K)' })
    .click();
  await page.getByRole('menuitem', { name: '200K' }).click();
  await expect(
    card().getByRole('button', { name: 'Auto-compact at: 200K' })
  ).toBeVisible();
  expect((await h.call<Thread>('GET', `threads/${id}`)).compactAt).toBe(
    200_000
  );

  await card().getByRole('button', { name: 'Compact now' }).click();
  await expect(card()).toBeHidden();
  await expect(page.getByRole('log')).toContainText('Conversation compacted');
});

test('says Codex does not tell the parts, and waits for the turn to compact', async () => {
  await start('codex', 'Build packages', 'full 174100\nwait 60000');
  await resize(1200);
  await open('Build packages');
  await ring().click();
  await expect(card()).toContainText('17% used');
  await expect(card()).toContainText(
    'Codex does not say what the context is made of.'
  );
  await expect(card().getByText('Auto-compact at')).toHaveCount(0);
  await expect(
    card().getByRole('button', { name: 'Compact now' })
  ).toBeDisabled();
  await expect(card()).toContainText('When this turn has ended');
  await shoot('context-codex');
});

test('opens beside the activity panel from its Context row', async () => {
  await start('antigravity', 'Check links', 'full 310400');
  await resize(1200);
  await open('Check links');
  await page.getByRole('button', { name: 'Show activity' }).click();
  const row = page
    .getByRole('complementary', { name: 'Activity' })
    .getByRole('button', { name: /^Context \d+%$/ });
  await row.click();
  await expect(card()).toContainText(
    'Antigravity does not say what the context is made of.'
  );
  await expect(row).toHaveAttribute('data-state', 'open');
  await shoot('context-panel');
  await page.keyboard.press('Escape');
  await expect(card()).toBeHidden();
  await expect(row).toBeFocused();
});
