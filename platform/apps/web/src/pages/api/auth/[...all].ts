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
  if (endpoint !== 'oauth2/consent') return instance.handler(request);
  // Only consent from the page that discloses automatic runs upgrades a client.
  const decision = await request
    .clone()
    .json<{
      accept?: boolean;
      ownerAccess?: boolean;
      workflows?: boolean;
      oauth_query?: string;
    }>()
    .catch(() => null);
  const response = await instance.handler(request);
  if (
    response.ok &&
    decision?.accept === true &&
    decision.ownerAccess === true &&
    typeof decision.oauth_query === 'string'
  ) {
    const client = new URLSearchParams(decision.oauth_query).get('client_id');
    const result = await response
      .clone()
      .json<{ url?: string }>()
      .catch(() => null);
    if (
      client &&
      result?.url &&
      new URL(result.url, env.APP_URL).searchParams.has('code')
    ) {
      const session = await instance.api.getSession({
        headers: request.headers,
      });
      if (session)
        await env.DB.prepare(
          'UPDATE oauth_consent SET owner_runs=?,workflow_runs=? WHERE user_id=? AND client_id=?'
        )
          .bind(
            Date.now(),
            decision.workflows === true ? Date.now() : 0,
            session.user.id,
            client
          )
          .run();
    }
  }
  return response;
};
