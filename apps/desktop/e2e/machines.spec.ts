import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type {
  Device,
  Item,
  Machine,
  PairingCode,
  Thread,
} from '@agent-kit/protocol';
import { Harness, COMPUTER } from './harness.ts';

// The app with this computer's service and one that stands for another machine.

/** An image of one dot. */
const DOT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

let mac: Harness;
let linux: Harness;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  [mac, linux] = [new Harness('studio-mac'), new Harness('linux-box')];
  await Promise.all([mac.startService(), linux.startService()]);
  ({ app, page } = await mac.openApp());
});
test.afterEach(async () => {
  linux.wake();
  await mac.close();
  await linux.close();
});

const dialog = (name: string) => page.getByRole('dialog', { name });
const button = (name: string) =>
  page.getByRole('button', { name, exact: true });
/** Also while the settings lie over it, which hides it from roles. */
const row = (name: string) =>
  page.locator('nav .row').filter({ hasText: name });
const settings = () => button('Settings').click();
const panel = () => dialog('Settings');
const close = async () => {
  await panel().getByRole('button', { name: 'Close' }).click();
  await expect(panel()).toBeHidden();
};
/** A machine's part of the settings, found by its own name in the first line. */
const machine = (name: string) =>
  page
    .getByRole('dialog')
    .getByRole('listitem')
    .filter({
      has: page.locator('.font-medium').getByText(name, { exact: true }),
    });
const threads = async (h: Harness) =>
  (await h.call<{ threads: Thread[] }>('GET', 'threads')).threads;
const until = async (h: Harness, id: string, status: Thread['status']) =>
  expect
    .poll(async () => (await h.call<Thread>('GET', `threads/${id}`)).status)
    .toBe(status);

const fill = async (code: string) => {
  const add = panel();
  await add.getByLabel('Address').fill(linux.address);
  await add.getByLabel('One-time code').fill(code);
  await add.getByRole('button', { name: 'Add', exact: true }).click();
};
const add = async () => {
  await settings();
  await button('Add a machine').click();
  await fill((await linux.call<PairingCode>('POST', 'pairing')).code);
};
/** These tests read the machines in words. The map has its own. */
const showList = () => page.getByRole('radio', { name: 'List' }).click();
const addAndConnect = async () => {
  await add();
  await panel().getByRole('button', { name: 'Connect' }).click();
  await expect(panel().getByText('linux-box is added')).toBeHidden();
  await showList();
};

test('adds a machine, works on it, and removes it', async () => {
  await settings();
  await button('Add a machine').click();
  await fill('AAAA-AAAA');
  await expect(page.getByRole('alert')).toContainText('This code is wrong');
  await fill((await linux.call<PairingCode>('POST', 'pairing')).code);
  const added = panel();
  await expect(added).toContainText('linux-box is added');
  await expect(added).toContainText('Found Fake, signed in.');
  await expect(
    added.getByRole('checkbox', { name: 'studio-mac' })
  ).toBeChecked();
  await added.getByRole('button', { name: 'Connect' }).click();
  await showList();
  await expect(machine('linux-box')).toContainText('Works with studio-mac');
  await expect(machine('studio-mac')).toContainText(
    `This ${COMPUTER} · works with linux-box`
  );

  // It is still there after the app was closed.
  await mac.closeApp();
  ({ page } = await mac.openApp());
  await page.getByRole('button', { name: 'Machine', exact: true }).click();
  await page.getByRole('menuitem', { name: 'linux-box' }).click();
  await expect(
    page.getByRole('button', { name: 'Machine', exact: true })
  ).toHaveText('linux-box');
  await page.getByLabel('Message', { exact: true }).fill('run make build');
  await page.getByLabel('Message', { exact: true }).press('Enter');
  await page
    .getByRole('region', { name: 'Run a command?' })
    .getByRole('button', { name: 'Approve' })
    .click();
  const [thread] = await threads(linux);
  await until(linux, thread!.id, 'idle');
  await expect(row('run make build')).toBeVisible();
  expect(await threads(mac)).toEqual([]);

  await settings();
  await button('Actions for linux-box').click();
  await page.getByRole('menuitem', { name: 'Works with…' }).click();
  const works = panel();
  await works.getByRole('checkbox', { name: 'studio-mac' }).click();
  await works.getByRole('button', { name: 'Save' }).click();
  await expect(machine('linux-box')).toContainText(
    'Works with no other machine'
  );

  await button('Actions for linux-box').click();
  await page.getByRole('menuitem', { name: 'Remove…' }).click();
  await dialog('Remove linux-box?')
    .getByRole('button', { name: 'Remove' })
    .click();
  await close();
  await expect(row('run make build')).toBeHidden();
  await expect
    .poll(
      async () => (await linux.call<{ devices: [] }>('GET', 'devices')).devices
    )
    .toEqual([]);
});

