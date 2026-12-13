const { chromium } = require('playwright'),
  assert = require('node:assert/strict'),
  fs = require('fs');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const p = await browser.newPage({ viewport: { width: 1366, height: 850 } });
  p.setDefaultTimeout(9000);
  assert.match(process.argv[2] ?? '', /^\d{4,5}$/);
  const url = 'http://127.0.0.1:' + process.argv[2];
  const film = process.argv[3] === '--film';
  try {
    await p.goto(url + '/app');
    assert.equal(new URL(p.url()).pathname, '/sign-in');
    await p.screenshot({ path: 'tmp/p-signin.png' });
    const signInFixture = async () => {
      await p.getByLabel('Email address').fill('owner@example.test');
      await p.getByRole('button', { name: /Email me a code/ }).click();
      await p.getByLabel('Sign-in code').waitFor();
      const folder = film
        ? fs.readFileSync('apps/web/tmp/film-mail-' + process.argv[2], 'utf8')
        : 'platform/apps/web/dist/server/.wrangler/tmp/email';
      const mail = fs
        .readdirSync(folder, { recursive: true })
        .filter((x) => x.endsWith('.txt'))
        .map((x) => folder + '/' + x)
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      const value = fs.readFileSync(mail, 'utf8').match(/\b\d{8}\b/)[0];
      await p.getByLabel('Sign-in code').fill(value);
      await p.getByRole('button', { name: /Open console/ }).click();
    };
    await signInFixture();
    await p.waitForURL(url + '/app');
    console.log('Local owner verified', new URL(p.url()).pathname);

    if (film) {
      const button = (name) => p.getByRole('button', { name, exact: true });
      const message = p.getByLabel('Message', { exact: true });
      assert.equal(
        await p.getByLabel('Machine', { exact: true }).inputValue(),
        'chat'
      );
      const legacy = await p.request.post(url + '/api/chat', {
        headers: { origin: url },
        form: {
          action: 'launch',
          role: 'Chat',
          harness: 'Claude Code',
          target: 'Chat',
          budget: '40000',
          message: 'Saved legacy message',
          request: require('node:crypto').randomUUID(),
        },
      });
      const oldThread = await legacy.json();
      assert.ok(oldThread.id);
      const oldLog = await (
        await p.request.get(url + '/api/chat?id=' + oldThread.id)
      ).json();
      assert.equal(oldLog.turns.length, 0);
      const outsider = await browser.newContext();
      assert.equal(
        (
          await outsider.request.get(url + '/providers', { maxRedirects: 0 })
        ).status(),
        302
      );
      const denied = await outsider.request.post(url + '/providers', {
        maxRedirects: 0,
        form: { action: 'remove_all', confirmation: 'REMOVE ALL' },
      });
      assert.equal(denied.status(), 302);
      assert.equal(
        new URL(denied.headers().location, url).pathname,
        '/sign-in'
      );
      const crossSite = await p.request.post(url + '/providers', {
        headers: { origin: 'https://example.test' },
        maxRedirects: 0,
        form: { action: 'remove_all', confirmation: 'REMOVE ALL' },
      });
      assert.equal(crossSite.status(), 403);
      await outsider.close();
      await p.goto(url + '/providers');
      await p
        .getByRole('heading', { name: 'Providers', exact: true })
        .waitFor();
      await p
        .locator('select[name=binding]')
        .selectOption('claude/AK_OWNER_CLAUDE_WORK');
      await p.getByLabel('Account alias').fill('work');
      const soon = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
      await p.getByLabel('Expires (UTC)', { exact: true }).first().fill(soon);
      await button('Connect provider').click();
      await p.getByText('Expiring soon', { exact: true }).waitFor();
      await p.screenshot({
        path: 'tmp/credentials-desktop.png',
        fullPage: true,
      });
      await p.setViewportSize({ width: 390, height: 844 });
      await p.emulateMedia({ colorScheme: 'dark' });
      await p.locator('html.dark').waitFor({ state: 'attached' });
      await p.screenshot({
        path: 'tmp/credentials-mobile.png',
        fullPage: true,
      });
      await p.setViewportSize({ width: 1366, height: 850 });
      await p.emulateMedia({ colorScheme: 'light' });
      await p
        .locator('summary')
        .filter({ hasText: 'Rotate all credentials' })
        .click();
      await p
        .locator('select[name=slot0]')
        .selectOption('AK_OWNER_CLAUDE_FRESH');
      await p
        .locator('select[name=slot1]')
        .selectOption('AK_OWNER_CLAUDE_NEXT');
      await p.locator('input[name=expiry0]').fill(soon);
      await p.locator('input[name=expiry1]').fill('2099-01-01T12:00');
      await button('Rotate all').click();
      await button('Confirm').click();
      await p.getByText('v2', { exact: true }).first().waitFor();
      console.log(
        'Anonymous denial, linking, expiry warning and atomic bulk rotation passed'
      );
      await p.goto(url + '/app');
      await p.locator('.credential-warning').waitFor();
      await p
        .getByLabel('Provider account', { exact: true })
        .selectOption('work');
      await p.screenshot({ path: 'tmp/chat-default.png' });
      await button('Set up a cloud environment').click();
      await button('Send message').click();
      assert.equal(await button('Approve one chat turn').count(), 0);
      await p
        .locator('.setup-receipt')
        .getByText('Setup script passed')
        .waitFor({ timeout: 18000 });
      await p.getByText(/Simulated Chat · The workspace/).waitFor();
      await p.reload();
      const start = p.locator('.setup-receipt a');
      await start.waitFor();
      await p.screenshot({ path: 'tmp/chat-verified.png' });
      await p.setViewportSize({ width: 390, height: 844 });
      await p.emulateMedia({ colorScheme: 'dark' });
      await p.locator('html.dark').waitFor({ state: 'attached' });
      await p.screenshot({ path: 'tmp/chat-mobile.png' });
      assert.ok(
        await p
          .locator('.setup-receipt')
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      );
      await p.setViewportSize({ width: 1366, height: 850 });
      await p.emulateMedia({ colorScheme: 'light' });
      await start.click();
      await message.waitFor();
      assert.equal(
        await p.getByLabel('Machine', { exact: true }).inputValue(),
        'cloud'
      );
      assert.equal(
        await p.getByLabel('Review environment').inputValue(),
        new URL(p.url()).searchParams.get('cloud')
      );
      await message.fill('Review cancellation.');
      await button('Send message').click();
      assert.equal(await button('Approve one review').count(), 0);
      await p
        .getByText(/Simulated review · Thread cancellation/)
        .waitFor({ timeout: 18000 });
      console.log('Chat → tested environment → automatic review passed');
    }
    {
      await p.goto(url + '/limits');
      await p.getByLabel('Daily token target', { exact: false }).fill('120000');
      await p.getByLabel('Concurrent turns').fill('2');
      await p.getByRole('button', { name: 'Save limits' }).click();
      await p.getByText('limits.updated').first().waitFor();
      assert.equal(await p.getByLabel('Concurrent turns').inputValue(), '2');
      console.log('Limits and audit passed');
    }
    {
      for (const name of ['Tester', 'Editor', 'Manager']) {
        await p.goto(url + '/roles?new=1');
        await p.getByLabel('Name', { exact: true }).fill(name);
        await p.getByLabel('Instructions').fill('Review the isolated project.');
        await p.locator('select[name=harness]').selectOption('Manual');
        if (name === 'Manager')
          for (const v of ['Tester', 'Editor'])
            await p.getByLabel(v + ' v1', { exact: true }).check();
        await p.getByText('Save draft').click();
        const row = p
          .locator('section')
          .filter({ has: p.getByRole('heading', { name, exact: true }) });
        await row.getByText('Publish', { exact: true }).click();
        await row.locator('summary').click();
        await row.getByText('Use role').waitFor();
      }
      await p.goto(url + '/missions?new=1');
      await p.getByLabel('Title', { exact: true }).fill('Checkout recovery');
      await p
        .getByLabel('Brief')
        .fill('Test a checkout flow and verify retry behavior');
      for (const [k, v] of [
        ['manager', 'Manager'],
        ['worker', 'Editor'],
        ['reviewer', 'Tester'],
      ])
        await p
          .locator('select[name=' + k + ']')
          .selectOption({ label: v + ' v1 · Manual' });
      await p.getByText('Create mission').click();
      // A server-rendered result advances the assignment on a new document.
      // Register before clicking so a fast redirect cannot race the next fill.
      const submitResult = async (text) => {
        // The console moves the server form into .ak-pages during hydration.
        const result = p
          .locator('.ak-pages #workspace')
          .getByLabel('Manual result');
        await result.fill(text);
        assert.equal(await result.inputValue(), text);
        await Promise.all([
          p.waitForEvent('framenavigated', (frame) => frame === p.mainFrame()),
          p.getByText('Return result').click(),
        ]);
        await p.waitForLoadState('domcontentloaded');
      };
      for (const text of [
        'Plan ready',
        'First candidate',
        'CHANGES: retry missing',
        'Second candidate',
        'APPROVE: passes',
      ]) {
        await submitResult(text);
      }
      await p.getByText('Accept result').click();
      await p.getByText(/Engineering epic · accepted · Round 2/).waitFor();
      console.log('Full mission with two reviews completed.');
      const sample = Buffer.from('isolated proof');
      await p.locator('input[type=file]').setInputFiles({
        name: 'evidence.txt',
        mimeType: 'text/plain',
        buffer: sample,
      });
      await p.getByText('Save artifact').click();
      const urlProof = await p
        .getByRole('link', { name: 'evidence.txt' })
        .getAttribute('href');
      const proof = await p.request.get(new URL(urlProof, url).href);
      assert.ok(proof.ok());
      assert.deepEqual(await proof.body(), sample);
      const stranger = await browser.newContext();
      assert.equal(
        (await stranger.request.get(new URL(urlProof, url).href)).status(),
        401
      );
      await stranger.close();
      for (const kind of ['marketing', 'support', 'devops']) {
        await p.goto(url + '/missions?new=1');
        await p.locator('select[name=kind]').selectOption(kind);
        await p.getByLabel('Title', { exact: true }).fill(kind + ' handoff');
        await p.getByLabel('Brief').fill('Review ' + kind + ' locally.');
        for (const [k, v] of [
          ['manager', 'Manager'],
          ['worker', 'Editor'],
          ['reviewer', 'Tester'],
        ])
          await p
            .locator('select[name=' + k + ']')
            .selectOption({ label: v + ' v1 · Manual' });
        await p.getByText('Create mission').click();
        for (const text of ['Plan ready', 'Candidate', 'APPROVE: passes']) {
          await submitResult(text);
        }
        await p.getByText('Accept result').waitFor();
      }
      console.log('Business review gates and private artifact verified.');
    }
    {
      const name = 'Fixture profile ' + Date.now();
      await p.goto(url + '/environments?new=1');
      await p.getByLabel('Name', { exact: true }).fill(name);
      await p.getByLabel('Jira').check();
      await p.getByText('Publish revision').click();
      await p.getByText(name, { exact: true }).waitFor();
      await p.goto(url + '/threads?new=1');
      await p.getByLabel('Thread title').fill('Environment ' + name);
      await p
        .getByLabel('Preferred environment')
        .selectOption({ label: 'Mac controller' });
      await p
        .locator('select[name=environment]')
        .selectOption({ label: name + ' v1 · Mac controller' });
      await p.getByText('Create thread').click();
      await p
        .getByRole('button', { name: 'Thread details', exact: true })
        .click();
      await p.getByText(name + ' · v1 · default', { exact: true }).waitFor();
      console.log('Pinned environment verified');
    }
    {
      const crypto = require('node:crypto');
      p.on('response', async (r) => {
        if (r.url().endsWith('/oauth2/consent')) {
          console.log('Consent HTTP', r.status());
          if (!r.ok()) {
            const err = await r.json().catch(() => ({}));
            console.log('Reason', err.error || err.code);
          }
        }
      });
      const callback = 'http://127.0.0.1:49173/callback';
      const headers = { origin: url };
      const mcp = url + '/mcp';
      assert.equal((await p.request.get(mcp)).status(), 401);
      const discovery = await p.request.get(
        url + '/.well-known/oauth-protected-resource/mcp'
      );
      assert.equal(discovery.status(), 200);
      const label = 'Local fixture ' + Date.now();
      const reg = await p.request.post(url + '/api/auth/oauth2/register', {
        headers,
        data: {
          application_type: 'native',
          client_name: label,
          redirect_uris: [callback],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          scope: 'openid profile email offline_access',
          resources: [mcp],
        },
      });
      if (!reg.ok()) {
        const err = await reg.json();
        console.log(
          'registration',
          err.error,
          err.error_description || err.message
        );
      }
      assert.equal(reg.status(), 201);
      const { client_id } = await reg.json();
      const verifier = crypto.randomBytes(48).toString('base64url');
      const params = new URLSearchParams({
        client_id,
        redirect_uri: callback,
        response_type: 'code',
        code_challenge: crypto
          .createHash('sha256')
          .update(verifier)
          .digest('base64url'),
        code_challenge_method: 'S256',
        scope: 'openid profile email offline_access',
        resource: mcp,
        state: crypto.randomUUID(),
        prompt: 'consent',
      });
      let code = null;
      await p.route(callback + '*', (route) => {
        const target = new URL(route.request().url());
        assert.equal(target.searchParams.get('state'), params.get('state'));
        code = target.searchParams.get('code');
        return route.fulfill({ contentType: 'text/plain', body: 'Authorized' });
      });
      await p.goto(url + '/api/auth/oauth2/authorize?' + params);
      console.log('Consent path', new URL(p.url()).pathname);
      await p.getByRole('button', { name: 'Allow', exact: true }).click();
      await p.getByText('Authorized', { exact: true }).waitFor();
      assert.ok(code);
      const res = await p.request.post(url + '/api/auth/oauth2/token', {
        headers,
        form: {
          grant_type: 'authorization_code',
          client_id,
          code,
          code_verifier: verifier,
          redirect_uri: callback,
          resource: mcp,
        },
      });
      if (!res.ok()) {
        const err = await res.json();
        console.log(
          'exchange',
          err.error,
          err.error_description || err.message
        );
      }
      assert.equal(res.status(), 200);
      const access = (await res.json()).access_token;
      const rpc = (method, params) =>
        p.request.post(mcp, {
          headers: {
            authorization: 'Bearer ' + access,
            accept: 'application/json, text/event-stream',
          },
          data: { jsonrpc: '2.0', id: 1, method, params },
        });
      const list = await rpc('tools/list', {});
      console.log('MCP list', list.status());
      assert.equal(list.status(), 200);
      assert.ok((await list.text()).includes('list_threads'));
      const tools = await rpc('tools/call', {
        name: 'list_roles',
        arguments: {},
      });
      assert.equal(tools.status(), 200);
      assert.ok((await tools.text()).includes('result'));
      await p.goto(url + '/connections');
      if (film) {
        const available = await list.text();
        assert.equal(await p.getByText('Allow environment access').count(), 0);
        for (const name of [
          'create_environment',
          'test_environment',
          'list_environments',
          'manage_credentials',
          'list_credentials',
          'list_credential_bindings',
          'start_environment_thread',
        ])
          assert.ok(available.includes(name), name);
        const call = async (name, args) => {
          const response = await rpc('tools/call', { name, arguments: args });
          const raw = await response.text();
          const json = JSON.parse(
            raw.startsWith('{') ? raw : raw.split('data:').at(-1).trim()
          );
          if (!json.result || json.result.isError)
            throw Error(
              'MCP request failed: ' +
                name +
                ' ' +
                (json.result?.content[0]?.text || '')
            );
          return JSON.parse(json.result.content[0].text);
        };
        const listed = await call('list_environments', {});
        assert.ok(listed.runtime.images.includes('runner'));
        const created = await call('create_environment', {
          name: 'MCP setup',
          repository: 'flooper68/agent-kit',
        });
        assert.equal(created.workspace.sha.length, 40);
        const privateRevision = await call('create_environment', {
          name: 'Private example',
          repository: 'example/private',
          githubProfile: 'work',
          privateRepo: true,
        });
        assert.equal(privateRevision.verified, false);
        const missing = await call('get_setup', {
          environment: privateRevision.id,
        });
        assert.equal(missing.state, 'github');
        assert.equal(missing.link.alias, 'work');
        await p.goto(missing.settings);
        await p.locator('.ak-pages #workspace').waitFor();
        await p
          .locator('select[name=binding]')
          .selectOption('github/AK_OWNER_GITHUB_READ');
        await p.locator('input[name=expiry]').fill('2098-01-01T00:00');
        await p.getByRole('button', { name: 'Link credential' }).click();
        await p.getByText('Credential links updated.').waitFor();
        assert.equal(
          (await call('list_credentials', {})).find(
            (c) => c.environment === privateRevision.id
          )?.alias,
          'work'
        );
        assert.equal(
          (await call('get_setup', { environment: privateRevision.id }))
            .configured,
          true
        );
        const tested = await call('test_environment', {
          environment: created.id,
        });
        assert.equal(tested.workspace.sha, created.workspace.sha);
        const opened = await call('start_environment_thread', {
          environment: created.id,
          title: 'MCP review',
          account: 'work',
        });
        assert.ok(opened.url.includes(opened.id));
        assert.equal(
          (await call('list_threads', {})).find((t) => t.id === opened.id)
            .account,
          'work'
        );
        const plain = await call('start_environment_thread', {
          title: 'Plain Chat',
        });
        const current = await call('list_credentials', {});
        const work = current.find((c) => c.alias === 'work');
        assert.equal(work.status, 'Expiring soon');
        assert.equal(work.version, 2);
        const choices = await call('list_credential_bindings', {});
        assert.ok(choices.some((b) => b.slot === 'AK_OWNER_CLAUDE_NEXT'));
        const expiresAt = '2098-01-01T00:00:00Z';
        const manage = (change) => call('manage_credentials', { change });
        assert.equal(
          (
            await manage({
              action: 'rotate',
              id: work.id,
              version: work.version,
              slot: 'AK_OWNER_CLAUDE_WORK',
              expiresAt,
            })
          ).rotated,
          1
        );
        assert.equal(
          (
            await manage({
              action: 'remove',
              id: work.id,
              version: work.version + 1,
            })
          ).removed,
          1
        );
        assert.equal((await call('list_providers', {})).length, 1);
        assert.equal(
          (await call('get_setup', { environment: created.id })).configured,
          true
        );
        await call('send_message', {
          thread: plain.id,
          message: 'A message from MCP',
          request: crypto.randomUUID(),
        });
        const external = await call('read_thread', { thread: plain.id });
        assert.equal(external.messages[0].actor, 'MCP client');
        await p.goto(url + '/threads?id=' + plain.id);
        await p
          .getByText(/Simulated Chat\. Ask me/)
          .waitFor({ timeout: 18000 });
        assert.equal(
          (await manage({ action: 'remove_all', confirm: 'REMOVE ALL' }))
            .removed,
          2
        );
        assert.equal((await call('get_setup', {})).state, 'unlinked');
        const noProvider = await call('test_environment', {
          environment: created.id,
        });
        assert.equal(noProvider.workspace.sha, created.workspace.sha);
        await p.goto(url + '/app?new=1');
        await p.getByRole('heading', { name: 'Connect Claude' }).waitFor();
        await p.screenshot({ path: 'tmp/setup-light.png' });
        await p.setViewportSize({ width: 390, height: 844 });
        await p.emulateMedia({ colorScheme: 'dark' });
        await p.locator('html.dark').waitFor({ state: 'attached' });
        await p.getByRole('button', { name: /Anthropic API key/ }).click();
        await p.screenshot({ path: 'tmp/setup-dark.png' });
        assert.ok(
          await p
            .locator('.agent-setup')
            .evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
        );
        await p.setViewportSize({ width: 1366, height: 850 });
        await p.emulateMedia({ colorScheme: 'light' });
        await p.goto(url + '/connections');
        console.log(
          'Automatic environment tools and scoped credential management passed'
        );
      }
      await p
        .getByRole('button', { name: 'Back to app', exact: true })
        .waitFor();
      await p
        .locator('form')
        .filter({ hasText: label })
        .first()
        .getByRole('button', { name: 'Disconnect' })
        .click();
      await p.getByRole('button', { name: 'Confirm', exact: true }).click();
      await p.waitForLoadState('domcontentloaded');
      assert.equal((await rpc('tools/list', {})).status(), 401);
      console.log(
        'MCP grant, discovery, PKCE, tool call and disconnect passed'
      );
      if (film) {
        const raw = await list.text();
        const catalog = JSON.parse(
          raw.startsWith('{') ? raw : raw.split('data:').at(-1).trim()
        );
        await require('./cli-acceptance.cjs')(
          p,
          url,
          catalog.result.tools,
          signInFixture
        );
      }
    }
    await p.getByRole('button', { name: 'Back to app', exact: true }).click();
    await p.getByRole('button', { name: 'Profile menu', exact: true }).click();
    await p.getByRole('button', { name: 'Log out', exact: true }).click();
    await p.getByLabel('Email address').waitFor();
    console.log('Done');
  } catch (e) {
    if (
      film &&
      new URL(p.url()).origin === url &&
      !['/connections', '/consent', '/sign-in'].includes(
        new URL(p.url()).pathname
      )
    )
      await p.screenshot({ path: 'tmp/chat-failure.png' });
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message.slice(0, 320));
  process.exitCode = 1;
});
