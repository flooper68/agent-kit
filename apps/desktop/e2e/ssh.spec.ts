import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { PairingCode } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

/** Fake `ssh` executable for E2E that forwards `-L 127.0.0.1:<local>:127.0.0.1:<remote>`. */
const FAKE_SSH = `#!/usr/bin/env node
const net = require('node:net');
const args = process.argv.slice(2);
const lIdx = args.indexOf('-L');
const spec = lIdx >= 0 ? args[lIdx + 1] : '';
const parts = spec.split(':');
const localPort = Number(parts[1]);
const remotePort = Number(parts[3]);
const target = args[args.length - 1];
if (target === 'bad-ssh-host') {
  process.stderr.write('Permission denied (publickey).\\n');
  process.exit(255);
}
const server = net.createServer((client) => {
  const upstream = net.createConnection({ host: '127.0.0.1', port: remotePort });
  client.pipe(upstream);
  upstream.pipe(client);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
});
server.listen(localPort, '127.0.0.1');
process.on('SIGTERM', () => {
  server.close();
  process.exit(0);
});
`;

let local: Harness;
let remote: Harness;
let page: Page;

test.afterEach(async () => {
  await local?.close();
  await remote?.close();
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

test('connects a remote machine over SSH using ~/.ssh/config hosts, runs a thread, and removes it cleanly', async () => {
  local = new Harness('local-mac');
  remote = new Harness('remote-vps');
  await Promise.all([local.startService(), remote.startService()]);

  const sshConfig = join(local.folder, 'ssh-config');
  writeFileSync(
    sshConfig,
    [
      'Host dev-vps',
      '  HostName 192.0.2.20',
      '  User builder',
      '',
      'Host gpu-box',
      '  HostName 192.0.2.30',
      '  User researcher',
      '  Port 2222',
    ].join('\n')
  );
  const fakeSsh = join(local.folder, 'fake-ssh');
  writeFileSync(fakeSsh, FAKE_SSH, 'utf8');
  chmodSync(fakeSsh, 0o755);

  ({ page } = await local.openApp({
    AGENT_KIT_SSH_CONFIG: sshConfig,
    AGENT_KIT_SSH_BIN: fakeSsh,
  }));

  // Open Settings -> Machines -> Add a machine -> SSH.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Add a machine' }).click();
  await page.getByRole('radio', { name: 'SSH' }).click();

  // Discovered ~/.ssh/config hosts appear as quick-pick buttons.
  const hostGroup = page.getByRole('group', { name: 'SSH config hosts' });
  await expect(
    hostGroup.getByRole('button', { name: 'dev-vps' })
  ).toBeVisible();
  await expect(
    hostGroup.getByRole('button', { name: 'gpu-box' })
  ).toBeVisible();

  // Invalid service port reports an error on the Service port field.
  await page.getByLabel('SSH host').fill('bad-ssh-host');
  await page.getByLabel('Service port').fill('0');
  await page.getByLabel('One-time code').fill('AAAA-BBBB');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(
    page.getByText('The remote service port must be between 1 and 65535.')
  ).toBeVisible();

  // SSH auth failure surfaces a clear error on the SSH host field.
  const remotePort = new URL(remote.address).port;
  await page.getByLabel('Service port').fill(remotePort);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(
    page.getByText(/SSH authentication failed for bad-ssh-host/)
  ).toBeVisible();

  await hostGroup.getByRole('button', { name: 'dev-vps' }).click();
  await expect(page.getByLabel('SSH host')).toHaveValue('dev-vps');
  await page.getByLabel('One-time code').fill('');
  await shot('settings-add-machine-ssh');

  // Pair over the SSH tunnel using a real one-time pairing code from `remote`.
  const { code } = await remote.call<PairingCode>('POST', 'pairing');
  await page.getByLabel('One-time code').fill(code);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('remote-vps is added')).toBeVisible();
  await page.getByRole('button', { name: /Done|Not now/ }).click();

  // Switch to List view: shows the SSH machine Online with its SSH transport subtitle.
  await page.getByRole('radio', { name: 'List' }).click();
  await expect(
    page.getByText(new RegExp(`Via SSH \\(dev-vps:${remotePort}\\)`))
  ).toBeVisible();
  await expect(
    page.locator('li', { hasText: 'remote-vps' }).getByText('Online')
  ).toBeVisible();

  // Close Settings and start a thread on the remote SSH machine.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'New thread' }).click();
  await page.getByRole('button', { name: 'Machine', exact: true }).click();
  await page.getByRole('menuitem', { name: /remote-vps/ }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill('hello over ssh');
  await message.press('Enter');
  await expect(page.getByRole('log', { name: 'Conversation' })).toContainText(
    'hello over ssh'
  );

  // Remove the SSH machine cleanly in Settings.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Actions for remote-vps' }).click();
  await page.getByRole('menuitem', { name: 'Remove…' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByText(/Via SSH \(dev-vps/)).toHaveCount(0);
});