test('chooses a folder on another machine, and the setup again', async () => {
  const site = join(linux.folder, 'site');
  mkdirSync(site);
  await addAndConnect();
  await close();
  // The machine comes before the folder, which lies on it.
  await expect(page.locator('.tray > button').first()).toHaveText('studio-mac');
  await button('Machine').click();
  await page.getByRole('menuitem', { name: 'linux-box' }).click();
  await button('Folder').click();
  await page.getByRole('menuitem', { name: 'Choose another folder…' }).click();
  const folders = dialog('Choose a folder on linux-box');
  await folders.getByRole('combobox').fill(`${linux.folder}/si`);
  await folders.getByRole('button', { name: 'Choose site' }).click();
  await expect(button('Folder')).toHaveText('site');
  await page.getByLabel('Message', { exact: true }).fill('Far away');
  await page.keyboard.press('Enter');
  await expect(row('Far away')).toBeVisible();
  expect((await threads(linux))[0]!.folder).toBe(site);

  await button('New thread').click();
  await button('Machine').click();
  await page.getByRole('menuitem', { name: 'studio-mac' }).click();
  await expect(button('Folder')).toHaveText('No folder');
  const card = page.getByRole('button', { name: /^site\b.*linux-box/ });
  await card.click();
  await expect(card).toHaveAttribute('aria-pressed', 'true');
  await expect(button('Machine')).toHaveText('linux-box');
  await expect(button('Folder')).toHaveText('site');
  await expect(page.getByLabel('Message', { exact: true })).toBeFocused();
  linux.sleep();
  await expect(card).toBeHidden({ timeout: 15_000 });
});

test('takes attached files along to another machine', async () => {
  await addAndConnect();
  await close();
  const choose = async (name: string) => {
    await button('Machine').click();
    await page.getByRole('menuitem', { name }).click();
  };
  const message = page.getByLabel('Message', { exact: true });
  const attach = (name: string) =>
    page.locator('input[type=file]').setInputFiles({
      name,
      mimeType: 'image/png',
      buffer: DOT,
    });
  await attach('dot.png');
  await expect(page.getByAltText('dot.png')).toBeVisible();
  await choose('linux-box');
  await message.fill('look at it');
  await expect(button('Send')).toBeEnabled();
  await expect(page.getByAltText('dot.png')).toBeVisible();
  await message.press('Enter');
  await expect(page.getByRole('log')).toContainText('I see 1 image(s).');
  expect(await threads(linux)).toHaveLength(1);

  // From a machine that is away, they have to be attached again.
  await button('New thread').click();
  await choose('linux-box');
  await attach('far.png');
  await expect(page.getByAltText('far.png')).toBeVisible();
  linux.sleep();
  await expect(page.getByPlaceholder('What should')).toBeVisible();
  await expect(page.getByText(/linux-box .*(offline|answer)/i)).toBeVisible({
    timeout: 15_000,
  });
  await choose('studio-mac');
  await expect(page.getByRole('alert')).toHaveText(
    'far.png is on linux-box, which does not answer. Attach it again.'
  );
  await expect(page.locator('[data-tip="far.png"]')).toBeHidden();
});

