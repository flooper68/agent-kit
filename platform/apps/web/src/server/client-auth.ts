import { env } from 'cloudflare:workers';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { OWNER_ID, ownerEmail } from '@agent-kit/features';
import { auth } from './auth';
export function bearer(request: Request) {
  return /^Bearer (\S+)$/i.exec(
    request.headers.get('authorization') ?? ''
  )?.[1];
}
export async function oauthClient(token: string) {
  const app = env.APP_URL,
    resource = app + '/mcp';
  try {
    const keys = await auth(env).api.getJwks();
    const { payload } = await jwtVerify(
      token,
      createLocalJWKSet(keys as Parameters<typeof createLocalJWKSet>[0]),
      {
        issuer: app + '/api/auth',
        audience: resource,
        requiredClaims: ['sub', 'azp', 'exp', 'iat', 'ak_session'],
      }
    );
    if (
      payload.sub !== OWNER_ID ||
      typeof payload.azp !== 'string' ||
      typeof payload.ak_session !== 'string' ||
      !payload.iat ||
      !(await ownerEmail(env.DB))
    )
      return null;
    const valid = await env.DB.prepare(
      `SELECT c.id AS consent,c.owner_runs,c.workflow_runs,s.user_id FROM session s JOIN oauth_consent c ON s.user_id=c.user_id JOIN oauth_client a ON a.client_id=c.client_id
    WHERE s.id=? AND s.user_id=? AND s.expires_at>? AND c.client_id=? AND c.created_at<? AND coalesce(a.disabled,0)=0`
    )
      .bind(
        payload.ak_session,
        OWNER_ID,
        Date.now(),
        payload.azp,
        (payload.iat + 1) * 1000
      )
      .first<{
        consent: string;
        owner_runs: number;
        workflow_runs: number;
        user_id: string;
      }>();
    if (!valid) return null;

    return {
      caller: {
        user: valid.user_id,
        consent: valid.consent,
        sessionId: payload.ak_session,
        expiresAt: payload.exp! * 1000,
        allowWorkflows: Number(
          valid.workflow_runs > 0 &&
            valid.workflow_runs < (payload.iat + 1) * 1000
        ),
        allowRuns: Number(
          valid.owner_runs > 0 && valid.owner_runs < (payload.iat + 1) * 1000
        ),
      },
      authInfo: {
        token,
        clientId: payload.azp,
        scopes:
          typeof payload.scope === 'string' ? payload.scope.split(' ') : [],
        resource: new URL(resource),
        expiresAt: payload.exp,
      },
    };
  } catch {
    return null;
  }
}
export async function disconnect(user: string, client: string) {
  await env.DB.batch(
    ['oauth_access_token', 'oauth_refresh_token', 'oauth_consent'].map(
      (table) =>
        env.DB.prepare(
          'DELETE FROM ' + table + ' WHERE user_id=? AND client_id=?'
        ).bind(user, client)
    )
  );
}
