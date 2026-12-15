import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { addMachine, Harness, COMPUTER } from './harness.ts';

// What goes wrong on each machine, the log, and a report without names.

let mac: Harness;
let linux: Harness;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  mac = new Harness('studio-mac', 'all');
  linux = new Harness('linux-box');
  await mac.startService();
  await linux.startService();
  ({ app, page } = await mac.openApp());
});
test.afterEach(async () => {
  await mac.close();
  await linux.close();
});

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

const panel = () => page.getByRole('dialog', { name: 'Settings' });
const button = (name: string) =>
  panel().getByRole('button', { name, exact: true });
const row = (name: string) =>
  panel().getByRole('list', { name: 'Machines' }).getByRole('listitem', {
    name,
  });

test('says what is wrong on each machine, shows the log, and a report without names', async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await addMachine(page, linux, false);

  // A log with words that must not get into a report.
  const home = join(mac.folder, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, 'service.log'),
    [
      '09:12:01 started, version 0.2.0',
      '09:40:00 turn failed: cannot open /home/test-person/secret-plans/notes.md',
      '09:41:00 turn completed',
    ].join('\n') + '\n'
  );
  // Ends without a word, and starts again.
  await mac.stopService('SIGKILL');
  await mac.startService();
  await mac.call('DELETE', 'providers/codex/account');
  await linux.stopService();

  await button('Diagnostics').click();
  await expect(row('linux-box')).toContainText(
    'The computer answers, Agent Kit does not run there.',
    { timeout: 20_000 }
  );
  await expect(row('linux-box')).toContainText('agent-kit service start');
  await expect(row('linux-box')).toContainText('Last seen today at');
  const studio = row('studio-mac');
  await expect(studio).toContainText(
    /It ended unexpectedly today at [\d:]+( [AP]M)? and runs again\./,
    { timeout: 20_000 }
  );
  await expect(studio).toContainText('Codex: not signed in.');
  const { version } = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  ) as { version: string };
  await expect(studio).toContainText(
    `This ${COMPUTER} · version ${version}, running since`
  );
  await expect(panel()).toContainText(
    `This app: version ${version} · protocol 4`
  );
  // Worst first.
  await expect(
    panel().getByRole('list', { name: 'Machines' }).getByRole('listitem')
  ).toHaveText([/^linux-box/, /^studio-mac/]);
  await shot('2-problems');

  await studio.getByRole('button', { name: 'Show log' }).click();
  await expect(panel()).toContainText('Log of studio-mac');
  await expect(panel()).toContainText(
    'The log can contain folder names and error texts.'
  );
  await expect(panel().getByLabel('Log of studio-mac')).toContainText(
    'secret-plans/notes.md'
  );
  await shot('3-log');
  await panel()
    .getByRole('heading')
    .getByRole('button', { name: 'Diagnostics' })
    .click();

  await button('Copy report').click();
  await expect(panel()).toContainText(
    'Nothing is sent anywhere. Names, folders, addresses, accounts and texts are not in it.'
  );
  const report = panel().getByLabel('Report');
  await expect(report).toContainText('Agent Kit report,');
  await expect(report).toContainText(`This ${COMPUTER}`);
  await expect(report).toContainText('Machine 2');
  await expect(report).toContainText('State: does not answer');
  await expect(report).toContainText(
    'State: ended unexpectedly, provider needs sign-in'
  );
  await expect(report).toContainText('ended unexpectedly');
  const text = (await report.textContent())!;
  for (const telling of [
    'studio-mac',
    'linux-box',
    'secret-plans',
    'test-person',
    '127.0.0.1',
    mac.folder,
  ])
    expect(text).not.toContain(telling);
  await shot('4-report');
  await button('Copy').click();
  await expect(button('Copied')).toBeVisible();
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(
    text
  );

  // Back to the list, and from a problem to where it is fixed.
  await panel()
    .getByRole('heading')
    .getByRole('button', { name: 'Diagnostics' })
    .click();
  await row('studio-mac')
    .getByRole('button', { name: 'Open Providers' })
    .click();
  await expect(
    panel().getByRole('heading', { name: 'Codex on studio-mac' })
  ).toBeVisible();

  // Back again, the problems are gone.
  await linux.startService();
  await button('Diagnostics').click();
  await expect(row('linux-box')).toContainText('Works', { timeout: 20_000 });
  await shot('1-works');
});
