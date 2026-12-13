import { test, expect } from 'bun:test';
import { testDb } from './test-db';
import { eventKey, verifyHook, tick, route, applyRule } from './automation';
import { actOnThread } from './threads';
import { createHmac } from 'node:crypto';

async function local() {
  const { db, raw } = await testDb();
  const form = new FormData();
  for (const [k, v] of Object.entries({
    title: 'Support',
    target: 'Owner inbox',
    budget: '10000',
    harness: 'Manual',
    role: 'Support',
    action: 'create',
  }))
    form.set(k, v);
  const thread = await actOnThread(db, form);
  form.set('thread', thread);
  form.set('instruction', 'Investigate');
  form.set('cadence', '5');
  return { db, raw, form };
}
test('signed payloads only and a stable key per failed attempt', async () => {
  const secret = 'fixture-only';
  const body = '{"incident":"T-1"}';
  const sig =
    'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
  expect(await verifyHook(secret, Buffer.from(body), sig)).toBe(true);
  expect(await verifyHook(secret, Buffer.from(body + ' '), sig)).toBe(false);
  expect(eventKey(JSON.parse(body), 'incident')).toBe('incident:T-1');
  expect(
    eventKey(
      {
        action: 'completed',
        repository: { id: 5 },
        workflow_run: { id: 4, run_attempt: 2, conclusion: 'failure' },
      },
      'github'
    )
  ).toBe('github:5:4:2');
  expect(
    eventKey(
      {
        action: 'completed',
        repository: { id: 5 },
        workflow_run: { id: 4, run_attempt: 2, conclusion: 'success' },
      },
      'github'
    )
  ).toBeNull();
});
test('late webhook dedupes a poll and wakes the thread once', async () => {
  const { db, raw, form } = await local();
  form.set('source', 'incident');
  await applyRule(db, form);
  const rule = raw.query('SELECT id FROM rules').get() as { id: string };
  form.set('action', 'sleeping');
  await actOnThread(db, form);
  expect(await route(db, rule.id, 'incident:42', 'poll')).toBe(true);
  expect(await route(db, rule.id, 'incident:42', 'webhook')).toBe(false);
  expect(raw.query('SELECT state FROM threads').get()).toEqual({
    state: 'active',
  });
  expect(raw.query('SELECT * FROM messages').all()).toHaveLength(1);
  expect(
    raw.query("SELECT * FROM activity WHERE event='thread.woken'").all()
  ).toHaveLength(1);
  raw.close();
});
test('a repeated cron occurrence delivers once, pause stops the next occurrence', async () => {
  const { db, raw, form } = await local();
  form.set('source', 'schedule');
  await applyRule(db, form);
  const time = Date.now() + 300000;
  await tick(db, time);
  await tick(db, time);
  raw.run('UPDATE rules SET enabled=0');
  await tick(db, time + 300000);
  expect(raw.query('SELECT * FROM messages').all()).toHaveLength(1);
  raw.close();
});
test('a completed child turn counts toward the parent cap and cannot be billed twice', async () => {
  const { db, raw, form } = await local();
  const parent = String(form.get('thread'));
  form.set('parent', parent);
  form.set('title', 'Worker');
  form.set('target', 'Mac controller');
  form.set('harness', 'Codex');
  const child = await actOnThread(db, form);
  const first = crypto.randomUUID(),
    second = crypto.randomUUID();
  raw.exec(
    "INSERT INTO controllers (id,label,public_key,created) VALUES('mac','mac','fixture',1)"
  );
  for (const request of [first, second]) {
    form.set('action', 'send');
    form.set('request', request);
    form.set('message', 'Synthetic check');
    form.set('thread', child);
    await actOnThread(db, form);
    await actOnThread(db, form);
  }
  expect(raw.query('SELECT id FROM messages').all()).toHaveLength(2);
  raw
    .prepare(
      "INSERT INTO turns(message,controller,started,state,input_tokens,output_tokens) VALUES(?,'mac',0,'completed',9000,1000)"
    )
    .run(first);
  expect(
    raw.prepare('SELECT spent FROM thread_costs WHERE id=?').get(parent)
  ).toEqual({ spent: 10000 });
  expect(
    raw
      .prepare(
        "INSERT INTO turns(message,controller,started,state) VALUES(?,'mac',1,'claimed')"
      )
      .run(second).changes
  ).toBe(0);
  raw.close();
});
import { editEnvironment, gatewayCall } from './environments';
test('environment pins permissions and records gateway calls without upstream credentials', async () => {
  const { db, raw, form } = await local();
  form.set('action', 'publish');
  form.set('name', 'Delivery');
  form.set('target', 'Mac controller');
  form.set('profile', 'default');
  form.append('connector', 'Jira');
  await editEnvironment(db, form);
  const revision = raw.query('SELECT id FROM environments').get() as {
    id: string;
  };
  form.set('environment', revision.id);
  form.set('action', 'create');
  form.set('harness', 'Codex');
  const t = await actOnThread(db, form);
  form.set('thread', t);
  form.set('action', 'send');
  form.set('message', 'Synthetic check');
  const message = crypto.randomUUID();
  form.set('request', message);
  await actOnThread(db, form);
  raw.exec(
    "INSERT INTO controllers(id,label,public_key,created) VALUES('mac','mac','test',1)"
  );
  raw
    .prepare(
      "INSERT INTO turns(message,controller,started,state) VALUES(?,'mac',0,'claimed')"
    )
    .run(message);
  const config = {
    Jira: { origin: 'https://test.invalid', bearer: 'synthetic-fixture-only' },
  };
  const send = async (url: URL, opts: RequestInit) => {
    expect(url.pathname).toBe('/rest/api/3/issue/AK-1');
    expect(new Headers(opts.headers).get('authorization')).toBe(
      'Bearer synthetic-fixture-only'
    );
    return Response.json({ title: 'OK' });
  };
  await gatewayCall(
    db,
    'mac',
    message,
    'jira.issue',
    'AK-1',
    config,
    send as typeof fetch
  );
  await expect(
    gatewayCall(
      db,
      'mac',
      message,
      'github.release',
      'x/y',
      config,
      send as typeof fetch
    )
  ).rejects.toThrow();
  const rows = raw.query('SELECT * FROM request_log').all();
  expect(rows).toHaveLength(2);
  expect(JSON.stringify(rows)).not.toContain('synthetic-fixture-only');
  form.set('action', 'revoke');
  form.set('id', revision.id);
  await editEnvironment(db, form);
  await expect(
    gatewayCall(
      db,
      'mac',
      message,
      'jira.issue',
      'AK-1',
      config,
      send as typeof fetch
    )
  ).rejects.toThrow();
  raw.close();
});
import { expireStale, saveLimits } from './limits';
import { dispatch } from './controller';
test('receipts are charged once, excess claims refused and stale jobs fenced', async () => {
  const { db, raw, form } = await local();
  form.set('target', 'Mac controller');
  form.set('harness', 'Codex');
  const thread = await actOnThread(db, form);
  raw.exec(
    "INSERT INTO controllers (id,label,public_key,created) VALUES('mac','mac','test',1)"
  );
  raw.prepare("INSERT INTO assignments VALUES(?,'mac')").run(thread);
  form.set('thread', thread);
  form.set('message', 'Synthetic check');
  form.set('action', 'send');
  form.set('daily', '100');
  form.set('concurrency', '1');
  await saveLimits(db, form);
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  for (const request of [a, b]) {
    form.set('request', request);
    await actOnThread(db, form);
  }
  await dispatch(db, 'mac', { action: 'claim', message: a });
  const accepted = await dispatch(db, 'mac', {
    action: 'progress',
    sequence: 1,
    body: 'Working',
    message: a,
  });
  expect(accepted).toMatchObject({ state: 'claimed', stop: false });
  const finish = {
    action: 'complete',
    message: a,
    input: 93,
    output: 12,
    cached: 40,
    body: 'Verified',
    model: 'fixture',
    micros: 123,
  };
  await dispatch(db, 'mac', finish);
  await dispatch(db, 'mac', finish);
  expect(
    raw.query('SELECT sum(estimated_micros) AS amount FROM turns').get()
  ).toEqual({ amount: 123 });
  await expect(
    dispatch(db, 'mac', { action: 'claim', message: b })
  ).rejects.toThrow();
  form.set('daily', '500');
  await saveLimits(db, form);
  await dispatch(db, 'mac', { action: 'claim', message: b });
  await expireStale(db, Date.now() + 1900000);
  expect(await dispatch(db, 'mac', { ...finish, message: b })).toMatchObject({
    state: 'failed',
  });
  expect(
    raw.query('SELECT id FROM messages WHERE reply_to IS NOT NULL').all()
  ).toHaveLength(1);
  raw.close();
});

