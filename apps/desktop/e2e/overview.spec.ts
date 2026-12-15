import { expect, test, type Page } from '@playwright/test';
import type { Thread } from '@agent-kit/protocol';
import { addMachine, Harness, COMPUTER } from './harness.ts';

// The page that says what runs on each machine.

let mac: Harness;
let linux: Harness;
let page: Page;

const GB = 1024 ** 3;

test.beforeEach(async () => {
  [mac, linux] = [
    new Harness('studio-mac', 'all'),
    new Harness('linux-box', 'all'),
  ];
  await Promise.all([mac.startService(), linux.startService()]);
  ({ page } = await mac.openApp());
});
test.afterEach(async () => {
  linux.wake();
  await mac.close();
  await linux.close();
});

const overview = () => page.getByRole('dialog', { name: 'Overview' });
const card = (name: string) => overview().getByRole('region', { name });
const open = async () => {
  // Before the app is drawn it does not hear the menu bar.
  await expect(
    page.getByRole('button', { name: 'Overview', exact: true })
  ).toBeVisible();
  await mac.menu('Overview…');
};
const title = () => page.getByRole('main').locator('h1');

const start = async (h: Harness, title: string, text: string, more = {}) => {
  const thread = await h.call<Thread>('POST', 'threads', {
    agent: 'claude',
    permission: 'ask',
    folder: null,
    message: { text },
    ...more,
  });
  await h.call('PATCH', `threads/${thread.id}`, { title });
  return thread;
};
const connect = async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await addMachine(page, linux, false);
  await page.keyboard.press('Escape');
};

test('says what works on each machine, and opens it', async () => {
  await connect();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(overview()).toContainText('Nothing works now.');
  await start(mac, 'Fix the parser', 'wait 60000');
  await start(mac, 'Plan the release', 'run make build');
  await start(linux, 'Check the links', 'wait 60000', { agent: 'codex' });
  await expect(overview()).toContainText(
    '2 threads work on 2 machines, 1 needs you.'
  );
  // Who needs you is first.
  const rows = card('studio-mac').getByRole('listitem');
  await expect(rows.nth(0)).toContainText(/Plan the release.*Needs you \d+s/);
  await expect(rows.nth(1)).toContainText(/Fix the parser.*\ds$/);
  await card('linux-box')
    .getByRole('button', { name: 'Check the links', exact: true })
    .click();
  await expect(overview()).toBeHidden();
  await expect(title()).toHaveText('Check the links');
  await open();
  await overview().getByRole('button', { name: '1 needs you' }).click();
  await expect(overview()).toBeHidden();
  await expect(
    page.getByRole('main').getByText('Run a command?')
  ).toBeVisible();
});

test('shows what still runs after the turn has ended', async () => {
  const brief = { title: 'Test run', message: 'background 8000 All good.' };
  await start(mac, 'Boss', `call thread_start ${JSON.stringify(brief)}`, {
    permission: 'full',
  });
  const row = page.locator('.row').filter({ hasText: 'Test run' });
  await expect(row).toContainText('Runs something in the background');
  await open();
  await expect(overview()).toContainText('1 thread runs in the background.');
  const line = card('studio-mac').getByRole('listitem');
  await expect(line).toContainText(/Test run.*background\d+s/);
  await expect(overview()).toContainText('Nothing works now.');
  await page.keyboard.press('Escape');
  await expect(row).not.toContainText('Runs something');
  await page.getByRole('button', { name: 'Boss', exact: true }).click();
  const log = page.getByRole('log');
  await expect(log).toContainText('still runs something in the background');
  await expect(log).toContainText('Test run finished');
});

test('stops what runs in the background after one question', async () => {
  await start(mac, 'Test run', 'background 600000\nwait 60000');
  await open();
  const stop = (what: string) =>
    overview().getByRole('button', { name: `Stop ${what}` });
  const question = overview().getByRole('group');
  await stop('the turn of Test run').click();
  await question.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(overview()).toContainText('1 thread runs in the background.');
  await stop('what Test run runs in the background').click();
  await expect(question).toContainText(
    'Stop what runs in the background? sleep 600000'
  );
  await question.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(overview()).toContainText('Nothing works now.');
});

