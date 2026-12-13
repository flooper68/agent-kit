import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import {
  listCredentials,
  agentSetup,
  actOnThread,
  dispatchMessage,
  workspaceList,
  workflowList,
  launchReviewFlow,
  cancelFlow,
  startCloudTurn,
  stopReview,
  createThread,
  changeDevice,
  field,
  InputError,
  listThreads,
  threadHistory,
  devices,
  roles,
  harnesses,
  listRoles,
  listEnvironments,
} from '@agent-kit/features';
import { sameOrigin, signedInOwner } from '../../server/auth';

async function transcript(db: D1Database, id: string) {
  const [history, turns, setups] = await Promise.all([
    threadHistory(db, id),
    db
      .prepare(
        'SELECT message,state,partial,stop_requested,failure,workspace,model FROM turns JOIN messages ON messages.id=turns.message WHERE thread_id=? ORDER BY started DESC LIMIT 100'
      )
      .bind(id)
      .all(),
    db
      .prepare(
        `SELECT r.message,r.name,r.environment,r.finished,r.failure,r.receipt FROM environment_runs r
       JOIN messages m ON m.id=r.message WHERE m.thread_id=? ORDER BY r.created DESC LIMIT 50`
      )
      .bind(id)
      .all<{ receipt: string | null }>(),
  ]);
  return {
    ...history,
    turns: turns.results,
    setups: setups.results.map((row) => ({
      ...row,
      receipt: row.receipt ? JSON.parse(row.receipt) : null,
    })),
  };
}
export const GET: APIRoute = async ({ request, url }) => {
  const owner = await signedInOwner(request, env);
  if (!owner) return new Response(null, { status: 401 });
  if (url.searchParams.has('chat-ready')) {
    try {
      return Response.json(
        await agentSetup(
          env,
          owner.id,
          url.searchParams.get('environment') || 'chat',
          url.searchParams.get('account') || undefined
        )
      );
    } catch (e) {
      return Response.json(
        {
          configured: false,
          state: 'unavailable',
          detail:
            e instanceof InputError
              ? e.message
              : 'Unable to check credentials.',
        },
        { status: 400 }
      );
    }
  }
  const db = env.DB;
  const id = url.searchParams.get('id');
  const [threads, flows, macs] = await Promise.all([
    listThreads(db),
    workflowList(db),
    workspaceList(db),
  ]);
  const current = threads.find((t) => t.id === id);
  if (!url.searchParams.has('workspace')) {
    if (id && !current) return new Response(null, { status: 404 });
    return Response.json({
      threads,
      ...(current
        ? await transcript(db, current.id)
        : { messages: [], turns: [] }),
    });
  }
  const selected = new Set([id, url.searchParams.get('second')]);
  const [logs, hosts, revisions, profiles, usage] = await Promise.all([
    Promise.all(
      threads
        .filter((t) => selected.has(t.id))
        .map(async (t) => [t.id, await transcript(db, t.id)])
    ),
    devices(db),
    listRoles(db),
    listEnvironments(db),
    db
      .prepare(
        `SELECT t.id,a.controller,s.spent,
   EXISTS(SELECT 1 FROM messages m JOIN turns u ON m.id=u.message WHERE m.thread_id=t.id AND u.state='claimed') AS running
   FROM threads t JOIN thread_costs s ON s.id=t.id LEFT JOIN assignments a ON a.thread=t.id`
      )
      .all<{
        id: string;
        controller: string | null;
        spent: number;
        running: number;
      }>(),
  ]);
  const counts = new Map(usage.results.map((u) => [u.id, u]));
  // Pre-0022 tabs still read a numeric ceiling when opening details and child drafts.
  // Remove this response shim when the old console has aged out.
  const legacyFields =
    url.searchParams.get('workspace') === '1' ? { budget: 1_000_000 } : {};
  return Response.json({
    owner: owner.name,
    credentials: (await listCredentials(db, owner.id)).map(
      ({ provider, alias, status, expires_at, environment }) => ({
        environment,
        provider,
        alias,
        status,
        expires_at,
      })
    ),
    logs: Object.fromEntries(logs),
    threads: threads.map((t) => ({
      ...t,
      workflow: flows.get(t.id),
      ...counts.get(t.id),
      ...legacyFields,
    })),
    devices: hosts
      .filter((h) => !h.revoked)
      .map((h) => ({
        id: h.id,
        name: h.label,
        features: h.last_check ? JSON.parse(h.capabilities) : [],
        seen: h.seen,
      })),
    roles,
    harnesses,
    revisions: revisions
      .filter((r) => r.published && !r.retired)
      .map((r) => ({
        id: r.id,
        name: r.name,
        revision: r.revision,
        ...legacyFields,
        harness: r.harness,
        environment: r.environment,
        children: JSON.parse(r.children),
      })),
    profiles: profiles.map(
      ({ id, name, revision, profile, target, revoked, review }) => ({
        review: review ? JSON.parse(review) : null,
        mac: macs.find((m) => m.environment === id),
        id,
        name,
        revision,
        profile,
        target,
        revoked,
      })
    ),
  });
};

