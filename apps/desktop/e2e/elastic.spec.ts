import { mkdirSync } from 'node:fs';
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { Harness } from './harness.ts';

// Elastic (Scalable) Machines UI: Settings fleet list, 3-tab drill-in,
// unified Machine & Workspace pickers with host-disabled bypass, and Project Agents.

let h: Harness;
let app: ElectronApplication;
let page: Page;

const SHOTS = process.env.SHOTS;
const shoot = async (name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${SHOTS}/${name}-${colorScheme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

test.beforeEach(async () => {
  h = new Harness('studio-mac', 'all');
  await h.startService();
  ({ app, page } = await h.openApp());
});

test.afterEach(async () => {
  await h.close();
});

const panel = () => page.getByRole('dialog', { name: 'Settings' });

test('configures a scalable machine, edits egress proxy rules, bypasses disabled host provider in NewThread, and assigns to a Project Agent', async () => {
  // 1. Open Settings -> Machines and create a Scalable Machine.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(panel()).toBeVisible();
  await expect(
    panel().getByRole('region', { name: 'Scalable machines' })
  ).toBeVisible();

  await panel()
    .getByRole('button', { name: 'Add scalable machine', exact: true })
    .click();
  await expect(panel().getByText('Add scalable machine')).toBeVisible();

  await panel().getByLabel('Name').fill('Local Docker Sandbox');
  await panel()
    .getByLabel('Claude setup token')
    .fill('sk-ant-oat01-demo-token-for-ui-test');
  await panel()
    .getByRole('button', { name: 'Create scalable machine', exact: true })
    .click();

  // Lands directly in the 3-tab Scalable Machine drill-in (Overview tab).
  await expect(
    panel().getByText('Active containers', { exact: true })
  ).toBeVisible();
  await expect(
    panel().getByText('Proxy allowlist', { exact: true })
  ).toBeVisible();
  await shoot('elastic-overview');

  // 2. Environment & Egress tab: add a custom egress proxy rule and save.
  await panel()
    .getByRole('radio', { name: 'Environment & Egress', exact: true })
    .click();
  await expect(panel().getByText('Secret stored on host')).toBeVisible();
  await panel()
    .getByRole('button', { name: 'Add egress rule', exact: true })
    .click();
  await panel().getByLabel('Rule name').fill('GitHub API');
  await panel()
    .getByLabel('Allowed hosts')
    .fill('api.github.com, uploads.github.com');
  await panel()
    .getByRole('button', { name: 'Save changes', exact: true })
    .click();
  await expect(panel().getByText('Saved and applied to pool.')).toBeVisible();
  await expect(panel().getByLabel('Allowed hosts')).toHaveValue(
    'api.github.com, uploads.github.com'
  );
  await panel()
    .locator('.panel-body')
    .evaluate((el) => {
      el.scrollTop = 0;
    });
  await shoot('elastic-egress');

  // 3. Activity & Audit tab renders cleanly.
  await panel()
    .getByRole('radio', { name: 'Activity & Audit', exact: true })
    .click();
  await expect(panel().getByText('Egress proxy audit log')).toBeVisible();
  await expect(panel().getByText('Usage history')).toBeVisible();

  // 4. Navigate back via breadcrumb to Settings -> Machines fleet list.
  await panel()
    .getByRole('button', { name: 'Machines', exact: true })
    .first()
    .click();
  await expect(panel().getByText('Local Docker Sandbox')).toBeVisible();
  await expect(
    panel().getByText('Docker · Claude · Proxy allowlist · 0/3 running')
  ).toBeVisible();
  await shoot('elastic-fleet');

  // Close Settings.
  await panel().getByRole('button', { name: 'Close' }).click();
  await expect(panel()).toBeHidden();

  // 5. Disable host Claude completely, then pick Local Docker Sandbox in NewThread.
  await h.call('PATCH', 'providers/claude', { enabled: false });

  await page.getByRole('button', { name: 'Machine', exact: true }).click();
  await expect(page.getByText('Scalable machines')).toBeVisible();
  await page.getByRole('menuitem', { name: /Local Docker Sandbox/ }).click();

  await expect(
    page.getByRole('button', { name: 'Machine', exact: true })
  ).toContainText('Local Docker Sandbox');
  // Host Claude is disabled, yet the composer stays enabled (no host provider error banner!).
  await expect(
    page.getByPlaceholder('What should the agent do?')
  ).toBeEnabled();

  // Workspace picker appears instead of host folder browser; choose a git repo.
  await page.getByRole('button', { name: 'Workspace', exact: true }).click();
  await page.getByRole('menuitem', { name: /Git repository/ }).click();
  const gitDlg = page.getByRole('dialog', {
    name: 'Clone git repository into container',
  });
  await gitDlg
    .getByPlaceholder('owner/repo or https://github.com/owner/repo.git')
    .fill('example/demo-repo');
  await gitDlg.getByPlaceholder('main').fill('main');
  await gitDlg
    .getByRole('button', { name: 'Use repository', exact: true })
    .click();
  await expect(
    page.getByRole('button', { name: 'Workspace', exact: true })
  ).toContainText('example/demo-repo@main');
  await shoot('elastic-composer');

  // 6. Assign Local Docker Sandbox to a Project Agent and verify persistence.
  await h.call('PUT', 'projects/p_sandbox', {
    id: 'p_sandbox',
    name: 'Sandbox Project',
    notes: '',
    head: null,
    updated: Date.now(),
    members: [],
  });
  await page
    .getByRole('button', { name: 'Sandbox Project', exact: true })
    .hover();
  await page.getByRole('button', { name: 'Add to Sandbox Project' }).click();
  await page.getByRole('menuitem', { name: 'Add an agent…' }).click();
  const addAgentDlg = page.getByRole('dialog', {
    name: 'Add an agent to Sandbox Project',
  });
  await addAgentDlg.getByLabel('Name').fill('Runner');
  await addAgentDlg
    .getByRole('button', { name: 'Machine', exact: true })
    .click();
  await page.getByRole('menuitem', { name: /Local Docker Sandbox/ }).click();
  await addAgentDlg.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(addAgentDlg).toBeHidden();
  await expect
    .poll(async () => {
      const m = await h.call<{
        projects: {
          id: string;
          members: { name: string; elasticMachine?: string }[];
        }[];
      }>('GET', 'machine');
      const proj = m.projects.find((p) => p.id === 'p_sandbox');
      return proj?.members.find((x) => x.name === 'Runner')?.elasticMachine;
    })
    .toBeTruthy();

  // 7. Verify deleting the scalable machine cleans up cleanly.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await panel()
    .getByRole('button', { name: /Local Docker Sandbox/ })
    .click();
  await panel().getByRole('button', { name: 'Delete', exact: true }).click();
  await panel()
    .getByRole('button', { name: 'Confirm delete', exact: true })
    .click();
  await expect(panel().getByText('No scalable machines yet')).toBeVisible();
  void app;
});

test('configures a managed machine, toggles keep awake, uses unified Folder picker in NewThread, and assigns to a Project Agent', async () => {
  // 1. Open Settings -> Machines and create a Managed Machine.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(panel()).toBeVisible();
  await expect(
    panel().getByRole('region', { name: 'Managed machines' })
  ).toBeVisible();

  await panel()
    .getByRole('button', { name: 'Add managed machine', exact: true })
    .click();
  await expect(panel().getByText('Add managed machine')).toBeVisible();

  await panel().getByLabel('Name').fill('Local Dev Box');
  await panel()
    .getByRole('radio', { name: 'Persistent login', exact: true })
    .click();
  await panel().getByLabel('Persistent disk (GB)').fill('20');
  await panel().getByRole('switch', { name: 'Keep awake' }).click();
  await panel()
    .getByRole('button', { name: 'Create managed machine', exact: true })
    .click();

  // Lands directly in the Managed Machine Overview tab.
  await expect(
    panel().getByText('Persistent disk', { exact: true })
  ).toBeVisible();
  await expect(panel().getByText('20 GB', { exact: true })).toBeVisible();
  await expect(panel().getByText('Power & auto-pause')).toBeVisible();
  await expect(
    panel().getByText('Keep awake is on — stays running until paused manually.')
  ).toBeVisible();
  await shoot('managed-overview');

  // Toggle Keep awake off live from the Overview tab.
  await panel().getByRole('switch', { name: 'Keep awake' }).click();
  await expect(
    panel().getByText(/Auto-pauses after 15 min idle/)
  ).toBeVisible();

  // 2. Environment & Egress tab: switch from persistent login to host proxy credentials & add allowlist rule.
  await panel()
    .getByRole('radio', { name: 'Environment & Egress', exact: true })
    .click();
  await expect(panel().getByText('Stored on persistent disk')).toBeVisible();
  await panel()
    .getByRole('radio', { name: 'Setup token', exact: true })
    .click();
  await panel()
    .getByPlaceholder('Paste setup token or API key…')
    .fill('sk-ant-oat01-demo-managed-token');
  await panel().getByRole('radio', { name: 'Allowlist', exact: true }).click();
  await panel()
    .getByRole('button', { name: 'Add egress rule', exact: true })
    .click();
  await panel().getByLabel('Rule name').fill('GitHub API');
  await panel().getByLabel('Allowed hosts').fill('api.github.com');
  await panel()
    .getByRole('button', { name: 'Save changes', exact: true })
    .click();
  await expect(
    panel().getByText('Saved managed machine settings.')
  ).toBeVisible();
  await expect(panel().getByText('Secret stored on host')).toBeVisible();
  await panel()
    .locator('.panel-body')
    .evaluate((el) => {
      el.scrollTop = 0;
    });
  await shoot('managed-egress');

  // 3. Navigate back to Machines fleet list and verify Managed section.
  await panel()
    .getByRole('button', { name: 'Machines', exact: true })
    .first()
    .click();
  await expect(panel().getByText('Local Dev Box')).toBeVisible();
  await expect(
    panel().getByText('Docker · Claude · 20 GB disk · Proxy allowlist')
  ).toBeVisible();
  await shoot('managed-fleet');

  // Close Settings.
  await panel().getByRole('button', { name: 'Close' }).click();
  await expect(panel()).toBeHidden();

  // 4. Pick Local Dev Box in NewThread and verify the unified Folder picker (not Workspace picker).
  await page.getByRole('button', { name: 'Machine', exact: true }).click();
  await expect(page.getByText('Managed machines')).toBeVisible();
  await page.getByRole('menuitem', { name: /Local Dev Box/ }).click();

  await expect(
    page.getByRole('button', { name: 'Machine', exact: true })
  ).toContainText('Local Dev Box');
  const folderBtn = page.getByRole('button', { name: 'Folder', exact: true });
  await expect(folderBtn).toBeVisible();
  await expect(folderBtn).toContainText('workspace');
  await folderBtn.click();
  await expect(page.getByText('Folders on Local Dev Box')).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'Choose another folder…' })
  ).toBeVisible();
  await shoot('managed-composer');
  await page.keyboard.press('Escape');

  // 5. Assign Local Dev Box to a Project Agent and verify persistence.
  await h.call('PUT', 'projects/p_managed', {
    id: 'p_managed',
    name: 'Managed Project',
    notes: '',
    head: null,
    updated: Date.now(),
    members: [],
  });
  await page
    .getByRole('button', { name: 'Managed Project', exact: true })
    .hover();
  await page.getByRole('button', { name: 'Add to Managed Project' }).click();
  await page.getByRole('menuitem', { name: 'Add an agent…' }).click();
  const addAgentDlg = page.getByRole('dialog', {
    name: 'Add an agent to Managed Project',
  });
  await addAgentDlg.getByLabel('Name').fill('DevBoxAgent');
  await addAgentDlg
    .getByRole('button', { name: 'Machine', exact: true })
    .click();
  await page.getByRole('menuitem', { name: /Local Dev Box/ }).click();
  await addAgentDlg.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(addAgentDlg).toBeHidden();
  await expect
    .poll(async () => {
      const m = await h.call<{
        projects: {
          id: string;
          members: { name: string; elasticMachine?: string }[];
        }[];
      }>('GET', 'machine');
      const proj = m.projects.find((p) => p.id === 'p_managed');
      return proj?.members.find((x) => x.name === 'DevBoxAgent')
        ?.elasticMachine;
    })
    .toBeTruthy();

  // 6. Delete the managed machine cleanly.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await panel()
    .getByRole('button', { name: /Local Dev Box/ })
    .click();
  await panel().getByRole('button', { name: 'Delete', exact: true }).click();
  await panel()
    .getByRole('button', { name: 'Confirm delete', exact: true })
    .click();
  await expect(panel().getByText('No managed machines yet')).toBeVisible();
  void app;
});

