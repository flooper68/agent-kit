import { issueKey, keyCaller, revokeKey } from './cli-keys';
import { test, expect } from 'bun:test';
import { testDb } from './test-db';
import { startCloudTurn, processReview } from './cloud';
import { assertSetupAccess, prepareEnvironment } from './setup';
import { actOnThread, createThread, InputError } from './threads';
import { dispatch } from './controller';
import { validReview } from './review-config';
import type { JobEnvelope } from './runs';

const sha = 'a'.repeat(40);
const config = {
  name: 'Video tools',
  repository: 'flooper68/agent-kit',
  ref: 'main',
  privateRepo: false,
  profile: 'default',
  model: 'claude-opus-5-5',
  effort: 'medium',
  image: 'runner',
  packages: ['jq'],
  setup: 'ffmpeg -version && jq --version',
};
const verified = {
  chat: true,
  scoped: true,
  continuity: 1,
  configured: true,
  workspace: {
    sha,
    git: '2',
    node: 'v24',
    pnpm: '10',
    bun: '1.3',
    ffmpeg: '5',
    claude: '2.1',
    packages: ['jq'],
    setup: 'passed',
    image: 'runner',
  },
};
async function setup(mac = false) {
  const { db, raw } = await testDb();
  raw.exec(
    "INSERT INTO user(id,name,email,email_verified) VALUES('owner','Test','owner@example.test',1);INSERT INTO user_credentials VALUES('c','owner','claude','default','AK_OWNER_CLAUDE_BLUE',4102444800000,1,1,NULL)"
  );
  const data = new FormData();
  for (const [key, value] of Object.entries({
    title: 'No repo',
    harness: 'Claude Code',
    role: 'Chat',
    target: mac ? 'Mac controller' : 'Chat',
    budget: '40000',
  }))
    data.set(key, value);
  if (mac)
    raw.exec(
      "INSERT INTO controllers(id,label,created,public_key) VALUES('mac','Mac',1,'fixture')"
    );
  const key = crypto.randomUUID();
  const thread = await createThread(db, data, {
    device: mac ? 'mac' : '',
    message: { key, body: 'Set up the environment.' },
  });
  const actor = { controller: mac ? 'mac' : 'cloud-review', message: key };
  const calls: string[] = [];
  const jobs: JobEnvelope[] = [];
  const env = {
    DB: db,
    APP_URL: 'https://example.test',
    APP_QUEUE: {
      async send(job: JobEnvelope) {
        jobs.push(job);
      },
    } as unknown as Queue<JobEnvelope>,
    COMPUTE: {
      async fetch(url: string) {
        const path = new URL(url).pathname.split('/')[1]!;
        calls.push(path);
        return Response.json(verified);
      },
    } as unknown as Fetcher,
  };
  return { env, actor, thread, key, db, raw, calls, jobs, data };
}

test('repo-free cloud Chat gets setup access only while its approved turn is running', async () => {
  const { env, thread, key, actor, calls, jobs, raw, db, data } = await setup();
  await expect(assertSetupAccess(env, actor)).rejects.toThrow(InputError);
  await startCloudTurn(env, thread, key);
  expect(jobs).toHaveLength(1);
  await expect(assertSetupAccess(env, actor)).rejects.toThrow(InputError);
  const fetch = env.COMPUTE.fetch;
  env.COMPUTE.fetch = async (url, init) => {
    if (!String(url).includes('/chat/')) return fetch(url, init);
    calls.push('chat');
    const result = await prepareEnvironment(env, actor, config);
    expect(result.workspace.sha).toBe(sha);
    return Response.json({
      body: 'Verified',
      checkpoint: key,
      model: config.model,
      input: 10,
      output: 4,
      cached: 0,
    });
  };
  await processReview(env, key);
  expect(calls).toEqual(['ready', 'chat', 'test', 'cleanup']);
  await expect(assertSetupAccess(env, actor)).rejects.toThrow(InputError);
  const saved = raw.query('SELECT id,review FROM environments').get() as {
    id: string;
    review: string;
  };
  expect(JSON.parse(saved.review)).toMatchObject({
    ref: sha,
    image: 'runner',
    setup: config.setup,
    packages: ['jq'],
  });
  expect(raw.query('SELECT state FROM turns').get()).toEqual({
    state: 'completed',
  });
  data.set('environment', saved.id);
  await expect(createThread(db, data)).rejects.toThrow(InputError);
  data.set('role', 'Reviewer');
  data.set('target', 'Cloud sandbox');
  await createThread(db, data);
  expect(jobs).toHaveLength(1);
  raw.close();
});

test('controller tools require the signed assignment and stop prevents publication in flight', async () => {
  const { env, actor, raw, key, db } = await setup(true);
  const job = await dispatch(db, 'mac', { action: 'claim', message: key });
  expect(job).toMatchObject({ job: { chat_tools: 1 } });
  await expect(
    assertSetupAccess(env, { ...actor, controller: 'other' })
  ).rejects.toThrow();
  env.COMPUTE.fetch = async () => {
    raw.exec('UPDATE turns SET stop_requested=1');
    return Response.json(verified);
  };
  await expect(prepareEnvironment(env, actor, config)).rejects.toThrow(
    'Stopped'
  );
  expect(raw.query('SELECT id FROM environments').all()).toHaveLength(0);
  await expect(assertSetupAccess(env, actor)).rejects.toThrow();
  raw.close();
});

