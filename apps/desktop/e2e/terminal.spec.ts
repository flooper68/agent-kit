import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// Integrated terminal drawer on a thread: real interactive shell, multiple tabs,
// side-by-side split view, and Cmd/Ctrl+J toggle. Invented project and names.

let h: Harness;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ app, page } = await h.openApp());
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

test('opens a terminal drawer, runs commands, splits panes, and keeps sessions across toggle', async () => {
  const work = join(h.folder, 'garden');
  mkdirSync(work);
  const created = await h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    folder: work,
    title: 'Fix the parser',
    message: { text: 'Checked the lexer.' },
  });

  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(1180, 780)
  );
  await page
    .getByRole('button', { name: 'Fix the parser', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Fix the parser' })
  ).toBeVisible();

  // Open via the header terminal button.
  await page.getByRole('button', { name: 'Show terminal' }).click();
  const drawer = page.getByRole('region', { name: 'Terminal' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('tab')).toHaveCount(1);

  // Set an invented prompt so public screenshots contain zero real host/user names.
  const firstPane = drawer.locator('.terminal-pane').first();
  await firstPane.click();
  await page.keyboard.type(
    'PS1="studio@studio-mac:~/garden$ " && clear && echo "Parser tests: 12 passed"'
  );
  await page.keyboard.press('Enter');
  await expect(firstPane).toContainText('Parser tests: 12 passed', {
    timeout: 10_000,
  });
  await shot('terminal-open');

  // Split opens a second side-by-side terminal pane.
  await drawer.getByRole('button', { name: 'Split terminal' }).click();
  await expect(drawer.getByRole('tab')).toHaveCount(2);
  await expect(drawer.locator('.terminal-pane')).toHaveCount(2);
  const secondPane = drawer.locator('.terminal-pane').nth(1);
  await secondPane.click();
  await page.keyboard.type(
    'PS1="studio@studio-mac:~/garden$ " && clear && echo "Watching build..."'
  );
  await page.keyboard.press('Enter');
  await expect(secondPane).toContainText('Watching build...', {
    timeout: 10_000,
  });
  await shot('terminal-split');

  // Pressing Ctrl+J (Cmd+J on macOS) while xterm is focused closes the drawer cleanly.
  await page.keyboard.press('ControlOrMeta+j');
  await expect(drawer).toBeHidden();

  // Reopening via the Toggle Terminal menu command preserves running shells.
  const toggleMenu = () =>
    app.evaluate(({ Menu }) => {
      const view = Menu.getApplicationMenu()?.items.find(
        (i) => i.label === 'View'
      );
      const item = view?.submenu?.items.find(
        (i) => i.label === 'Toggle Terminal'
      );
      item?.click(undefined as never, undefined as never, undefined as never);
    });
  await toggleMenu();
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('.terminal-pane').first()).toContainText(
    'Parser tests: 12 passed',
    { timeout: 10_000 }
  );

  // Exiting a shell shows the exit status and Restart brings a fresh shell back.
  await drawer.locator('.terminal-pane').first().click();
  await page.keyboard.type('exit 7');
  await page.keyboard.press('Enter');
  await expect(drawer).toContainText('Shell exited (7).', { timeout: 10_000 });
  await drawer.getByRole('button', { name: 'Restart' }).click();
  await expect(drawer.getByText('Shell exited')).toHaveCount(0);

  // Clear empties the terminal buffer.
  await drawer.getByRole('button', { name: 'Clear terminal' }).click();

  // Closing both tabs closes the drawer and ends the shells on the service.
  await drawer
    .getByRole('button', { name: /^Close Terminal/ })
    .first()
    .click();
  await expect(drawer.getByRole('tab')).toHaveCount(1);
  await drawer
    .getByRole('button', { name: /^Close Terminal/ })
    .first()
    .click();
  await expect(drawer).toBeHidden();

  const remaining = await h.call<{ terminals: unknown[] }>(
    'GET',
    `terminals?thread=${created.id}`
  );
  expect(remaining.terminals).toHaveLength(0);
});
