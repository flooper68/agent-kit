import { test, expect } from 'bun:test';
import { testDb } from './test-db';
import { editEnvironment } from './environments';
import { actOnThread, createThread } from './threads';
import {
  startCloudTurn,
  dispatchMessage,
  runGrant,
  processReview,
  stopReview,
  testCheckout,
} from './cloud';
import { devices } from './controller';
import { expireStale } from './leases';

const sha = 'a'.repeat(40);
const workspace = { sha, node: 'v24', git: '2', pnpm: '10', claude: '2.1' };
const receipt = {
  body: 'Found one issue.',
  model: 'claude-opus-5-5',
  input: 120,
  output: 50,
  cached: 40,
};
async function setup() {
  const { db, raw } = await testDb();
  raw.exec(
    "INSERT INTO user(id,name,email,email_verified) VALUES('owner','Test','owner@example.test',1);INSERT INTO user_credentials VALUES('c','owner','claude','default','AK_OWNER_CLAUDE_BLUE',4102444800000,1,1,NULL)"
  );
  const form = new FormData();
  for (const [key, value] of Object.entries({
    name: 'My cloud review',
    target: 'Cloud sandbox',
    profile: 'default',
    action: 'publish',
    repository: 'flooper68/agent-kit',
    ref: 'main',
    model: 'claude-opus-5-5',
    effort: 'medium',
    harness: 'Claude Code',
    role: 'Reviewer',
    title: 'Review',
    budget: '40000',
  }))
    form.set(key, value);
  await editEnvironment(db, form);
  const { id } = raw.query('SELECT id FROM environments').get() as {
    id: string;
  };
  form.set('environment', id);
  const key = crypto.randomUUID();
  const thread = await createThread(db, form, {
    device: '',
    message: { key, body: 'Review this.' },
  });
  const calls: { phase: string; data: Record<string, unknown> }[] = [];
  const jobs: unknown[] = [];
  const env = {
    DB: db,
    APP_QUEUE: {
      async send(job: unknown) {
        jobs.push(job);
      },
    } as unknown as Queue<import('./runs').JobEnvelope>,
    COMPUTE: {
      async fetch(url: string, init: RequestInit) {
        const phase = new URL(url).pathname.split('/')[1]!;
        calls.push({
          phase,
          data: init.body ? JSON.parse(String(init.body)) : null,
        });
        return Response.json(
          phase === 'review'
            ? { ...receipt, checkpoint: new URL(url).pathname.split('/').pop() }
            : { workspace, configured: true, scoped: true, continuity: 1 }
        );
      },
    } as unknown as Fetcher,
  };
  return { db, raw, env, form, key, thread, calls, jobs, id };
}
test('cloud checkout is separate from owner authorization and duplicate queue delivery is harmless', async () => {
  const { db, raw, env, form, key, thread, calls, jobs, id } = await setup();
  expect(await devices(db)).toHaveLength(0);
  expect(await testCheckout(env, id)).toEqual({ workspace });
  await processReview(env, key);
  expect(calls.map((c) => c.phase)).toEqual(['test']);
  await expect(startCloudTurn(env, 'wrong', key)).rejects.toThrow();
  await startCloudTurn(env, thread, key);
  await expect(startCloudTurn(env, thread, key)).rejects.toThrow();
  expect(jobs).toEqual([{ id: key, kind: 'cloud.review' }]);
  await Promise.all([processReview(env, key), processReview(env, key)]);
  expect(calls.map((c) => c.phase)).toEqual([
    'test',
    'ready',
    'prepare',
    'review',
    'cleanup',
  ]);
  expect(calls[2]?.data).toMatchObject({
    repository: 'flooper68/agent-kit',
    privateRepo: false,
    ref: 'main',
    credentials: { claude: null, github: null },
    model: 'claude-opus-5-5',
    effort: 'medium',
  });
  expect(raw.query('SELECT spent FROM thread_costs').get()).toEqual({
    spent: 170,
  });
  expect(raw.query('SELECT checkout_sha FROM threads').get()).toEqual({
    checkout_sha: sha,
  });
  const next = crypto.randomUUID();
  form.set('thread', thread);
  form.set('action', 'send');
  form.set('message', 'What next?');
  form.set('request', next);
  await actOnThread(db, form);
  await startCloudTurn(env, thread, next);
  await processReview(env, next);
  expect(calls[6]?.data.ref).toBe(sha);
  expect(calls[7]?.data.previous).toBeUndefined();
  expect(calls[7]?.data.checkpoint).toBe(key);
  expect(calls[7]?.data.question).toBe('What next?');
  raw.close();
});
test('invalid repository, ref, profile, harness and device are rejected', async () => {
  const { db, raw, form } = await setup();
  for (const [field, value] of [
    ['repository', 'https://example.com/o/r'],
    ['ref', '--upload-pack'],
    ['ref', 'main:other'],
    ['model', 'opus'],
    ['effort', 'whatever'],
  ]) {
    const original = form.get(field!)!;
    form.set(field!, value!);
    await expect(editEnvironment(db, form)).rejects.toThrow();
    form.set(field!, original);
  }
  await expect(createThread(db, form, { device: 'mac' })).rejects.toThrow();
  form.set('harness', 'Codex');
  await expect(createThread(db, form)).rejects.toThrow();
  raw.close();
});
test('revocation and stop fence queued work', async () => {
  for (const stop of [false, true]) {
    const { db, raw, env, form, key, thread, calls, id } = await setup();
    await startCloudTurn(env, thread, key);
    if (stop) {
      form.set('action', 'stop');
      form.set('thread', thread);
      form.set('messageId', key);
      await actOnThread(db, form);
      await stopReview(env, thread, key);
    } else {
      form.set('action', 'revoke');
      form.set('id', id);
      await editEnvironment(db, form);
    }
    await processReview(env, key);
    expect(calls.some((c) => c.phase === 'review')).toBe(false);
    expect(raw.query('SELECT state FROM turns').get()).toEqual({
      state: 'failed',
    });
    raw.close();
  }
});
test('stale or cancelled work cannot publish a late reply', async () => {
  for (const stale of [false, true]) {
    const { db, raw, env, key, thread } = await setup();
    await startCloudTurn(env, thread, key);
    const fetch = env.COMPUTE.fetch;
    env.COMPUTE.fetch = async (url, init) => {
      if (String(url).includes('/review/')) {
        if (stale) await expireStale(db, Date.now() + 2000000);
        else raw.exec('UPDATE turns SET stop_requested=1');
      }
      return fetch(url, init);
    };
    await processReview(env, key);
    expect(raw.query('SELECT state FROM turns').get()).toEqual({
      state: 'failed',
    });
    expect(
      raw.query('SELECT id FROM messages WHERE reply_to IS NOT NULL').all()
    ).toHaveLength(0);
    raw.close();
  }
});

