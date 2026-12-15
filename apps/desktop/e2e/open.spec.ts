import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import type { Thread } from '@agent-kit/protocol';
import { addMachine, Harness } from './harness.ts';

// Files that a conversation names open in their own programs. No program starts
// here: the test only looks which one would.

let mac: Harness;
let page: Page;
let app: ElectronApplication;

test.beforeEach(async () => {
  mac = new Harness('studio-mac');
  await mac.startService();
  ({ page, app } = await mac.openApp());
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openPath = (path) => {
      opened.push(`open ${path}`);
      return Promise.resolve('');
    };
    shell.showItemInFolder = (path) => void opened.push(`show ${path}`);
    shell.openExternal = (url) => {
      opened.push(`web ${url}`);
      return Promise.resolve();
    };
  });
});
test.afterEach(() => mac.close());

const opened = () =>
  app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
const log = () => page.getByRole('log');
const link = (name: string) => log().getByRole('link', { name, exact: true });

/** A thread in a folder with some files, whose agent says these lines. */
const talk = async (h: Harness, ...lines: string[]) => {
  const folder = join(h.folder, 'shop');
  mkdirSync(join(folder, 'src'), { recursive: true });
  writeFileSync(join(folder, 'src/list.ts'), 'export {};\n');
  writeFileSync(join(folder, 'my notes.md'), '# Notes\n');
  writeFileSync(join(folder, 'setup.command'), 'echo\n');
  chmodSync(join(folder, 'setup.command'), 0o755);
  await h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    title: 'Shop',
    folder,
    message: { text: lines.join('\n') },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Shop/ })
    .first()
    .click();
  return folder;
};

test('opens the files that a reply names', async () => {
  const folder = await talk(
    mac,
    'I changed `src/list.ts:12`, see [the notes](my%20notes.md), [`src`](src) and [the site](https://example.com/a).',
    'Then run `npm run build` or `setup.command`, in [a link](./setup.command). Not [this](javascript:alert(1)).',
    'The old `src/gone.ts` is away.'
  );
  await expect(log().getByRole('link')).toHaveText([
    'src/list.ts:12',
    'the notes',
    'src',
    'the site',
    'a link',
    'src/gone.ts',
  ]);

  await link('src/list.ts:12').hover();
  const tip = page.getByTestId('tip');
  await expect(tip).toHaveText(join(folder, 'src/list.ts'));
  await link('src/list.ts:12').click();
  await link('the notes').focus();
  await page.keyboard.press('Enter');
  await link('src').click();
  // It would run something, so it is only shown.
  await link('a link').click();
  // A link that leads nowhere looks like the text around it.
  const nowhere = log().getByText('this', { exact: true });
  expect(await nowhere.evaluate((el) => el.tagName)).toBe('SPAN');
  expect(
    await nowhere.evaluate(
      (el) =>
        getComputedStyle(el).color === getComputedStyle(el.parentElement!).color
    )
  ).toBe(true);
  await nowhere.click();
  await expect
    .poll(opened)
    .toEqual([
      `open ${join(folder, 'src/list.ts')}`,
      `open ${join(folder, 'my notes.md')}`,
      `open ${join(folder, 'src')}`,
      `show ${join(folder, 'setup.command')}`,
    ]);
  await expect(page.getByRole('alert')).toHaveCount(0);

  await link('src/gone.ts').click();
  await expect(page.getByRole('alert')).toHaveText(
    `There is no file ${join(folder, 'src/gone.ts')} on studio-mac.`
  );
  expect(await opened()).toHaveLength(4);
  await page.getByLabel('Message', { exact: true }).fill('a');
  await expect(page.getByRole('alert')).toHaveCount(0);

  // The last one: the test waits for the page, which never goes there.
  await link('the site').click({ noWaitAfter: true });
  await expect
    .poll(async () => (await opened()).at(-1))
    .toBe('web https://example.com/a');
});

test('opens the file of a tool, also in a helper', async () => {
  const folder = await talk(mac, 'edit src/list.ts', 'helper Look around');
  await log().getByRole('button', { name: 'Edited src/list.ts' }).click();
  await expect(log().locator('.details h4')).toHaveText([
    'File',
    'Replaced',
    'With',
  ]);
  await link('src/list.ts').click();
  await expect.poll(opened).toEqual([`open ${join(folder, 'src/list.ts')}`]);

  await log().getByRole('button', { name: 'Look around' }).click();
  await log().getByRole('button', { name: /^Read/ }).click();
  await expect(log().locator('.details h4').first()).toHaveText('File');
  await log().locator('.details').getByRole('link').click();
  // There is no composer that could say it.
  await expect(page.getByText(/^There is no file /)).toBeVisible();
});

test('opens a copy of an attached file', async () => {
  await talk(mac, 'one');
  await page.locator('input[type=file]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('One line.\n'),
  });
  const chip = (where = page.locator('.attached')) =>
    where.getByRole('button', { name: 'notes.txt', exact: true });
  await chip().click();
  await expect.poll(opened).toHaveLength(1);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await chip(log()).click();
  await expect.poll(opened).toHaveLength(2);
  for (const line of await opened()) {
    const path = line.slice('open '.length);
    expect(basename(path)).toBe('notes.txt');
    expect(path).not.toContain('/attachments/');
    expect(readFileSync(path, 'utf8')).toBe('One line.\n');
    expect(statSync(path).mode & 0o777).toBe(0o400);
  }
});

test('copies a file from another machine', async () => {
  const linux = new Harness('linux-box');
  try {
    await linux.startService();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await addMachine(page, linux, false);
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Close' })
      .click();
    const folder = await talk(
      linux,
      'I changed `src/list.ts` and [the setup](setup.command). See `./src` and `src/gone.ts`.'
    );
    await link('src/list.ts').hover();
    const tip = page.getByTestId('tip');
    await expect(tip).toContainText(join(folder, 'src/list.ts'));
    await expect(tip).toContainText('Opens a copy from linux-box');
    await link('src/list.ts').click();
    await expect.poll(opened).toHaveLength(1);
    await link('the setup').click();
    await expect.poll(opened).toHaveLength(2);
    const [list, setup] = (await opened()) as [string, string];
    expect(list).toMatch(/^open .*\/copies\/[\w-]+\/list\.ts$/);
    expect(readFileSync(list.slice(5), 'utf8')).toBe('export {};\n');
    expect(list).not.toContain(folder);
    expect(setup).toMatch(/^show .*\/setup\.command$/);
    expect(statSync(setup.slice(5)).mode & 0o111).toBe(0);

    const alert = page.getByRole('alert');
    await link('./src').click();
    await expect(alert).toHaveText(
      `${join(folder, 'src')} is a folder on linux-box. Only files can be opened from another machine.`
    );
    await link('src/gone.ts').click();
    await expect(alert).toHaveText(
      `There is no file ${join(folder, 'src/gone.ts')} on linux-box.`
    );

    // It answers late: a sign of it, and only one request.
    linux.sleep();
    await link('src/list.ts').click();
    await link('src/list.ts').click();
    await expect(link('src/list.ts')).toHaveAttribute('aria-busy', 'true');
    linux.wake();
    await expect.poll(opened).toHaveLength(3);
    await expect(link('src/list.ts')).toHaveAttribute('aria-busy', 'false');

    await linux.stopService();
    await link('src/list.ts').click();
    await expect(alert).toHaveText('linux-box does not answer.');
    expect(await opened()).toHaveLength(3);
  } finally {
    linux.wake();
    await linux.close();
  }
});