test('says where the files and the folders are for a thread elsewhere', async () => {
  await addAndConnect();
  await close();
  await button('Machine').click();
  await page.getByRole('menuitem', { name: 'linux-box' }).click();
  await button('Attach').click();
  await expect(page.getByRole('menuitem')).toHaveText([
    `Files…from this ${COMPUTER}`,
    'Folder…on linux-box',
  ]);
  await page.keyboard.press('Escape');

  // Its path would mean nothing there.
  const message = page.getByLabel('Message', { exact: true });
  const { x, y } = (await message.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const)
    await session.send('Input.dispatchDragEvent', {
      type,
      x: x + 20,
      y: y + 10,
      data: { items: [], files: [mac.folder], dragOperationsMask: 1 },
    });
  await expect(page.getByRole('alert')).toHaveText(
    `This folder is on this ${COMPUTER}, and the thread runs on linux-box.`
  );
  await expect(message).toHaveValue('');
});

test('shows a sleeping machine as offline, and comes back by itself', async () => {
  await addAndConnect();
  const { id } = await linux.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    message: { text: 'Far away' },
  });
  await until(linux, id, 'idle');
  await expect(row('Far away')).toBeVisible();
  linux.sleep();
  await expect(machine('linux-box')).toContainText('Offline', {
    timeout: 15_000,
  });
  await expect(row('Far away')).toContainText('linux-box· Offline');
  await expect(row('Far away')).toHaveAttribute('data-away');
  linux.wake();
  await expect(machine('linux-box')).toContainText('Online', {
    timeout: 30_000,
  });
  await expect(row('Far away')).not.toContainText('Offline');
  await expect(row('Far away')).not.toHaveAttribute('data-away');
});

/** What a machine has of the settings for all. */
const of = async (h: Harness) =>
  (await h.call<Machine>('GET', 'machine')).settings;
const alone = () => button('Working alone').click();
const note = (text: string) => expect(panel()).toContainText(text);
const choose = async (value: string) => {
  const turns = panel().getByLabel('Turns');
  await turns.fill(value);
  await turns.blur();
};
/** The app then does not wait before it looks for its machines again. */
const networkIsBack = () =>
  page.evaluate(() => void window.dispatchEvent(new Event('online')));

test('keeps what was chosen for a machine that is away, also when closed', async () => {
  const usual = await of(linux);
  await addAndConnect();
  await alone();
  await note('Saved at once, on every machine.');
  await linux.stopService();
  await note('linux-box gets it when it is back.');

  // The last value counts, and one that a machine refuses goes nowhere.
  await choose('20');
  await expect.poll(async () => (await of(mac)).maxTurnsAlone).toBe(20);
  await choose('30');
  await expect.poll(async () => (await of(mac)).maxTurnsAlone).toBe(30);
  await choose('-1');
  await expect(page.getByText(/must be 0 or more/)).toBeVisible();
  await panel().getByRole('switch').click();
  await expect.poll(async () => (await of(mac)).continueAfterLimit).toBe(true);
  await close();

  // The app may be closed before the machine is back, and needs no settings open.
  await mac.closeApp();
  await linux.startService();
  expect(await of(linux)).toEqual(usual);
  ({ page } = await mac.openApp());
  const wanted = { maxTurnsAlone: 30, continueAfterLimit: true };
  await expect.poll(() => of(linux)).toMatchObject(wanted);
});

test('gives a machine what was chosen as soon as it is back, and once', async () => {
  await addAndConnect();
  await linux.stopService();
  await alone();
  await note('linux-box gets it when it is back.');
  await choose('40');
  await expect.poll(async () => (await of(mac)).maxTurnsAlone).toBe(40);
  await linux.startService();
  await networkIsBack();
  await expect.poll(async () => (await of(linux)).maxTurnsAlone).toBe(40);
  await expect(panel()).not.toContainText('when it is back');

  // What the machine is told later by somebody else stays.
  await linux.call('PATCH', 'machine', { maxTurnsAlone: 5 });
  await linux.stopService();
  await note('linux-box gets it when it is back.');
  await linux.startService();
  await networkIsBack();
  await expect(panel()).not.toContainText('when it is back');
  expect((await of(linux)).maxTurnsAlone).toBe(5);
});