test('has a row for a thread that failed and that nobody will wake', async () => {
  await start(mac, 'Fix the parser', 'wait 60000');
  const flaky = await start(mac, 'Check the types', 'fail No such file.');
  await start(mac, 'Plan the release', 'run make build');
  const list = await start(mac, 'Review the list', 'fail Broken.', {
    agent: 'codex',
  });
  await start(mac, 'Tidy the script', 'wait 60000', { agent: 'codex' });
  mac.measured({
    memory: { used: 12 * GB, total: 36 * GB },
    threads: { [flaky.id]: { processor: 0, memory: 0.5 * GB } },
    codex: { processor: 11, memory: 1.8 * GB },
  });
  await open();
  await expect(overview()).toContainText('2 threads work, 3 need you.');
  const studio = card('studio-mac');
  await expect(studio).toContainText('2 threads work, 3 need you');
  const row = (name: string) =>
    studio.getByRole('listitem').filter({ hasText: name });
  await expect(studio.getByRole('listitem').first()).toContainText(
    'Plan the release'
  );
  await expect(row('Check the types')).toContainText(/Failed \d+s/);
  await expect(row('Review the list')).toContainText(/Failed \d+s/);
  for (const name of ['Check the types', 'Review the list'])
    await expect(row(name).getByRole('button', { name: /^Stop/ })).toHaveCount(
      0
    );
  await expect(row('Check the types')).toContainText('510 MB');
  await expect(studio).not.toContainText('idle thread');

  // It is an ordinary thread again when it works again.
  await mac.call('POST', `threads/${list.id}/messages`, { text: 'one' });
  await expect(row('Review the list')).toHaveCount(0);
  await expect(studio).toContainText('2 threads work, 2 need you');
});

