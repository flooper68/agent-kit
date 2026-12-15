import { expect, test, type Page } from '@playwright/test';
import { Harness } from './harness.ts';

// Formulas in replies are drawn. What is not surely a formula stays text.

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const SHOTS = process.env.SHOTS;

test('draws formulas in a reply, and leaves prices, code and the person’s words', async () => {
  const lines = [
    'Let $x$ be the width, so that $x^2 = a$. It costs $5 and $10, and `$HOME` stays.',
    'The mean is \\[\\bar{x} = \\frac{1}{n} \\sum_{i=1}^{n} x_i\\]',
    'And a broken one: $\\frac{a$ here.',
  ];
  const { id } = await h.call<{ id: string }>('POST', 'threads', {
    agent: 'fake',
    title: 'Explain the mean',
    folder: h.folder,
    permission: 'full',
    message: { text: lines.join('\n') },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Explain the mean/ })
    .first()
    .click();
  const log = page.getByRole('log');
  await expect(log.locator('.katex-display')).toHaveCount(1);
  await expect(log.locator('.md .katex')).toHaveCount(3);
  await expect(
    log.locator('.md').getByText(/It costs \$5 and \$10, and/)
  ).toBeVisible();
  await expect(log.locator('.md code', { hasText: '$HOME' })).toBeVisible();
  // A mistake shows what was written.
  await expect(
    log.locator('.katex-error', { hasText: '\\frac{a' })
  ).toBeVisible();
  // The person's own message is as they wrote it.
  await expect(
    log.getByText('Let $x$ be the width', { exact: false }).first()
  ).toBeVisible();
  expect(id).toBeTruthy();
  if (SHOTS)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/1-formulas-${colorScheme}.png` });
    }
});
