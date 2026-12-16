import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Thread } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// Files that go with a message.

/** An image of one dot. */
const DOT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

let h: Harness;
let page: Page;
let app: ElectronApplication;

test.beforeEach(async () => {
  h = new Harness('studio-mac');
  await h.startService();
  ({ page, app } = await h.openApp());
  await page.getByRole('button', { name: 'New thread' }).click();
});
test.afterEach(() => h.close());

const message = () => page.getByLabel('Message', { exact: true });
const button = (name: string) =>
  page.getByRole('button', { name, exact: true });
const file = (name: string, mimeType = 'text/plain', text = 'One line.\n') => ({
  name,
  mimeType,
  buffer: mimeType === 'image/png' ? DOT : Buffer.from(text),
});
const choose = (...files: ReturnType<typeof file>[]) =>
  page.locator('input[type=file]').setInputFiles(files);
const chips = (where = page.locator('.attached')) =>
  where.locator('.file-chip');
const log = () => page.getByRole('log');

test('attaches files of any kind, and the agent gets their paths', async () => {
  await choose(
    file('notes.txt'),
    file('dot.png', 'image/png'),
    file('measurements-of-december.csv', 'text/csv'),
    file('stops.mov', 'video/quicktime'),
    // It only says that it is an image.
    file('scan.heic', 'image/heic')
  );
  await expect(chips()).toHaveText([
    'notes.txt1 KB',
    'measurements…cember.csv1 KB',
    'stops.mov1 KB',
    'scan.heic1 KB',
  ]);
  await expect(page.getByAltText('dot.png')).toBeVisible();
  await chips().nth(1).getByText('measurements').hover();
  await expect(page.getByTestId('tip')).toHaveText(
    'measurements-of-december.csv'
  );

  await button('Remove stops.mov').click();
  await expect(chips()).toHaveCount(3);
  await expect(message()).toBeFocused();

  await page.keyboard.type('Read them');
  await message().press('Enter');
  await expect(chips()).toHaveCount(0);
  await expect(chips(log())).toHaveText([
    'notes.txt1 KB',
    'measurements…cember.csv1 KB',
    'scan.heic1 KB',
  ]);
  await expect(log().getByAltText('dot.png')).toBeVisible();
  await expect(log()).toContainText('I see 1 image(s).');
  await expect(log()).toContainText(/attachments\/[\w-]+\/notes\.txt/);
});

test('sends files without words', async () => {
  await choose(file('notes.txt'));
  await expect(chips()).toHaveCount(1);
  await button('Send').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('notes.txt');
  await expect(chips(log())).toHaveCount(1);
  // Nothing to copy.
  await expect(button('Copy message')).toHaveCount(0);
});

