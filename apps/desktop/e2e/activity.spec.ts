import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { PairingCode, Thread } from '@agent-kit/protocol';
import { Harness, COMPUTER } from './harness.ts';

// The panel beside a thread: where it lives, the threads around it, its
// helpers and its scheduled messages.

let h: Harness;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  h = new Harness('studio-mac');
  await h.startService();
  ({ app, page } = await h.openApp());
});
test.afterEach(() => h.close());

const panel = () => page.getByRole('complementary', { name: 'Activity' });
const section = (name: string) => panel().getByRole('region', { name });
const toggle = () =>
  page.getByRole('button', { name: /^(Show|Hide) activity$/ });
const title = () => page.getByRole('heading', { level: 1 });
const message = () => page.getByLabel('Message', { exact: true });
const resize = (width: number, height = 800) =>
  app.evaluate(
    ({ BrowserWindow }, size) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(size[0]!, size[1]!),
    [width, height]
  );
const start = (body: object, on = h) =>
  on.call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
    message: { text: 'hi' },
    ...body,
  });
const open = async (name: string) => {
  await page.locator('nav .row').filter({ hasText: name }).first().click();
  await expect(title()).toHaveText(name);
};

test('is a column with room, a card without, and is remembered', async () => {
  mkdirSync(join(h.folder, 'parser'));
  await start({ title: 'Fix it', folder: join(h.folder, 'parser') });
  await resize(1200);
  await open('Fix it');
  await expect(panel()).toBeHidden();
  await expect(page.locator('header').first()).toContainText('Fake');
  const place = await toggle().boundingBox();

  // By the menu bar, whose keys are ⌥⌘B.
  await h.menu('Toggle Activity');
  await expect(panel()).toHaveAttribute('data-shape', 'column');
  await expect(toggle()).toHaveAttribute('aria-expanded', 'true');
  expect(await toggle().boundingBox()).toEqual(place);
  await expect(page.locator('header').first()).not.toContainText('Fake');
  await expect(section('Setup')).toContainText(`studio-macThis ${COMPUTER}`);
  await expect(section('Setup')).toContainText('parser · ');
  await expect(section('Setup')).toContainText('Default');
  await expect(section('Setup')).toContainText('Full access');
  await expect(panel().getByRole('region')).toHaveCount(1);
  expect((await panel().boundingBox())!.width).toBe(300);

  // Without the room it goes, and comes back with it.
  await resize(1100);
  await expect(panel()).toBeHidden();
  await toggle().click();
  await expect(panel()).toHaveAttribute('data-shape', 'card');
  await expect(page.locator('header').first()).toContainText('Fake');
  await page.keyboard.press('Escape');
  await expect(panel()).toBeHidden();
  await toggle().click();
  await page.getByRole('log').click({ position: { x: 20, y: 200 } });
  await expect(panel()).toBeHidden();
  // Closed from inside, the focus goes back to the button.
  await toggle().click();
  await panel().getByRole('button', { name: 'Copy the path' }).focus();
  await page.keyboard.press('Escape');
  await expect(toggle()).toBeFocused();
  await resize(1200);
  await expect(panel()).toHaveAttribute('data-shape', 'column');

  await h.closeApp();
  ({ app, page } = await h.openApp());
  await resize(1200);
  await expect(panel()).toBeVisible();
  await page.getByRole('button', { name: 'New thread' }).first().click();
  await expect(panel()).toBeHidden();
  await expect(toggle()).toBeHidden();
});

test('stays above the composer, and menus close before the card', async () => {
  await start({ title: 'Small' });
  await resize(820, 480);
  await open('Small');
  for (let i = 0; i < 9; i++)
    await h.call('POST', `threads/${(await threads())[0]!.id}/schedules`, {
      text: `Look ${i}`,
      when: { kind: 'every', minutes: 60 + i },
    });
  await toggle().click();
  await section('Scheduled')
    .getByRole('button', { name: 'Show 4 more' })
    .click();
  const card = (await panel().boundingBox())!;
  const composer = (await message().boundingBox())!;
  expect(card.y + card.height).toBeLessThanOrEqual(composer.y);
  await page
    .getByRole('main')
    .getByLabel(/^Actions for/)
    .click();
  // It listens to the keys a moment after it is drawn.
  await page
    .getByRole('menu')
    .evaluate((menu) =>
      Promise.all(menu.getAnimations().map((a) => a.finished))
    );
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(panel()).toBeVisible();
});

