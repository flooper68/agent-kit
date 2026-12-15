import { expect, test, type Page } from '@playwright/test';
import { Harness } from './harness.ts';

// A diagram in a reply is drawn, also when it arrives slowly: each half-written
// part fails to draw, and the whole one must still be drawn.

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

const SHOTS = process.env.SHOTS;

test('draws a diagram in a reply', async () => {
  const reply = [
    'How a message reaches an agent:',
    '',
    '```mermaid',
    'flowchart LR',
    '  A[App] -->|message| S[Service]',
    '  S --> Q{Agent busy?}',
    '  Q -->|yes| W[Queue]',
    '  Q -->|no| T[Turn]',
    '  W --> T',
    '```',
    '',
    'And the cost: $c = n \\cdot t$.',
  ];
  await h.call('POST', 'threads', {
    agent: 'fake',
    title: 'Draw the path',
    folder: h.folder,
    permission: 'full',
    message: { text: `block 120 ${JSON.stringify(reply.join('\n'))}` },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Draw the path/ })
    .first()
    .click();
  const log = page.getByRole('log');
  const diagram = log.locator('svg[id^="mermaid"]');
  await expect(diagram).toHaveCount(1, { timeout: 15_000 });
  await expect(diagram).toContainText('Queue');
  await expect(log.locator('.md .katex')).toHaveCount(1);
  if (SHOTS)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${SHOTS}/diagram-${colorScheme}.png` });
    }
});
