import { expect, test, type Page } from '@playwright/test';
import { addMachine, Harness } from './harness.ts';

// The Usage page, with the invented limits of the stand-ins.

const [own, other] = [
  new Harness('studio-mac', 'all'),
  new Harness('linux-box', 'all'),
];
let page: Page;

test.beforeAll(async () => {
  await Promise.all([own.startService(), other.startService()]);
  ({ page } = await own.openApp());
});
test.afterAll(() => Promise.all([own.close(), other.close()]));

const usage = () => page.getByRole('dialog', { name: 'Usage' });
const settings = () => page.getByRole('dialog', { name: 'Settings' });
const section = (name: string) => usage().getByRole('region', { name });
const close = () =>
  expect(async () => {
    await page.keyboard.press('Escape');
    await expect(usage()).toBeHidden({ timeout: 500 });
  }).toPass();
const button = () => page.getByRole('button', { name: 'Usage', exact: true });

test('shows how much of each subscription is used', async () => {
  await button().click();
  await usage().getByRole('radio', { name: 'Limits' }).click();
  await expect(usage().getByText(/^Checked at/)).toBeVisible();
  const claude = section('Claude');
  await expect(claude).toContainText('studio-mac');
  await expect(claude.getByRole('meter', { name: '5 hours' })).toHaveAttribute(
    'aria-valuenow',
    '88'
  );
  await expect(claude).toContainText('88% used');
  await expect(claude).toContainText(/Too fast: at this pace it is full/);
  await expect(claude.locator('[data-tip^="Even use would be"]')).toHaveCount(
    3
  );
  await expect(section('Codex')).toContainText('Used up');
  await expect(section('Codex')).toContainText(/Free /);
  await close();
  // The window of a test is not always the one in front.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.ariaLabel))
    .toBe('Usage');
});

test('leads to what happens at a limit, and back', async () => {
  await expect(button()).toBeVisible();
  await own.menu('Usage…');
  await usage()
    .getByRole('button', { name: 'What happens at a limit' })
    .click();
  await expect(usage()).toBeHidden();
  await expect(
    settings().getByRole('switch', { name: /after a limit/ })
  ).toBeVisible();
  await settings().getByRole('button', { name: 'See limits' }).click();
  await expect(settings()).toBeHidden();
  await expect(section('Claude')).toBeVisible();
  await close();
});

test('opens from the menu of the models', async () => {
  await page.getByRole('button', { name: 'Model' }).click();
  const limits = page.locator('[data-tip="Open Usage, Limits"]');
  // Close to its end it still says which plan it is.
  await expect(limits).toHaveText(/^Max plan · .*% used, resets/);
  await limits.click();
  await expect(section('Claude')).toBeVisible();
  await close();
});

test('says what is turned off, and what another machine said last', async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await addMachine(page, other, false);
  await settings().getByRole('button', { name: 'Providers' }).click();
  await settings().getByRole('radio', { name: 'linux-box' }).click();
  await settings()
    .getByRole('button', { name: /^Codex/ })
    .click();
  await settings()
    .getByRole('switch', { name: 'Show how much is used' })
    .click();
  await page.keyboard.press('Escape');
  await button().click();
  await expect(section('Claude')).toContainText('linux-box');
  await expect(usage()).toContainText(
    'cannot tell if two machines use the same account'
  );
  await expect(section('Codex')).toContainText('is off on linux-box');
  await other.stopService();
  await expect(section('Claude')).toContainText(
    /linux-box, not connected\. Numbers from today at/
  );
  await section('Codex')
    .getByRole('button', { name: 'Open Providers' })
    .click();
  await expect(settings().getByRole('heading')).toContainText([
    'Settings',
    'Providers',
  ]);
});
