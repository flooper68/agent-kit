import { expect, test, type Page } from '@playwright/test';
import { addMachine, Harness } from './harness.ts';

// A small model writes the title of a new thread. The fake one takes the first
// four words of the message.

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

test('is chosen in Settings, and names a new thread after its first message', async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Settings' });
  await panel.getByRole('button', { name: 'Threads', exact: true }).click();
  const field = panel.getByRole('button', { name: /^Titles:/ });
  await expect(field).toHaveAccessibleName('Titles: First words');
  await field.click();
  await page.getByRole('menuitem', { name: 'Small' }).click();
  await expect(field).toHaveAccessibleName('Titles: Small');
  await expect(panel).toContainText(
    'Small reads the first message and writes the title. The message goes to Fake'
  );
  expect(
    (await h.call<{ settings: object }>('GET', 'machine')).settings
  ).toMatchObject({ titleModel: { agent: 'fake', model: 'small' } });
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'New thread' }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill(
    'hi, can you please look at why the sidebar jumps when I rename a thread'
  );
  await message.press('Enter');
  await expect(
    page
      .getByRole('navigation')
      .getByRole('button', { name: /^Hi, can you please/ })
  ).toBeVisible();
});

test('offers the models of every machine, and says where one is missing', async () => {
  await h.close();
  const linux = new Harness('linux-box', 'all');
  h = new Harness('studio-mac', 'all');
  try {
    await Promise.all([h.startService(), linux.startService()]);
    h.programs({}, 'codex');
    linux.programs({}, 'claude');
    ({ page } = await h.openApp());
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await addMachine(page, linux, true);
    const panel = page.getByRole('dialog', { name: 'Settings' });
    await panel.getByRole('button', { name: 'Threads', exact: true }).click();
    await panel.getByRole('button', { name: /^Titles:/ }).click();
    const item = page.getByRole('menuitem');
    // First words, and two models of Claude, Antigravity and Codex each.
    await expect(item).toHaveCount(7);
    const notOn = (name: string) =>
      item.filter({ hasText: `Not on ${name}: first words there.` });
    await expect(notOn('linux-box')).toHaveCount(2);
    await expect(notOn('studio-mac')).toHaveCount(2);
    await notOn('studio-mac').first().click();
    for (const one of [h, linux])
      await expect
        .poll(
          async () =>
            (await one.call<{ settings: object }>('GET', 'machine')).settings
        )
        .toMatchObject({ titleModel: { agent: 'codex', model: 'small' } });
    if (process.env.SHOTS) {
      await panel.getByRole('button', { name: /^Titles:/ }).click();
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.waitForTimeout(500);
        await page.screenshot({
          path: `${process.env.SHOTS}/titles-${theme}.png`,
        });
      }
    }
  } finally {
    await linux.close();
  }
});