test('says what cannot be attached, and takes the rest', async () => {
  const empty = (n: number) => file(`empty-${n}.txt`, 'text/plain', '');
  await choose(empty(1), file('notes.txt'), ...[2, 3, 4, 5].map(empty));
  await expect(page.getByRole('alert').locator('p')).toHaveText([
    'empty-1.txt is empty.',
    'empty-2.txt is empty.',
    'empty-3.txt is empty.',
    'and 2 more files.',
  ]);
  await expect(chips()).toHaveText(['notes.txt1 KB']);
  await message().fill('a');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('shows a file on its way, and lets go of it', async () => {
  let go = () => {};
  const held = new Promise<void>((resolve) => (go = resolve));
  await page.route('**/api/v1/files', async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await choose(
    file('large.zip'),
    file('notes.txt'),
    file('dot.png', 'image/png')
  );
  await expect(chips()).toHaveText(['large.zip1 KB', 'notes.txt1 KB']);
  await message().fill('Read them');
  await expect(button('Send')).toBeDisabled();
  await button('Remove large.zip').click();
  await expect(chips()).toHaveText(['notes.txt1 KB']);
  go();
  await expect(button('Send')).toBeEnabled();
  await expect(chips()).toHaveText(['notes.txt1 KB']);
  await expect(page.getByAltText('dot.png')).toBeVisible();
});

test('says that an older service takes only images', async () => {
  await page.route('**/api/v1/files', (route) =>
    route.fulfill({
      status: 400,
      json: {
        error: 'Only PNG, JPEG, GIF and WebP images can be sent.',
      },
    })
  );
  await choose(file('notes.txt'));
  await expect(page.getByRole('alert')).toHaveText(
    'Update Agent Kit on studio-mac to attach files that are no images.'
  );
  await expect(chips()).toHaveCount(0);
});

/** As a person does it, with what is on the disk. */
const drop = async (
  paths: string[],
  look: () => Promise<void> = () => Promise.resolve()
) => {
  const { x, y, width, height } = (await message().boundingBox())!;
  const session = await page.context().newCDPSession(page);
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
    if (type === 'drop') await look();
    await session.send('Input.dispatchDragEvent', {
      type,
      x: x + width / 2,
      y: y + height / 2,
      data: { items: [], files: paths, dragOperationsMask: 1 },
    });
  }
};
const place = (...parts: string[]) => {
  const path = join(h.folder, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
};

test('takes dropped files, and writes the path of a folder', async () => {
  const data = place('data', '2026');
  const spaced = place('my data');
  const notes = join(h.folder, 'notes.txt');
  writeFileSync(notes, 'One line.\n');
  await message().fill('Compare with');
  await message().press('Home');
  await drop([notes, data, spaced], async () => {
    await expect(page.getByText('Drop files here')).toBeVisible();
  });
  await expect(page.getByText('Drop files here')).toHaveCount(0);
  await expect(chips()).toHaveText(['notes.txt1 KB']);
  await expect(message()).toHaveValue(`${data} \`${spaced}\` Compare with`);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('writes the path of a folder that was chosen', async () => {
  const folder = place('work', 'parser');
  const other = place('work', 'other');
  await h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    folder,
    message: { text: 'Fix it' },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Fix it/ })
    .first()
    .click();
  await message().fill('Compare  please');
  for (let i = 0; i < ' please'.length; i++)
    await page.keyboard.press('ArrowLeft');
  await button('Attach').focus();
  await page.keyboard.press('Enter');
  const items = page.getByRole('menuitem');
  await expect(items).toHaveText(['Files…', 'Folder…']);
  await page.keyboard.press('Escape');
  await expect(items).toHaveCount(0);
  await expect(message()).toBeFocused();

  await button('Attach').click();
  await items.filter({ hasText: 'Folder…' }).click();
  const dialog = page.getByRole('dialog');
  // It begins beside the folder of the thread.
  await expect(dialog.getByText('other', { exact: true })).toBeVisible();
  await page.keyboard.type('other/');
  await expect(dialog.getByText('There are no folders')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(message()).toBeFocused();
  await page.keyboard.type('now');
  await expect(message()).toHaveValue(`Compare ${other} now please`);
});

test('begins in the home folder for a thread without a folder', async () => {
  await h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    message: { text: 'Anywhere' },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Anywhere/ })
    .first()
    .click();
  await button('Attach').click();
  await page.getByRole('menuitem').filter({ hasText: 'Folder…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('combobox', { name: 'Folder' })).toHaveValue(
    '~/'
  );
  await expect(dialog.getByRole('listbox')).toBeVisible();
  await expect(dialog.getByText(/^t_/)).toHaveCount(0);
});

test('keeps the files of a message that waits', async () => {
  const thread = await h.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    message: { text: 'wait 60000' },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^wait 60000/ })
    .first()
    .click();
  expect(thread.id).toBeTruthy();
  await choose(file('notes.txt'));
  await expect(chips()).toHaveCount(1);
  await message().press('ControlOrMeta+Enter');
  const line = page.getByLabel('Queued messages').getByRole('listitem');
  await expect(line).toContainText('notes.txt');
  await line.hover();
  await line.getByRole('button', { name: /^Edit/ }).click();
  await expect(chips()).toHaveText(['notes.txt1 KB']);
});

/** As a person does it, from the clipboard of the computer. */
const paste = async (text: string) => {
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), text);
  await message().press('ControlOrMeta+v');
};
const LOG = 'Something happened here.\n'.repeat(412);

