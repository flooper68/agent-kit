import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import type { PairingCode } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

let local: Harness;
let remote: Harness;
let upstream: Server;
let page: Page;

test.afterEach(async () => {
  await local?.close();
  await remote?.close();
  if (upstream) {
    await new Promise<void>((resolve) => {
      upstream.closeAllConnections();
      upstream.close(() => resolve());
    });
  }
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

test('forwards a remote thread port through the desktop tunnel, serves HTTP traffic, and cleans up on stop and settle', async () => {
  upstream = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
    res.end(`hello-from-forwarded-port:${req.url ?? '/'}`);
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, '127.0.0.1', resolve)
  );
  const upstreamPort = (upstream.address() as AddressInfo).port;

  local = new Harness('local-mac');
  remote = new Harness('remote-box');
  await Promise.all([local.startService(), remote.startService()]);
  ({ page } = await local.openApp());

  // Pair the remote machine.
  const { code } = await remote.call<PairingCode>('POST', 'pairing');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Add a machine' }).click();
  await page.getByLabel('Address').fill(remote.address);
  await page.getByLabel('One-time code').fill(code);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('remote-box')).toBeVisible();
  await page
    .getByRole('button', { name: 'Done' })
    .click()
    .catch(() => {});
  await page.keyboard.press('Escape');

  // Start a thread on remote-box so we exercise the full desktop TCP -> WS -> remote service tunnel.
  await page.getByRole('button', { name: 'New thread' }).click();
  await page.getByRole('button', { name: 'Machine', exact: true }).click();
  await page.getByRole('menuitem', { name: 'remote-box' }).click();
  const composer = page.getByLabel('Message', { exact: true });
  await composer.fill('Start a dev server');
  await composer.press('Enter');
  await expect(page.getByText('Worked for')).toBeVisible();

  // Open Thread menu -> Forward port…
  const mainActions = page
    .getByRole('main')
    .getByRole('button', { name: /^Actions for / });
  await mainActions.click();
  await page.getByRole('menuitem', { name: 'Forward port…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Forward a port' });
  await expect(dialog).toBeVisible();

  await dialog
    .getByRole('textbox', { name: 'Port' })
    .fill(String(upstreamPort));
  await dialog.getByRole('textbox', { name: 'Label' }).fill('Preview app');
  await dialog.getByRole('button', { name: 'Forward', exact: true }).click();

  // Active pill appears above the composer with a live localhost:<localPort> Open link.
  const region = page.getByRole('region', { name: 'Forwarded ports' });
  const pill = region.getByTestId(`port-forward-pill-${upstreamPort}`);
  await expect(pill).toBeVisible();
  await expect(pill).toContainText('Preview app');

  const openLink = pill.getByRole('link', { name: /Open Preview app/ });
  await expect(openLink).toBeVisible();
  const href = await openLink.getAttribute('href');
  expect(href).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

  // Verify real HTTP traffic passes through the Electron main TCP -> WS -> remote service tunnel!
  const res = await fetch(`${href}/check`);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe('hello-from-forwarded-port:/check');

  await shot('thread-port-forwards');

  // Stop forwarding from the pill.
  await pill
    .getByRole('button', { name: `Stop forwarding port ${upstreamPort}` })
    .click();
  await expect(region).toBeHidden();
  await expect(fetch(`${href}/check`)).rejects.toThrow();

  // Forward again, then settle the thread -> forward auto-cleans.
  await mainActions.click();
  await page.getByRole('menuitem', { name: 'Forward port…' }).click();
  const dialog2 = page.getByRole('dialog', { name: 'Forward a port' });
  await dialog2
    .getByRole('textbox', { name: 'Port' })
    .fill(String(upstreamPort));
  await dialog2.getByRole('textbox', { name: 'Label' }).fill('Docs site');
  await dialog2.getByRole('button', { name: 'Forward', exact: true }).click();
  await expect(region).toBeVisible();

  await mainActions.click();
  await page.getByRole('menuitem', { name: 'Settle' }).click();
  await expect(region).toBeHidden();
});
