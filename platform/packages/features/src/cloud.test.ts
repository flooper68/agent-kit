import { test, expect } from 'bun:test';
import { testDb } from './test-db';
import { editEnvironment } from './environments';
import { actOnThread, createThread } from './threads';
import {
  approveReview,
  processReview,
  stopReview,
  testCheckout,
} from './cloud';
import { devices } from './controller';
import { expireStale } from './limits';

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
          phase === 'review' ? receipt : { workspace, configured: true }
        );
      },
    } as unknown as Fetcher,
  };
  return { db, raw, env, form, key, thread, calls, jobs, id };
}
test('cloud checkout is separate from owner authorization and duplicate queue delivery is harmless', async () => {
  const { db, raw, env, form, key, thread, calls, jobs, id } = await setup();
  expect(await devices(db)).toHaveLength(0);
  expect(await testCheckout(env, id)).toEqual({ workspace, configured: true });
  await processReview(env, key);
  expect(calls.map((c) => c.phase)).toEqual(['test']);
  await expect(approveReview(env, 'wrong', key)).rejects.toThrow();
  await approveReview(env, thread, key);
  await expect(approveReview(env, thread, key)).rejects.toThrow();
  expect(jobs).toEqual([{ id: key, kind: 'cloud.review' }]);
  await Promise.all([processReview(env, key), processReview(env, key)]);
  expect(calls.map((c) => c.phase)).toEqual([
    'test',
    'ready',
    'prepare',
    'review',
    'cleanup',
  ]);
  expect(calls[2]?.data).toEqual({
    repository: 'flooper68/agent-kit',
    privateRepo: false,
    ref: 'main',
    profile: 'default',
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
  await approveReview(env, thread, next);
  await processReview(env, next);
  expect(calls[6]?.data.ref).toBe(sha);
  expect(calls[7]?.data.previous).toEqual([
    { question: 'Review this.', answer: receipt.body },
  ]);
  raw.close();
});
test('invalid repository, ref, profile, harness and device are rejected', async () => {
  const { db, raw, form } = await setup();
  for (const [field, value] of [
    ['repository', 'https://example.com/o/r'],
    ['ref', '--upload-pack'],
    ['ref', 'main:other'],
    ['model', 'opus'],
    ['profile', 'gateway'],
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
    await approveReview(env, thread, key);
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
    await approveReview(env, thread, key);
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
  await expect(approveReview(env, thread, key)).rejects.toThrow('subscription');
  expect(jobs).toHaveLength(0);
  env.COMPUTE.fetch = original;
  await approveReview(env, thread, key);
  expect(jobs).toHaveLength(1);
  raw.close();
});

test('unconfirmed stop keeps the lease and accepts a retry', async () => {
  const { db, raw, env, thread, key, form } = await setup();
  await approveReview(env, thread, key);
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
    await approveReview(env, thread, key);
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
