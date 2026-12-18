import { expect, test, type Page } from '@playwright/test';
import { Harness } from './harness.ts';

// Sidebar app version badge, What's new full changelog inside Settings,
// unseen-release dot clearing, and Cmd/Ctrl+J terminal shortcut default.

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

test('shows app version and full What’s new changelog in Settings, and sets Cmd/Ctrl+J for terminal', async () => {
  const side = page.getByRole('navigation', { name: 'Threads' });
  // What's new stays out of the sidebar to keep it compact.
  await expect(side.getByRole('button', { name: /What's new/ })).toHaveCount(0);

  // Open Settings: app version is shown in the nav footer and What's new carries the unseen dot.
  await side.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();
  const versionLabel = settings.locator('.panel-version');
  await expect(versionLabel).toBeVisible();
  await expect(versionLabel).toHaveText(/^v\d+\.\d+\.\d+/);

  const whatsNewTab = settings.getByRole('button', {
    name: /^What's new/,
  });
  await expect(whatsNewTab).toHaveAccessibleName(
    "What's new Unread release notes"
  );
  await expect(whatsNewTab.locator('.dot')).toBeVisible();

  // Opening What's new displays the full changelog and clears the unseen dot.
  await whatsNewTab.click();
  await expect(whatsNewTab).toHaveAttribute('aria-current', 'page');
  await expect(whatsNewTab).toHaveAccessibleName("What's new");
  await expect(whatsNewTab.locator('.dot')).toHaveCount(0);
  await expect(settings).toContainText('v0.4.0');
  await expect(settings).toContainText('v0.3.1');
  await expect(settings).toContainText('v0.1.0');
  await shot('whats-new');

  // Verify default shortcuts inside Settings -> Shortcuts: Terminal = Ctrl+J / ⌘J, Next waiting = Shift+Ctrl+J / ⇧⌘J.
  await settings
    .getByRole('button', { name: 'Shortcuts', exact: true })
    .click();
  const terminalRow = settings.getByRole('listitem').filter({
    hasText: 'Show or hide the terminal',
  });
  await expect(terminalRow).toContainText(/Ctrl\+J|⌘J/);
  const waitingRow = settings.getByRole('listitem').filter({
    hasText: 'Next thread that needs you',
  });
  await expect(waitingRow).toContainText(/Ctrl\+Shift\+J|⇧⌘J/);

  // Closing and reopening Settings returns to the previous non-changelog tab (Shortcuts),
  // and the app menu What's New… command switches directly to What's new while Settings is open.
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await side.getByRole('button', { name: 'Settings' }).click();
  await expect(settings).toBeVisible();
  await expect(
    settings.getByRole('button', { name: 'Shortcuts', exact: true })
  ).toHaveAttribute('aria-current', 'page');
  await h.menu("What's New…");
  await expect(whatsNewTab).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();

  // Seen state persists across reload.
  await page.reload();
  await side.getByRole('button', { name: 'Settings' }).click();
  await expect(
    settings
      .getByRole('button', { name: "What's new", exact: true })
      .locator('.dot')
  ).toHaveCount(0);
});
