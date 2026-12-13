import { test, expect } from 'bun:test';
import { testDb } from './test-db';
import {
  registerWorkspace,
  launchReviewFlow,
  cancelFlow,
  workflowList,
} from './review-flow';
import { dispatch } from './controller';
import { actOnThread } from './threads';
import { dispatchQueuedReview, processReview } from './cloud';
import type { JobEnvelope } from './runs';

const base = 'b'.repeat(40),
  first = '1'.repeat(40),
  second = '2'.repeat(40),
  repository = 'example/project',
  pr = 'https://github.com/' + repository + '/pull/7';
const config = {
  repository,
  model: 'claude-opus-5-5',
  effort: 'medium',
  ref: 'main',
  privateRepo: false,
};

async function fixture(limit = 3) {
  const { raw, db } = await testDb();
  const workspace = crypto.randomUUID(),
    review = crypto.randomUUID(),
    key = crypto.randomUUID();
  raw.exec(`INSERT INTO user(id,name,email,email_verified) VALUES('owner','Test','owner@example.test',1);
 INSERT INTO user_credentials VALUES('cc','owner','claude','default','AK_OWNER_CLAUDE_BLUE',4102444800000,1,1,NULL);
 INSERT INTO controllers(id,label,created,public_key) VALUES('mac','Mac',1,'fixture');`);
  raw
    .prepare(
      "INSERT INTO environments(id,name,revision,target,profile,isolation,ingress,egress,connectors,created,review) VALUES(?,'Cloud',1,'Cloud sandbox','default','','','','[]',1,?)"
    )
    .run(review, JSON.stringify(config));
  await registerWorkspace(db, 'mac', {
    environment: workspace,
    name: 'Native',
    repository,
    profile: 'mac-profile',
    model: '',
    effort: 'medium',
  });
  const form = new FormData();
  for (const [k, v] of Object.entries({
    request: key,
    device: 'mac',
    environment: workspace,
    reviewEnvironment: review,
    reviewLimit: String(limit),
    role: 'Developer',
    target: 'Mac controller',
    harness: 'Codex',
    message: 'Fix counting',
    runOnSend: '1',
  }))
    form.set(k, v);
  const parent = await launchReviewFlow(db, form);
  const calls: string[] = [],
    queue: string[] = [];
  let head = '',
    verdict = 'changes_requested';
  const env = {
    DB: db,
    APP_QUEUE: {
      async send(job: JobEnvelope) {
        queue.push(job.id);
      },
    } as unknown as Queue<JobEnvelope>,
    COMPUTE: {
      async fetch(url: string, init: RequestInit) {
        const phase = new URL(url).pathname.split('/')[1]!;
        calls.push(phase);
        if (phase === 'prepare') {
          const data = JSON.parse(String(init.body));
          expect(data.reviewBase).toBe(base);
          expect(data.ref).toBe(head);
          return Response.json({
            workspace: {
              sha: head,
              reviewBase: base,
              node: '24',
              git: '2',
              pnpm: '10',
              claude: '2.1',
            },
          });
        }
        if (phase === 'review')
          return Response.json({
            body: JSON.stringify({
              head: verdict === 'wrong' ? base : head,
              verdict: verdict === 'wrong' ? 'approved' : verdict,
              findings: 'Check the second line.',
            }),
            model: config.model,
            input: 2,
            output: 1,
            cached: 0,
          });
        return Response.json({ configured: true, scoped: true, continuity: 1 });
      },
    } as unknown as Fetcher,
  };
  const state = () =>
    raw
      .query('SELECT phase,round,request,head,reason FROM review_flows')
      .get() as {
      phase: string;
      request: string;
      round: number;
      reason: string;
    };
  const send = (data: Record<string, unknown>) =>
    dispatch(db, 'mac', { workflowVersion: 1, ...data });
  async function mac(commit: string) {
    const current = state();
    const job = await send({
      action: 'claim',
      environment: workspace,
      message: current.request,
    });
    if (!('job' in job)) throw Error();
    expect(job.job?.workflow?.phase).toBe(current.phase);
    head = commit;
    const result = {
      action: 'complete',
      message: current.request,
      input: 3,
      output: 2,
      cached: 0,
      body: 'Tests passed',
      review: {
        base,
        head,
        branch: 'codex/ak-' + parent,
        checks: 'unit suite passed',
        pr,
      },
    };
    await send(result);
    await send(result);
  }
  async function cloud(decision: string) {
    verdict = decision;
    await dispatchQueuedReview(env);
    await dispatchQueuedReview(env);
    const id = queue.shift()!;
    expect(id).toBeTruthy();
    expect(queue.length).toBe(0);
    await processReview(env, id);
    await processReview(env, id);
  }
  return {
    db,
    env,
    raw,
    parent,
    key,
    form,
    workspace,
    review,
    mac,
    cloud,
    send,
    calls,
    state,
  };
}
test('signed Mac handoff sleeps until independent review and wakes on corrections, then verifies the approved head exactly once', async () => {
  const { db, raw, parent, key, form, mac, cloud, calls, state } =
    await fixture();
  expect(await launchReviewFlow(db, form)).toBe(parent);
  expect(await dispatch(db, 'mac', { action: 'list' })).toEqual({ jobs: [] });
  await mac(first);
  expect(state().phase).toBe('queued');
  expect(raw.query('SELECT state FROM threads WHERE id=?').get(parent)).toEqual(
    { state: 'sleeping' }
  );
  expect(
    raw.query("SELECT message FROM turns WHERE state='claimed'").all()
  ).toHaveLength(0);
  await cloud('changes_requested');
  expect(state()).toMatchObject({ phase: 'implement', round: 2 });
  expect(raw.query('SELECT state FROM threads WHERE id=?').get(parent)).toEqual(
    { state: 'active' }
  );
  expect(state().request).not.toBe(key);
  await mac(second);
  await cloud('approved');
  expect(state().phase).toBe('verify');
  await mac(second);
  expect(state().phase).toBe('approved');
  expect(calls.filter((p) => p === 'review')).toHaveLength(2);
  expect((await workflowList(db)).get(parent)).toMatchObject({
    head: second,
    pr,
    rounds: [{ verdict: 'changes_requested' }, { verdict: 'approved' }],
  });
  raw.close();
});
test('failed infrastructure, bad verdict and review limit stop without scheduling another implementation', async () => {
  for (const failure of ['wrong', 'expired', 'changes_requested']) {
    const { raw, state, mac, cloud, env } = await fixture(1);
    await mac(first);
    if (failure === 'expired') {
      raw.exec('UPDATE user_credentials SET expires_at=1');
      await dispatchQueuedReview(env);
    } else await cloud(failure);
    expect(state().phase).toBe('blocked');
    raw.close();
  }
});
test('owner cancellation fences late completion and unrelated messages cannot wake a reviewer', async () => {
  const { parent, mac, raw, db, env, calls } = await fixture();
  await mac(first);
  const data = new FormData();
  data.set('thread', parent);
  data.set('action', 'send');
  await expect(actOnThread(db, data)).rejects.toThrow('workflow');
  await cancelFlow(db, parent);
  await dispatchQueuedReview(env);
  expect(calls).toHaveLength(0);
  raw.close();
});
test('a different head at final verification cannot complete the workflow', async () => {
  const { mac, cloud, state, raw } = await fixture();
  await mac(first);
  await cloud('approved');
  await expect(mac(second)).rejects.toThrow('commit');
  expect(state().phase).toBe('verify');
  raw.close();
});