export const POST: APIRoute = async ({ request }) => {
  const owner = await signedInOwner(request, env);
  if (!sameOrigin(request, env) || !owner)
    return new Response(null, { status: 403 });
  const data = await request.formData();
  const db = env.DB;
  try {
    const action = data.get('action');
    if (action === 'launch' && data.get('reviewEnvironment'))
      return Response.json({ id: await launchReviewFlow(db, data, owner.id) });
    if (action === 'cancel-workflow') {
      const parent = field(data, 'thread');
      const message = await cancelFlow(db, parent);
      const child = await db
        .prepare('SELECT child FROM review_rounds WHERE message=?')
        .bind(message)
        .first<{ child: string }>();
      if (child) await stopReview(env, child.child, message);
      return Response.json({ id: parent });
    }
    if (action === 'retry-cloud') {
      const thread = field(data, 'thread');
      await startCloudTurn(env, thread, field(data, 'messageId'), owner.id);
      return Response.json({ id: thread });
    }
    if (action === 'assign') {
      await changeDevice(db, data);
      return Response.json({ id: field(data, 'thread') });
    }
    if (data.get('thread')) {
      if (
        ![
          'send',
          'stop',
          'forward',
          'active',
          'sleeping',
          'archived',
          'ack',
        ].includes(String(action))
      )
        throw new InputError('Unknown thread action.');
      const id = await actOnThread(
        db,
        data,
        'Owner',
        data.get('runOnSend') === '1'
          ? (thread, key) => dispatchMessage(env, thread, key, owner.id)
          : undefined
      );
      if (action === 'stop')
        await stopReview(env, id, field(data, 'messageId'));
      return Response.json({ id });
    }
    if (action !== 'launch' && action !== 'send')
      throw new InputError('Choose a thread.');
    const device = String(data.get('device') || '');
    const body = data.get('message') ? field(data, 'message', 8000) : '';
    const key = field(data, 'request');
    if (!/^[a-f0-9-]{36}$/.test(key)) throw new InputError('Invalid request.');
    if (body) {
      const previous = await db
        .prepare(
          "SELECT thread_id FROM messages WHERE id=? AND body=? AND actor='Owner'"
        )
        .bind(key, body)
        .first<string>('thread_id');
      if (previous) return Response.json({ id: previous });
      if (!String(data.get('title') || '').trim())
        data.set('title', body.replace(/\s+/g, ' ').slice(0, 72));
    }
    if (action === 'send') {
      // Keep older quick-chat tabs working during a release.
      if (!body) throw new InputError('Enter a message.');
      data.set('role', 'Developer');
      data.set(
        'target',
        data.get('harness') === 'Manual' ? 'Owner inbox' : 'Mac controller'
      );
      if (data.get('harness') !== 'Manual' && !device)
        throw new InputError('Choose a paired machine.');
    }
    const id = await createThread(db, data, {
      device,
      user: owner.id,
      message: body ? { key, body } : undefined,
    });
    if (body && data.get('runOnSend') === '1')
      await dispatchMessage(env, id, key, owner.id);
    return Response.json({ id });
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    return Response.json({ error: e.message }, { status: 400 });
  }
};
