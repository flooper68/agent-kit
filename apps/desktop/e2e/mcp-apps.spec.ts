import { expect, test, type Page } from '@playwright/test';
import { Harness } from './harness.ts';

let machine: Harness;
let page: Page;

test.afterEach(async () => {
  await machine?.close();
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

test('renders interactive MCP App in sandboxed iframe, handles postMessage tool calls, and toggles hide per MCP server', async () => {
  machine = new Harness('local-mac');
  await machine.startService();
  ({ page } = await machine.openApp());

  const composer = page.getByLabel('Message', { exact: true });
  await composer.fill('mcp-app demo-ui counter');
  await composer.press('Enter');

  // Sandboxed MCP App card renders for demo-ui/counter.
  const card = page.getByTestId('mcp-app-frame-demo-ui');
  await expect(card).toBeVisible();

  const iframe = card.locator('iframe');
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-forms');

  // Widget initializes via postMessage and receives structuredContent from the tool result.
  const frame = card.frameLocator('iframe');
  await expect(frame.locator('#title')).toHaveText('Live Counter');
  await expect(frame.locator('#value')).toHaveText('Count: 3');

  // Clicking inside the sandboxed iframe runs tools/call through the server-scoped bridge.
  await frame.getByRole('button', { name: 'Increment' }).click();
  await expect(frame.locator('#value')).toHaveText('Count: 4');

  await shot('thread-mcp-app');

  // Hide interactive apps for demo-ui from the widget header.
  await card
    .getByRole('button', { name: 'Hide interactive apps from demo-ui' })
    .click();
  await expect(card).toBeHidden();
  await expect(
    page.getByText('Interactive app from demo-ui hidden')
  ).toBeVisible();

  // Verify the per-MCP hide toggle is reflected in Settings -> Providers and can re-enable it.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Providers' }).click();
  const toggle = page.getByRole('switch', {
    name: 'Hide interactive apps from demo-ui',
  });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');

  await page.getByRole('button', { name: 'Close' }).click();
  await expect(card).toBeVisible();
  await expect(card.frameLocator('iframe').locator('#value')).toHaveText(
    'Count: 3'
  );
});