test('says in a notification what a thread on another machine needs', async () => {
  await addAndConnect();
  await close();
  // In place of the system, which the tests cannot read.
  await app.evaluate(({ ipcMain }) => {
    const said: string[] = [];
    Object.assign(globalThis, { said });
    ipcMain.removeAllListeners('notify');
    ipcMain.on('notify', (_, { title, body }) => said.push(`${title}|${body}`));
  });
  const said = () =>
    app.evaluate(() => (globalThis as unknown as { said: string[] }).said);
  for (const [title, text] of [
    ['Asks', 'ask What to drink?'],
    ['Runs', 'run make'],
    ['Fails', 'fail No luck'],
  ])
    await linux.call('POST', 'threads', {
      agent: 'fake',
      permission: 'ask',
      folder: null,
      title,
      message: { text },
    });
  await expect
    .poll(async () => (await said()).sort())
    .toEqual([
      'Asks|Needs you on linux-box: Has a question for you',
      'Fails|Failed: No luck',
      'Runs|Needs you on linux-box: Run a command',
    ]);
});

test('has one list for all machines, the latest first', async () => {
  const titles = () => page.locator('nav .row-open').allTextContents();
  const start = async (h: Harness, title: string) => {
    const { id } = await h.call<Thread>('POST', 'threads', {
      agent: 'fake',
      permission: 'full',
      title,
      message: { text: 'hi' },
    });
    await until(h, id, 'idle');
    return id;
  };
  await addAndConnect();
  await close();
  await expect(page.getByText('No threads yet')).toHaveCount(1);
  const one = await start(mac, 'One');
  const two = await start(linux, 'Two');
  await start(mac, 'Three');
  await start(linux, 'Four');
  await expect.poll(titles).toEqual(['Four', 'Three', 'Two', 'One']);
  await expect(page.locator('nav .section')).toHaveText([
    'Projects',
    'Threads',
  ]);
  await mac.call('PATCH', `threads/${one}`, { pinned: true });
  await expect.poll(titles).toEqual(['One', 'Four', 'Three', 'Two']);
  await expect(page.locator('nav .section')).toHaveText([
    'Pinned',
    'Projects',
    'Threads',
  ]);

  // The keys go the same way, from one machine to the other.
  const title = page.getByRole('heading', { level: 1 });
  await row('One').click();
  for (const next of ['Four', 'Three', 'Two', 'One']) {
    await mac.menu('Next Thread');
    await expect(title).toHaveText(next);
  }

  // Work moves no row, also while the pointer is on the list. A new thread
  // goes on top of Threads.
  await row('Two').hover();
  await linux.call('POST', `threads/${two}/messages`, { text: 'again' });
  await until(linux, two, 'idle');
  await start(mac, 'Five');
  await expect(row('Five')).toBeVisible();
  expect((await titles()).filter((t) => t !== 'Five')).toEqual([
    'One',
    'Four',
    'Three',
    'Two',
  ]);
  await page.getByRole('heading', { level: 1 }).hover();
  await expect.poll(titles).toEqual(['One', 'Five', 'Four', 'Three', 'Two']);
});

