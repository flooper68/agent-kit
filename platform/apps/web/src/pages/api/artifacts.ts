import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { signedInOwner } from '../../server/auth';

const maxBytes = 12 * 1024 * 1024;
export const POST: APIRoute = async ({ request, redirect }) => {
  if (
    request.headers.get('origin') !== env.APP_URL ||
    !(await signedInOwner(request, env))
  )
    return new Response(null, { status: 403 });
  const n = Number(request.headers.get('content-length'));
  if (
    !n ||
    n > maxBytes + 4096 ||
    !request.headers.get('content-type')?.startsWith('multipart/form-data;')
  )
    return new Response('Upload a file up to 12 MiB.', { status: 413 });
  const form = await request.formData();
  const file = form.get('file'),
    mission = String(form.get('mission'));
  if (
    !(file instanceof File) ||
    !file.size ||
    file.size > maxBytes ||
    !file.name.match(/\.(mp4|webm|srt|vtt|txt|md|json|png|jpe?g|pdf|patch)$/i)
  )
    return new Response('Unsupported file.', { status: 400 });
  const manager = await env.DB.prepare(
    'SELECT manager FROM missions WHERE id=?'
  )
    .bind(mission)
    .first<string>('manager');
  if (!manager) return new Response(null, { status: 404 });
  const bytes = await file.arrayBuffer();
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (b) => b.toString(16).padStart(2, '0')
  ).join('');
  const name = file.name.replace(/[^\w. -]/g, '_').slice(-110);
  const id = crypto.randomUUID();
  const key = 'missions/' + mission + '/' + digest;
  await env.FILES.put(key, bytes, { onlyIf: { etagDoesNotMatch: '*' } });
  await env.DB.batch([
    env.DB.prepare(
      'INSERT OR IGNORE INTO attachments VALUES (?,?,?,?,?,?)'
    ).bind(id, mission, name, file.size, digest, Date.now()),
    env.DB.prepare(
      "INSERT OR IGNORE INTO activity(thread_id,cause,event,at) VALUES (?,?,'artifact.saved',?)"
    ).bind(manager, digest, Date.now()),
  ]);
  return redirect('/missions?id=' + mission, 303);
};
export const GET: APIRoute = async ({ request, url }) => {
  if (!(await signedInOwner(request, env)))
    return new Response(null, { status: 401 });
  const file = await env.DB.prepare('SELECT * FROM attachments WHERE id=?')
    .bind(url.searchParams.get('id'))
    .first<{ name: string; mission: string; digest: string }>();
  if (!file) return new Response(null, { status: 404 });
  const item = await env.FILES.get(
    'missions/' + file.mission + '/' + file.digest
  );
  if (!item) return new Response(null, { status: 404 });
  return new Response(item.body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="' + file.name + '"',
    },
  });
};
