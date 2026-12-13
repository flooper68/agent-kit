import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { auth } from '../../../server/auth';

const routes = new Set([
  'GET oauth2/authorize',
  'GET oauth2/public-client',
  'GET jwks',
  'POST oauth2/consent',
  'POST oauth2/register',
  'POST oauth2/token',
  'POST oauth2/revoke',
]);
export const ALL: APIRoute = async ({ request, url }) => {
  const endpoint = url.pathname.slice('/api/auth/'.length);
  if (!routes.has(request.method + ' ' + endpoint))
    return new Response(null, { status: 404 });
  if (
    endpoint === 'oauth2/consent' &&
    request.headers.get('origin') !== env.APP_URL
  )
    return new Response(null, { status: 403 });
  if (
    endpoint === 'oauth2/register' &&
    !(
      await env.RL_AUTH_IP.limit({
        key: 'register:' + (request.headers.get('cf-connecting-ip') ?? 'local'),
      })
    ).success
  )
    return new Response(null, { status: 429 });
  const instance = auth(env);
  await instance.$context;
  return instance.handler(request);
};