test('missing configuration leaves the question available for approval', async () => {
  const { env, thread, key, raw, jobs } = await setup();
  const original = env.COMPUTE.fetch;
  env.COMPUTE.fetch = async () => Response.json({ failure: 'profile' });
  await expect(startCloudTurn(env, thread, key)).rejects.toThrow('binding');
  expect(jobs).toHaveLength(0);
  env.COMPUTE.fetch = original;
  await startCloudTurn(env, thread, key);
  expect(jobs).toHaveLength(1);
  raw.close();
});

test('unconfirmed stop keeps the lease and accepts a retry', async () => {
  const { db, raw, env, thread, key, form } = await setup();
  await startCloudTurn(env, thread, key);
  form.set('action', 'stop');
  form.set('thread', thread);
  form.set('messageId', key);
  await actOnThread(db, form);
  const original = env.COMPUTE.fetch;
  for (const offline of [false, true]) {
    env.COMPUTE.fetch = async () => {
      if (offline) throw new Error('offline');
      return new Response(null, { status: 502 });
    };
    await expect(stopReview(env, thread, key)).rejects.toThrow('Retry Stop');
    expect(
      raw
        .query('SELECT state FROM turns WHERE stop_requested IS NOT NULL')
        .get()
    ).toEqual({ state: 'claimed' });
  }
  env.COMPUTE.fetch = original;
  await stopReview(env, thread, key);
  expect(raw.query('SELECT state, failure FROM turns').get()).toEqual({
    state: 'failed',
    failure: 'stopped',
  });
  raw.close();
});

test('unverified models and failed turns retain reported usage without a reply', async () => {
  for (const patch of [
    { model: 'claude-sonnet-5' },
    { model: undefined },
    { failure: 'turns' },
  ]) {
    const { env, thread, key, raw } = await setup();
    const original = env.COMPUTE.fetch;
    env.COMPUTE.fetch = async (url, init) =>
      String(url).includes('/review/')
        ? Response.json({ ...receipt, ...patch })
        : original(url, init);
    await startCloudTurn(env, thread, key);
    await processReview(env, key);
    expect(raw.query('SELECT state FROM turns').get()).toEqual({
      state: 'failed',
    });
    expect(raw.query('SELECT spent FROM thread_costs').get()).toEqual({
      spent: 170,
    });
    expect(
      raw.query('SELECT id FROM messages WHERE reply_to IS NOT NULL').all()
    ).toHaveLength(0);
    raw.close();
  }
});