test('revoking a workflow key fences the workflow before the Mac can claim and between push and dispatch', async () => {
  for (const afterPush of [false, true]) {
    const { raw, db, send, key, parent, workspace, mac, env, calls, state } =
      await fixture();
    raw.exec(`INSERT INTO cli_keys VALUES('client','owner','test','fixture',0,4102444800000,'["workflows"]');
 UPDATE review_flows SET initiator='{"key":"client"}'`);
    if (afterPush) await mac(first);
    raw.exec('DELETE FROM cli_keys');
    if (afterPush) {
      await dispatchQueuedReview(env);
      expect(state().phase).toBe('blocked');
    } else {
      await expect(
        send({ action: 'claim', environment: workspace, message: key })
      ).rejects.toThrow();
      expect(
        raw.query('SELECT state FROM threads WHERE id=?').get(parent)
      ).toEqual({ state: 'active' });
    }
    expect(calls).toHaveLength(0);
    raw.close();
  }
});
test('late completion releases the cancelled Mac lease and cannot launch a review', async () => {
  const { db, send, raw, parent, key, workspace, state } = await fixture();
  await send({ action: 'claim', environment: workspace, message: key });
  await cancelFlow(db, parent);
  expect(await send({ action: 'complete', message: key })).toEqual({
    state: 'failed',
  });
  expect(state().phase).toBe('cancelled');
  expect(raw.query('SELECT * FROM review_rounds').all()).toHaveLength(0);
  raw.close();
});
test('a revoked revision releases the single cloud lane before work starts', async () => {
  const { db, raw, review, mac, state, env } = await fixture();
  await mac(first);
  await dispatchQueuedReview(env);
  const id = state().request;
  raw.prepare('UPDATE environments SET revoked=1 WHERE id=?').run(review);
  await processReview(env, id);
  expect(
    raw.query("SELECT message FROM turns WHERE state='claimed'").all()
  ).toHaveLength(0);
  expect(state().phase).toBe('blocked');
  raw.close();
});
test('an old compute response lacking proof of the base diff cannot dispatch Claude', async () => {
  const { db, raw, mac, state, env, calls } = await fixture();
  await mac(first);
  await dispatchQueuedReview(env);
  const fetch = env.COMPUTE.fetch;
  env.COMPUTE.fetch = async (url, init) =>
    String(url).includes('/prepare/')
      ? Response.json({
          workspace: {
            sha: first,
            node: '24',
            git: '2',
            pnpm: '10',
            claude: '2.1',
          },
        })
      : fetch(url, init);
  await processReview(env, state().request);
  expect(state().phase).toBe('blocked');
  expect(calls).not.toContain('review');
  expect((await workflowList(db)).size).toBe(2);
  raw.close();
});
