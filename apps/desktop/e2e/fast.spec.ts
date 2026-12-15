import { expect, test, type Page } from '@playwright/test';
import { Harness } from './harness.ts';

// Fast costs extra: one switch for one thread, off for each new one. No real
// agent is asked; the fake one says what its session was told.

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const message = () => page.getByRole('textbox', { name: 'Message' });
const log = () => page.getByRole('log');
const picker = () => page.getByRole('button', { name: 'Model', exact: true });
const panel = () => page.getByRole('dialog', { name: 'Model and effort' });
const fast = () => panel().getByRole('switch', { name: 'Fast' });

test('is chosen for one thread, follows the model, and is not remembered', async () => {
  await page.getByRole('button', { name: 'New thread' }).click();
  await picker().click();
  await panel().getByRole('radio', { name: 'Small' }).click();
  await expect(fast()).toHaveAttribute('aria-checked', 'false');
  await expect(panel()).toContainText('Twice as fast. Costs more.');
  await fast().click();
  await expect(fast()).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(picker().getByLabel('Fast')).toBeVisible();

  await message().fill('speed');
  await message().press('Enter');
  await expect(log().getByText('Fast.', { exact: true })).toBeVisible();
  const [thread] = (
    await h.call<{ threads: { fast?: boolean }[] }>('GET', 'threads')
  ).threads;
  expect(thread).toMatchObject({ fast: true });

  // A model without it turns it off.
  await picker().click();
  await expect(panel()).toContainText('Twice as fast. Costs more.');
  await panel().getByRole('radio', { name: 'Large' }).click();
  await expect(fast()).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(picker().getByLabel('Fast')).toHaveCount(0);
  await message().fill('speed');
  await message().press('Enter');
  await expect(log().getByText('Normal speed.', { exact: true })).toBeVisible();

  // The next new thread begins without it.
  await page.getByRole('button', { name: 'New thread' }).click();
  await picker().click();
  await panel().getByRole('radio', { name: 'Small' }).click();
  await expect(fast()).toHaveAttribute('aria-checked', 'false');
});
