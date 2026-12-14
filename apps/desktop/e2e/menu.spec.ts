import { expect, test, type Page } from '@playwright/test';
import type { Thread, ThreadList } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// The menu of a thread, and its name as a field.

let h: Harness;
let page: Page;

const start = (title: string) =>
  h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    folder: null,
    title,
    message: { text: 'hi' },
  });

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  await start('Other');
  await start('Boss');
  ({ page } = await h.openApp());
  await named('Boss').click();
  await expect(top()).toHaveText('Boss');
});
test.afterEach(() => h.close());

const named = (title: string) =>
  page.getByRole('button', { name: title, exact: true });
const row = (title: string) =>
  page.locator('.row').filter({ has: named(title) });
const top = () => page.getByRole('main').locator('h1');
const field = () => page.getByLabel('Title');
const entry = (name: string) => page.getByRole('menuitem', { name });
const dots = (title: string) =>
  row(title).getByRole('button', { name: /^Actions/ });
const titles = async () =>
  (await h.call<ThreadList>('GET', 'threads')).threads.map((t) => t.title);

/** Where the menu, the field and a dialog are, in each frame from now on. */
const record = () =>
  page.evaluate(() => {
    const frames: string[] = [];
    Object.assign(window, { frames });
    const at = (what: string) => {
      const box = document.querySelector(what)?.getBoundingClientRect();
      return box ? `${Math.round(box.x)},${Math.round(box.y)}` : '-';
    };
    const tick = () => {
      const now = `menu ${at('[role=menu]')} field ${at('input[aria-label=Title]')} dialog ${at('[role=dialog]')}`;
      if (frames.at(-1) !== now) frames.push(now);
      requestAnimationFrame(tick);
    };
    tick();
  });
const frames = () =>
  page.evaluate(() => (window as unknown as { frames: string[] }).frames);

for (const [name, focused] of [
  ['Rename…', () => field()],
  ['Schedule a message…', () => page.getByRole('dialog').getByRole('textbox')],
  ['Delete…', () => page.getByRole('button', { name: 'Cancel' })],
] as const)
  for (const by of ['its button', 'a right click', 'the header'] as const)
    test(`does “${name}” from ${by} in one step`, async () => {
      if (by === 'the header')
        await page
          .getByRole('main')
          .getByRole('button', { name: 'Actions for Boss' })
          .click();
      else if (by === 'a right click')
        await row('Other').click({ button: 'right' });
      else {
        await row('Other').hover();
        await dots('Other').click();
      }
      await expect(entry(name)).toBeVisible();
      await record();
      await entry(name).click();
      await expect(focused().first()).toBeFocused();
      await page.waitForTimeout(300);
      await expect(focused().first()).toBeFocused();
      // The menu stood still, and went when the other came.
      const seen = await frames();
      expect(seen).toHaveLength(2);
      expect(seen[0]).toMatch(/^menu \d+,\d+ field - dialog -$/);
      expect(seen[1]).toMatch(/^menu - (field \d|field - dialog \d)/);
      // And the window can be used again.
      await page.keyboard.press('Escape');
      await named('Other').click();
      await expect(top()).toHaveText('Other');
    });

test('opens the menu where the mouse is, and otherwise at its button', async () => {
  const menu = page.getByRole('menu');
  const box = async () => (await menu.boundingBox())!;
  const other = (await row('Other').boundingBox())!;
  await page.mouse.click(other.x + 90, other.y + 12, { button: 'right' });
  await expect(menu).toBeVisible();
  let { x, y } = await box();
  expect([Math.round(x), Math.round(y)]).toEqual([
    Math.round(other.x + 90),
    Math.round(other.y + 12),
  ]);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  // It did not open the thread.
  await expect(top()).toHaveText('Boss');

  // At its button, also after it was at the mouse.
  await row('Other').hover();
  await dots('Other').click();
  ({ x, y } = await box());
  expect(x).toBeGreaterThan(other.x + 150);
  expect(y).toBeGreaterThan(other.y + 18);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await named('Other').focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  expect((await box()).x).toBeCloseTo(x, 0);
  await page.keyboard.press('Escape');
});

test('keeps the menu in the window near its edge', async () => {
  for (let i = 0; i < 14; i++) await start(`Thread ${i}`);
  const last = row('Other');
  await last.scrollIntoViewIfNeeded();
  const at = (await last.boundingBox())!;
  await last.click({ button: 'right', position: { x: 60, y: 20 } });
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  const height = await page.evaluate(() => window.innerHeight);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
  expect(Math.round(box.x)).toBe(Math.round(at.x + 60));
});

test('renames with a double click on the name', async () => {
  // Beside the name it only opens the thread.
  const other = (await row('Other').boundingBox())!;
  await page.mouse.dblclick(other.x + 150, other.y + 14);
  await expect(top()).toHaveText('Other');
  await expect(field()).toBeHidden();
  await named('Boss').click();

  await page.mouse.dblclick(other.x + 20, other.y + 14);
  await expect(top()).toHaveText('Other');
  await expect(field()).toBeFocused();
  // Also when the thread that the first click opened is there.
  await page.waitForTimeout(700);
  await expect(field()).toBeFocused();
  await page.keyboard.type('Another');
  await page.keyboard.press('Enter');
  await expect(top()).toHaveText('Another');

  await top().dblclick({ position: { x: 10, y: 8 } });
  await expect(field()).toBeFocused();
  await page.keyboard.type('Nothing');
  await page.keyboard.press('Escape');
  await expect(top()).toHaveText('Another');
  await top().dblclick({ position: { x: 10, y: 8 } });
  await page.keyboard.type('Third');
  await page.getByRole('log').click();
  await expect(top()).toHaveText('Third');
  expect((await titles()).sort()).toEqual(['Boss', 'Third']);
});
