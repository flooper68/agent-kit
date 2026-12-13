const assert = require('node:assert/strict');
const crypto = require('node:crypto');
module.exports = async function (p, url) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicValue = publicKey.export({ format: 'jwk' }).x;
  const device = crypto
    .createHash('sha256')
    .update(Buffer.from(publicValue, 'base64url'))
    .digest('hex')
    .slice(0, 24);
  const registration = await p.request.post(url + '/machines', {
    form: {
      action: 'register',
      label: 'Fixture developer',
      publicKey: publicValue,
    },
    headers: { origin: url },
    maxRedirects: 0,
  });
  assert.equal(registration.status(), 303);
  const call = async (action, extra = {}) => {
    const data = JSON.stringify({ action, workflowVersion: 1, ...extra }),
      at = Date.now().toString(),
      nonce = crypto.randomUUID();
    const sig = crypto
      .sign(
        null,
        Buffer.from(['agent-kit-v1', device, at, nonce, data].join('\n')),
        privateKey
      )
      .toString('base64url');
    const response = await p.request.post(url + '/api/controller', {
      data,
      headers: {
        'content-type': 'application/json',
        'x-device': device,
        'x-at': at,
        'x-nonce': nonce,
        'x-signature': sig,
      },
    });
    assert.equal(response.status(), 200, action);
    return response.json();
  };
  const environment = crypto.randomUUID();
  await call('workspace', {
    environment,
    repository: 'flooper68/agent-kit',
    profile: 'default',
    model: '',
    name: 'Mac fixture',
    effort: 'medium',
  });
  await p.goto(url + '/app?new=1');
  await p.getByRole('button', { name: 'Implement with review' }).click();
  const pane = p.locator('.ak-implementation');
  await pane
    .getByLabel('Implementation task')
    .fill('Test a review loop with a correction.');
  await p.screenshot({ path: 'tmp/compact/implement.png' });
  await pane.getByRole('button', { name: 'Start implementation' }).click();
  await p.waitForURL(/threads\?id=/);
  const id = new URL(p.url()).searchParams.get('id');
  const progress = p.locator('.review-progress');
  for (const [phase, round] of [
    ['implement', 1],
    ['implement', 2],
    ['verify', 2],
  ]) {
    await progress
      .getByText(phase === 'verify' ? 'Verifying' : 'Implementing', {
        exact: true,
      })
      .waitFor({ timeout: 30000 });
    const pending = (await call('list')).jobs.find((j) => j.thread_id === id);
    assert.equal(pending.workflow.phase, phase);
    assert.equal(pending.workflow.round, round);
    const { job } = await call('claim', { message: pending.id, environment });
    if (round === 2 && phase === 'implement')
      assert.match(job.body, /Cover empty input/);
    await call('complete', {
      message: job.id,
      body: 'Fixture ' + phase + ' ' + round,
      input: 1,
      output: 1,
      cached: 0,
      review: {
        base: 'b'.repeat(40),
        branch: 'codex/ak-' + id,
        head: String(round).repeat(40),
        pr: 'https://github.com/flooper68/agent-kit/pull/1',
        checks: 'Fixture unit tests passed',
      },
    });
    if (phase === 'implement')
      await progress
        .getByRole('button', { name: new RegExp('Review #' + round) })
        .waitFor({ timeout: 20000 });
  }
  await progress
    .getByText('Ready for owner review.', { exact: false })
    .waitFor({ timeout: 15000 });
  await p.reload();
  await progress.getByText('Changes requested').waitFor();
  await p.screenshot({ path: 'tmp/compact/review-loop.png' });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.emulateMedia({ colorScheme: 'dark' });
  await p.screenshot({ path: 'tmp/compact/review-mobile.png' });
  assert.ok(
    await progress.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  );
  await p.setViewportSize({ width: 1366, height: 850 });
  await p.emulateMedia({ colorScheme: 'light' });
  await progress.getByRole('button', { name: /Review #2/ }).click();
  await p.getByRole('button', { name: /← Implementation/ }).waitFor();
  console.log(
    'UI → signed fixture controller → automated cloud revision request → correction → approval → verification passed'
  );
};
