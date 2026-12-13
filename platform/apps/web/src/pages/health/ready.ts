import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { ownerEmail } from '@agent-kit/features';
export const GET: APIRoute = async () => {
  try {
    if (
      env.BETTER_AUTH_SECRET?.length >= 32 &&
      env.EMAIL &&
      env.FILES &&
      env.APP_QUEUE &&
      (await ownerEmail(env.DB))
    )
      return Response.json({ status: 'pass' });
  } catch {
    /* no infrastructure details in the public health response */
  }
  return Response.json({ status: 'fail' }, { status: 503 });
};
export const HEAD = GET;
