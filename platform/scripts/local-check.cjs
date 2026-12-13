// Local only. Uses the fake owner@example.test in a disposable Wrangler instance.
// Run from the repository root with: node platform/scripts/local-check.cjs PORT
const { chromium } = require('playwright'),
  assert = require('node:assert/strict'),
  fs = require('fs');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const p = await browser.newPage({ viewport: { width: 1366, height: 850 } });
  p.setDefaultTimeout(9000);
  assert.match(process.argv[2] ?? '', /^\d{4,5}$/);
  const url = 'http://127.0.0.1:' + process.argv[2];
  try {
    await p.goto(url + '/app');
    assert.equal(new URL(p.url()).pathname, '/sign-in');
    await p.screenshot({ path: 'tmp/p-signin.png' });
    await p.getByLabel('Email address').fill('owner@example.test');
    await p.getByRole('button', { name: /Email me a code/ }).click();
    await p.getByLabel('Sign-in code').waitFor();
    const folder = 'platform/apps/web/dist/server/.wrangler/tmp/email';
    const mail = fs
      .readdirSync(folder, { recursive: true })
      .filter((x) => x.endsWith('.txt'))
      .map((x) => folder + '/' + x)
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    const value = fs.readFileSync(mail, 'utf8').match(/\b\d{8}\b/)[0];
    await p.getByLabel('Sign-in code').fill(value);
    await p.getByRole('button', { name: /Open console/ }).click();
    console.log('Local owner verified', new URL(p.url()).pathname);

    const btn = (name, s = p) => s.getByRole('button', { name, exact: true });
    const msg = (s) => s.getByRole('textbox', { name: 'Message', exact: true });
    const panes = p.locator('.ak-pane'),
      left = panes.first(),
      right = panes.nth(1);
    const details = async (s) => btn('Thread details', s).click();
    {
      assert.equal(new URL(p.url()).pathname, '/app');
      const name = 'Checkout reliability ' + Date.now();
      await msg(left).fill(name);
      await msg(left).press('Enter');
      await left
        .locator('.bubble')
        .getByText(name)
        .or(left.locator('.bubble').filter({ hasText: name }))
        .first()
        .waitFor();
      await msg(left).fill('Keep the parent draft');
      await btn('Thread actions', left).click();
      await btn('New child thread', left).click();
      await btn('Thread settings', right).click();
      await right.getByLabel('Thread title').fill('Review ' + name);
      await btn('Create thread', right).click();
      await details(right);
      await btn('Sleep', right).click();
      await right
        .locator('.pane-name')
        .getByText(/Sleeping/)
        .waitFor();
      await msg(right).fill('Run mobile check');
      await btn('Send message', right).click();
      await right.getByText('Run mobile check', { exact: true }).waitFor();
      await btn('Acknowledge', right).click();
      await right.getByText('Acknowledged', { exact: true }).waitFor();
      await details(right);
      await right.locator('summary').filter({ hasText: 'Activity' }).click();
      await right.getByText(/thread.woken/).waitFor();
      await right.getByText(/message.acknowledged/).waitFor();
      await btn('Close details', right).click();
      await msg(right).fill('Check returned');
      await btn('Thread actions', right).click();
      await btn('Send to thread', right).click();
      await right.getByLabel('Destination').selectOption({ label: name });
      await p.reload();
      assert.equal(await msg(left).inputValue(), 'Keep the parent draft');
      assert.equal(await msg(right).inputValue(), 'Check returned');
      await btn('Send to destination', right).click();
      await left.locator('.ak-log').getByText('Check returned').waitFor();
      await btn('Pane layout', left).click();
      await btn('Stack panes', left).click();
      const divider = p.getByRole('separator', { name: 'Resize panes' });
      assert.equal(
        await divider.getAttribute('aria-orientation'),
        'horizontal'
      );
      await divider.press('ArrowDown');
      assert.equal(await divider.getAttribute('aria-valuenow'), '53');
      await btn('Pane layout', right).click();
      await btn('Swap panes', right).click();
      assert.equal(await msg(right).inputValue(), 'Keep the parent draft');
      await btn('Pane layout', right).click();
      await btn('Split side by side', right).click();
      await p.keyboard.press('Control+k');
      await p.getByPlaceholder('Find a page, action or thread…').waitFor();
      await p.keyboard.press('Escape');
      await p.emulateMedia({ colorScheme: 'dark' });
      await p.locator('html.dark').waitFor({ state: 'attached' });
      for (const width of [1440, 1024, 768, 390, 320]) {
        await p.setViewportSize({ width, height: 844 });
        await p.waitForFunction(() =>
          Array.from(
            document.querySelectorAll('header,main,.ak-pane,.ak-editor')
          ).every((node) => node.scrollWidth <= node.clientWidth + 1)
        );
      }
      await p.locator('.ak-mobile-tabs button').nth(1).click();
      await msg(left).waitFor();
      await p.locator('.ak-mobile-tabs button').last().click();
      await msg(right).waitFor();
      await p.setViewportSize({ width: 1366, height: 850 });
      await p.emulateMedia({ colorScheme: 'light' });
      await btn('Profile menu').click();
      await btn('Help').hover();
      await p.getByRole('link', { name: 'User guide', exact: true }).waitFor();
      await p.getByRole('link', { name: 'Settings', exact: true }).click();
      await p.getByLabel('Send messages with').selectOption('modifier');
      await p.getByLabel('Open new splits').selectOption('vertical');
      await p.getByLabel('Search settings').fill('theme');
      await p.getByRole('link', { name: 'Appearance', exact: true }).click();
      await p.getByRole('button', { name: /^dark$/i }).click();
      await p.locator('html.dark').waitFor({ state: 'attached' });
      await p.getByRole('button', { name: /^system$/i }).click();
      await p.getByRole('link', { name: 'Connections', exact: true }).click();
      await p.getByRole('link', { name: 'SSH', exact: true }).click();
      await p.getByRole('heading', { name: 'SSH hosts' }).waitFor();
      await p.getByRole('link', { name: 'MCP clients' }).click();
      await p.getByRole('heading', { name: 'Authorized clients' }).waitFor();
      await p.getByRole('link', { name: 'Environments', exact: true }).click();
      await btn('Back to app').click();
      assert.equal(await msg(right).inputValue(), 'Keep the parent draft');
      await btn('Close pane', left).click();
      await btn('Split view', left).click();
      await p.locator('.ak-panes.stacked').waitFor();
      await btn('Pane layout', left).click();
      await btn('Split side by side', left).click();
      await right
        .locator('.split-options')
        .getByText('Review ' + name)
        .click();
      await right
        .locator('.bubble')
        .filter({ hasText: 'Run mobile check' })
        .waitFor();
      await p.screenshot({ path: 'tmp/p-threads.png' });
      await msg(left).press('Enter');
      assert.ok((await msg(left).inputValue()).includes('\n'));
      await p.goto(url + '/settings');
      await p.getByLabel('Send messages with').selectOption('enter');
      await p.getByLabel('Open new splits').selectOption('horizontal');
      await p.getByRole('link', { name: 'Profile', exact: true }).click();
      await p.getByLabel('Display name').fill('Example operator');
      await btn('Save').click();
      await btn('Back to app').click();
      await btn('Profile menu').getByText('Example operator').waitFor();
      await p.goto(url + '/threads');
      await p.locator('#thread-search').fill(name);
      assert.equal(await p.locator('[data-find]:visible').count(), 2);
      console.log(
        'Split panes, parent and child handoff, sleep, receipts, drafts, mobile and filters passed'
      );
    }
    {
      const fixtureDir = fs.mkdtempSync(
        require('node:path').join(require('node:os').tmpdir(), 'ak-pair-')
      );
      const cli = (...args) => {
        const r = require('node:child_process').spawnSync(
          process.execPath,
          ['platform/controller/ak.mjs', ...args],
          {
            env: {
              ...process.env,
              AK_TEST_DIR: fixtureDir,
              AK_LOCAL_TEST: url,
            },
            encoding: 'utf8',
          }
        );
        if (r.status !== 0) throw new Error(r.stderr.slice(-380));
        return JSON.parse(r.stdout);
      };
      const fixture = cli('init');
      const subject = 'Local laptop ' + Date.now();
      await p.goto(url + '/threads?new=1');
      await p.getByLabel('Thread title').fill(subject);
      await p
        .getByLabel('Preferred environment')
        .selectOption({ label: 'Mac controller' });
      await p.getByText('Create thread').click();
      await p
        .getByLabel('Message', { exact: true })
        .fill('Return the local test receipt.');
      await btn('Send message').click();
      await p
        .locator('.bubble')
        .filter({ hasText: 'Return the local test receipt.' })
        .waitFor();
      const target = p.url();
      await p.goto(url + '/machines?pair=1');
      await p.getByLabel('Machine name').fill(subject);
      await p.getByLabel('Public key').fill(fixture.publicKey);
      await p.getByText('Pair machine').click();
      const panel = p.locator('section').filter({ hasText: fixture.device });
      await panel
        .getByLabel('Mac thread')
        .selectOption({ label: subject + ' · Manual' });
      await panel.getByText('Assign thread').click();
      await p.getByText(subject, { exact: true }).first().waitFor();
      const jobs = cli('list');
      assert.equal(jobs.length, 1);
      assert.equal(
        cli('run', jobs[0].id, '--approve-local-ack').state,
        'completed'
      );
      assert.equal(cli('list').length, 0);
      await p.goto(target);
      await p.getByText('Acknowledged by the paired controller.').waitFor();
      await p.goto(url + '/app');
      await left.getByLabel('Harness', { exact: true }).selectOption('Manual');
      await left
        .getByLabel('Machine', { exact: true })
        .selectOption(fixture.device);
      await msg(left).fill('Verify assignment in the composer');
      await msg(left).press('Enter');
      await left
        .locator('.bubble')
        .filter({ hasText: 'Verify assignment' })
        .waitFor();
      const direct = cli('list');
      assert.equal(direct.length, 1);
      assert.equal(direct[0].harness, 'Manual');
      assert.equal(
        cli('run', direct[0].id, '--approve-local-ack').state,
        'completed'
      );
      await p.goto(url + '/machines');
      await panel.locator('summary').click();
      await panel.getByText('Revoke').click();
      await p.getByRole('button', { name: 'Confirm', exact: true }).click();
      await panel.getByText('Revoked').waitFor();
      assert.throws(() => cli('list'));
      console.log('Pairing, assignment, one delivery and revocation passed.');
    }
    {
      await p.goto(url + '/threads?new=1');
      const name = 'Fixture triage ' + Date.now();
      await p.getByLabel('Thread title').fill(name);
      await p.getByText('Create thread').click();
      await details(left);
      await btn('Sleep').click();
      await left
        .locator('.pane-name')
        .getByText(/Sleeping/)
        .waitFor();
      await p.goto(url + '/workflows?new=1');
      await p.getByLabel('Name', { exact: true }).fill(name);
      await p.getByLabel('Destination').selectOption({ label: name });
      await p.locator('select[name=source]').selectOption('incident');
      await p.getByLabel('Instruction').fill('Review synthetic failure');
      await p.getByText('Create trigger').click();
      for (const label of ['Test poll', 'Test webhook']) {
        const panel = p
          .locator('section')
          .filter({ hasText: name })
          .filter({ hasText: 'Test event delivery' })
          .first();
        await panel.locator('.record-row').click();
        await panel.getByText('Test event delivery').click();
        await panel.getByText(label, { exact: true }).click();
        await p.getByRole('status').waitFor();
      }
      await p.getByText(/Duplicate or inactive/).waitFor();
      await p.locator('summary.record-row').first().click();
      await p.getByText('Open thread →').first().click();
      await p.getByText(/Review synthetic failure/).waitFor();
      assert.equal(await p.getByText(/Review synthetic failure/).count(), 1);
      console.log(
        'Triggered once from poll and webhook, workflow opened target.'
      );
    }
    {
      const fixtureDir = fs.mkdtempSync(
        require('node:path').join(require('node:os').tmpdir(), 'ak-pair-')
      );
      const cli = (...args) => {
        const r = require('node:child_process').spawnSync(
          process.execPath,
          ['platform/controller/ak.mjs', ...args],
          {
            env: {
              ...process.env,
              AK_TEST_DIR: fixtureDir,
              AK_LOCAL_TEST: url,
            },
            encoding: 'utf8',
          }
        );
        if (r.status !== 0) throw new Error(r.stderr.slice(-380));
        return JSON.parse(r.stdout);
      };
      const fixture = cli('init');
      const subject = 'Local laptop ' + Date.now();

      await p.goto(url + '/machines?pair=1');
      await p.getByLabel('Machine name').fill(subject);
      await p.getByLabel('Public key').fill(fixture.publicKey);
      await p.getByText('Pair machine').click();
      await p.getByText(fixture.device).waitFor();
      for (const scenario of [
        'threads',
        'development',
        'support',
        'devops',
        'attribution',
        'marketing',
      ]) {
        await p.goto(url + '/cases');
        const card = p
          .locator('form')
          .filter({ hasText: 'Queue ' + scenario + ' test' });
        await card.locator('select').selectOption({ label: subject });
        await card.locator('button').click();
        await p.locator('.run').first().waitFor();
        const pending = cli('list');
        assert.equal(pending.length, 1);
        assert.equal(
          cli('run', pending[0].id, '--approve-local-fixture').state,
          'completed'
        );
        await p.reload();
        const row = p.locator('.run').first();
        await row.getByText('completed', { exact: true }).waitFor();
        await row.locator('summary').click();
        assert.ok(
          (await row.locator('pre').innerText()).includes('"mode": "fixture"')
        );
        await row.getByText('View trace').click();
        await p.getByText('Timeline', { exact: true }).waitFor();
        await p
          .getByText(/turn.completed/)
          .first()
          .waitFor();
        if (scenario === 'attribution') {
          await p
            .getByText(/coverage.matched/)
            .first()
            .waitFor();
          await p.screenshot({ path: 'tmp/p-ledger.png', fullPage: true });
        }
        console.log(scenario, 'receipt and timeline saved');
      }
      await p.goto(url + '/machines');
      await p
        .locator('section')
        .filter({ hasText: fixture.device })
        .locator('summary')
        .click();
      await p
        .locator('section')
        .filter({ hasText: fixture.device })
        .getByText('Revoke')
        .click();
      await p.getByRole('button', { name: 'Confirm', exact: true }).click();
    }
    await p.getByRole('button', { name: 'Back to app', exact: true }).click();
    await p.getByRole('button', { name: 'Profile menu', exact: true }).click();
    await p.getByRole('button', { name: 'Log out', exact: true }).click();
    await p.getByLabel('Email address').waitFor();
    console.log('Done');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message.slice(0, 320));
  process.exitCode = 1;
});
