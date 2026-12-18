import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Machine, Project, ProjectHistory } from '@agent-kit/protocol';
import { addMachine, Harness } from './harness.ts';

// Projects in the app: Home, a project with its agents, and the same project
// on every machine.

let h: Harness;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ page } = await h.openApp());
});
test.afterEach(() => h.close());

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
const projectsOf = async (on = h) =>
  (await on.call<Machine>('GET', 'machine')).projects ?? [];

test('makes a project, adds its agents, and writes to the head of staff', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  const side = page.getByRole('navigation');
  await side.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.getByText('No project yet')).toBeVisible();
  await shot('home-empty');

  await page.getByRole('button', { name: 'New project' }).first().click();
  const created = page.getByRole('dialog', { name: 'New project' });
  await created.getByLabel('Name').fill('Parser 3');
  await created
    .getByLabel('Description')
    .fill(
      'The next version of a small parser.\n\nSmall changes, each with a test.'
    );
  await shot('new-project');
  await created.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'Parser 3' })).toBeVisible();
  await expect(
    side.getByRole('button', { name: 'Parser 3', exact: true })
  ).toBeVisible();
  // A project without agents is not offline: it has none yet.
  await expect(page.getByRole('region', { name: 'Lately' })).toContainText(
    'No agent yet.'
  );
  // On hover the row's button takes the place of its time, all of it.
  const row = page.locator('.project-row').first();
  await row.hover();
  await expect(row.locator('.when-time')).toBeHidden();
  await shot('project-new-hover');

  // The first agent is the head of staff.
  await page
    .getByRole('button', { name: 'Add an agent', exact: true })
    .last()
    .click();
  const add = page.getByRole('dialog', { name: 'Add an agent to Parser 3' });
  await add.getByLabel('Name').fill('Lead');
  await add.getByLabel('Role').fill('Keeps the plan and gives out the work.');
  await add.getByRole('button', { name: 'Folder', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Choose another folder…' }).click();
  const folders = page.getByRole('dialog', { name: /^Choose a folder on / });
  await folders.getByRole('combobox').fill(`${work}/`);
  await folders.getByRole('button', { name: /^Choose/ }).click();
  await expect(add.getByRole('button', { name: 'Folder' })).toHaveText(/work/);
  // Escape closes only the model picker, and the dialog still takes clicks.
  const picker = page.getByRole('dialog', { name: 'Model and effort' });
  await add.getByRole('button', { name: 'Model', exact: true }).click();
  await expect(picker).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(add).toBeVisible();
  await expect(add.getByLabel('Name')).toHaveValue('Lead');
  // A real click in the dialog still lands.
  await add.getByLabel('Name').click();
  await page.keyboard.type(' 2');
  await expect(add.getByLabel('Name')).toHaveValue('Lead 2');
  await add.getByLabel('Name').fill('Lead');
  // In the dialog the picker closes once the effort is chosen.
  await add.getByRole('button', { name: 'Model', exact: true }).click();
  await picker
    .getByRole('radiogroup', { name: 'Effort' })
    .getByRole('radio', { name: 'High' })
    .click();
  await expect(picker).toBeHidden();
  await expect(add.getByRole('button', { name: 'Model' })).toContainText(
    'High'
  );
  const head = add.getByRole('checkbox', { name: /Head of staff/ });
  await expect(head).toBeChecked();
  await expect(head).toBeDisabled();
  await shot('add-first');
  await add.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(add).toBeHidden();
  const agents = page.getByRole('region', { name: 'Agents' });
  await expect(agents).toContainText('LeadHead of staff');
  await expect(side.getByRole('button', { name: /^Lead/ })).toBeVisible();
  const [first] = await projectsOf();
  expect(first).toMatchObject({
    name: 'Parser 3',
    members: [
      { name: 'Lead', folder: work, agent: 'fake', machine: 'test-mac' },
    ],
  });
  expect(first!.head).toBe(first!.members[0]!.id);
  await shot('project-first');

  // The second starts where the first works, and is no head of staff.
  await agents.getByRole('button', { name: 'Add an agent' }).click();
  await add.getByLabel('Name').fill('Builder');
  await expect(add.getByRole('button', { name: 'Folder' })).toHaveText(/work/);
  await expect(head).not.toBeChecked();
  await add.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(agents.getByRole('listitem')).toHaveCount(2);

  await agents.getByRole('button', { name: 'Actions for Builder' }).click();
  await shot('agent-menu');
  await page.getByRole('menuitem', { name: /^Make head of staff/ }).click();
  await expect
    .poll(async () => {
      const [p] = await projectsOf();
      return p!.members.find((m) => m.id === p!.head)?.name;
    })
    .toBe('Builder');

  // A new description, and back to the one before.
  await page.getByRole('button', { name: 'Edit the description' }).click();
  await page.getByRole('textbox', { name: 'Description' }).fill('Only tests.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('region', { name: 'Description' })).toContainText(
    'Only tests.'
  );
  await page.getByRole('button', { name: 'Earlier versions' }).click();
  const versions = page.getByRole('region', { name: 'Versions' });
  await versions
    .getByRole('button', { name: /by you$/ })
    .last()
    .click();
  await shot('description-versions');
  await versions.getByRole('button', { name: 'Use this version' }).click();
  await expect(page.getByRole('region', { name: 'Description' })).toContainText(
    'Small changes, each with a test.'
  );
  const { description } = await h.call<ProjectHistory>(
    'GET',
    `projects/${first!.id}/history`
  );
  expect(description).toHaveLength(3);

  // What is written to the project goes to the head of staff, in a thread of
  // its own that is not among the threads.
  const message = page.getByRole('textbox', { name: 'Message' });
  await expect(message).toHaveAttribute('placeholder', 'Write to Parser 3');
  await message.fill('look at unit eight please');
  await message.press('Enter');
  await expect(
    page.getByRole('heading', { name: /^look at unit eight/ })
  ).toBeVisible();
  const threads = (
    await h.call<{ threads: { member?: string }[] }>('GET', 'threads')
  ).threads;
  const builder = (await projectsOf())[0]!.members[1]!;
  expect(threads.map((t) => t.member)).toEqual([builder.id]);
  await expect(side.getByText('No threads yet')).toBeVisible();
  await side.getByRole('button', { name: 'Parser 3', exact: true }).click();

  // Removing an agent leaves its threads; a project goes once it has none.
  await agents.getByRole('button', { name: 'Actions for Lead' }).click();
  await page
    .getByRole('menuitem', { name: 'Remove from the project…' })
    .click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(agents.getByRole('listitem')).toHaveCount(1);
  await page
    .getByRole('button', { name: 'Actions for Parser 3' })
    .last()
    .click();
  await expect(
    page.getByRole('menuitem', { name: /^Remove the project…/ })
  ).toContainText('Remove its agent first');
  await page.keyboard.press('Escape');

  await side.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(
    page.getByRole('main').getByRole('button', { name: /^Parser 3/ })
  ).toContainText('No summary yet. Builder writes it.');
  await shot('home');
});

