import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { Project } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// T-11 Boards 5.1 (Activity), 5.2 (Notes), 5.3 (Setup), and 5.4 (Instructions).

let h: Harness;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  h = new Harness();
  await h.startService();
  ({ app, page } = await h.openApp());
});
test.afterEach(() => h.close());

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

const resize = (width: number, height = 840) =>
  app.evaluate(
    ({ BrowserWindow }, size) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(size[0]!, size[1]!),
    [width, height]
  );

test('Project page shows Activity, Notes with token budget cutoff, Setup, and Instructions', async () => {
  await resize(1380, 840);
  const work = join(h.folder, 'parser');
  mkdirSync(work);
  const project: Project = {
    id: 'p_parser',
    name: 'Parser 3',
    description:
      'Parser 3 is the next version of a small parser for config files. The goal is version 3.0 before January.\n\n## Rules\n\n- One unit per change, each with its tests.\n- Merges of fixes need no yes; new parts do.\n- Ask one question at a time, with what you would choose.\n\n## Memory\n\n- When something is decided or a unit is finished, write one line with `note_add`.\n- The plan and long documents are in Brain, project `parser`.',
    notesBudget: 95,
    head: 'm_lead',
    members: [
      {
        id: 'm_lead',
        name: 'Lead',
        role: 'Head of staff. Plans the units and gives the work.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'full',
      },
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Writes the code of the parser, each change with a test.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'edits',
      },
      {
        id: 'm_reviewer',
        name: 'Reviewer',
        role: 'Reads every change before it is merged.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'edits',
      },
    ],
    channels: [
      {
        id: 'c_general',
        name: 'general',
        description: 'The whole project. Lead answers here.',
        createdAt: 1_000,
      },
      {
        id: 'c_unit8',
        name: 'unit-8',
        description: 'Join unit 8 with unit 4, or keep them apart?',
        createdAt: 1_100,
      },
    ],
    updated: Date.now() - 3_600_000,
  };
  await h.call('PUT', `projects/${project.id}`, {
    ...project,
    description: 'Initial draft instructions.',
    updated: Date.now() - 7_200_000,
  });
  await h.call('PUT', `projects/${project.id}`, project);

  // Seed channel messages, work session, and notes spanning across the budget cutoff.
  await h.call('POST', 'channels/c_unit8/messages', {
    projectId: project.id,
    text: 'Unit 8 reads numbers inside lists, and unit 4 is the list. I would join them.',
    author: { kind: 'member', id: 'm_builder', name: 'Builder' },
    wake: false,
  });
  await h.call('POST', 'channels/c_unit8/messages', {
    projectId: project.id,
    text: '@you Join unit 8 with unit 4?',
    author: { kind: 'member', id: 'm_lead', name: 'Lead' },
    wake: false,
  });
  await h.call('POST', 'threads', {
    member: 'm_builder',
    message: { text: 'See if the tests can start faster.' },
  });
  const now = Date.now();
  const seededNotes = [
    {
      at: now - 5 * 86_400_000,
      text: 'Rule for reviews: list all cases first, then ask for the fixes together.',
    },
    {
      at: now - 4 * 86_400_000,
      text: 'Plan for units 6 to 9: 6 first, then 7 and 9 together, 8 last.',
    },
    {
      at: now - 3_600_000,
      text: 'Unit 5 is merged. All 211 tests pass. Signs of numbers are read in src/number.ts.',
    },
    {
      at: now - 1_800_000,
      text: 'Unit 6 is good to merge. One name was unclear, now keepLast.',
    },
    {
      at: now - 600_000,
      text: 'The grammar is built once in test/setup.ts. The tests start in 12 seconds.',
    },
  ];
  for (const n of seededNotes) {
    await h.call('POST', `projects/${project.id}/notes`, n);
  }

  // Open Parser 3 via right-click -> Board 5.1 Activity tab.
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side
    .getByRole('button', { name: 'Parser 3', exact: true })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open the project' }).click();
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible();
  await expect(
    page.getByRole('tab', { name: 'Activity', selected: true })
  ).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Setup' })).toBeVisible();
  // No message box on Project page (T-11 rule).
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);

  const activityLog = page.getByRole('region', { name: 'Activity log' });
  await expect(activityLog).toContainText('grammar is built once');
  await expect(activityLog).toContainText('#unit-8');
  await shot('project-activity');

  // Filter Activity by Messages and search.
  await page.getByRole('button', { name: 'Messages', exact: true }).click();
  await expect(activityLog).toContainText('Builder wrote in #unit-8');
  await expect(activityLog).toContainText('Join unit 8 with unit 4?');
  await page.getByPlaceholder('Search the log').fill('Join unit 8');
  await expect(activityLog).toContainText('Join unit 8 with unit 4?');
  await page.getByPlaceholder('Search the log').fill('');

  // Changes filter attributes owner edits to "You".
  await page.getByRole('button', { name: 'Changes', exact: true }).click();
  await expect(activityLog).toContainText(
    'You changed the instructions for agents'
  );

  // Board 5.2: Switch to Notes filter -> budget banner + dashed cutoff divider.
  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  const notesRegion = page.getByRole('region', { name: 'Project notes' });
  await expect(notesRegion).toContainText('In every new thread now:');
  await expect(notesRegion).toContainText('of 5 notes');
  await expect(notesRegion).toContainText('of 95 tokens, estimated');
  await expect(notesRegion).toContainText('not in new threads');
  await shot('project-notes');

  // Add a note inline and remove it.
  await notesRegion.getByRole('button', { name: 'Add note' }).click();
  await notesRegion
    .getByLabel('New project note')
    .fill('Decided by the owner: units 4 and 8 become one change.');
  await notesRegion.getByRole('button', { name: 'Save' }).click();
  await expect(notesRegion).toContainText('of 6 notes');
  await expect(notesRegion).toContainText(
    'Decided by the owner: units 4 and 8 become one change.'
  );
  await notesRegion
    .getByRole('button', { name: /Remove note: Decided by the owner/ })
    .click({ force: true });
  await expect(notesRegion).toContainText('of 5 notes');

  // Empty budget input shows validation error instead of silently saving 0.
  await notesRegion.getByRole('button', { name: 'Change' }).click();
  await notesRegion.getByLabel('Notes token budget').fill('');
  await notesRegion.getByRole('button', { name: 'Save' }).click();
  await expect(notesRegion.getByRole('alert')).toContainText(
    'Enter a whole number'
  );
  // Change notes token budget inline -> all 5 notes fit.
  await notesRegion.getByLabel('Notes token budget').fill('1500');
  await notesRegion.getByRole('button', { name: 'Save' }).click();
  await expect(notesRegion).toContainText('the newest 5 of 5 notes');
  await expect(notesRegion).toContainText('of 1,500 tokens, estimated');

  // Board 5.3: Switch to Setup tab.
  // Sidebar shows project badge, channels, and agents directly with no group labels.
  await expect(side.locator('.project-group')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Setup' }).click();
  await expect(page.getByRole('heading', { name: 'Setup' })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Agents', exact: true })
  ).toContainText('Lead');
  await expect(
    page.getByRole('region', { name: 'Agents', exact: true })
  ).toContainText('Builder');
  await expect(page.getByRole('region', { name: 'Channels' })).toContainText(
    'unit-8'
  );
  await shot('project-setup');

  // Change project colour & icon inline from Setup -> "Colour and icon".
  const appearanceRow = page.getByRole('region', { name: 'Colour and icon' });
  await appearanceRow.getByRole('button', { name: 'Change' }).click();
  await appearanceRow.getByRole('radio', { name: 'Emerald' }).click();
  await appearanceRow.getByRole('radio', { name: 'terminal' }).click();
  await shot('project-setup-appearance');
  await expect(appearanceRow).toContainText('Emerald · terminal');
  await appearanceRow.getByRole('button', { name: 'Done' }).click();

  // Board 5.4: Open Instructions for agents subview.
  await page
    .getByRole('region', { name: 'Instructions for agents' })
    .getByRole('button', { name: 'Open' })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Instructions for agents' })
  ).toBeVisible();
  const startsWith = page.getByRole('region', {
    name: 'What a thread starts with',
  });
  await expect(startsWith).toContainText('These instructions');
  await expect(startsWith).toContainText('The role of the agent');
  await expect(startsWith).toContainText('The other agents');
  await expect(startsWith).toContainText('Latest notes');
  await expect(startsWith).toContainText('up to 1,500');
  await expect(startsWith).toContainText('How Agent Kit works');
  await shot('project-instructions');
});