test('configures Cloudflare Containers scalable and managed machines and saves host-only tokens', async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(panel()).toBeVisible();

  // T-15: Cloudflare is supported under Add managed machine with snapshot persistence.
  await panel()
    .getByRole('button', { name: 'Add managed machine', exact: true })
    .click();
  await panel().getByLabel('Name', { exact: true }).fill('Cloudflare Dev Box');
  await panel().getByRole('radio', { name: 'Cloudflare', exact: true }).click();
  await expect(
    panel().getByText('Cloudflare Containers', { exact: true })
  ).toBeVisible();
  // Persistent disk (GB) input is hidden for Cloudflare (tier controls disk size).
  await expect(panel().getByLabel('Persistent disk (GB)')).toHaveCount(0);
  await panel().getByLabel('Worker name').fill('ak-cf-managed-demo');
  await panel().getByLabel('Container tier').selectOption('standard-2');
  await panel()
    .getByLabel('Worker URL (optional)')
    .fill('https://ak-cf-managed-demo.example.workers.dev');
  await shoot('cf-managed-add');
  await panel()
    .getByRole('button', { name: 'Create managed machine', exact: true })
    .click();

  // Lands on Managed Overview tab with Start/Keep awake + Cloudflare Deploy/Test connection.
  await expect(panel().getByText('Container snapshot')).toBeVisible();
  await expect(panel().getByText('12 GB tier')).toBeVisible();
  await expect(
    panel().getByRole('button', { name: 'Start', exact: true })
  ).toBeVisible();
  await expect(
    panel().getByRole('button', { name: 'Test connection', exact: true })
  ).toBeEnabled();
  await shoot('cf-managed-overview');

  // Environment & Egress tab hides CPU/Memory/Disk GB inputs for Cloudflare Managed Machines.
  await panel()
    .getByRole('radio', { name: 'Environment & Egress', exact: true })
    .click();
  await expect(panel().getByLabel('Persistent disk (GB)')).toHaveCount(0);
  await expect(panel().getByText(/Admin token saved/)).toBeVisible();
  await panel()
    .locator('.panel-body')
    .evaluate((el) => {
      el.scrollTop = 0;
    });
  await shoot('cf-managed-egress');

  // Delete managed Cloudflare machine cleanly and return to Machines list.
  await panel().getByRole('radio', { name: 'Overview', exact: true }).click();
  await panel().getByRole('button', { name: 'Delete', exact: true }).click();
  await panel()
    .getByRole('button', { name: 'Confirm delete', exact: true })
    .click();
  await expect(panel().getByText('No managed machines yet')).toBeVisible();

  // Also verify Cloudflare Containers scalable pool creation & token hygiene.
  await panel()
    .getByRole('button', { name: 'Add scalable machine', exact: true })
    .click();
  await panel()
    .getByLabel('Name', { exact: true })
    .fill('Cloudflare Sandboxes');
  await panel().getByRole('radio', { name: 'Cloudflare', exact: true }).click();
  await expect(
    panel().getByText('Cloudflare Containers', { exact: true })
  ).toBeVisible();
  await panel().getByLabel('Worker name').fill('ak-cf-demo');
  await panel().getByLabel('Container tier').selectOption('standard-2');
  await panel()
    .getByLabel('Cloudflare Account ID (optional)')
    .fill('acc1234567890');
  await panel()
    .getByRole('button', { name: 'Create scalable machine', exact: true })
    .click();

  // Lands on Overview tab with Cloudflare Worker & container deploy/probe actions.
  await expect(
    panel().getByText('Cloudflare Worker & container', { exact: true })
  ).toBeVisible();
  await expect(
    panel().getByRole('button', {
      name: 'Deploy worker & container',
      exact: true,
    })
  ).toBeVisible();
  await expect(
    panel().getByRole('button', { name: 'Test connection', exact: true })
  ).toBeDisabled();

  // Switch to Environment & Egress tab: auto-generated Admin token saved, update Worker URL & API token.
  await panel()
    .getByRole('radio', { name: 'Environment & Egress', exact: true })
    .click();
  await expect(panel().getByText(/Admin token saved/)).toBeVisible();
  await panel()
    .getByLabel('Worker URL')
    .fill('https://ak-cf-demo.example.workers.dev');
  await panel()
    .getByLabel('Cloudflare API token')
    .fill('cf-demo-api-token-value');
  await panel()
    .getByRole('button', { name: 'Save changes', exact: true })
    .click();
  await expect(panel().getByText('Saved and applied to pool.')).toBeVisible();
  await expect(panel().getByText(/API token saved/)).toBeVisible();

  // Verify secrets never leak through GET /api/v1/elastic/machines.
  const listed = await h.call<{ machines: unknown[] }>(
    'GET',
    'elastic/machines'
  );
  expect(JSON.stringify(listed)).not.toContain('cf-demo-api-token-value');

  // Back to Overview: Test connection is now enabled, then delete cleanly.
  await panel().getByRole('radio', { name: 'Overview', exact: true }).click();
  await expect(
    panel().getByRole('button', { name: 'Test connection', exact: true })
  ).toBeEnabled();
  await panel().getByRole('button', { name: 'Delete', exact: true }).click();
  await panel()
    .getByRole('button', { name: 'Confirm delete', exact: true })
    .click();
  await expect(panel().getByText('No scalable machines yet')).toBeVisible();
  void app;
});