test('is one project on two machines: the newer wins, and a change waits for a machine that is away', async () => {
  await h.close();
  const linux = new Harness('linux-box');
  h = new Harness('studio-mac');
  try {
    await Promise.all([h.startService(), linux.startService()]);
    const record = (change: Partial<Project>): Project => ({
      id: 'p_parser',
      name: 'Parser',
      description: 'A parser.',
      head: null,
      members: [],
      updated: 1_000,
      ...change,
    });
    await linux.call('PUT', 'projects/p_parser', record({ name: 'Old' }));
    await h.call('PUT', 'projects/p_parser', record({ updated: 2_000 }));
    ({ page } = await h.openApp());
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await addMachine(page, linux, true);
    await page.keyboard.press('Escape');
    const side = page.getByRole('navigation');
    await expect(
      side.getByRole('button', { name: 'Parser', exact: true })
    ).toBeVisible();
    await expect(
      side.getByRole('button', { name: 'Old', exact: true })
    ).toHaveCount(0);
    await expect
      .poll(async () => (await projectsOf(linux))[0]?.name)
      .toBe('Parser');

    // Changed while one machine is away, it gets the change when it is back.
    await linux.stopService();
    await side.getByRole('button', { name: 'Parser', exact: true }).click();
    await page.getByRole('button', { name: 'Edit the description' }).click();
    await page.getByRole('textbox', { name: 'Description' }).fill('Changed.');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect
      .poll(async () => (await projectsOf())[0]?.description)
      .toBe('Changed.');
    await linux.startService();
    await expect
      .poll(async () => (await projectsOf(linux))[0]?.description, {
        timeout: 20_000,
      })
      .toBe('Changed.');

    // Removed in the app, it goes from both, and stays gone.
    await page
      .getByRole('button', { name: 'Actions for Parser' })
      .last()
      .click();
    await page.getByRole('menuitem', { name: 'Remove the project…' }).click();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect.poll(async () => (await projectsOf(linux)).length).toBe(0);
    expect(await projectsOf()).toEqual([]);
    await expect(page.getByText('No project yet')).toBeVisible();
  } finally {
    await linux.close();
  }
});

