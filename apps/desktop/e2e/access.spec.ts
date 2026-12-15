import { expect, test, type Page } from '@playwright/test';
import type { PairingCode, Paired } from '@agent-kit/protocol';
import { addMachine, Harness } from './harness.ts';

// Who may use each machine, and shutting one out.

let mac: Harness;
let linux: Harness;
let page: Page;
const open: WebSocket[] = [];

test.beforeEach(async () => {
  [mac, linux] = [new Harness('studio-mac'), new Harness('linux-box')];
  await Promise.all([mac.startService(), linux.startService()]);
  ({ page } = await mac.openApp());
});
test.afterEach(async () => {
  for (const socket of open.splice(0)) socket.close();
  await mac.close();
  await linux.close();
});

const panel = () => page.getByRole('dialog', { name: 'Settings' });
const title = () => panel().locator('.panel-head h2');
const button = (name: string) =>
  page.getByRole('button', { name, exact: true });
const list = (machine: string) =>
  panel().getByRole('list', { name: `Who has access to ${machine}` });
const device = (machine: string, name: string) =>
  list(machine).getByRole('listitem').filter({ hasText: name });

/** Another app, as a laptop that was added to the machine with a code. */
const pairApp = async (h: Harness, name: string, connect = false) => {
  const { code } = await h.call<PairingCode>('POST', 'pairing');
  const res = await fetch(`${h.address}/api/v1/pair`, {
    method: 'POST',
    body: JSON.stringify({ code, name }),
  });
  const { token } = (await res.json()) as Paired;
  if (connect) {
    const socket = new WebSocket(
      `${h.address.replace('http', 'ws')}/api/v1/events`,
      ['agent-kit', `token.${token}`]
    );
    await new Promise((resolve) => (socket.onopen = resolve));
    open.push(socket);
  }
};

test('lists who has access, and removes a lost laptop from every machine', async () => {
  await button('Settings').click();
  await addMachine(page, linux, true);
  await pairApp(linux, 'spare-laptop', true);
  await pairApp(linux, 'old-laptop');
  await pairApp(mac, 'old-laptop');
  await button('Who has access').click();
  await expect(title()).toContainText('Who has access');

  await expect(device('studio-mac', 'old-laptop')).toContainText('Never used');
  await expect(device('studio-mac', 'linux-box')).toContainText(
    'Works with this machine'
  );
  // This app first, without a button, and the machine last.
  await expect(list('linux-box').getByRole('listitem')).toHaveText([
    /^studio-macAdded .*This app$/,
    /^spare-laptopAdded .*Connected nowRemove$/,
    /^old-laptopAdded .*Never usedRemove$/,
    /^studio-macWorks with this machine$/,
  ]);

  await device('linux-box', 'old-laptop').getByRole('button').click();
  const ask = page.getByRole('dialog', {
    name: 'Remove old-laptop from linux-box?',
  });
  await expect(ask).toContainText('The threads on linux-box go on.');
  await ask.getByRole('button', { name: 'Remove' }).click();
  await expect(device('linux-box', 'old-laptop')).toHaveCount(0);
  await expect(panel().getByRole('status')).toHaveText(
    'old-laptop also has access to studio-mac.Remove there too'
  );
  await button('Remove there too').click();
  await expect(device('studio-mac', 'old-laptop')).toHaveCount(0);
  await expect(panel().getByRole('status')).toHaveCount(0);

  // The linked machine leads to where that is changed.
  await device('studio-mac', 'linux-box').click();
  await expect(title()).toContainText('studio-mac works with');
});

test('says which machines cannot be asked, and when nobody else has access', async () => {
  await button('Settings').click();
  await addMachine(page, linux, false);
  await linux.stopService();
  await button('Who has access').click();
  await expect(
    panel().getByText('Only this computer’s own app can use studio-mac.')
  ).toBeVisible();
  await expect(panel()).toContainText(
    'linux-box does not answer. Access can be removed only while a machine answers. Or run agent-kit devices on it.'
  );
});
