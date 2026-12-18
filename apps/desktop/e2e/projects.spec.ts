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
  const side = page.getByRole('navigation', { name: 'Threads' });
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
  await expect(page.getByRole('heading', { name: 'Setup' })).toBeVisible();
  await expect(
    side.getByRole('button', { name: 'Parser 3', exact: true })
  ).toBeVisible();
  // On hover the row's button takes the place of its time, all of it.
  const row = page.locator('.project-row').first();
  await row.hover();
  await expect(row.locator('.when-time')).toBeHidden();
  await shot('project-new-hover');

  // The first agent is the head of staff.
  await page.getByRole('button', { name: 'Add an agent' }).click();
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
  const agents = page.getByRole('region', { name: 'Agents', exact: true });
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

  // A new description (instructions for agents), and back to the one before.
  await page
    .getByRole('region', { name: 'Instructions for agents' })
    .getByRole('button', { name: 'Open' })
    .click();
  await page.getByRole('button', { name: 'Edit the instructions' }).click();
  await page
    .getByRole('textbox', { name: 'Instructions for agents' })
    .fill('Only tests.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(
    page.getByRole('region', { name: 'Instructions for agents' })
  ).toContainText('Only tests.');
  await page.getByRole('button', { name: 'Earlier versions' }).click();
  const versions = page.getByRole('region', { name: 'Versions' });
  await versions
    .getByRole('button', { name: /by you$/ })
    .last()
    .click();
  await shot('description-versions');
  await versions.getByRole('button', { name: 'Use this version' }).click();
  await expect(
    page.getByRole('region', { name: 'Instructions for agents' })
  ).toContainText('Small changes, each with a test.');
  const { description } = await h.call<ProjectHistory>(
    'GET',
    `projects/${first!.id}/history`
  );
  expect(description).toHaveLength(3);

  // Project page has no message composer; write to the agent directly.
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
  await side.getByRole('button', { name: 'Builder', exact: true }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await expect(message).toHaveAttribute('placeholder', 'Message Builder');
  await message.fill('look at unit eight please');
  await message.press('Enter');
  await expect(
    page.getByRole('complementary', { name: /^Topic: look at unit eight/ })
  ).toBeVisible();
  const threads = (
    await h.call<{ threads: { member?: string }[] }>('GET', 'threads')
  ).threads;
  const builder = (await projectsOf())[0]!.members[1]!;
  expect(threads.map((t) => t.member)).toEqual([builder.id]);
  await expect(side.getByText('No threads yet')).toBeVisible();
  await side.getByRole('button', { name: 'Parser 3', exact: true }).click();
  await page.getByRole('tab', { name: 'Setup' }).click();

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
  ).toContainText('work · 1 agent · 0 channels');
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
    const side = page.getByRole('navigation', { name: 'Threads' });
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
    await page
      .getByRole('region', { name: 'Instructions for agents' })
      .getByRole('button', { name: 'Open' })
      .click();
    await page.getByRole('button', { name: 'Edit the instructions' }).click();
    await page
      .getByRole('textbox', { name: 'Instructions for agents' })
      .fill('Changed.');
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