test('shows the life of an agent: its topics, its summary, and what each thread started with', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_builder',
    members: [
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Builds the parser, one small change at a time.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'edits',
      },
    ],
    updated: 1_000,
  });
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Builder', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Builder' })).toBeVisible();
  await expect(page.getByText('No topic yet.')).toBeVisible();
  const rail = page.getByRole('complementary', { name: 'Details' });
  await expect(rail).toContainText(
    'No summary yet. Builder writes it, in its own words.'
  );
  await expect(rail).toContainText('Builds the parser');

  // The agent writes its summary in its first topic.
  const message = page.getByRole('textbox', { name: 'Message' });
  await expect(message).toHaveAttribute('placeholder', 'Write to Builder');
  await message.fill('use summary_write {"text":"The lexer is done."}');
  await message.press('Enter');
  // The new topic opens in the panel, in place of the details; Escape closes it.
  await expect(
    page.getByRole('complementary', { name: /^Topic: / })
  ).toHaveAccessibleName(/^Topic: use summary_write/);
  await page.keyboard.press('Escape');
  await expect(rail).toContainText('The lexer is done.');
  const topics = page.locator('section.topic');
  await expect(topics).toHaveCount(1);
  await expect(topics.first()).toContainText(/Wrote its summary(?! again)/);
  await shot('agent-page');

  // A topic is a thread, which shows what it started with, in the panel.
  await topics.first().locator('.topic-head').click();
  const topic = page.getByRole('complementary', { name: /^Topic: / });
  const box = topic.locator('details.start-box');
  await expect(box).toContainText('This thread started with');
  await expect(box).toContainText('Your summary · 1 line');
  await box.locator('summary').click();
  await shot('start-box');
  await topic.getByRole('button', { name: 'Close the topic' }).click();
  await expect(topic).toHaveCount(0);
  await expect(rail).toBeVisible();

  // The next topic starts with the summary and the latest of the feed.
  await message.fill('role');
  await message.press('Alt+Enter');
  await expect(topics).toHaveCount(2);
  // The new topic opens in the panel, in place of the details; Escape closes it.
  await expect(
    page.getByRole('complementary', { name: /^Topic: / })
  ).toHaveAccessibleName('Topic: role');
  await page.keyboard.press('Escape');
  const { threads } = await h.call<{
    threads: { id: string; createdAt: number; instructions?: string }[];
  }>('GET', 'threads');
  const newest = threads.sort((a, b) => b.createdAt - a.createdAt)[0]!;
  expect(newest.instructions).toContain('# Your summary\n\nThe lexer is done.');
  expect(newest.instructions).toContain(
    '# The latest entries of your feed\n\n- The person to you: use summary_write'
  );

  // The person can write the summary too, in its dialog.
  await rail.getByRole('button', { name: 'Edit the summary' }).click();
  const dialog = page.getByRole('dialog', { name: 'Summary · Builder' });
  await dialog
    .getByRole('textbox', { name: 'Summary' })
    .fill('The parser next.');
  await shot('summary-edit');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toContainText('by you');
  await expect(dialog).toContainText('The parser next.');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(rail).toContainText('by you');
  const summary = await h.call<{ current: { text: string; by: string } }>(
    'GET',
    'members/m_builder/summary'
  );
  expect(summary.current).toMatchObject({
    text: 'The parser next.',
    by: 'owner',
  });
});

