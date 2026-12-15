import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { Machine } from '@agent-kit/protocol';
import { addMachine, Harness, keys } from './harness.ts';

// The person's own keys: changed in Settings, the same on every machine.

let mac: Harness;
let app: ElectronApplication;
let page: Page;
const others: Harness[] = [];

test.beforeEach(async () => {
  mac = new Harness('studio-mac');
  await mac.startService();
  ({ app, page } = await mac.openApp());
});
test.afterEach(async () => {
  await mac.close();
  for (const h of others.splice(0)) await h.close();
});

const panel = () => page.getByRole('dialog', { name: 'Settings' });
const keysOf = (label: string) =>
  panel().getByRole('button', { name: `Keys of ${label}`, exact: true });
const row = (label: string) =>
  panel()
    .getByRole('listitem')
    .filter({
      has: page.getByRole('button', { name: `Keys of ${label}`, exact: true }),
    });
const saved = async (h: Harness) =>
  (await h.call<Machine>('GET', 'machine')).settings.shortcuts?.keys;
/** What the menu bar would do with keys. */
const menuKeys = (label: string) =>
  app.evaluate(({ Menu }, label) => {
    const find = (items: Electron.MenuItem[]): string | undefined => {
      for (const each of items) {
        if (each.label === label) return each.accelerator ?? '';
        const inner = each.submenu ? find(each.submenu.items) : undefined;
        if (inner !== undefined) return inner;
      }
      return undefined;
    };
    return find(Menu.getApplicationMenu()!.items);
  }, label);

const open = async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await panel().getByRole('button', { name: 'Shortcuts', exact: true }).click();
};

test('changes a key, refuses what cannot be, and takes a key from another command', async () => {
  await open();
  await expect(keysOf('Usage')).toHaveText(`${keys('⌘U')}`);
  await keysOf('Usage').click();
  await expect(keysOf('Usage')).toHaveText('Press the keys');
  await expect(row('Usage')).toContainText('esc leaves it as it was');

  await page.keyboard.press('Shift+U');
  await expect(row('Usage').getByRole('alert')).toHaveText(
    `Add ${process.platform === 'darwin' ? `⌘ or ⌃` : 'Ctrl'}. Otherwise you could not type it any more.`
  );
  await page.keyboard.press('Control+Q');
  await expect(row('Usage').getByRole('alert')).toHaveText(
    `${keys('⌘Q')} is needed by the system.`
  );
  await page.keyboard.press('Control+B');
  await expect(row('Usage').getByRole('alert')).toHaveText(
    `${keys('⌘B')} is Show or hide the sidebar.`
  );
  await row('Usage').getByRole('button', { name: 'Use it here' }).click();
  await expect(keysOf('Usage')).toHaveText(`${keys('⌘B')}`);
  await expect(keysOf('Show or hide the sidebar')).toHaveText('None');
  expect(await saved(mac)).toEqual({
    usage: 'CmdOrCtrl+B',
    'toggle-sidebar': null,
  });
  await expect.poll(() => menuKeys('Usage…')).toBe('CmdOrCtrl+B');
  await expect.poll(() => menuKeys('Toggle Sidebar')).toBe('');

  // A key for a command that has no place in the menu bar yet.
  await keysOf('Pin').click();
  await page.keyboard.press('Control+Shift+P');
  await expect(keysOf('Pin')).toHaveText(`${keys('⇧⌘P')}`);
  await expect.poll(() => menuKeys('Pin')).toBe('Shift+CmdOrCtrl+P');

  // Esc leaves it, ⌫ takes the key away.
  await keysOf('Search').click();
  await page.keyboard.press('Escape');
  await expect(keysOf('Search')).toHaveText(`${keys('⌘K')}`);
  await expect(panel()).toBeVisible();
  await keysOf('Search').click();
  await page.keyboard.press('Backspace');
  await expect(keysOf('Search')).toHaveText('None');

  await row('Usage').getByRole('button', { name: 'Reset' }).click();
  await expect(keysOf('Usage')).toHaveText(`${keys('⌘U')}`);
  await panel().getByRole('button', { name: 'Reset all' }).click();
  await expect(keysOf('Search')).toHaveText(`${keys('⌘K')}`);
  await expect(keysOf('Show or hide the sidebar')).toHaveText(`${keys('⌘B')}`);
  expect(await saved(mac)).toEqual({});
});

test('takes over keys that an agent changed, without a restart', async () => {
  await open();
  await expect(keysOf('Usage')).toHaveText(`${keys('⌘U')}`);
  await mac.call('PATCH', 'machine', {
    shortcuts: { at: Date.now() + 1, keys: { usage: 'CmdOrCtrl+9' } },
  });
  await expect(keysOf('Usage')).toHaveText(`${keys('⌘9')}`);
  await expect.poll(() => menuKeys('Usage…')).toBe('CmdOrCtrl+9');
});

test('finds commands by name', async () => {
  await open();
  await panel().getByLabel('Search commands').fill('find');
  await expect(panel().getByRole('button', { name: /^Keys of / })).toHaveText([
    `${keys('⌘F')}`,
    `${keys('⌘G')}`,
    `${keys('⇧⌘G')}`,
  ]);
});

test('gives the newest keys to every machine', async () => {
  const linux = new Harness('linux-box');
  others.push(linux);
  await linux.startService();
  await linux.call('PATCH', 'machine', {
    shortcuts: { at: Date.now() + 60_000, keys: { usage: 'CmdOrCtrl+9' } },
  });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await addMachine(page, linux, false);
  await expect.poll(() => saved(mac)).toEqual({ usage: 'CmdOrCtrl+9' });
  await expect.poll(() => menuKeys('Usage…')).toBe('CmdOrCtrl+9');
  await panel().getByRole('button', { name: 'Shortcuts', exact: true }).click();
  await expect(keysOf('Usage')).toHaveText(`${keys('⌘9')}`);
  await expect(panel()).toContainText('Saved at once, on every machine.');
});
