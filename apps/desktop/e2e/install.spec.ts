import { expect, test, type Page } from '@playwright/test';
import type { PairingCode, ServerEvent, Thread } from '@agent-kit/protocol';
import { Harness, COMPUTER } from './harness.ts';

// Why the service of this computer was not updated, or not set up.

let mac: Harness;
let page: Page;

test.beforeEach(() => {
  mac = new Harness('studio-mac');
});
test.afterEach(() => mac.close());

const panel = () => page.getByRole('dialog', { name: 'Settings' });
const button = (name: string) =>
  page.getByRole('button', { name, exact: true });
const start = async (title: string, text: string) => {
  const { id } = await mac.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'ask',
    title,
    message: { text },
  });
  return id;
};
const until = (id: string, expected: Partial<Thread>) =>
  expect
    .poll(() => mac.call<Thread>('GET', `threads/${id}`))
    .toMatchObject(expected);
/** Makes the service look like one from before this app. */
const old = async (change: (event: ServerEvent) => void) => {
  await page.routeWebSocket(/\/events/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((data) => {
      const event = JSON.parse(String(data)) as ServerEvent;
      change(event);
      socket.send(JSON.stringify(event));
    });
  });
  await page.reload();
};

test('keeps in sight which threads stand in the way of an update', async () => {
  mac.refusingInstaller();
  await mac.startService();
  ({ page } = await mac.openApp());
  const asks = await start('Fix the flaky parser test', 'ask');
  await until(asks, { status: 'needs_you' });
  const behind = await start('Check the upgrade', 'background 600000');
  await until(behind, { status: 'idle', background: true });

  await old((event) => {
    if (event.type === 'hello') event.protocol -= 1;
  });
  await expect(
    page.getByText(
      'Update it to continue. That is possible only while nothing runs.'
    )
  ).toBeVisible();
  await button('Update the service').click();
  const refusal = page.getByRole('alert');
  await expect(refusal).toContainText(
    'The service was not updated. 2 threads still run something.'
  );
  const list = refusal.getByRole('listitem');
  await expect(list).toHaveCount(2);
  await expect(
    list.filter({ hasText: 'Fix the flaky parser test' })
  ).toContainText('waits for your answer');
  await expect(list.filter({ hasText: 'Check the upgrade' })).toContainText(
    'runs something in the background'
  );
  await expect(refusal).toContainText('Try again when they are done.');
  await expect(refusal).not.toContainText('--force');

  // Three are named, and the next try says what is so now.
  for (const title of ['One', 'Two']) {
    const id = await start(title, 'wait 600000');
    await until(id, { status: 'working' });
  }
  await button('Try again').click();
  await expect(refusal).toContainText('4 threads still run something.');
  await expect(list).toHaveCount(4);
  await expect(list.last()).toHaveText('and 1 more');
});

test('shows beside the machine on the map why it was not updated', async () => {
  mac.refusingInstaller();
  await mac.startService();
  ({ page } = await mac.openApp());
  const asks = await start('Plan the release', 'ask');
  await until(asks, { status: 'needs_you' });
  for (const title of ['One', 'Two', 'Three', 'Four']) {
    const id = await start(title, 'wait 600000');
    await until(id, { status: 'working' });
  }
  await old((event) => {
    if (event.type === 'hello') event.protocol -= 1;
  });
  await button('Settings').click();
  await panel().getByRole('button', { name: 'Machines' }).click();
  await panel().getByRole('radio', { name: 'Map' }).click();
  await panel()
    .getByRole('group', { name: 'Map of your machines' })
    .getByRole('button', { name: new RegExp(`^This ${COMPUTER}`) })
    .click();
  const details = panel().getByRole('region', {
    name: `Details of This ${COMPUTER}`,
  });
  await expect(details).not.toContainText('Works with');
  await details.getByRole('button', { name: 'Update the service' }).click();

  const refusal = details.getByRole('alert');
  await expect(refusal).toContainText(
    'The service was not updated. 5 threads still run something.'
  );
  await expect(refusal.getByRole('listitem')).toHaveCount(4);
  await expect(refusal.getByRole('listitem').last()).toHaveText('and 2 more');
  await expect(refusal).toContainText('Try againwhen they are done');
  if (process.env.SHOTS)
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: `${process.env.SHOTS}/refused-${colorScheme}.png`,
      });
    }
  expect(await details.evaluate((e) => e.scrollHeight - e.clientHeight)).toBe(
    0
  );
  await expect(
    details.getByRole('button', { name: 'Try again' })
  ).toBeInViewport({ ratio: 1 });
});

test('says in Providers why the service was not updated', async () => {
  mac.refusingInstaller();
  await mac.startService();
  ({ page } = await mac.openApp());
  const id = await start('Check the upgrade', 'wait 600000');
  await until(id, { status: 'working' });
  await old((event) => {
    if (event.type === 'machine') delete event.machine.providers;
  });
  const open = async () => {
    await button('Settings').click();
    await panel().getByRole('button', { name: 'Providers' }).click();
  };
  await open();
  await expect(panel()).toContainText(
    'This version has no provider settings. It can be updated only while nothing runs.'
  );
  await panel().getByRole('button', { name: 'Update the service' }).click();
  const refusal = panel().getByRole('alert');
  await expect(refusal).toContainText('1 thread still runs something.');
  await expect(refusal).toContainText('Check the upgrade· works');
  await expect(refusal).toContainText('Try again when it is done.');

  // It is still there for a person who went to look at the thread.
  await page.keyboard.press('Escape');
  await expect(panel()).toBeHidden();
  await open();
  await expect(refusal).toContainText('1 thread still runs something.');
});

test('keeps in sight why this Mac was not set up', async () => {
  const linux = new Harness('linux-box');
  try {
    await linux.startService();
    await mac.noService();
    mac.installer('echo "No Node.js 24 was found."; exit 1');
    ({ page } = await mac.openApp());
    await button('Connect to another machine').click();
    const { code } = await linux.call<PairingCode>('POST', 'pairing');
    await page.getByLabel('Address').fill(linux.address);
    await page.getByLabel('One-time code').fill(code);
    await page.getByLabel('One-time code').press('Enter');
    await button('Settings').click();
    const failure = panel().getByRole('alert');
    await expect(failure).toBeHidden();
    await button(`Set up this ${COMPUTER}`).click();
    await expect(failure).toContainText(`This ${COMPUTER} was not set up.`);
    await expect(failure).toContainText('No Node.js 24 was found.');
    await expect(button(`Set up this ${COMPUTER}`)).toBeEnabled();

    // Also above the map, and after a look at something else.
    await panel().getByRole('radio', { name: 'Map' }).click();
    await expect(failure).toBeVisible();
    await button('Providers').click();
    await expect(failure).toBeHidden();
    await button('Machines').click();
    await expect(failure).toContainText('No Node.js 24 was found.');
  } finally {
    await linux.close();
  }
});