test('lets one topic work, and shows the queue of the agent', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_builder',
    members: [
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Builds the parser, one small change at a time.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'edits',
      },
    ],
    updated: 1_000,
  });
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Builder', exact: true }).click();
  const message = page.getByPlaceholder('Write to Builder');
  const rail = page.getByRole('complementary', { name: 'Details' });
  const topics = page.locator('.topic');

  await message.fill('wait 4000\nfirst done');
  await message.press('Enter');
  // The new topic opens in the panel, in place of the details; Escape closes it.
  await expect(
    page.getByRole('complementary', { name: /^Topic: / })
  ).toHaveAccessibleName('Topic: wait 4000');
  await page.keyboard.press('Escape');
  await expect(rail).toContainText('Works');
  await message.fill('faster start of the tests');
  await message.press('Alt+Enter');
  await expect(topics).toHaveCount(2);
  // The new topic opens in the panel, in place of the details; Escape closes it.
  await expect(
    page.getByRole('complementary', { name: /^Topic: / })
  ).toHaveAccessibleName('Topic: faster start of the tests');
  await page.keyboard.press('Escape');
  await expect(topics.last()).toContainText('Waits in the queue');
  const queue = rail.getByRole('region', { name: 'Queue' });
  await expect(queue).toContainText('Queue · 1');
  await expect(queue).toContainText('Next when this topic ends or waits.');
  await expect(queue).toContainText('faster start of the tests');
  await shot('agent-queue');

  // Where the next message goes: the newest topic, a new one, or another.
  const where = page.getByRole('button', { name: 'Where it goes' });
  await expect(where).toHaveText(/In faster start of the tests/);
  await where.click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveText([
    /^In faster start of the tests\s*Waits in the queue\./,
    /^New topic\s*Waits in the queue and starts a fresh thread\.\s*(Alt\+Enter|⌥↩)/,
    /^In wait 4000.*The topic Builder works on\. It reads this after its current step\./,
  ]);
  await shot('agent-where');
  await menu.getByRole('menuitem', { name: /^In wait 4000/ }).click();
  await expect(where).toHaveText(/In wait 4000/);
  await expect(page.getByLabel('Keys')).toHaveText(
    /^(Enter|↩) steers · (Ctrl\+Enter|⌘↩) queues · (Alt\+Enter|⌥↩) starts a new topic$/
  );
  // Sent into a topic, it opens that topic in the panel.
  await message.fill('look left');
  await expect(page.getByRole('button', { name: 'Steer' })).toBeVisible();
  await page.getByRole('button', { name: 'More ways to send' }).click();
  await expect(page.getByRole('menuitem')).toHaveText([
    /^Steer/,
    /^Queue as next turn/,
  ]);
  await page.keyboard.press('Escape');
  await message.press('Enter');
  const topic = page.getByRole('complementary', { name: 'Topic: wait 4000' });
  await expect(topic).toContainText('look left');
  await expect(rail).toHaveCount(0);
  await topic.getByRole('button', { name: 'Close the topic' }).click();
  await expect(rail.getByRole('region', { name: 'Queue' })).toContainText(
    'Queue · 1'
  );

  // When the first topic ends, the waiting one starts by itself.
  await expect(topics.last()).not.toContainText('Waits in the queue', {
    timeout: 15_000,
  });
  await expect(rail.getByRole('region', { name: 'Queue' })).toHaveCount(0, {
    timeout: 15_000,
  });
  // While the program is signed out, what you write waits for the sign-in.
  await h.call('DELETE', 'providers/fake/account');
  const banner = page.getByText(
    /is not signed in on test-mac\. The messages to Builder wait until it is\./
  );
  await expect(banner).toBeVisible();
  await where.click();
  await page.getByRole('menuitem', { name: /^New topic/ }).click();
  await message.fill('after the sign-in');
  await message.press('Enter');
  // The new topic opens in the panel, in place of the details; Escape closes it.
  await expect(
    page.getByRole('complementary', { name: /^Topic: / })
  ).toHaveAccessibleName('Topic: after the sign-in');
  await page.keyboard.press('Escape');
  await expect(topics.last()).toContainText('Waits in the queue');
  // The next message goes on in that new topic.
  await expect(where).toHaveText(/In after the sign-in/);
  const queue2 = rail.getByRole('region', { name: 'Queue' });
  await expect(queue2).toContainText('is signed in.');
  await shot('agent-signed-out');
  const open = await h.call<{ id: string }>('POST', 'providers/fake/signin');
  await h.call('POST', `providers/fake/signin/${open.id}`, {
    code: 'good#code',
  });
  await expect(banner).toHaveCount(0);
  await expect(topics.last()).not.toContainText('Waits in the queue', {
    timeout: 15_000,
  });
});

for (const how of ['as the newest', 'in the menu'] as const)
  test(`sends the first message to an agent once, also when the topic it started shows before it is sent again, picked ${how}`, async () => {
    const work = join(h.folder, 'work');
    mkdirSync(work);
    await h.call('PUT', 'projects/p_parser', {
      id: 'p_parser',
      name: 'Parser',
      description: 'A parser for invented files.',
      head: 'm_builder',
      members: [
        {
          id: 'm_builder',
          name: 'Builder',
          role: 'Builds the parser, one small change at a time.',
          machine: 'test-mac',
          folder: work,
          agent: 'fake',
          model: null,
          effort: null,
          permission: 'edits',
        },
      ],
      updated: 1_000,
    });
    const side = page.getByRole('navigation', { name: 'Threads' });
    await side.getByRole('button', { name: 'Builder', exact: true }).click();
    const message = page.getByPlaceholder('Write to Builder');
    const topics = page.locator('section.topic');
    // The service starts the topic, but its answer is lost.
    let lost = false;
    await page.route(/\/threads$/, async (route) => {
      if (lost || route.request().method() !== 'POST') return route.continue();
      lost = true;
      await route.fetch();
      await route.abort();
    });
    await message.fill('wait 3000\nstarted once');
    await message.press('Enter');
    await expect(page.getByRole('alert')).toContainText('does not answer');
    // The page learns of the topic, which works: Enter would steer into it.
    await expect(topics).toHaveCount(1);
    await expect(page.getByRole('note', { name: 'Keys' })).toContainText(
      'steers'
    );
    if (how === 'in the menu') {
      // The same place, picked by hand (QA-58).
      await page.getByRole('button', { name: 'Where it goes' }).click();
      await page.getByRole('menuitem', { name: /^In wait 3000/ }).click();
    }
    await message.press('Enter');
    await expect(message).toHaveValue('');
    await expect(page.getByRole('alert')).toBeHidden();
    // The topic it started opens in the panel, once.
    const panel = page.getByRole('complementary', { name: /^Topic: / });
    await expect(panel).toHaveAccessibleName('Topic: wait 3000');
    await expect(panel).toHaveCount(1);

    const { threads } = await h.call<{ threads: { id: string }[] }>(
      'GET',
      'threads'
    );
    expect(threads).toHaveLength(1);
    const { items } = await h.call<{
      items: { content: { kind: string; text?: string } }[];
    }>('GET', `threads/${threads[0]!.id}/items`);
    expect(
      items.flatMap(({ content }) =>
        content.kind === 'user' ? content.text : []
      )
    ).toEqual(['wait 3000\nstarted once']);

    // Sent again with another choice, it goes where the person chose now.
    await page.route(
      /\/messages$/,
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 }
    );
    await message.fill('go on');
    await message.press('Enter');
    await expect(page.getByRole('alert')).toContainText('does not answer');
    await message.press('Alt+Enter');
    await expect(topics).toHaveCount(2);
    await expect(message).toHaveValue('');
    await expect(panel).toHaveAccessibleName('Topic: go on');
  });