test('two threads use independent accounts and a changed credential fences an already approved turn', async () => {
  const { db, raw, thread, env, form, key, calls } = await setup();
  raw.exec(
    "INSERT INTO user_credentials VALUES('w','owner','claude','work','AK_OWNER_CLAUDE_WORK',4102444800000,1,1,NULL)"
  );
  form.set('account', 'work');
  const second = crypto.randomUUID();
  const other = await createThread(db, form, {
    device: '',
    message: { key: second, body: 'On work' },
  });
  await expect(startCloudTurn(env, thread, key, 'other')).rejects.toThrow();
  await startCloudTurn(env, thread, key);
  expect(calls[0]?.data.credentials).toMatchObject({
    claude: { slot: 'AK_OWNER_CLAUDE_BLUE' },
  });
  raw.exec(
    "UPDATE user_credentials SET version=version+1 WHERE alias='default'"
  );
  await processReview(env, key);
  expect(calls.some((c) => c.phase === 'review')).toBe(false);
  await startCloudTurn(env, other, second);
  await processReview(env, second);
  expect(
    calls.find((c) => c.phase === 'review')?.data.credentials
  ).toMatchObject({ claude: { slot: 'AK_OWNER_CLAUDE_WORK' } });
  raw.close();
});

test('removal during checkout stops dispatch and an absent private-repo credential blocks setup', async () => {
  const { env, raw, key, thread, calls, id } = await setup();
  raw.exec(
    "UPDATE environments SET review=json_set(review,'$.privateRepo',json('true'))"
  );
  await expect(testCheckout(env, id)).rejects.toThrow('GitHub');
  raw.exec(
    "INSERT INTO user_credentials VALUES('g','owner','github','default','AK_OWNER_GITHUB_READ',4102444800000,1,1,(SELECT id FROM environments LIMIT 1))"
  );
  await startCloudTurn(env, thread, key);
  const original = env.COMPUTE.fetch;
  env.COMPUTE.fetch = async (url, init) => {
    if (String(url).includes('/prepare/'))
      raw.exec('DELETE FROM user_credentials');
    return original(url, init);
  };
  await processReview(env, key);
  expect(calls.map((c) => c.phase)).toEqual(['ready', 'prepare', 'cleanup']);
  expect(raw.query('SELECT state FROM turns').get()).toEqual({
    state: 'failed',
  });
  raw.close();
});

test('reusing a removed alias cannot silently resume a previously approved thread', async () => {
  const { env, thread, key, form, raw, db } = await setup();
  await startCloudTurn(env, thread, key);
  await processReview(env, key);
  raw.exec(
    "DELETE FROM user_credentials;INSERT INTO user_credentials VALUES('new','owner','claude','default','AK_OWNER_CLAUDE_BLUE',4102444800000,1,1,NULL)"
  );
  const next = crypto.randomUUID();
  form.set('thread', thread);
  form.set('action', 'send');
  form.set('message', 'Another question');
  form.set('request', next);
  await actOnThread(db, form);
  await expect(startCloudTurn(env, thread, next)).rejects.toThrow('removed');
  raw.close();
});

test('private checkout uses the approved GitHub identity and cannot resume on alias reuse', async () => {
  const { env, raw, key, thread, calls, form, db } = await setup();
  raw.exec(`UPDATE environments SET review=json_set(review,'$.privateRepo',json('true'));
    INSERT INTO user_credentials VALUES('github-first','owner','github','default','AK_OWNER_GITHUB_READ',4102444800000,1,1,(SELECT id FROM environments LIMIT 1))`);
  await startCloudTurn(env, thread, key);
  const original = env.COMPUTE.fetch;
  env.COMPUTE.fetch = async (url, init) => {
    if (String(url).includes('/prepare/')) {
      raw.exec(
        "UPDATE user_credentials SET version=2,slot='AK_OWNER_GITHUB_NEXT' WHERE provider='github'"
      );
    }
    return original(url, init);
  };
  await processReview(env, key);
  expect(
    calls.find((c) => c.phase === 'prepare')?.data.credentials
  ).toMatchObject({
    github: { id: 'github-first', slot: 'AK_OWNER_GITHUB_READ', version: 1 },
  });
  expect(calls.some((c) => c.phase === 'review')).toBe(false);
  raw.exec(`DELETE FROM user_credentials WHERE provider='github';
    INSERT INTO user_credentials VALUES('github-replacement','owner','github','default','AK_OWNER_GITHUB_READ',4102444800000,1,1,(SELECT id FROM environments LIMIT 1))`);
  const request = crypto.randomUUID();
  form.set('thread', thread);
  form.set('message', 'Follow up');
  form.set('action', 'send');
  form.set('request', request);
  await actOnThread(db, form);
  await expect(startCloudTurn(env, thread, request)).rejects.toThrow('removed');
  form.set('action', 'publish');
  form.set('privateRepo', 'on');
  form.set('githubProfile', 'gateway');
  await expect(editEnvironment(db, form)).rejects.toThrow();
  raw.close();
});

