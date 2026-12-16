import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Harness } from './harness.ts';

// While a turn runs: Stop alone while the message is empty, Send with a menu
// of the other ways to send once text is typed. The keys always work.

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const SHOTS = process.env.SHOTS;
const shot = async (name: string) => {
  if (!SHOTS) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${name}-${colorScheme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

const log = () => page.getByRole('log');
const message = () => page.getByLabel('Message', { exact: true });
const button = (name: string) =>
  page.getByRole('button', { name, exact: true });
const more = () => button('More ways to send');

test('shows Stop while empty and Send with its menu once text is typed', async () => {
  const folder = join(h.folder, 'parser');
  mkdirSync(folder, { recursive: true });
  await h.call('POST', 'threads', {
    agent: 'fake',
    title: 'Fix the parser',
    folder,
    message: { text: 'wait 60000' },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Fix the parser/ })
    .first()
    .click();
  await expect(log().getByText(/^Working for/)).toBeVisible();

  // Empty: Stop alone, where Send stands.
  await expect(button('Stop')).toBeVisible();
  await expect(button('Steer')).toHaveCount(0);
  await expect(more()).toHaveCount(0);
  const place = await button('Stop').boundingBox();
  await shot('send-stop-runs');

  // Typed: Send takes the place of Stop, the chevron beside it.
  await message().fill('Also keep the order of the error messages.');
  await expect(button('Stop')).toHaveCount(0);
  await expect(button('Steer')).toBeVisible();
  expect(await button('Steer').boundingBox()).toEqual(place);
  await expect(more()).toHaveAttribute('aria-haspopup', 'menu');
  await expect(more()).toHaveAttribute('aria-expanded', 'false');
  await shot('send-stop-typing');

  // The keyboard: Tab reaches the chevron, then Send.
  await message().focus();
  const tabs = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    tabs.push(
      await page.evaluate(() =>
        document.activeElement?.getAttribute('aria-label')
      )
    );
    if (tabs.at(-1) === 'Steer') break;
  }
  expect(tabs.slice(-2)).toEqual(['More ways to send', 'Steer']);

  // Enter on the chevron opens the menu with Steer chosen; esc gives it back.
  await more().focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveText([
    /^Steer\s*The agent reads it after its current step\s*↩$/,
    /^Queue as next turn\s*Waits, and starts when this turn ends\s*CtrlEnter$/,
    /^Stop the turn/,
  ]);
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await shot('send-stop-menu');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(more()).toBeFocused();

  // Queue from the menu: down and Enter.
  await page.keyboard.press('Enter');
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(
    menu.getByRole('menuitem', { name: /^Queue as next turn/ })
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Queued messages')).toContainText(
    'Also keep the order of the error messages.'
  );
  await expect(message()).toHaveValue('');
  await expect(message()).toBeFocused();
  await expect(button('Stop')).toBeVisible();

  // Ctrl+Enter (⌘↩) queues too.
  await message().fill('Then the tests.');
  await message().press('ControlOrMeta+Enter');
  await expect(page.getByLabel('Queued messages')).toContainText(
    'Then the tests.'
  );

  // Enter steers, also with the menu there.
  const steered = log().getByText('Steered', { exact: true });
  await message().fill('Mind the empty input.');
  await message().press('Enter');
  await expect(steered).toHaveCount(1);
  await expect(message()).toHaveValue('');

  // The button steers as well.
  await message().fill('And the long one.');
  await button('Steer').click();
  await expect(steered).toHaveCount(2);
  await expect(message()).toHaveValue('');

  // A waiting message taken back with Edit: Enter steers it too.
  const waiting = page
    .getByLabel('Queued messages')
    .getByRole('listitem')
    .filter({ hasText: 'Then the tests.' });
  await waiting.hover();
  await waiting.getByRole('button', { name: /^Edit/ }).click();
  await expect(message()).toHaveValue('Then the tests.');
  await message().press('Enter');
  await expect(steered).toHaveCount(3);
  await expect(waiting).toHaveCount(0);

  // A command waits for the next turn, where it works as one.
  await message().fill('/compact');
  await message().press('Escape');
  await message().press('Enter');
  await expect(page.getByLabel('Queued messages')).toContainText('/compact');
  await expect(steered).toHaveCount(3);

  // Stop works with text typed (the keys of the menu bar are out of reach
  // of a test; the menu item is the same command).
  await message().fill('A draft');
  await h.menu('Stop');
  await expect(log().getByText(/^Stopped after/)).toBeVisible();
  await expect(message()).toHaveValue('A draft');
});
