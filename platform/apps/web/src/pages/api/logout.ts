import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { auth, redirectWithCookies, sameOrigin } from '../../server/auth';
export const POST: APIRoute = async ({ request }) => {
  if (!sameOrigin(request, env)) return new Response(null, { status: 403 });
  const result = await auth(env).api.signOut({
    headers: request.headers,
    asResponse: true,
  });
  if (!result.ok) return new Response('Sign out failed', { status: 503 });
  return redirectWithCookies(result, '/sign-in');
};
