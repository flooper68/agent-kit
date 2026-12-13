import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { sameOrigin, signedInOwner } from '../../server/auth';
import { enqueueCheck } from '@agent-kit/features';
export const POST: APIRoute = async ({ request, redirect }) => {
  if (!sameOrigin(request, env) || !(await signedInOwner(request, env)))
    return new Response(null, { status: 403 });
  const id = await enqueueCheck(env);
  return redirect('/overview?run=' + id, 303);
};