const threads = async (on = h) =>
  (await on.call<{ threads: Thread[] }>('GET', 'threads')).threads;

test('shows the threads around this one, also on another machine', async () => {
  const linux = new Harness('linux-box');
  await linux.startService();
  try {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Add a machine' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByLabel('Address').fill(linux.address);
    await settings
      .getByLabel('One-time code')
      .fill((await linux.call<PairingCode>('POST', 'pairing')).code);
    await settings.getByRole('button', { name: 'Add', exact: true }).click();
    await settings.getByRole('button', { name: 'Connect' }).click();
    await settings.getByRole('button', { name: 'Close' }).click();

    const child = (of: object) => `call thread_start ${JSON.stringify(of)}`;
    const far = { machine: 'linux-box', title: 'Far', message: 'wait 60000' };
    const asks = { title: 'Asks', message: 'ask Which one?' };
    const boss = {
      title: 'Middle',
      message: `${child({ title: 'Deep', message: 'ask What now?' })}\nwait 60000`,
    };
    await start({
      title: 'Boss',
      message: {
        text: [child(far), child(boss), child(asks), 'wait 60000'].join('\n'),
      },
    });
    await resize(1200);
    await open('Boss');
    await toggle().click();
    const rows = section('Threads').getByRole('listitem');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Asks');
    await expect(
      rows
        .nth(0)
        .getByRole('img', { name: 'Needs you: Has a question for you' })
    ).toBeVisible();
    const middle = rows.filter({ hasText: 'Middle' });
    await expect(middle).toContainText('One of its threads needs you');
    const there = rows.filter({ hasText: 'Far' });
    await expect(there).toContainText('linux-box');
    await expect(there).toContainText('Works for');

    linux.sleep();
    await expect(there).toContainText('Offline', { timeout: 20_000 });
    // It still opens, and says where it stands.
    await there.getByRole('button').click();
    await expect(title()).toHaveText('Far');
    await expect(section('Setup')).toContainText('linux-boxLast seen');
    await expect(rows).toHaveText([/BossStarted this thread · studio-mac/]);
    linux.wake();
    await expect(section('Setup')).toContainText('Online', {
      timeout: 30_000,
    });
    await rows.first().getByRole('button').click();
    await expect(title()).toHaveText('Boss');

    // A parent that the app cannot open.
    await open('Far');
    const { id } = (await threads()).find((t) => t.title === 'Boss')!;
    await h.call('DELETE', `threads/${id}`);
    await expect(section('Threads')).toContainText(
      'BossStarted this thread · not in this app'
    );
    await expect(rows.getByRole('button')).toHaveCount(0);
  } finally {
    linux.wake();
    await linux.close();
  }
});

/** The steps of the plan, each with the word of its icon. */
const steps = () =>
  section('Plan')
    .getByRole('listitem')
    .evaluateAll((rows) =>
      rows.map((row) =>
        [row.querySelector('[role=img]')?.ariaLabel, row.textContent]
          .filter(Boolean)
          .join(': ')
      )
    );

test('shows the plan of the agent', async () => {
  const { id } = await start({
    title: 'Boss',
    message: {
      text: 'plan 1 Collect, Read, Write\nwait 1500\nplan 4 A, B, C, D, E, F, G\nwait 4000\nplan 2 A, B, C',
    },
  });
  await resize(1200);
  await open('Boss');
  await toggle().click();
  const rows = section('Plan').getByRole('listitem');
  await expect(section('Plan')).toContainText('1 of 3');
  await expect
    .poll(steps)
    .toEqual(['Done: Collect', 'Current step: Read', 'Open: Write']);
  // A long one folds what is done.
  await expect(section('Plan')).toContainText('4 of 7');
  await expect
    .poll(steps)
    .toEqual(['4 done', 'Current step: E', 'Open: F', 'Open: G']);
  await rows.first().getByRole('button').click();
  await expect(rows).toHaveCount(8);
  // After the turn it stays while something is open.
  await expect(section('Plan')).toContainText('2 of 3', { timeout: 10_000 });
  await expect.poll(steps).toEqual(['Done: A', 'Done: B', 'Open: C']);
  await expect(page.getByRole('log')).toContainText('Updated the plan');
  await h.call('POST', `threads/${id}/messages`, { text: 'plan 2 A, B' });
  await expect(section('Plan')).toBeHidden();
});

