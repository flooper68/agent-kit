const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

module.exports = async function checkCLI(p, url, mcp, signInFixture) {
  const home = fs.mkdtempSync(join(tmpdir(), 'ak-cli-test-'));
  const button = (name) => p.getByRole('button', { name, exact: true });
  const run = async (args, key = '', authorize = false, expected = 0) => {
    const child = spawn(process.execPath, ['platform/cli/ak.mjs', ...args], {
      env: { HOME: home, AK_URL: url, AK_API_KEY: key },
    });
    let out = '',
      err = '';
    const done = once(child, 'close');
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    try {
      if (authorize) {
        await Promise.race([once(child.stderr, 'data'), done]);
        const link = err.trim().split('\n').at(-1);
        if (!link.startsWith(url + '/api/auth/oauth2/authorize?'))
          throw new Error('CLI authorization URL missing');
        await p.goto(link);
        await signInFixture();
        await button('Allow').click();
        await p.getByText('Return to the terminal', { exact: false }).waitFor();
      }
      const [status] = await done;
      if (key) assert.ok(!out.includes(key) && !err.includes(key));
      assert.equal(status, expected, 'Unexpected CLI result for ' + args[0]);
      return status ? null : JSON.parse(out);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  };
  try {
    await run(['status'], '', false, 1);
    await button('Back to app').click();
    await button('Profile menu').click();
    await button('Log out').click();
    await p.getByLabel('Email address').waitFor();
    await run(['login', '--no-browser'], '', true);
    assert.equal((await run(['status'])).login, 'OAuth');
    assert.equal((await run(['setup', 'status'])).state, 'unlinked');
    await run([
      'setup',
      'link',
      JSON.stringify({
        alias: 'default',
        slot: 'AK_OWNER_ANTHROPIC_TEST',
        expiresAt: '2098-01-01T00:00:00Z',
      }),
    ]);
    assert.equal((await run(['setup', 'status'])).billing, 'Anthropic API');
    assert.equal((await run(['providers', 'list'])).length, 1);
    const chat = await run(['threads', 'start', '{"title":"OAuth Chat"}']);
    await run([
      'threads',
      'send',
      JSON.stringify({ thread: chat.id, message: 'Fixture' }),
    ]);
    await p.goto(url + '/threads?id=' + chat.id);
    await p.getByText(/Simulated Chat\. Ask me/).waitFor({ timeout: 18000 });
    const files = fs.readdirSync(join(home, '.agent-kit', 'cli'));
    assert.equal(files.length, 1);
    assert.equal(
      fs.statSync(join(home, '.agent-kit', 'cli', files[0])).mode & 0o777,
      0o600
    );
    const names = (tools) => tools.map((t) => t.name).sort();
    assert.deepEqual(names(await run(['tools'])), names(mcp));
    assert.ok(
      (await run(['help', 'create_environment'])).inputSchema.properties
        .repository
    );
    assert.ok(Array.isArray(await run(['threads', 'list'])));
    assert.equal((await run(['logout'])).disconnected, true);
    await run(['status'], '', false, 1);
    console.log('CLI browser OAuth, action parity and logout passed');
    await p.goto(url + '/connections');
    await p.locator('.ak-pages #workspace').waitFor();
    assert.equal(
      await p.getByText(/Agent Kit CLI [a-zA-Z0-9_-]{6}/).count(),
      0
    );
    await p.screenshot({ path: 'tmp/cli-connections.png', fullPage: true });
    await p.getByLabel('Key name').fill('Automation test');
    for (const permission of ['threads', 'setup', 'runs'])
      await p
        .locator('input[name=permission][value=' + permission + ']')
        .check();
    await button('Create API key').click();
    const key = await p.locator('#issued-key').inputValue();
    assert.ok(/^ak_[a-f0-9]{64}$/.test(key));
    await p.getByRole('link', { name: 'Done', exact: true }).click();
    await p.locator('.ak-pages #workspace').waitFor();
    assert.equal(await p.locator('#issued-key').count(), 0);
    assert.ok(!(await p.content()).includes(key));
    await p.setViewportSize({ width: 390, height: 844 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await p.locator('html.dark').waitFor({ state: 'attached' });
    await p.screenshot({ path: 'tmp/cli-mobile.png', fullPage: true });
    await p.setViewportSize({ width: 1366, height: 850 });
    await p.emulateMedia({ colorScheme: 'light' });
    assert.equal((await run(['status'], key)).login, 'API key');
    assert.ok(!names(await run(['tools'], key)).includes('manage_credentials'));
    await run(['credentials', 'list'], key, false, 1);
    await run(['call', 'approve_review'], key, false, 1);
    await run(['threads', 'read', '{}'], key, false, 1);
    const env = await run(
      [
        'environments',
        'create',
        JSON.stringify({
          name: 'CLI sample',
          repository: 'flooper68/agent-kit',
        }),
      ],
      key
    );
    assert.equal(env.workspace.sha.length, 40);
    const { id: thread } = await run(
      ['threads', 'start', '{"title":"CLI Chat"}'],
      key
    );
    await run(
      ['threads', 'send', JSON.stringify({ thread, message: 'Fixture' })],
      key
    );
    const history = await run(
      ['call', 'read_thread', JSON.stringify({ thread })],
      key
    );
    assert.equal(history.messages[0].actor, 'CLI client');
    await button('Revoke').click();
    await button('Confirm').click();
    await p
      .getByText('Automation test', { exact: false })
      .waitFor({ state: 'detached' });
    await run(['status'], key, false, 1);
    console.log(
      'One-time key display, CLI setup, actor, denial and revocation passed'
    );
  } finally {
    fs.rmSync(home, { force: true, recursive: true });
  }
};