test('Stop before controller settlement fences a reply even before the next heartbeat', async () => {
  const { db, raw, form } = await local();
  form.set('target', 'Mac controller');
  form.set('harness', 'Claude Code');
  const thread = await actOnThread(db, form);
  raw.exec(
    "INSERT INTO controllers (id,label,public_key,created) VALUES('mac','mac','test',1)"
  );
  raw.prepare("INSERT INTO assignments VALUES(?,'mac')").run(thread);
  const message = crypto.randomUUID();
  form.set('thread', thread);
  form.set('action', 'send');
  form.set('message', 'Stop this');
  form.set('request', message);
  await actOnThread(db, form);
  await dispatch(db, 'mac', { action: 'claim', message });
  form.set('action', 'stop');
  form.set('messageId', message);
  await actOnThread(db, form);
  const response = await dispatch(db, 'mac', {
    action: 'complete',
    message,
    input: 10,
    output: 2,
    cached: 0,
    body: 'Late answer',
  });
  expect(response.state).toBe('failed');
  expect(raw.query('SELECT state,failure FROM turns').get()).toEqual({
    state: 'failed',
    failure: 'stopped',
  });
  expect(raw.query('SELECT received_at FROM messages').all()).toEqual([
    { received_at: null },
  ]);
  expect(
    raw.query("SELECT 1 FROM activity WHERE event='turn.completed'").all()
  ).toHaveLength(0);
  raw.close();
});
