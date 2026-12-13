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
      for (const text of [
        'Plan ready',
        'First candidate',
        'CHANGES: retry missing',
        'Second candidate',
        'APPROVE: passes',
      ]) {
        await p.getByLabel('Manual result').fill(text);
        await p.getByText('Return result').click();
        await p.waitForLoadState('domcontentloaded');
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
          await p.getByLabel('Manual result').fill(text);
          await p.getByText('Return result').click();
          await p.waitForLoadState('domcontentloaded');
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
