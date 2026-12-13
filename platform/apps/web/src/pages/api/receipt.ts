import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { signedInOwner } from '../../server/auth';
export const GET: APIRoute = async ({ request, url }) => {
  const owner = await signedInOwner(request, env);
  if (!owner) return new Response(null, { status: 401 });
  const key = await env.DB.prepare(
    "SELECT artifact FROM runs WHERE id=? AND owner_id=? AND state='completed'"
  )
    .bind(url.searchParams.get('run'), owner.id)
    .first<string>('artifact');
  const file = key && (await env.FILES.get(key));
  if (!file) return new Response(null, { status: 404 });
  return new Response(file.body, {
    headers: {
      'content-type': 'application/json',
      'content-disposition': 'attachment; filename="agent-kit-receipt.json"',
    },
  });
};