test('connects to another machine without a service on this Mac', async () => {
  await mac.close();
  mac = new Harness('no-service');
  await mac.noService();
  ({ page } = await mac.openApp());
  await expect(
    page.getByRole('heading', { name: `Set up this ${COMPUTER}` })
  ).toBeVisible();
  await button('Connect to another machine').click();
  const add = dialog('Connect to another machine');
  await expect(add).toContainText(
    'On the other machine, where Agent Kit is installed, run agent-kit pair.'
  );
  await expect(add.getByRole('button')).toHaveText(['Cancel', 'Connect']);
  await add.getByRole('button', { name: 'Cancel' }).click();
  await button('Connect to another machine').click();
  await add.getByLabel('Address').fill(linux.address);
  const { code } = await linux.call<PairingCode>('POST', 'pairing');
  await add.getByLabel('One-time code').fill(code);
  await add.getByRole('button', { name: 'Connect', exact: true }).click();
  // The window is there as soon as the machine answers.
  await page.getByLabel('Message', { exact: true }).fill('Over there');
  await page.keyboard.press('Enter');
  await expect(row('Over there')).toBeVisible();
  await settings();
  await expect(panel().getByText(`Set up this ${COMPUTER}`)).toBeVisible();

  // It stays so after the next start, also while that machine is away.
  await mac.closeApp();
  await linux.stopService();
  ({ page } = await mac.openApp());
  await expect(button('New thread').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Offline').first()).toBeVisible();
  await linux.startService();
  await expect(row('Over there')).toBeVisible({ timeout: 15_000 });
});

test('names a machine that was away from the start', async () => {
  await addAndConnect();
  await close();
  await mac.closeApp();
  await linux.stopService();
  ({ page } = await mac.openApp());
  const away = page.locator('nav').getByRole('button', { name: /linux-box/ });
  await expect(away).toHaveText('linux-box· Offline');
  await expect(page.getByText('No threads yet')).toBeHidden();
  await linux.startService();
  await expect(away).toBeHidden({ timeout: 15_000 });
  await expect(page.getByText('No threads yet')).toBeVisible();
});

test('names a machine that does not accept the app, above Settings', async () => {
  await addAndConnect();
  await close();
  const away = page.locator('nav').getByRole('button', { name: /linux-box/ });
  await expect(away).toBeHidden();
  const { devices } = await linux.call<{ devices: Device[] }>('GET', 'devices');
  const app = devices.find((d) => d.kind === 'app')!;
  await linux.call('DELETE', `devices/${app.id}`);
  await expect(away).toHaveText('linux-box· Not accepted', { timeout: 15_000 });
  await away.click();
  await expect(machine('linux-box')).toContainText(
    'does not accept this app any more'
  );
});

test('says nothing about a short gap', async () => {
  await addAndConnect();
  await close();
  // Writes down every word about a connection that the list ever showed.
  await page.evaluate(() => {
    const seen: string[] = ((window as { seen?: string[] }).seen = []);
    new MutationObserver(() => {
      const text = document.querySelector('nav')!.textContent!;
      const word = /Offline|Connecting|Not accepted/.exec(text)?.[0];
      if (word) seen.push(word);
    }).observe(document.querySelector('nav')!, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  await linux.stopService();
  await linux.startService();
  await page.waitForTimeout(3000);
  expect(
    await page.evaluate(() => (window as { seen?: string[] }).seen)
  ).toEqual([]);
});

test('says that a machine does not accept the app any more', async () => {
  await addAndConnect();
  const { devices } = await linux.call<{ devices: Device[] }>('GET', 'devices');
  const app = devices.find((d) => d.kind === 'app')!;
  await linux.call('DELETE', `devices/${app.id}`);
  await expect(machine('linux-box')).toContainText('Not accepted', {
    timeout: 15_000,
  });
  await expect(machine('linux-box')).toContainText(
    'linux-box does not accept this app any more. To add it again you need a new code.'
  );
  // It asks nothing: the machine has ended it already.
  await machine('linux-box')
    .getByRole('button', { name: 'Remove machine' })
    .click();
  await expect(machine('linux-box')).toHaveCount(0);
});

test('shows a child on another machine under its parent, and stops both', async () => {
  await addAndConnect();
  await close();
  const { id } = await mac.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    message: {
      text: `Parent\ncall thread_start ${JSON.stringify({
        machine: 'linux-box',
        title: 'Far child',
        message: 'wait 60000',
      })}\nwait 60000`,
    },
  });
  await expect(row('Far child')).toContainText('linux-box');
  linux.sleep();
  await expect(row('Far child')).toHaveAttribute('data-away', 'true', {
    timeout: 20_000,
  });
  await expect(row('Far child')).toHaveAttribute(
    'data-tip-more',
    /linux-box: Offline, last seen/
  );
  await expect(row('Parent')).not.toHaveAttribute('data-away');
  linux.wake();
  await expect(row('Far child')).not.toHaveAttribute('data-away', 'true', {
    timeout: 30_000,
  });
  await row('Parent').click({ button: 'right' });
  await page
    .getByRole('menuitem', { name: 'Stop with all its children' })
    .click();
  const [child] = await threads(linux);
  await until(linux, child!.id, 'idle');
  await until(mac, id, 'idle');
  // Nobody wakes the parent up again.
  await page.waitForTimeout(500);
  const { items } = await mac.call<{ items: Item[] }>(
    'GET',
    `threads/${id}/items`
  );
  expect(items.filter((i) => i.content.kind === 'user')).toHaveLength(1);
});

test('gives less to a child on another machine, at the latest after its turn', async () => {
  // As Codex, which cannot take less while a turn runs.
  await linux.call('POST', 'providers/fake/variables', {
    name: 'FAKE_FIXED',
    value: '1',
  });
  await addAndConnect();
  await close();
  const child = {
    machine: 'linux-box',
    title: 'Builder',
    message: 'wait 60000',
  };
  const { id } = await mac.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    folder: mac.folder,
    title: 'Planner',
    message: { text: `use thread_start ${JSON.stringify(child)}` },
  });
  await until(mac, id, 'idle');
  await row('Planner').getByRole('button').first().click();
  const permission = page.getByLabel('Permission');
  const choose = async (name: string) => {
    await permission.click();
    await page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click();
  };
  await expect(permission).toHaveText('Full access');
  await choose('Edit files');
  await expect(permission).toHaveText('Edit files');
  const builder = async () => (await threads(linux))[0]!;
  await expect
    .poll(builder)
    .toMatchObject({ permission: 'full', permissionNext: 'edits' });
  await page
    .getByRole('button', { name: /Builder/ })
    .first()
    .click();
  await expect(permission).toHaveText('Edit files after this turn');
  await permission.click();
  await expect(page.getByRole('menu')).toContainText(
    'It still works with “Full access”. The thread that started it has less now.'
  );
  await page.keyboard.press('Escape');
  await button('Stop').click();
  await expect(permission).toHaveText('Edit files');
  expect(await builder()).toMatchObject({ permission: 'edits' });
});