test('says that a child failed or was stopped, and what still runs', async () => {
  const child = (title: string, message: string) =>
    `call thread_start ${JSON.stringify({ title, message })}`;
  const behind = 'background 600000 Started.';
  await start(
    mac,
    'Boss',
    [
      child('Check the upgrade', behind),
      child('Check the types', `${behind}\nfail No such file.`),
      child('Check the links', `${behind}\nBoth run.\nwait 60000`),
    ].join('\n'),
    { permission: 'full' }
  );
  const log = page.getByRole('log');
  await page
    .getByRole('button', { name: 'Check the links', exact: true })
    .click();
  await expect(log.getByText('Both run.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(log).toContainText('Stopped after');
  await page.getByRole('button', { name: 'Boss', exact: true }).click();
  for (const line of [
    'Check the upgrade still runs something in the background',
    'Check the types failed, something still runs in the background',
    'Check the links was stopped, something still runs in the background',
  ])
    await expect(log).toContainText(line);
});

test('stops a turn after one question', async () => {
  await start(mac, 'Fix the parser', 'wait 60000');
  await open();
  const stop = overview().getByRole('button', {
    name: 'Stop the turn of Fix the parser',
  });
  const question = overview().getByRole('group', { name: 'Stop this turn?' });
  await stop.click();
  await expect(question.getByRole('button', { name: 'Keep' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(stop).toBeFocused();
  await stop.click();
  await question.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(card('studio-mac')).toContainText('Nothing works here');
  // Its program is still open.
  await card('studio-mac')
    .getByRole('button', { name: '1 idle thread holds memory' })
    .click();
  await card('studio-mac')
    .getByRole('button', { name: 'Fix the parser' })
    .click();
  await expect(title()).toHaveText('Fix the parser');
});

test('shows seven threads, and the others after a click', async () => {
  for (let i = 1; i <= 9; i++)
    await start(mac, `Number ${i}`, i === 9 ? 'run ls' : 'wait 60000');
  await open();
  const rows = card('studio-mac').getByRole('listitem');
  await expect(rows).toHaveCount(7);
  await expect(rows.first()).toContainText('Number 9');
  await card('studio-mac').getByRole('button', { name: 'Show 2 more' }).click();
  await expect(rows).toHaveCount(9);
});

test('knows the next message, and starts a thread there', async () => {
  await connect();
  const thread = await start(linux, 'Plan the week', 'one');
  await linux.call('POST', `threads/${thread.id}/schedules`, {
    text: 'Plan it',
    when: { kind: 'days', days: [0, 1, 2, 3, 4, 5, 6], time: '08:30' },
  });
  await open();
  await expect(card('linux-box')).toContainText(
    /Next message .* at .*: Plan the week/
  );
  await card('linux-box')
    .getByRole('button', { name: 'New thread on linux-box' })
    .click();
  await expect(overview()).toBeHidden();
  await expect(
    page.getByRole('button', { name: 'Machine', exact: true })
  ).toHaveText('linux-box');
});

test('says what it cannot know', async () => {
  // As a service answers that is older than this page.
  await page.route('**/api/v1/resources', (route) =>
    route.fulfill({ status: 404, json: { error: 'There is no such thing.' } })
  );
  await connect();
  await start(mac, 'Fix the parser', 'wait 60000');
  await start(linux, 'Check the links', 'wait 60000');
  await open();
  await expect(card('studio-mac')).toContainText('Update needed');
  await expect(card('studio-mac')).toContainText('Fix the parser');
  await expect(card('linux-box')).toContainText('Check the links');
  await linux.stopService('SIGKILL');
  await expect(card('linux-box')).toContainText(/Offline, last seen today at/);
  await expect(card('linux-box')).toContainText(
    '1 thread worked when it was last seen.'
  );
  await expect(overview()).toContainText('1 thread works.');
  await card('studio-mac')
    .getByRole('button', { name: 'Open Machines' })
    .click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
});

test('shows the numbers of each machine, and who has most room', async () => {
  mac.measured({
    processor: 34,
    memory: { used: 17.8 * GB, total: 36 * GB },
    disk: { free: 212e9, total: 994e9 },
    battery: { percent: 64, charging: false },
  });
  linux.measured({
    processor: 0.4,
    memory: { used: 3.1 * GB, total: 64 * GB },
    inWindows: true,
  });
  await start(mac, 'Fix the parser', 'wait 60000');
  await open();
  await expect(card('studio-mac')).toContainText(
    `This ${COMPUTER} · Battery 64%`
  );
  await expect(card('studio-mac')).toContainText(
    /Processor34%.*Memory17.8 of 36 GB.*Disk212 GB free/
  );
  // There is nothing to choose from.
  await expect(overview()).not.toContainText('Most room');
  await page.keyboard.press('Escape');
  await connect();
  await open();
  await expect(overview()).toContainText('Most room: linux-box.');
  await expect(card('linux-box')).toContainText('Linux in Windows');
  await expect(card('linux-box')).toContainText(
    /Processor<1%.*Memory3.1 of 64 GB.*DiskNot known/
  );
  await expect(card('linux-box')).toContainText('Numbers of the Linux part');
  await expect(overview()).toContainText('New numbers every 5 seconds');
});

test('says how old its numbers are when no new ones come', async () => {
  mac.measured({ processor: 34 });
  await open();
  await expect(card('studio-mac')).toContainText('34%');
  await page.route('**/api/v1/resources', (route) => route.abort());
  await expect(card('studio-mac')).toContainText(
    /Numbers from 1\d seconds ago/,
    { timeout: 20_000 }
  );
});

test('divides the numbers among the threads', async () => {
  const parser = await start(mac, 'Fix the parser', 'wait 60000');
  const week = await start(mac, 'Plan the week', 'one');
  const review = { agent: 'codex' };
  await start(mac, 'Review the list', 'wait 60000', review);
  const script = await start(mac, 'Tidy the script', 'one', review);
  mac.measured({
    processor: 40,
    memory: { used: 12 * GB, total: 36 * GB },
    threads: {
      [parser.id]: { processor: 21, memory: 3.2 * GB },
      [week.id]: { processor: 0, memory: 0.5 * GB },
    },
    codex: { processor: 11, memory: 1.8 * GB },
  });
  await open();
  const row = (name: string | RegExp) =>
    card('studio-mac').locator('.ov-row').filter({ hasText: name });
  await expect(row('Fix the parser')).toContainText(/21%3.2 GB$/);
  await expect(row('Codex, shared by 2 threads')).toContainText(/11%1.8 GB$/);
  await expect(row('Review the list')).toContainText(/\ds$/);
  await expect(row('1 idle thread holds memory')).toContainText(/0%510 MB$/);
  await expect(row('Other programs')).toContainText(/8%6.5 GB$/);
  await expect(overview()).toContainText('One that left its thread is in');
  // Without a turn the line of Codex is a quiet one.
  await mac.call('POST', `threads/${script.id}/messages`, { text: 'two' });
  const codex = await mac.call<{ threads: Thread[] }>('GET', 'threads');
  for (const thread of codex.threads.filter((t) => t.agent === 'codex'))
    await mac.call('POST', `threads/${thread.id}/stop`);
  await expect(row('Codex, open for 2 idle threads')).toContainText(
    /11%1.8 GB$/
  );
  await expect(row('1 idle thread holds memory')).toBeVisible();
});

test('can stop a thread with those that it started', async () => {
  const child = JSON.stringify({ title: 'Child', message: 'wait 60000' });
  const text = `call thread_start ${child}\nwait 60000`;
  await start(mac, 'Parent', text, { permission: 'full' });
  await open();
  const rows = card('studio-mac').getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await card('studio-mac')
    .getByRole('button', { name: 'Stop the turn of Parent' })
    .click();
  await page
    .getByRole('menuitem', { name: 'Stop with all its children' })
    .click();
  await expect(card('studio-mac')).toContainText('Nothing works here');
});

test('warns about low memory and disk, and stops warning', async () => {
  await connect();
  const index = await start(linux, 'Rebuild the index', 'wait 60000');
  const numbers = {
    processor: 20,
    disk: { free: 7e9, total: 2000e9 },
    memory: { used: 15.1 * GB, total: 16 * GB },
    threads: { [index.id]: { processor: 10, memory: 8.8 * GB } },
  };
  linux.measured(numbers);
  const line = page.getByRole('button', {
    name: 'linux-box · Memory and disk short',
  });
  // Nothing else on this page is in the way.
  const machine = page.getByRole('button', { name: 'Machine', exact: true });
  await machine.click();
  await page
    .getByRole('menuitem', { name: /linux-box Memory and disk short/ })
    .click();
  await page
    .getByRole('main')
    .getByRole('button', { name: 'Memory and disk short' })
    .click();
  await expect(overview()).toContainText(
    'Memory and disk are short on linux-box.'
  );
  await expect(card('linux-box')).toContainText(
    'Memory is short: 920 MB of 16 GB left. Rebuild the index uses the most, 8.8 GB.'
  );
  await expect(card('linux-box')).toContainText(
    'Disk is short: 7 GB free. When it is full, threads fail'
  );
  linux.measured({ ...numbers, disk: { free: 900e9, total: 2000e9 } });
  await expect(overview()).toContainText('Memory is short on linux-box.');
  linux.measured({ ...numbers, disk: undefined, memory: undefined });
  await page.keyboard.press('Escape');
  // Not known is not the same as well.
  await expect(
    page.getByRole('button', { name: 'linux-box · Memory is short' })
  ).toBeVisible();
  linux.measured({ ...numbers, memory: { used: 4 * GB, total: 16 * GB } });
  linux.measured({
    disk: { free: 900e9, total: 2000e9 },
    memory: { used: 4 * GB, total: 16 * GB },
  });
  await expect(page.getByText(/ short$/)).toHaveCount(0);
  await expect(line).toBeHidden();
});