test('no publication on setup failure, missing or mismatched evidence, and no unlimited retries', async () => {
  const { env, actor, raw, key, db } = await setup(true);
  await dispatch(db, 'mac', { action: 'claim', message: key });
  for (const result of [
    { failure: 'setup' },
    { ...verified, workspace: { ...verified.workspace, packages: [] } },
    { ...verified, workspace: { ...verified.workspace, setup: undefined } },
  ]) {
    env.COMPUTE.fetch = async () => Response.json(result);
    await expect(prepareEnvironment(env, actor, config)).rejects.toThrow();
  }
  await expect(prepareEnvironment(env, actor, config)).rejects.toThrow('limit');
  expect(raw.query('SELECT id FROM environments').all()).toHaveLength(0);
  expect(
    raw
      .query('SELECT failure FROM environment_runs WHERE failure IS NOT NULL')
      .all()
  ).toHaveLength(3);
  raw.close();
});
test('image and system package arguments are bounded, plain names only', () => {
  for (const bad of [
    '--force-yes',
    '/tmp/a.deb',
    'jq;echo',
    'git+',
    'jq=1',
    'https://example.org',
    'jq\n',
  ])
    expect(validReview({ ...config, packages: [bad] })).toBe(false);
  expect(validReview({ ...config, image: '../Dockerfile' })).toBe(false);
  expect(
    validReview({ ...config, packages: ['libvpx-dev', 'jq', 'imagemagick'] })
  ).toBe(true);
});

test('approved MCP messages do not receive owner-only tools on either host', async () => {
  for (const mac of [false, true]) {
    const { env, thread, actor, raw, db, data } = await setup(mac);
    const id = crypto.randomUUID();
    data.set('thread', thread);
    data.set('message', 'Set up this repo');
    data.set('request', id);
    data.set('action', 'send');
    data.set('actor', 'Owner');
    await actOnThread(db, data, 'MCP client');
    expect(raw.query('SELECT actor FROM messages WHERE id=?').get(id)).toEqual({
      actor: 'MCP client',
    });
    const sender = { ...actor, message: id };
    if (mac) {
      const result = await dispatch(db, 'mac', {
        action: 'claim',
        message: id,
      });
      expect(result).toMatchObject({ job: { chat_tools: 0 } });
    } else {
      await expect(startCloudTurn(env, thread, id)).rejects.toThrow();
      const api = await issueKey(db, 'owner', 'client', 1, ['threads', 'runs']);
      await startCloudTurn(
        env,
        thread,
        id,
        'owner',
        (await keyCaller(db, api))!
      );
      raw.prepare('UPDATE turns SET sequence=2 WHERE message=?').run(id);
    }
    await expect(assertSetupAccess(env, sender)).rejects.toThrow(InputError);
    await expect(prepareEnvironment(env, sender, config)).rejects.toThrow(
      InputError
    );
    expect(raw.query('SELECT id FROM environment_runs').all()).toHaveLength(0);
    raw.close();
  }
});

test('a checkout test of a moving revision never offers a pinned start link', async () => {
  const { env, actor, raw, key, db } = await setup(true);
  await dispatch(db, 'mac', { action: 'claim', message: key });
  const id = crypto.randomUUID();
  raw
    .prepare(
      "INSERT INTO environments(id,name,revision,target,profile,isolation,ingress,egress,connectors,created,review) VALUES(?,'Video tools',1,'Cloud sandbox','default','isolated','private','closed','[]',1,?)"
    )
    .run(id, JSON.stringify(config));
  const result = await prepareEnvironment(env, actor, config, id);
  expect(result).not.toHaveProperty('start');
  expect(result).toHaveProperty('note');
  const pinned = await prepareEnvironment(env, actor, config);
  expect(pinned).toHaveProperty(
    'start',
    env.APP_URL + '/app?cloud=' + pinned.id
  );
  raw.close();
});

test('CLI access requires an unexpired key for the verified owner', async () => {
  const { db, raw } = await setup();
  await expect(issueKey(db, 'owner', 'automation', 0)).rejects.toThrow(
    InputError
  );
  const key = await issueKey(db, 'owner', 'automation', 30);
  await expect(issueKey(db, 'owner', 'automation', 30)).rejects.toThrow(
    InputError
  );
  expect(
    JSON.stringify(raw.query('SELECT * FROM cli_keys').all())
  ).not.toContain(key);
  expect(await keyCaller(db, 'ak_invalid')).toBeNull();
  const caller = (await keyCaller(db, key))!;
  expect(caller.user).toBe('owner');
  await revokeKey(db, 'other', caller.apiKeyId);
  expect(await keyCaller(db, key)).toEqual(caller);
  raw.exec('UPDATE user SET banned=1');
  expect(await keyCaller(db, key)).toBeNull();
  raw.exec(
    'UPDATE user SET banned=0;UPDATE cli_keys SET created_at=1,expires_at=2'
  );
  expect(await keyCaller(db, key)).toBeNull();
  raw.close();
});

test('revoking a CLI key while testing a checkout prevents publication', async () => {
  const { db, raw, env } = await setup();
  const key = await issueKey(db, 'owner', 'build', 1);
  const caller = (await keyCaller(db, key))!;
  await expect(
    assertSetupAccess(env, { ...caller, user: 'other' })
  ).rejects.toThrow(InputError);
  const fetch = env.COMPUTE.fetch;
  env.COMPUTE.fetch = async (url, init) => {
    await revokeKey(db, 'owner', caller.apiKeyId);
    return fetch(url, init);
  };
  await expect(prepareEnvironment(env, caller, config)).rejects.toThrow(
    'revoked'
  );
  expect(await keyCaller(db, key)).toBeNull();
  expect(raw.query('SELECT id FROM environments').all()).toHaveLength(0);
  raw.close();
});