test('names the machine and the agent on the rows of the list', async () => {
  const start = (h: Harness, title: string, folder: string) => {
    mkdirSync(join(h.folder, folder));
    return h.call<Thread>('POST', 'threads', {
      agent: 'fake',
      permission: 'full',
      title,
      folder: join(h.folder, folder),
      message: { text: 'hi' },
    });
  };
  const long = 'grammar-and-language-server-for-the-editor';
  await start(mac, 'Near', 'parser');
  const old = await start(mac, 'Old', 'notes');
  await until(mac, old.id, 'idle');
  await mac.call('PATCH', `threads/${old.id}`, { archived: true });
  await expect(row('Near')).toContainText('parser');
  await expect(row('Near').getByRole('img', { name: 'Fake' })).toBeVisible();
  // With one machine there is nothing to tell apart.
  await expect(row('Near')).not.toContainText('studio-mac');

  await addAndConnect();
  await close();
  await start(linux, 'Far', long);
  await expect(row('Near')).toContainText('studio-mac');
  await expect(row('Far')).toContainText('linux-box');
  await button('Settled').click();
  await expect(row('Old')).toContainText('studio-mac');

  // The folder gives way, the machine stays whole.
  const cut = (text: string) =>
    row('Far')
      .getByText(text, { exact: true })
      .evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(await cut(long)).toBe(true);
  expect(await cut('linux-box')).toBe(false);
  // The mark lies over the row and opens the thread as well.
  await row('Far').getByRole('img', { name: 'Fake' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Far');
});

test('may reach a machine in Tailscale, which the other tests do not need', async () => {
  // Nobody answers there. Only a connection that the page forbids counts.
  const forbidden = await page.evaluate(async () => {
    const found: string[] = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      found.push(e.blockedURI)
    );
    const at = 'nobody.tail0000.ts.net:4780';
    await fetch(`https://${at}/api/v1/machine`).catch(() => {});
    await new Promise((done) => {
      const socket = new WebSocket(`wss://${at}/api/v1/events`);
      socket.onerror = socket.onclose = done;
    });
    return found;
  });
  expect(forbidden).toEqual([]);
});