test('verification never needs a provider and a disconnected OAuth session prevents execution after checkout', async () => {
  const { env, db, raw, form, id, thread, calls } = await setup();
  raw.exec('DELETE FROM user_credentials');
  expect(await testCheckout(env, id)).toEqual({ workspace });
  expect(calls[0]?.data.credentials).toEqual({ claude: null, github: null });
  raw.exec(`INSERT INTO user_credentials VALUES('cc','owner','claude','default','AK_OWNER_CLAUDE_BLUE',4102444800000,1,1,NULL);
 INSERT INTO oauth_client(id,client_id,redirect_uris) VALUES('a','cli','[]');
 INSERT INTO oauth_consent(id,client_id,user_id,scopes,created_at,updated_at,owner_runs) VALUES('c','cli','owner','[]',1,1,1);
 INSERT INTO session(id,user_id,token,expires_at,updated_at) VALUES('s','owner','fixture',4102444800000,1)`);
  const client = {
    user: 'owner',
    consent: 'c',
    sessionId: 's',
    expiresAt: 4102444800000,
    allowRuns: 1,
  };
  expect(() => runGrant({ ...client, allowRuns: 0 })).toThrow();
  const key = crypto.randomUUID();
  form.set('action', 'send');
  form.set('thread', thread);
  form.set('request', key);
  form.set('message', 'Test');
  await actOnThread(db, form, 'MCP client', (t, k) =>
    dispatchMessage(env, t, k, 'owner', client)
  );
  const fetch = env.COMPUTE.fetch;
  env.COMPUTE.fetch = async (url, init) => {
    if (String(url).includes('/prepare/')) raw.exec('DELETE FROM session');
    return fetch(url, init);
  };
  await processReview(env, key);
  expect(calls.map((c) => c.phase)).toEqual([
    'test',
    'ready',
    'prepare',
    'cleanup',
  ]);
  expect(raw.query('SELECT state FROM turns').get()).toEqual({
    state: 'failed',
  });
  await expect(actOnThread(db, form, 'MCP client')).rejects.toThrow('revoked');
  raw.close();
});
test('a failed client send returns the same error on duplicate delivery', async () => {
  const { env, db, form, raw, thread, jobs } = await setup();
  form.set('action', 'send');
  form.set('thread', thread);
  form.set('request', crypto.randomUUID());
  form.set('message', 'Test');
  for (let i = 0; i < 2; i++)
    await expect(
      actOnThread(db, form, 'CLI client', (t, k) =>
        dispatchMessage(env, t, k, 'owner', {
          user: 'owner',
          apiKeyId: 'x',
          allowRuns: 0,
        })
      )
    ).rejects.toThrow('Reconnect');
  expect(jobs).toHaveLength(0);
  raw.close();
});

test('a legacy compute service cannot start or silently lose a native session', async () => {
  const { env, thread, key, raw, jobs } = await setup();
  const original = env.COMPUTE.fetch;
  env.COMPUTE.fetch = async () =>
    Response.json({ configured: true, scoped: true });
  await expect(startCloudTurn(env, thread, key)).rejects.toThrow('Upgrade');
  expect(jobs).toHaveLength(0);
  env.COMPUTE.fetch = async (url, init) =>
    String(url).includes('/review/')
      ? Response.json(receipt)
      : original(url, init);
  await startCloudTurn(env, thread, key);
  await processReview(env, key);
  expect(raw.query('SELECT state FROM turns').get()).toEqual({
    state: 'failed',
  });
  expect(raw.query('SELECT cloud_checkpoint FROM threads').get()).toEqual({
    cloud_checkpoint: null,
  });
  raw.close();
});
