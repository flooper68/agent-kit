import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { ChannelMessage, Project } from '@agent-kit/protocol';
import { Harness } from './harness.ts';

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

test('Agent Work and Channel Inspect run side panels show full thread controls, Session context, and clickable TextViewer', async () => {
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(1360, 880)
  );

  const work = join(h.folder, 'parser-ctx');
  mkdirSync(work, { recursive: true });
  const project: Project = {
    id: 'p_ctx',
    name: 'Parser 3',
    description:
      '# Parser 3 Instructions\n\nKeep changes small, tested, and readable. Document invariants in project notes.',
    head: 'm_builder',
    color: 'indigo',
    icon: 'cpu',
    notesBudget: 120,
    channels: [
      {
        id: 'c_general',
        name: 'general',
        description: 'Project-wide coordination and quick questions.',
        createdAt: Date.now() - 60_000,
      },
    ],
    members: [
      {
        id: 'm_builder',
        name: 'Builder',
        role: 'Writes parser code and keeps unit tests fast and deterministic.',
        machine: 'test-mac',
        folder: work,
        agent: 'fake',
        model: null,
        effort: null,
        permission: 'edits',
        color: 'emerald',
        icon: 'bot',
      },
    ],
    updated: Date.now(),
  };
  await h.call('PUT', `projects/${project.id}`, project);

  await h.call('POST', `projects/${project.id}/notes`, {
    text: 'Grammar suite runs in 12s after caching AST fixtures.',
  });
  await h.call('POST', `projects/${project.id}/notes`, {
    text: 'Release target is 3.0 with zero breaking config changes.',
  });

  // Seed a direct topic and a channel-backed run for Builder.
  await h.call('POST', 'threads', {
    member: 'm_builder',
    message: { text: 'Audit tokeniser edge cases for negative floats.' },
  });
  await h.call<ChannelMessage>('POST', 'channels/c_general/messages', {
    projectId: project.id,
    text: '@Builder check the #general parser checklist.',
  });

  // 1. Open Builder -> Work tab and open the direct run in the side panel.
  await page.getByRole('button', { name: 'Builder' }).first().click();
  await page.getByRole('tab', { name: 'Work' }).click();
  await page
    .getByRole('button', { name: /Audit tokeniser edge cases/ })
    .click();

  const panel = page.locator('aside.topic-panel');
  await expect(panel).toBeVisible();

  // Verify full thread menu actions, terminal toggle, and activity toggle exist in the side panel.
  await expect(
    panel.getByRole('button', { name: 'Show terminal' })
  ).toBeVisible();
  const menuBtn = panel.getByRole('button', { name: /^Actions for / });
  await expect(menuBtn).toBeVisible();
  await menuBtn.click();
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'Schedule a message…' })
  ).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'Restart agent' })
  ).toBeVisible();
  await page.keyboard.press('Escape');

  // Toggle Activity drawer inside the side panel and inspect Session context.
  await panel.getByRole('button', { name: 'Show activity' }).click();
  const activity = panel.locator('aside#activity');
  await expect(activity).toBeVisible();
  await expect(
    activity.getByRole('button', { name: /Project · Parser 3/ })
  ).toBeVisible();
  await expect(
    activity.getByRole('button', { name: /Role · Builder/ })
  ).toBeVisible();
  await expect(
    activity.getByRole('button', { name: /Project notes \(2\)/ })
  ).toBeVisible();
  await expect(
    activity.getByRole('button', { name: /Message history \(1\)/ })
  ).toBeVisible();
  await shot('run-panel-activity');

  // Click Project notes to open full notes in TextViewer.
  await activity.getByRole('button', { name: /Project notes \(2\)/ }).click();
  const viewer = page.getByRole('dialog', { name: 'Injected project notes' });
  await expect(viewer).toBeVisible();
  await expect(viewer).toContainText('Grammar suite runs in 12s');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  // Activity drawer stays open after Escape closes the viewer first.
  await expect(activity).toBeVisible();

  // Click Instructions row to open full instructions in TextViewer.
  await activity
    .getByRole('button', { name: /# The project: Parser 3/ })
    .click();
  const instViewer = page.getByRole('dialog', { name: 'Session instructions' });
  await expect(instViewer).toBeVisible();
  await expect(instViewer).toContainText('Parser 3 Instructions');
  await shot('instructions-viewer');
  await page.keyboard.press('Escape');
  await expect(instViewer).toHaveCount(0);
  // Pressing Escape again closes only the Activity card while keeping the run side panel open.
  await page.keyboard.press('Escape');
  await expect(activity).toHaveCount(0);
  await expect(panel).toBeVisible();

  // 2. Open #general -> Inspect run side panel and verify full controls + Channel context.
  await page
    .getByRole('button', { name: /^general$/ })
    .first()
    .click();
  await page.getByRole('button', { name: /1 reply/ }).click();
  await page.getByRole('button', { name: 'Inspect run' }).click();

  const chPanel = page.locator('aside.topic-panel');
  await expect(
    chPanel.getByRole('button', { name: 'Back to topic' })
  ).toBeVisible();
  await expect(
    chPanel.getByRole('button', { name: /^Actions for / })
  ).toBeVisible();
  await chPanel.getByRole('button', { name: 'Show activity' }).click();
  const chActivity = chPanel.locator('aside#activity');
  await expect(
    chActivity.getByRole('button', { name: /Channel · #general/ })
  ).toBeVisible();
  await shot('channel-inspect-activity');
});