test('follows a plan that changes step by step', async () => {
  const { id } = await start({
    title: 'Boss',
    message: {
      text: 'step Read\nstep Write\nstep 1 completed\nstep 2 in_progress\nwait 1500',
    },
  });
  await resize(1200);
  await open('Boss');
  await toggle().click();
  await expect.poll(steps).toEqual(['Done: Read', 'Current step: Write']);
  // Four calls, one line.
  await expect(page.getByRole('log').getByText('Updated the plan')).toHaveCount(
    1
  );
  // The list goes on in the next turn, also in a window that just opened.
  await h.call('POST', `threads/${id}/messages`, { text: 'step Test' });
  await expect.poll(steps).toEqual(['Done: Read', 'Open: Write', 'Open: Test']);
  await page.reload();
  await open('Boss');
  await expect.poll(steps).toEqual(['Done: Read', 'Open: Write', 'Open: Test']);
});

test('shows helpers while they run and after, and opens them', async () => {
  await start({
    title: 'Boss',
    message: { text: 'helper 3000 Look around\nhelper Count' },
  });
  await resize(1200);
  await open('Boss');
  await toggle().click();
  // Helpers are threads beside this one.
  const rows = section('Threads').getByRole('listitem');
  await expect(rows.first()).toContainText('Working');
  // Those that ended fold under Finished, the newest first.
  await expect(rows).toHaveText([/^Finished2$/], { timeout: 10_000 });
  await rows.first().getByRole('button').click();
  await expect(rows).toHaveText([
    /^Finished2$/,
    /CountFinished/,
    /Look aroundFinished/,
  ]);
  await rows.nth(2).getByRole('button').click();
  await expect(title()).toHaveText('3000 Look around');
  await expect(page.getByRole('log')).toContainText('Helper result.');
  await expect(page.getByRole('log')).toContainText('Task from Boss');
  await expect(rows.nth(2).getByRole('button')).toHaveAttribute(
    'aria-current',
    'true'
  );
  await page.getByRole('button', { name: 'Back to the thread' }).click();
  // A turn without helpers has none to show.
  await message().fill('thanks');
  await message().press('Enter');
  await expect(section('Threads')).toBeHidden();
  await expect(section('In the background')).toBeHidden();
});

test('keeps in sight what runs in the background, and stops it', async () => {
  const { id } = await start({
    title: 'Boss',
    message: {
      text: 'background 60000\nbehind 60000 Look around\nhelper Count',
    },
  });
  await resize(1200);
  await open('Boss');
  await toggle().click();
  const rows = section('In the background').getByRole('listitem');
  const helpers = section('Threads').getByRole('listitem');
  await expect(rows).toHaveText([/sleep 60000Working\d+s/]);
  await expect(helpers).toHaveText([/Look aroundWorking\d+s/, /^Finished1$/]);
  // Over later turns, and also while one runs.
  for (const text of ['wait 1500', 'wait 60000']) {
    await message().fill(text);
    await message().press('Enter');
    await expect(
      page.getByRole('button', { name: 'Stop', exact: true })
    ).toBeVisible();
    await expect(rows).toHaveText([/sleep 60000Working/]);
    await expect(helpers.first()).toHaveText(/Look aroundWorking/);
    if (text === 'wait 1500')
      await expect(
        page.getByRole('button', { name: 'Stop', exact: true })
      ).toBeHidden();
  }
  await expect(rows.first().locator('[data-row]')).toHaveAttribute(
    'data-tip',
    /^sleep 60000\. Started .*, in an earlier turn$/
  );
  // A command leads nowhere, a helper to its work.
  await expect(rows.first().getByRole('button')).toHaveCount(0);
  await helpers.first().getByRole('button').click();
  await expect(title()).toHaveText('Look around');
  await page.getByRole('button', { name: 'Back to the thread' }).click();

  const behind = page.getByText('things still run in the background.');
  await expect(behind).toBeHidden();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(behind).toHaveText(
    '2 things still run in the background. Restarting the agent ends them.'
  );
  // It asks nothing more.
  await page.getByRole('button', { name: 'Restart agent' }).click();
  await expect(behind).toBeHidden();
  await expect(section('In the background')).toBeHidden();
  // The helper of the earlier turn ended before this one.
  await expect(helpers).toHaveText([/^Finished1$/]);
  expect((await h.call<Thread>('GET', `threads/${id}`)).tasks).toBeUndefined();
});

