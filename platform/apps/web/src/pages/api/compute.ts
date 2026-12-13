import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { sameOrigin, signedInOwner } from '../../server/auth';
import { failCheck } from '@agent-kit/features';

export const POST: APIRoute = async ({ request, redirect }) => {
  if (!sameOrigin(request, env) || !(await signedInOwner(request, env)))
    return new Response(null, { status: 403 });
  if (!env.COMPUTE) return new Response('Compute unavailable', { status: 503 });
  const form = await request.formData();
  if (form.get('approve') !== 'one-check')
    return new Response(null, { status: 400 });
  const id = crypto.randomUUID();
  const now = Date.now();
  const { meta } = await env.DB.prepare(
    "INSERT INTO runs(id,owner_id,kind,state,created_at) SELECT ?,'owner','cloud.check','running',? WHERE NOT EXISTS (SELECT 1 FROM runs WHERE kind='cloud.check' AND created_at>?)"
  )
    .bind(id, now, now - 60000)
    .run();
  if (!meta.changes)
    return new Response(
      'One cloud check per minute. Return to the console and refresh.',
      { status: 429 }
    );
  const key = 'checks/' + id + '.json';
  try {
    await env.DB.prepare(
      "INSERT INTO run_events VALUES (?,'sandbox.requested',?)"
    )
      .bind(id, now)
      .run();
    const response = await env.COMPUTE.fetch('https://internal/check/' + id, {
      method: 'POST',
    });
    if (!response.ok) throw new Error('Compute failed');
    const report = await response.json<{
      checks: number;
      os: string;
      digest: string;
    }>();
    if (report.checks !== 2 || report.os !== 'linux')
      throw new Error('Invalid result');
    await env.FILES.put(
      key,
      JSON.stringify({ id, report, elapsed: Date.now() - now }),
      { httpMetadata: { contentType: 'application/json' } }
    );
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO run_events VALUES (?,'sandbox.verified',?)"
      ).bind(id, Date.now()),
      env.DB.prepare(
        "UPDATE runs SET state='completed',finished_at=?,artifact=? WHERE id=?"
      ).bind(Date.now(), key, id),
    ]);
  } catch {
    await failCheck(env.DB, id);
  }
  return redirect('/overview?run=' + id, 303);
};
