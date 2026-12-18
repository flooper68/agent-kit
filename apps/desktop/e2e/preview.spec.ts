import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Thread } from '@agent-kit/protocol';
import { addMachine, Harness } from './harness.ts';

// Pictures and videos that a conversation shows itself.

let mac: Harness;
let page: Page;

test.beforeEach(async () => {
  mac = new Harness('studio-mac');
  await mac.startService();
  ({ page } = await mac.openApp());
});
test.afterEach(() => mac.close());

const log = () => page.getByRole('log');
const preview = () => page.getByRole('dialog');
const small = (name: string) =>
  log().getByRole('button', { name, exact: true });
const button = (name: string) =>
  preview().getByRole('button', { name, exact: true });

const drawing = (width: number, height: number, colour: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${colour}"/></svg>`;
const clip = join(import.meta.dirname, 'files/clip.mp4');

/** A thread in a folder with pictures, whose agent says these lines. */
const talk = async (h: Harness, ...lines: string[]) => {
  const folder = join(h.folder, 'shop');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'before.svg'), drawing(600, 400, '#7c9cbf'));
  writeFileSync(join(folder, 'tall page.svg'), drawing(2400, 6000, '#a3b899'));
  writeFileSync(join(folder, 'broken.png'), 'no picture');
  writeFileSync(join(folder, 'huge.png'), Buffer.alloc(25_000_001));
  writeFileSync(join(folder, 'clip.mp4'), readFileSync(clip));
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

test('shows the pictures of a reply, small and large', async () => {
  const outside: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('example.com')) outside.push(request.url());
  });
  await talk(
    mac,
    '![Before](before.svg) ![After](tall%20page.svg) ![Lost](lost.png) ![Broken](broken.png) ![Huge](huge.png) ![A badge](https://example.com/badge.png) and [the old one](before.svg).'
  );
  await expect(small('Before').locator('img')).toHaveJSProperty(
    'naturalWidth',
    600
  );
  await expect(log()).toContainText('lost.png is no longer on studio-mac.');
  await expect(log()).toContainText('broken.png cannot be shown here.');
  await expect(log().getByRole('link')).toHaveText([
    'Huge',
    'A badge',
    'the old one',
  ]);
  expect(outside).toEqual([]);

  // With the keyboard, and back to the same place.
  await small('Before').focus();
  await page.keyboard.press('Enter');
  await expect(preview()).toContainText('before.svg');
  await expect(preview()).toContainText('1 of 2');
  await expect(button('Show in real size')).toBeDisabled();
  await expect(button('Previous')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(preview()).toContainText('tall page.svg');
  await expect(button('Next')).toHaveCount(0);
  const image = preview().getByRole('img');
  await expect(image).toBeVisible();
  const place = preview().locator('.place');
  const inside = async () =>
    (await image.boundingBox())!.height <= (await place.boundingBox())!.height;
  expect(await inside()).toBe(true);
  await button('Show in real size').click();
  await expect(button('Show all of it')).toBeVisible();
  expect((await image.boundingBox())!.width).toBe(2400);
  await button('Show all of it').click();
  await expect.poll(inside).toBe(true);
  await page.keyboard.press('ArrowLeft');
  await expect(preview()).toContainText('before.svg');
  await page.keyboard.press('Escape');
  await expect(preview()).toHaveCount(0);
  await expect(small('Before')).toBeFocused();

  // A link to one shows it too, alone. A click anywhere on the overlay beside the image closes it.
  await log().getByRole('link', { name: 'the old one' }).click();
  await expect(preview()).toContainText('before.svg');
  await expect(preview()).not.toContainText(' of ');
  const solo = preview().getByRole('img');
  await expect(solo).toBeVisible();
  const imgBox = (await solo.boundingBox())!;
  const placeBox = (await place.boundingBox())!;
  await page.mouse.click(
    Math.max(placeBox.x + 80, imgBox.x - 24),
    imgBox.y + imgBox.height / 2
  );
  await expect(preview()).toHaveCount(0);
});

test('shows attached pictures and plays a video', async () => {
  await talk(mac, 'one');
  await page.locator('input[type=file]').setInputFiles([
    {
      name: 'shelf.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from(drawing(300, 200, '#c98')),
    },
    { name: 'clip.mp4', mimeType: 'video/mp4', buffer: readFileSync(clip) },
  ]);
  const chip = page
    .locator('.attached')
    .getByRole('button', { name: 'shelf.svg', exact: true });
  await chip.click();
  await expect(preview()).toContainText('1 of 2');
  await expect(preview().getByRole('img')).toBeVisible();
  // Esc closes only this, and what is written stays.
  await page.keyboard.press('Escape');
  await expect(preview()).toHaveCount(0);
  await expect(chip).toBeFocused();
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  await small('clip.mp4').click();
  const video = preview().locator('video');
  await expect(video).toHaveJSProperty('videoWidth', 320);
  await expect(video).toHaveJSProperty('paused', true);
  await page.keyboard.press('Space');
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0);
  await page.keyboard.press('ArrowLeft');
  await expect(preview()).toContainText('shelf.svg');
  await button('Close').click();
  await expect(preview()).toHaveCount(0);
});

test('shows pictures of another machine, also after it was away', async () => {
  const linux = new Harness('linux-box');
  try {
    await linux.startService();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await addMachine(page, linux, false);
    await button('Close').click();
    const folder = await talk(linux, '![Before](before.svg) and `./clip.mp4`');
    await small('Before').click();
    await expect(preview()).toContainText('on linux-box');
    await expect(preview().getByRole('img')).toBeVisible();
    await page.keyboard.press('Escape');

    const video = log().getByRole('link', { name: './clip.mp4' });
    await linux.stopService();
    await video.click();
    const alert = preview().getByRole('alert');
    await expect(alert).toContainText('linux-box does not answer.');
    await expect(button('Open')).toHaveCount(0);
    await linux.startService();
    await button('Try again').click();
    await expect(preview().locator('video')).toBeVisible();
    await button('Close').click();

    rmSync(join(folder, 'clip.mp4'));
    await video.click();
    await expect(alert).toHaveText('clip.mp4 is no longer on linux-box.');
    await button('Close').click();

    // An older service knows no such address.
    await page.route('**/file?path=*', (route) =>
      route.fulfill({ status: 404, json: { error: 'Not found' } })
    );
    await video.click();
    await expect(alert).toHaveText(
      'Update Agent Kit on linux-box to open its files.'
    );
  } finally {
    await linux.close();
  }
});