test('settles no thread that works, and asks when something runs behind', async () => {
  const { id } = await start({
    title: 'Boss',
    message: { text: 'background 60000\nwait 60000' },
  });
  await resize(1200);
  await open('Boss');
  const menu = async () => {
    await page
      .getByRole('main')
      .getByRole('button', { name: 'Actions for Boss' })
      .click();
    return page.getByRole('menuitem', { name: 'Settle' });
  };
  const settle = await menu();
  await expect(settle).toHaveAttribute('aria-disabled', 'true');
  await expect(settle).toHaveAttribute('data-tip', 'Works now. Stop it first.');
  await settle.click({ force: true });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText('A command still runs')).toBeVisible();

  await (await menu()).click();
  const asks = page.getByRole('dialog', { name: 'Settle “Boss”?' });
  await expect(asks).toContainText(
    'This ends what runs in the background:sleep 60000'
  );
  await expect(asks.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(asks).toBeHidden();
  const now = () => h.call<Thread>('GET', `threads/${id}`);
  expect(await now()).toMatchObject({ archived: false, background: true });
  await (await menu()).click();
  await asks.getByRole('button', { name: 'Settle' }).click();
  await expect.poll(now).toMatchObject({ archived: true, background: false });
  await menu();
  await page.getByRole('menuitem', { name: 'Back to the list' }).click();
  await expect.poll(now).toMatchObject({ archived: false });
});

test('adds, changes and removes scheduled messages', async () => {
  const { id } = await start({ title: 'Boss' });
  const schedules = async () =>
    (await h.call<Thread>('GET', `threads/${id}`)).schedules;
  await h.call('POST', `threads/${id}/schedules`, {
    text: 'Look at it',
    when: { kind: 'every', minutes: 120 },
  });
  await resize(1200);
  await open('Boss');
  await toggle().click();
  const rows = section('Scheduled').getByRole('listitem');
  await rows.filter({ hasText: 'Look at it' }).getByRole('button').click();
  const form = page.getByRole('dialog', { name: 'Change scheduled message' });
  await expect(form.getByLabel('Number')).toHaveValue('2');
  await form.getByLabel('Message').fill('Look again');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Look again');
  expect(await schedules()).toMatchObject([
    { text: 'Look again', when: { kind: 'every', minutes: 120 } },
  ]);

  await section('Scheduled')
    .getByRole('button', { name: 'Schedule a message' })
    .click();
  const add = page.getByRole('dialog', { name: 'Scheduled messages' });
  await add.getByLabel('New message').fill('One more');
  await add.getByRole('button', { name: 'Schedule', exact: true }).click();
  await add.getByRole('button', { name: 'Close' }).first().click();
  await expect(rows).toHaveCount(2);

  await rows.filter({ hasText: 'Look again' }).getByRole('button').click();
  await form.getByRole('button', { name: 'Remove' }).click();
  await expect(rows).toHaveText([/One more/]);

  await h.stopService();
  await expect(
    section('Scheduled').getByRole('button', { name: 'Schedule a message' })
  ).toBeDisabled();
  await expect(rows.getByRole('button')).toHaveCount(0);
});