test('shows the life of an agent: its topics, role, and what each thread started with', async () => {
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
  await expect(page.getByText('No messages yet.')).toBeVisible();
  // Role lives on the About tab alongside the reused pickers (no summary rail).
  await page.getByRole('tab', { name: 'About' }).click();
  await expect(page.getByRole('textbox', { name: 'Role' })).toHaveValue(
    /Builds the parser/
  );
  await page.getByRole('tab', { name: 'Messages' }).click();

  // The agent appends a shared project note in its first topic (T-11).
  const message = page.getByRole('textbox', { name: 'Message' });
  await expect(message).toHaveAttribute('placeholder', 'Message Builder');
  await message.fill('use note_add {"text":"The lexer is done."}');
  await message.press('Enter');
  // The new topic opens in the panel; Escape closes it.
  await expect(
    page.getByRole('complementary', { name: /^Topic: / })
  ).toHaveAccessibleName(/^Topic: use note_add/);
  await page.keyboard.press('Escape');
  const topics = page.locator('article.channel-msg');
  await expect(topics).toHaveCount(1);
  await shot('agent-page');

  // A topic is a thread, which shows what it started with, in the panel.
  await topics.first().locator('[data-topic-trigger]').click();
  const topic = page.getByRole('complementary', { name: /^Topic: / });
  const box = topic.locator('details.start-box');
  await expect(box).toContainText('This thread started with');
  await expect(box).toContainText('Project notes · 1 line');
  await box.locator('summary').click();
  await shot('start-box');
  await topic.getByRole('button', { name: 'Close the topic' }).click();
  await expect(topic).toHaveCount(0);

  // The next topic starts with the shared project note (and no feed dump).
  await message.fill('role');
  await message.press('Enter');
  await expect(topics).toHaveCount(2);
  await expect(
    page.getByRole('complementary', { name: /^Topic: / })
  ).toHaveAccessibleName('Topic: role');
  await page.keyboard.press('Escape');
  const { threads } = await h.call<{
    threads: { id: string; createdAt: number; instructions?: string }[];
  }>('GET', 'threads');
  const newest = threads.sort((a, b) => b.createdAt - a.createdAt)[0]!;
  expect(newest.instructions).toContain('# Project notes');
  expect(newest.instructions).toContain('The lexer is done.');
  expect(newest.instructions).not.toContain(
    '# The latest entries of your feed'
  );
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
  const message = page.getByPlaceholder('Message Builder');
  const topics = page.locator('article.channel-msg');

  await message.fill('wait 4000\nfirst done');
  await message.press('Enter');
  await expect(
    page.getByRole('complementary', { name: /^Topic: / })
  ).toHaveAccessibleName('Topic: wait 4000');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('main')).toContainText('Works on');

  await message.fill('faster start of the tests');
  await message.press('Enter');
  await expect(topics).toHaveCount(2);
  await expect(
    page.getByRole('complementary', { name: /^Topic: / })
  ).toHaveAccessibleName('Topic: faster start of the tests');
  await page.keyboard.press('Escape');
  await expect(topics.last()).toContainText('Waits in the queue');
  const queue = page.getByRole('region', { name: 'Queue' });
  await expect(queue).toContainText('Queue · 1');
  await expect(queue).toContainText('Next when this topic ends or waits.');
  await expect(queue).toContainText('faster start of the tests');
  await shot('agent-queue');

  // Steer the working topic from inside its side panel.
  await topics.first().locator('[data-topic-trigger]').click();
  const topic = page.getByRole('complementary', { name: 'Topic: wait 4000' });
  const panelBox = topic.getByRole('textbox', { name: 'Message' });
  await panelBox.fill('look left');
  await expect(topic.getByRole('button', { name: 'Steer' })).toBeVisible();
  await panelBox.press('Enter');
  await expect(topic).toContainText('look left');
  await topic.getByRole('button', { name: 'Close the topic' }).click();
  await expect(page.getByRole('region', { name: 'Queue' })).toContainText(
    'Queue · 1'
  );

  // When the first topic ends, the waiting one starts by itself.
  await expect(topics.last()).not.toContainText('Waits in the queue', {
    timeout: 15_000,
  });
  await expect(page.getByRole('region', { name: 'Queue' })).toHaveCount(0, {
    timeout: 15_000,
  });

  // While the program is signed out, what you write waits for the sign-in.
  await h.call('DELETE', 'providers/fake/account');
  const banner = page.getByText(
    /is not signed in on test-mac\. The messages to Builder wait until it is\./
  );
  await expect(banner).toBeVisible();
  await message.fill('after the sign-in');
  await message.press('Enter');
  await expect(
    page.getByRole('complementary', { name: /^Topic: / })
  ).toHaveAccessibleName('Topic: after the sign-in');
  await page.keyboard.press('Escape');
  await expect(topics.last()).toContainText('Waits in the queue');
  const queue2 = page.getByRole('region', { name: 'Queue' });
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

test('retries a lost new-topic message once without duplicating the topic', async () => {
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
  const message = page.getByPlaceholder('Message Builder');
  const topics = page.locator('article.channel-msg');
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
  await expect(topics).toHaveCount(1);
  await message.press('Enter');
  await expect(message).toHaveValue('');
  await expect(page.getByRole('alert')).toBeHidden();
  const panel = page.getByRole('complementary', { name: /^Topic: / });
  await expect(panel).toHaveAccessibleName('Topic: wait 3000');
  const { threads } = await h.call<{ threads: { id: string }[] }>(
    'GET',
    'threads'
  );
  expect(threads).toHaveLength(1);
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
    .getByRole('navigation', { name: 'Threads' })
    .getByRole('button', { name: 'Garden planner', exact: true })
    .click();
  await page.getByRole('tab', { name: 'Setup' }).click();
  await expect(
    page.getByRole('region', { name: 'Agents', exact: true }).locator('li b')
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

  const side = page.getByRole('navigation', { name: 'Threads' });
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
  await expect(
    page.getByRole('main').locator('article.home-project-card b')
  ).toHaveText(['Gamma', 'Beta', 'Alpha']);

  // Archive Beta from its menu: it leaves active Projects and enters folded Archived.
  await projectRow('Beta').hover();
  await activeList.getByRole('button', { name: 'Actions for Beta' }).click();
  await page.getByRole('menuitem', { name: /^Archive project/ }).click();
  await expect.poll(activeNames).toEqual(['Gamma', 'Alpha']);
  const archivedToggle = side.getByRole('button', { name: 'Archived' });
  await expect(archivedToggle).toBeVisible();
  await expect(archivedToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(
    page.getByRole('main').locator('article.home-project-card b')
  ).toHaveText(['Gamma', 'Alpha']);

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
  const sideAfter = page.getByRole('navigation', { name: 'Threads' });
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
