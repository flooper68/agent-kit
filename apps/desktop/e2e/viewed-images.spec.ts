import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Harness } from './harness.ts';

// Collapsible "Viewed N images" thumbnail strip in the timeline, snapshot
// persistence across overwrite/unlink, collapse/expand, and Preview lightbox stepping.

let h: Harness;
let page: Page;
let dir: string;

// Clean synthetic SVG mockups for realistic light/dark screenshots with zero private data.
const cardSvg = (title: string, bg: string, accent: string, sub: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">
  <rect width="320" height="200" rx="12" fill="${bg}"/>
  <rect x="20" y="20" width="280" height="32" rx="6" fill="${accent}" opacity="0.18"/>
  <circle cx="38" cy="36" r="6" fill="${accent}"/>
  <text x="54" y="41" font-family="system-ui, sans-serif" font-size="14" font-weight="600" fill="${accent}">${title}</text>
  <rect x="20" y="68" width="280" height="112" rx="8" fill="${accent}" opacity="0.08" stroke="${accent}" stroke-opacity="0.25"/>
  <text x="34" y="102" font-family="system-ui, sans-serif" font-size="13" fill="${accent}" opacity="0.85">${sub}</text>
  <rect x="34" y="120" width="160" height="10" rx="5" fill="${accent}" opacity="0.25"/>
  <rect x="34" y="140" width="110" height="10" rx="5" fill="${accent}" opacity="0.18"/>
</svg>`;

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ak-viewed-images-'));
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});

test.afterEach(async () => {
  await h.close();
  rmSync(dir, { recursive: true, force: true });
});

const shot = async (name: string) => {
  if (!process.env.SHOTS) return;
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(350);
    await page.screenshot({
      path: `${process.env.SHOTS}/${name}-${theme}.png`,
    });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

test('groups consecutive viewed images into a collapsible strip with snapshot persistence and lightbox stepping', async () => {
  const s1 = join(dir, 'header-before.svg');
  const s2 = join(dir, 'header-after.svg');
  const s3 = join(dir, 'sidebar-compact.svg');
  const s4 = join(dir, 'modal-dark.svg');
  const scratch = join(dir, 'scratch-check.svg');
  writeFileSync(
    s1,
    cardSvg('Header · Before', '#f8fafc', '#2563eb', 'Initial toolbar spacing')
  );
  writeFileSync(
    s2,
    cardSvg('Header · After', '#eff6ff', '#1d4ed8', 'Aligned action buttons')
  );
  writeFileSync(
    s3,
    cardSvg('Sidebar · Compact', '#f0fdf4', '#15803d', 'Compact footer layout')
  );
  writeFileSync(
    s4,
    cardSvg('Settings · Dark', '#0f172a', '#38bdf8', 'Changelog contrast pass')
  );
  writeFileSync(
    scratch,
    cardSvg('Scratch · Pass 1', '#fefce8', '#ca8a04', 'Before cleanup')
  );

  const thread = (await h.call('POST', 'threads', {
    agent: 'fake',
    folder: dir,
    title: 'Visual polish pass',
  })) as { id: string };

  // Turn 1: agent views 1 scratch image, then we delete the scratch file to verify snapshot survival.
  await h.call('POST', `threads/${thread.id}/messages`, {
    text: [
      `tool Read ${JSON.stringify({ file_path: scratch })}`,
      'Checked the initial scratch screenshot.',
    ].join('\n'),
  });
  await expect
    .poll(async () => {
      const t = (await h.call('GET', `threads/${thread.id}`)) as {
        status: string;
      };
      return t.status;
    })
    .toBe('idle');
  // Wait for the snapshot to be written, then delete the original scratch file.
  await expect
    .poll(async () => {
      const { items: list } = (await h.call(
        'GET',
        `threads/${thread.id}/items`
      )) as {
        items: { content: { kind: string; images?: unknown[] } }[];
      };
      return list.some(
        (i) => i.content.kind === 'tool' && (i.content.images?.length ?? 0) > 0
      );
    })
    .toBe(true);
  rmSync(scratch);

  // Turn 2: agent views 4 images consecutively.
  await h.call('POST', `threads/${thread.id}/messages`, {
    text: [
      `tool Read ${JSON.stringify({ file_path: s1 })}`,
      `tool Read ${JSON.stringify({ file_path: s2 })}`,
      `tool Read ${JSON.stringify({ file_path: s3 })}`,
      `tool Read ${JSON.stringify({ file_path: s4 })}`,
      'All four screenshots look balanced in light and dark mode.',
    ].join('\n'),
  });
  await expect
    .poll(async () => {
      const t = (await h.call('GET', `threads/${thread.id}`)) as {
        status: string;
      };
      return t.status;
    })
    .toBe('idle');

  // Open the thread in the desktop app.
  await page
    .getByRole('button', { name: 'Visual polish pass', exact: true })
    .click();

  const oneToggle = page.getByRole('button', { name: 'Viewed 1 image' });
  const fourToggle = page.getByRole('button', { name: 'Viewed 4 images' });
  await expect(oneToggle).toBeVisible();
  await expect(oneToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(fourToggle).toBeVisible();
  await expect(fourToggle).toHaveAttribute('aria-expanded', 'true');

  // All 5 thumbnails render (including the deleted scratch file via its snapshot).
  const tiles = page.locator('.viewed-tile img');
  await expect(tiles).toHaveCount(5);
  await expect
    .poll(async () =>
      tiles.evaluateAll((imgs) =>
        imgs.every((img) => (img as HTMLImageElement).naturalWidth > 0)
      )
    )
    .toBe(true);
  await shot('viewed-images');

  // Clicking the first thumbnail of the 4-image strip opens Preview lightbox at 1 of 4.
  await page.getByRole('button', { name: 'header-before.svg' }).click();
  const preview = page.locator('.preview');
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('1 of 4');
  await page.keyboard.press('ArrowRight');
  await expect(preview).toContainText('2 of 4');
  await expect(preview).toContainText('header-after.svg');
  await shot('viewed-images-lightbox');
  await page.keyboard.press('Escape');
  await expect(preview).toBeHidden();

  // Collapsing hides the strip; expanding restores it.
  await fourToggle.click();
  await expect(fourToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.viewed-tile img')).toHaveCount(1);
  await fourToggle.click();
  await expect(fourToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.viewed-tile img')).toHaveCount(5);
});