test('sends a message again into the topic picked, when another topic came besides the one a lost first message started', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_builder',
    members: [
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Builds the parser, one small change at a time.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'edits',
      },
    ],
    updated: 1_000,
  });
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Builder', exact: true }).click();
  const message = page.getByPlaceholder('Write to Builder');
  const topics = page.locator('section.topic');
  let lost = false;
  await page.route(/\/threads$/, async (route) => {
    if (lost || route.request().method() !== 'POST') return route.continue();
    lost = true;
    await route.fetch();
    await route.abort();
  });
  await message.fill('started once');
  await message.press('Enter');
  await expect(page.getByRole('alert')).toContainText('does not answer');
  // Meanwhile another topic comes from elsewhere.
  await h.call('POST', 'threads', {
    agent: 'fake',
    member: 'm_builder',
    message: { text: 'from elsewhere' },
  });
  await expect(topics).toHaveCount(2);
  // The page cannot tell which one the lost message started: the topic
  // picked gets it.
  await page.getByRole('button', { name: 'Where it goes' }).click();
  await page.getByRole('menuitem', { name: /^In from elsewhere/ }).click();
  await message.press('Enter');
  await expect(message).toHaveValue('');

  const said = async () => {
    const { threads } = await h.call<{
      threads: { id: string; title: string }[];
    }>('GET', 'threads');
    const all: Record<string, string[]> = {};
    for (const t of threads) {
      const { items } = await h.call<{
        items: { content: { kind: string; text?: string } }[];
      }>('GET', `threads/${t.id}/items`);
      all[t.title] = items.flatMap(({ content }) =>
        content.kind === 'user' ? (content.text ?? []) : []
      );
    }
    return all;
  };
  await expect.poll(said).toEqual({
    'started once': ['started once'],
    'from elsewhere': ['from elsewhere', 'started once'],
  });
});

for (const first of [
  'into a topic',
  'as the first message',
  'into a topic, much later',
  'into the same topic, much later',
] as const)
  test(`sends a message again where it went, ${first}, ${first === 'into the same topic, much later' ? 'as a new message' : 'when another topic came and nothing was picked'}`, async () => {
    const work = join(h.folder, 'work');
    mkdirSync(work);
    await h.call('PUT', 'projects/p_parser', {
      id: 'p_parser',
      name: 'Parser',
      description: 'A parser for invented files.',
      head: 'm_builder',
      members: [
        {
          id: 'm_builder',
          name: 'Builder',
          role: 'Builds the parser, one small change at a time.',
          machine: 'test-mac',
          folder: work,
          agent: 'fake',
          model: null,
          effort: null,
          permission: 'edits',
        },
      ],
      updated: 1_000,
    });
    const side = page.getByRole('navigation', { name: 'Threads' });
    await side.getByRole('button', { name: 'Builder', exact: true }).click();
    const message = page.getByPlaceholder('Write to Builder');
    const topics = page.locator('section.topic');
    const said = async () => {
      const { threads } = await h.call<{
        threads: { id: string; title: string }[];
      }>('GET', 'threads');
      const all: Record<string, string[]> = {};
      for (const t of threads) {
        const { items } = await h.call<{
          items: { content: { kind: string; text?: string } }[];
        }>('GET', `threads/${t.id}/items`);
        all[t.title] = items.flatMap(({ content }) =>
          content.kind === 'user' ? (content.text ?? []) : []
        );
      }
      return all;
    };
    if (first !== 'as the first message') {
      await message.fill('hello');
      await message.press('Enter');
      await expect.poll(said).toEqual({ hello: ['hello'] });
      await expect(
        page.getByRole('button', { name: 'Where it goes' })
      ).toHaveText(/In hello/);
    }
    // The service gets the message, but its answer is lost.
    const path =
      first === 'as the first message' ? /\/threads$/ : /\/messages$/;
    let lost = false;
    await page.route(path, async (route) => {
      if (lost || route.request().method() !== 'POST') return route.continue();
      lost = true;
      await route.fetch();
      await route.abort();
    });
    await message.fill('sent once');
    await message.press('Enter');
    await expect(page.getByRole('alert')).toContainText('does not answer');
    if (first.endsWith('much later'))
      // The same text much later is a new message: for the newest topic, and
      // with a new id, or the service drops it as one it has seen (QA-63).
      await page.evaluate(() => {
        for (const key of Object.keys(localStorage)) {
          if (!key.startsWith('unanswered/')) continue;
          const way = JSON.parse(localStorage.getItem(key)!) as { at?: number };
          if (way.at) way.at -= 20 * 60_000;
          localStorage.setItem(key, JSON.stringify(way));
        }
      });
    if (first !== 'into the same topic, much later') {
      // Meanwhile another topic comes from elsewhere, now the newest (QA-61).
      await h.call('POST', 'threads', {
        agent: 'fake',
        member: 'm_builder',
        message: { text: 'from elsewhere' },
      });
      await expect(topics).toHaveCount(2);
    }
    await message.press('Enter');
    await expect(message).toHaveValue('');
    await expect.poll(said).toEqual(
      {
        'into a topic': {
          hello: ['hello', 'sent once'],
          'from elsewhere': ['from elsewhere'],
        },
        'as the first message': {
          'sent once': ['sent once'],
          'from elsewhere': ['from elsewhere'],
        },
        'into a topic, much later': {
          hello: ['hello', 'sent once'],
          'from elsewhere': ['from elsewhere', 'sent once'],
        },
        'into the same topic, much later': {
          hello: ['hello', 'sent once', 'sent once'],
        },
      }[first]
    );
  });

