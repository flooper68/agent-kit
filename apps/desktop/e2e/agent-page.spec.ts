import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { Project, Thread, ThreadList } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

// Agent page tabs (T-11 Boards 3.1, 3.2, 3.4):
// - Messages: Slack-like DM stream with day dividers, shared channel quotes,
//   seen-by + reaction pills, reply bars, and "Message <Agent>" composer.
// - Work: day-grouped flat topic list newest first, yellow highlight on open
//   topic, resizable side panel with Open full view, and "Show older topics".
// - About: reused Add-an-agent fields & pickers, role history, head of staff,
//   and compact Channels chips with + membership popover.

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

const resize = (width: number, height = 820) =>
  app.evaluate(
    ({ BrowserWindow }, size) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(size[0]!, size[1]!),
    [width, height]
  );

test('Agent page matches Boards 3.1 (Messages), 3.2 (Work), and 3.4 (About)', async () => {
  await resize(1360, 820);
  const work = join(h.folder, 'parser-work');
  mkdirSync(work);

  const project: Project = {
    id: 'p_parser',
    name: 'Parser 3',
    description: 'Expression parser with clear spans.',
    head: 'm_lead',
    members: [
      {
        id: 'm_lead',
        name: 'Lead',
        role: 'Coordinates design and reviews.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'auto',
      },
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Writes the code of the parser. Small changes, each with a test.',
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
        description: 'Project-wide coordination.',
        createdAt: 1_000,
      },
      {
        id: 'c_parser',
        name: 'parser-rewrite',
        description: 'Focused AST refactor.',
        members: ['m_lead'],
        createdAt: 1_100,
      },
    ],
    updated: 1_000,
  };
  await h.call('PUT', `projects/${project.id}`, project);

  const threadOf = async (id: string) =>
    (await h.call<ThreadList>('GET', 'threads')).threads.find(
      (t) => t.id === id
    )!;
  const waitIdle = (id: string) =>
    expect.poll(async () => (await threadOf(id)).status).toBe('idle');

  // Seed one channel reply and two direct topics for Builder.
  await h.call('POST', 'channels/c_general/messages', {
    projectId: project.id,
    text: '@Builder check operator precedence table',
    localOnly: true,
  });
  await expect
    .poll(
      async () =>
        (await h.call<ThreadList>('GET', 'threads')).threads.filter(
          (t) => t.member === 'm_builder' && t.channel === 'c_general'
        ).length
    )
    .toBe(1);
  const chanThread = (await h.call<ThreadList>('GET', 'threads')).threads.find(
    (t) => t.member === 'm_builder' && t.channel === 'c_general'
  )!;
  await waitIdle(chanThread.id);

  const t1 = await h.call<Thread>('POST', 'threads', {
    member: 'm_builder',
    message: { text: 'Draft lexer tokens' },
  });
  await waitIdle(t1.id);

  const t2 = await h.call<Thread>('POST', 'threads', {
    member: 'm_builder',
    message: { text: 'See if the tests can start faster.' },
  });
  await waitIdle(t2.id);

  // Open Builder's page: lands on Slack-like Messages tab (Board 3.1).
  const side = page.getByRole('navigation', { name: 'Threads' });
  await side.getByRole('button', { name: 'Builder', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Builder' })).toBeVisible();
  await expect(
    page.getByRole('complementary', { name: 'Details' })
  ).toHaveCount(0);

  const tabs = page.getByRole('tablist', { name: 'Agent sections' });
  await expect(tabs.getByRole('tab', { name: 'Messages' })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  const log = page.getByRole('log', { name: 'Messages with Builder' });
  await expect(log.locator('article.channel-msg')).toHaveCount(2);
  await expect(log).not.toContainText('I answered in #general:');
  await expect(log).toContainText('See if the tests can start faster.');
  await expect(page.getByPlaceholder('Message Builder')).toBeVisible();
  await shot('agent-messages');

  // Switch to Work tab: day-grouped list newest first with All / Direct / Channels filters, session in side panel.
  await tabs.getByRole('tab', { name: 'Work' }).click();
  const workRegion = page.getByLabel('Work', { exact: true });
  const workRows = workRegion.locator('button.work-row');
  await expect(workRows).toHaveCount(3);
  await expect(workRows.first()).toContainText(
    'See if the tests can start faster.'
  );
  await expect(workRegion).toContainText('#general');
  await page.getByRole('button', { name: 'Channels', exact: true }).click();
  await expect(workRows).toHaveCount(1);
  await expect(workRows.first()).toContainText('#general');
  await page.getByRole('button', { name: 'Direct', exact: true }).click();
  await expect(workRows).toHaveCount(2);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(workRows).toHaveCount(3);

  // Clicking a Work row highlights it yellow and opens the full session beside it.
  // Work rows run edge-to-edge full width like channel messages, under collapsible day dividers.
  const firstWorkBtn = workRows.first();
  const workBounds = await workRegion.boundingBox();
  const rowBounds = await firstWorkBtn.boundingBox();
  expect(workBounds).not.toBeNull();
  expect(rowBounds).not.toBeNull();
  expect(Math.abs(rowBounds!.width - workBounds!.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(rowBounds!.x - workBounds!.x)).toBeLessThanOrEqual(2);

  const dayToggle = workRegion.locator('.day-divider-pill').first();
  await expect(dayToggle).toBeVisible();
  await dayToggle.click();
  await expect(workRows).toHaveCount(0);
  await dayToggle.click();
  await expect(workRows).toHaveCount(3);

  await firstWorkBtn.click();
  await expect(firstWorkBtn).toHaveAttribute('data-shown', 'true');
  const panel = page.getByRole('complementary', {
    name: 'Topic: See if the tests can start faster.',
  });
  await expect(panel).toBeVisible();
  await expect(
    panel.getByRole('button', { name: 'Open full view' })
  ).toBeVisible();
  await shot('agent-work-panel');

  // Switching to Setup hides the side panel; switching back restores it.
  await tabs.getByRole('tab', { name: 'Setup' }).click();
  await expect(panel).toHaveCount(0);
  await tabs.getByRole('tab', { name: 'Work' }).click();
  await expect(panel).toBeVisible();

  // Escape closes the side panel and returns focus to the Work row button.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(firstWorkBtn).toBeFocused();

  // Open full view navigates to the full thread page, then return to Builder.
  await firstWorkBtn.click();
  await panel.getByRole('button', { name: 'Open full view' }).click();
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'See if the tests can start faster.',
    })
  ).toBeVisible();
  await side.getByRole('button', { name: 'Builder', exact: true }).click();

  // Switch to Setup tab: centered inline-autosave form, Markdown-rendered Role (click to edit, resizable), direct Pause/Resume & Remove actions.
  await tabs.getByRole('tab', { name: 'Setup' }).click();
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue(
    'Builder'
  );
  const rolePreview = page.getByRole('button', {
    name: /Role \(Markdown preview/,
  });
  await expect(rolePreview).toContainText(
    'Writes the code of the parser. Small changes, each with a test.'
  );
  await rolePreview.click();
  const roleBox = page.getByRole('textbox', { name: 'Role' });
  await expect(roleBox).toHaveValue(
    'Writes the code of the parser. Small changes, each with a test.'
  );
  await expect(roleBox).toHaveCSS('resize', 'vertical');
  await expect(page.getByRole('button', { name: 'Earlier roles' })).toHaveCount(
    0
  );
  await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(
    0
  );
  await expect(
    page.getByRole('button', { name: 'Folder', exact: true })
  ).toContainText('parser-work');
  await expect(
    page.getByRole('button', { name: 'Model', exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Permission', exact: true })
  ).toBeVisible();

  // Edit colour & icon via avatar popover and role inline (with Markdown) -> autosaves cleanly with no Save/Reset buttons.
  const appearanceBtn = page.getByRole('button', {
    name: 'Change icon and colour',
  });
  await appearanceBtn.click();
  await page.getByRole('radio', { name: 'Emerald' }).click();
  await page.getByRole('searchbox', { name: 'Filter agent icons' }).fill('bot');
  await page.getByRole('radio', { name: 'bot' }).click();
  await page.getByRole('searchbox', { name: 'Filter agent icons' }).fill('');
  await shot('agent-setup-appearance');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Role \(Markdown preview/ }).click();
  const roleEdit = page.getByRole('textbox', { name: 'Role' });
  await roleEdit.fill(
    'Writes the **code** of the parser. Small changes, each with a test. Keeps the examples working.'
  );
  await roleEdit.blur();
  await expect(
    page
      .getByRole('button', { name: /Role \(Markdown preview/ })
      .locator('strong')
  ).toHaveText('code');
  await expect
    .poll(async () => {
      const { projects } = await h.call<{ projects: Project[] }>(
        'GET',
        'machine'
      );
      const saved = projects[0]?.members.find((m) => m.id === 'm_builder');
      return `${saved?.color ?? ''}:${saved?.icon ?? ''}:${saved?.role ?? ''}`;
    })
    .toBe(
      'emerald:bot:Writes the **code** of the parser. Small changes, each with a test. Keeps the examples working.'
    );
  await appearanceBtn.click();
  await expect(page.getByRole('radio', { name: 'Emerald' })).toHaveAttribute(
    'aria-checked',
    'true'
  );
  await expect(page.getByRole('radio', { name: 'bot' })).toHaveAttribute(
    'aria-checked',
    'true'
  );
  await page.keyboard.press('Escape');

  // Direct Pause / Resume actions on the Setup page.
  await page.getByRole('button', { name: 'Pause agent' }).click();
  await expect(
    page.getByRole('button', { name: 'Resume agent' })
  ).toBeVisible();
  await page.getByRole('button', { name: 'Resume agent' }).click();
  await expect(page.getByRole('button', { name: 'Pause agent' })).toBeVisible();
  await shot('agent-setup');

  // Channels section shows compact chips + popover for explicit channels.
  const channelsSection = page.getByRole('region', { name: 'Channels' });
  await expect(channelsSection).toContainText('Channels · 1');
  await expect(channelsSection).toContainText('general');
  await channelsSection
    .getByRole('button', { name: 'Manage channel membership' })
    .click();
  const parserToggle = page.getByRole('checkbox', {
    name: 'Member of #parser-rewrite',
  });
  await expect(parserToggle).toHaveAttribute('aria-checked', 'false');
  await parserToggle.click();
  await expect(parserToggle).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(channelsSection).toContainText('Channels · 2');
  await expect(channelsSection).toContainText('parser-rewrite');
  await shot('agent-about');

  // Hand over Head of staff from About tab.
  const headCheck = page.getByRole('checkbox', { name: /Head of staff/ });
  await expect(headCheck).toHaveAttribute('aria-checked', 'false');
  await headCheck.click();
  await expect(headCheck).toBeDisabled();
});