test('makes a file of a long paste, and a text of it again', async () => {
  await paste('a'.repeat(10_000));
  await expect(message()).toHaveValue('a'.repeat(10_000));
  await expect(chips()).toHaveCount(0);

  await message().fill('Why does this stop?');
  for (let i = 0; i < 'stop?'.length; i++)
    await page.keyboard.press('ArrowLeft');
  await paste(LOG);
  await expect(chips()).toHaveText(['pasted-text.txt412 lines']);
  await expect(message()).toHaveValue('Why does this stop?');
  await paste('b'.repeat(10_001));
  await expect(chips()).toHaveText([
    'pasted-text.txt412 lines',
    'pasted-text-2.txt1 line',
  ]);

  // Also after a restart.
  await h.closeApp();
  ({ page, app } = await h.openApp());
  await page.getByRole('button', { name: 'New thread' }).click();
  await expect(chips()).toHaveCount(2);
  await message().press('Home');
  for (let i = 0; i < 'Why '.length; i++)
    await page.keyboard.press('ArrowRight');
  await button('Put pasted-text-2.txt into the message').hover();
  await expect(page.getByTestId('tip')).toHaveText('Put into the message');
  await button('Put pasted-text-2.txt into the message').click();
  await expect(chips()).toHaveText(['pasted-text.txt412 lines']);
  await expect(message()).toBeFocused();
  await page.keyboard.type('! ');
  await expect(message()).toHaveValue(
    `Why ${'b'.repeat(10_001)}! does this stop?`
  );

  await message().fill('Why does this stop?');
  await message().press('Enter');
  await expect(chips(log())).toHaveText(['pasted-text.txt10 KB']);
  await expect(log()).toContainText(/attachments\/[\w-]+\/pasted-text\.txt/);
});

test('keeps a long paste that cannot be stored', async () => {
  let answer = 'There is no space left on studio-mac.';
  await page.route('**/api/v1/files', (route) =>
    route.fulfill({ status: 400, json: { error: answer } })
  );
  await message().fill('Look: ');
  await paste(LOG);
  await expect(page.getByRole('alert')).toHaveText(answer);
  await expect(message()).toHaveValue(`Look: ${LOG}`);
  await expect(chips()).toHaveCount(0);

  // An older service takes only images.
  answer = 'Only PNG, JPEG, GIF and WebP images can be sent.';
  await message().fill('Look: ');
  await paste(LOG);
  await expect(message()).toHaveValue(`Look: ${LOG}`);
  await expect(page.getByRole('alert')).toHaveCount(0);

  // Without its machine there is nowhere to store it.
  await message().fill('Look: ');
  await h.stopService();
  await expect(button('Attach')).toBeDisabled({ timeout: 15_000 });
  await paste(LOG);
  await expect(message()).toHaveValue(`Look: ${LOG}`);
});

test('ends a message with pictures above the composer', async () => {
  // Pictures large enough to grow the message after it is drawn.
  const picture = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    canvas.getContext('2d')!.fillRect(0, 0, 640, 480);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  const shot = (name: string) => ({
    name,
    mimeType: 'image/png',
    buffer: Buffer.from(picture, 'base64'),
  });
  await message().fill('One\nTwo\nThree\nFour\nFive\nSix\nSeven\nEight');
  await message().press('Enter');
  await expect(log()).toContainText('Eight');
  await choose(shot('one.png'), shot('two.png'), shot('three.png'));
  await expect(page.locator('.attached img')).toHaveCount(3);
  await message().press('Enter');

  const last = log().locator('.small-shot').last();
  await expect(last.locator('img')).toHaveJSProperty('naturalWidth', 640);
  const composer = page.locator('.composer');
  await expect
    .poll(async () => {
      const shot = (await last.boundingBox())!;
      return shot.y + shot.height <= (await composer.boundingBox())!.y;
    })
    .toBe(true);
  await expect(button('Latest')).toHaveCount(0);
});