test('folds older topics, goes on in the newest, and shows a long summary whole in a dialog', async () => {
  const work = join(h.folder, 'work');
  mkdirSync(work);
  await h.call('PUT', 'projects/p_parser', {
    id: 'p_parser',
    name: 'Parser',
    description: 'A parser for invented files.',
    head: 'm_builder',
    members: [
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Builds the parser, one small change at a time.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'edits',
      },
    ],
    updated: 1_000,
  });
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Builder', exact: true }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  const rail = page.getByRole('complementary', { name: 'Details' });
  const topics = page.locator('section.topic');
  await expect(page.getByLabel('Keys')).toHaveText(
    /^(Enter|↩) starts a new topic$/
  );

  // The panel: the role first, then what it does now, the summary last.
  const lines = Array.from({ length: 20 }, (_, i) => `Line ${i + 1}.`);
  await message.fill(
    `use summary_write ${JSON.stringify({ text: lines.join('\n') })}\nwritten`
  );
  await message.press('Enter');
  // The new topic opens in the panel, in place of the details; Escape closes it.
  await expect(
    page.getByRole('complementary', { name: /^Topic: / })
  ).toHaveAccessibleName(/^Topic: use summary_write/);
  await page.keyboard.press('Escape');
  await expect(rail).toContainText('Line 1.');
  expect(
    await rail
      .locator(':scope > section')
      .evaluateAll((all) => all.map((s) => s.getAttribute('aria-label')))
  ).toEqual(['Role', 'Now', 'Summary']);

  // A long summary stops at about 12 lines; Show all opens all of it.
  const summary = rail.getByRole('region', { name: 'Summary' });
  await expect(summary.locator('.summary-cap')).toHaveAttribute(
    'data-capped',
    'true'
  );
  await shot('agent-rail');
  await summary.getByRole('button', { name: 'Show all' }).click();
  const dialog = page.getByRole('dialog', { name: 'Summary · Builder' });
  await expect(dialog).toContainText('Line 20.');
  await expect(dialog).toContainText('by Builder');
  await expect(
    dialog.getByRole('button', { name: 'Earlier versions' })
  ).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Edit' })).toBeVisible();
  await shot('summary-dialog');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // The box goes on in the newest topic, and sending opens it in the panel.
  await expect(page.getByLabel('Keys')).toHaveText(
    /^(Enter|↩) sends · (Alt\+Enter|⌥↩) starts a new topic$/
  );
  await message.fill('first answer\nsecond answer');
  await message.press('Enter');
  const topic = page.getByRole('complementary', { name: /^Topic: / });
  await expect(topic).toContainText('second answer');
  // Escape closes it again.
  await page.keyboard.press('Escape');
  await expect(topic).toHaveCount(0);
  await expect(topics).toHaveCount(1);

  // Alt+Enter starts a new topic, and the older one folds to its head.
  await message.fill('a new topic');
  await message.press('Alt+Enter');
  await expect(topics).toHaveCount(2);
  await expect(topics.first()).toHaveAttribute('data-folded', 'true');
  await expect(topics.first().locator('.feed-entry')).toHaveCount(0);
  await expect(topics.last()).not.toHaveAttribute('data-folded');
  await expect(page.getByRole('button', { name: 'Where it goes' })).toHaveText(
    /In a new topic/
  );
  await expect(topic).toHaveAccessibleName('Topic: a new topic');
  await page.keyboard.press('Escape');
  await expect(topic).toHaveCount(0);
  await shot('agent-folded');

  // Unfolded, it shows its last 3 messages, and says how many are above.
  await topics.first().getByRole('button', { name: 'Unfold' }).click();
  await expect(topics.first().locator('.feed-entry')).toHaveCount(3);
  const earlier = topics
    .first()
    .getByRole('button', { name: /^\d+ earlier messages?$/ });
  await expect(earlier).toBeVisible();
  // It opens the whole topic in the panel; clicked again, the card unfolds.
  await earlier.click();
  await expect(topic).toContainText('use summary_write');
  await earlier.click();
  await expect(earlier).toHaveCount(0);
  await expect(topics.first()).toContainText('use summary_write');
  await page.keyboard.press('Escape');
  await expect(topic).toHaveCount(0);
  await topics.first().getByRole('button', { name: 'Fold' }).click();
  await expect(topics.first()).toHaveAttribute('data-folded', 'true');
});