const shot = async (name: string) => {
  if (!process.env.SHOTS) return;
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(400);
    await page.screenshot({
      path: `${process.env.SHOTS}/${name}-${theme}.png`,
    });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

test('says what the thread runs with and used, folds each part, and copies the session id', async () => {
  await h.call('POST', 'providers/fake/variables', {
    name: 'FAKE_SETUP',
    value: JSON.stringify({
      servers: [
        { name: 'issues', state: 'ready' },
        { name: 'calendar', state: 'sign-in' },
        { name: 'browser', state: 'failed' },
      ],
      skills: ['release-notes', 'changelog', 'triage'],
      plugins: ['review-kit'],
      files: ['/work/parser/AGENTS.md'],
    }),
  });
  const parser = join(h.folder, 'parser');
  mkdirSync(parser);
  const used = [
    'tool WebSearch {"query":"npm pack include licence file"}',
    'tool WebFetch {"url":"https://docs.example.com/guide/pack"}',
    `tool Read {"file_path":"${parser}/src/list.ts"}`,
    'tool mcp__issues__list {}',
    'tool mcp__issues__get {}',
    'tool Skill {"skill":"release-notes"}',
    'helper Read the grammar notes',
    'background 60000',
    'Done.',
  ];
  const { id } = await start({
    title: 'Fix the parser',
    folder: parser,
    permission: 'edits',
    instructions: 'Fix what breaks, keep the tests green.',
    message: { text: used.join('\n') },
  });
  await resize(1200);
  await open('Fix the parser');
  await toggle().click();
  await expect(section('In the background')).toContainText('sleep 60000');
  await expect(section('Threads')).toContainText('Finished1');

  await expect(section('Setup')).toContainText('Edit files');
  // Sources and Tools start folded, with what they hold at the right.
  const fold = (name: string) =>
    section(name).getByRole('button', { name, exact: true });
  await expect(fold('Sources')).toHaveAttribute('aria-expanded', 'false');
  // The helper read a file too.
  await expect(section('Sources')).toContainText('4');
  await expect(section('Tools')).toContainText('3 used');
  await fold('Sources').click();
  await fold('Tools').click();
  await expect(section('Sources').getByRole('listitem')).toHaveText([
    'Searched the web',
    'npm pack include licence file',
    'Opened',
    'pack · docs.example.com',
    'Read',
    'list.ts · src',
    'notes.md',
  ]);
  const tools = section('Tools').getByRole('listitem');
  await expect(tools).toHaveText([
    'Used',
    'issues2',
    'release-notes1',
    'Helpers1',
    'Available',
    'issues',
    'calendarNeeds sign-in',
    'browserUnreachable',
    /^Skills.*release-notes, changelog, triage.*3$/,
    /^Plugins.*review-kit.*1$/,
  ]);
  await expect(section('Instructions').getByRole('listitem')).toHaveText([
    'Fix what breaks, keep the tests green.',
    'AGENTS.md · parser',
  ]);
  await shot('activity-setup');

  // A fold stays, also after a restart of the app.
  await fold('Setup').click();
  await expect(section('Setup')).toContainText('studio-mac · Default');
  await expect(section('Setup').getByRole('listitem')).toHaveCount(0);
  await fold('Sources').click();
  await shot('activity-folded');
  await h.closeApp();
  ({ app, page } = await h.openApp());
  await resize(1200);
  await open('Fix the parser');
  await expect(fold('Setup')).toHaveAttribute('aria-expanded', 'false');
  await expect(fold('Tools')).toHaveAttribute('aria-expanded', 'true');

  // The id of the program's session is in the menu of the thread.
  const { session } = await h.call<Thread>('GET', `threads/${id}`);
  expect(session).toBeTruthy();
  await page
    .getByRole('main')
    .getByLabel(/^Actions for/)
    .click();
  await page.getByRole('menuitem', { name: 'Copy session id' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    session
  );
});

test('shows every part of the setup of a Claude thread at once', async () => {
  // With the stand-in for Claude, whose setup has the row for Fast too.
  await h.close();
  h = new Harness('studio-mac', 'all');
  await h.startService();
  ({ app, page } = await h.openApp());
  const folder = join(h.folder, 'parser');
  mkdirSync(folder, { recursive: true });
  await h.call<Thread>('POST', 'threads', {
    agent: 'claude',
    title: 'Fix the parser',
    folder,
    permission: 'full',
    message: { text: 'The loop ends early.' },
  });
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Fix the parser/ })
    .first()
    .click();
  await expect(
    page.getByRole('log').getByText('The loop ends early.')
  ).toHaveCount(2);
  const show = page.getByRole('button', { name: 'Show activity' });
  if (await show.isVisible()) await show.click();
  const setup = section('Setup');
  await expect(setup).toContainText('Fast');
  await shot('activity-claude-setup');
  await expect(setup.getByRole('listitem')).toHaveCount(6);
  await expect(setup).toContainText('Context');
  await expect(setup.getByRole('button', { name: /^Show/ })).toHaveCount(0);
});