test('keeps the agents in the order given, by dragging or by the menu, the head of staff first', async () => {
  const agent = (id: string, name: string) => ({
    id,
    name,
    role: `${name} of the garden planner.`,
    machine: 'test-mac',
    folder: h.folder,
    agent: 'fake' as const,
    model: null,
    effort: null,
    permission: 'edits' as const,
  });
  // The head of staff stands last in the record, as when it was added last.
  await h.call('PUT', 'projects/p_garden', {
    id: 'p_garden',
    name: 'Garden planner',
    description: 'Plans an invented garden.',
    head: 'm_planner',
    members: [
      agent('m_tester', 'Tester'),
      agent('m_writer', 'Writer'),
      agent('m_planner', 'Planner'),
    ],
    updated: 1_000,
  });
  const agents = () => page.locator('.member-row .row-open').allTextContents();
  const row = (name: string) =>
    page.locator('.member-row').filter({
      has: page.getByRole('button', { name, exact: true }),
    });
  const recorded = async () =>
    (await projectsOf())[0]!.members.map((m) => m.name);
  await expect.poll(agents).toEqual(['Planner', 'Tester', 'Writer']);

  // Dragged above Tester, Writer stays there on every machine.
  await row('Writer').dragTo(row('Tester'), {
    targetPosition: { x: 40, y: 4 },
  });
  await expect.poll(agents).toEqual(['Planner', 'Writer', 'Tester']);
  await expect.poll(recorded).toEqual(['Planner', 'Writer', 'Tester']);
  await shot('agents-order');

  // Nothing goes above the head of staff, and the head does not move.
  await row('Tester').dragTo(row('Planner'), {
    targetPosition: { x: 40, y: 4 },
  });
  await expect.poll(agents).toEqual(['Planner', 'Tester', 'Writer']);
  await expect(row('Planner')).not.toHaveAttribute('draggable', 'true');

  // The menu moves it too, and offers no step past an end.
  await row('Writer').hover();
  await page.getByRole('button', { name: 'Actions for Writer' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move down' })).toHaveCount(
    0
  );
  await page.getByRole('menuitem', { name: 'Move up' }).click();
  await expect.poll(recorded).toEqual(['Planner', 'Writer', 'Tester']);
  await row('Writer').hover();
  await page.getByRole('button', { name: 'Actions for Writer' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move up' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // With the keys, the focus stays on the row that moved.
  await row('Writer').locator('.row-open').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Move down' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(agents).toEqual(['Planner', 'Tester', 'Writer']);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.activeElement?.closest<HTMLElement>('.row')?.dataset.key
      )
    )
    .toBe('member/m_writer');

  // The page of the project shows the same order.
  await page
    .getByRole('navigation')
    .getByRole('button', { name: 'Garden planner', exact: true })
    .click();
  await expect(
    page.getByRole('region', { name: 'Agents' }).locator('li b')
  ).toHaveText(['Planner', 'Tester', 'Writer']);
});

test('reorders projects by drag and menu, and archives and restores them', async () => {
  const make = (
    id: string,
    name: string,
    updated: number,
    withAgent = false
  ): Project => ({
    id,
    name,
    description: `${name} description.`,
    head: withAgent ? `m_${id}` : null,
    members: withAgent
      ? [
          {
            id: `m_${id}`,
            name: `${name} Lead`,
            role: 'Leads the project.',
            machine: 'test-mac',
            folder: h.folder,
            agent: 'fake',
            model: null,
            effort: null,
            permission: 'edits',
          },
        ]
      : [],
    updated,
  });
  const now = Date.now();
  await h.call(
    'PUT',
    'projects/p_alpha',
    make('p_alpha', 'Alpha', now - 180_000, true)
  );
  await h.call('PUT', 'projects/p_beta', make('p_beta', 'Beta', now - 120_000));
  await h.call(
    'PUT',
    'projects/p_gamma',
    make('p_gamma', 'Gamma', now - 60_000)
  );

  const side = page.getByRole('navigation');
  const activeList = side.getByRole('list', { name: 'Projects', exact: true });
  const activeNames = () =>
    activeList.locator('.project-open > span').allTextContents();
  const projectRow = (name: string) =>
    activeList.locator('.project-row').filter({
      has: page.getByRole('button', { name, exact: true }),
    });

  await expect.poll(activeNames).toEqual(['Alpha', 'Beta', 'Gamma']);

  // Drag Gamma above an unfolded project (Alpha, with its Lead agent).
  await projectRow('Gamma').dragTo(projectRow('Alpha'), {
    targetPosition: { x: 40, y: 4 },
  });
  await expect.poll(activeNames).toEqual(['Gamma', 'Alpha', 'Beta']);

  // Drop Beta onto the Projects heading to move it to the top.
  await projectRow('Beta').dragTo(
    side.getByRole('heading', { name: 'Projects' })
  );
  await expect.poll(activeNames).toEqual(['Beta', 'Gamma', 'Alpha']);

  // Menu Move down / Move up also reorders, without stepping past an end.
  await projectRow('Beta').hover();
  await activeList.getByRole('button', { name: 'Actions for Beta' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move up' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Move down' }).click();
  await expect.poll(activeNames).toEqual(['Gamma', 'Beta', 'Alpha']);

  // Home reflects the same custom order.
  await side.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.getByRole('main').locator('ul.card li b')).toHaveText([
    'Gamma',
    'Beta',
    'Alpha',
  ]);

  // Archive Beta from its menu: it leaves active Projects and enters folded Archived.
  await projectRow('Beta').hover();
  await activeList.getByRole('button', { name: 'Actions for Beta' }).click();
  await page.getByRole('menuitem', { name: /^Archive project/ }).click();
  await expect.poll(activeNames).toEqual(['Gamma', 'Alpha']);
  const archivedToggle = side.getByRole('button', { name: 'Archived' });
  await expect(archivedToggle).toBeVisible();
  await expect(archivedToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('main').locator('ul.card li b')).toHaveText([
    'Gamma',
    'Alpha',
  ]);

  // Expand Archived, open Beta, inspect the archived banner, and capture screenshots.
  await archivedToggle.click();
  await expect(archivedToggle).toHaveAttribute('aria-expanded', 'true');
  const archivedList = side.getByRole('list', { name: 'Archived projects' });
  await expect(archivedList.locator('.project-open > span')).toHaveText([
    'Beta',
  ]);
  await archivedList.getByRole('button', { name: 'Beta', exact: true }).click();
  await expect(
    page.getByText(
      'This project is archived. Its agents and threads stay intact.'
    )
  ).toBeVisible();
  await shot('projects-reorder-archived');

  // Reload the app: custom order and archived state persist.
  await page.reload();
  const sideAfter = page.getByRole('navigation');
  await expect
    .poll(() =>
      sideAfter
        .getByRole('list', { name: 'Projects', exact: true })
        .locator('.project-open > span')
        .allTextContents()
    )
    .toEqual(['Gamma', 'Alpha']);
  const archivedAfter = sideAfter.getByRole('button', { name: 'Archived' });
  await expect(archivedAfter).toBeVisible();

  // Restore Beta from the project page banner; it returns to its original slot
  // and focus stays off document.body.
  await page.getByRole('button', { name: 'Restore project' }).click();
  await expect
    .poll(() =>
      sideAfter
        .getByRole('list', { name: 'Projects', exact: true })
        .locator('.project-open > span')
        .allTextContents()
    )
    .toEqual(['Gamma', 'Beta', 'Alpha']);
  await expect(archivedAfter).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.tagName))
    .not.toBe('BODY');

  // Archiving all projects shows the "No active project" state on Home.
  await sideAfter.getByRole('button', { name: 'Home', exact: true }).click();
  for (const name of ['Gamma', 'Beta', 'Alpha']) {
    const row = sideAfter
      .getByRole('list', { name: 'Projects', exact: true })
      .locator('.project-row')
      .filter({ has: page.getByRole('button', { name, exact: true }) });
    await row.hover();
    await sideAfter
      .getByRole('list', { name: 'Projects', exact: true })
      .getByRole('button', { name: `Actions for ${name}`, exact: true })
      .click();
    await page.getByRole('menuitem', { name: /^Archive project/ }).click();
  }
  await expect(
    page.getByRole('heading', { name: 'No active project' })
  ).toBeVisible();
});
