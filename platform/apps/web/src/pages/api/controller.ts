import { agentEnvironmentRequest } from '../../server/environment-tools';
import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import {
  gatewayCall,
  authorize,
  dispatch,
  dispatchQueuedReview,
  InputError,
} from '@agent-kit/features';

export const POST: APIRoute = async ({ request }) => {
  const length = Number(request.headers.get('content-length'));
  if (!length || length > 65536) return new Response(null, { status: 413 });
  const raw = await request.text();
  const id = await authorize(env.DB, raw, request);
  if (!id) return new Response(null, { status: 401 });
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') throw new InputError('Invalid data');
    if (data.action === 'environment')
      return Response.json(
        await agentEnvironmentRequest(
          env,
          { controller: id, message: String(data.message) },
          data.request
        )
      );
    const result =
      data.action === 'gateway'
        ? await gatewayCall(
            env.DB,
            id,
            String(data.message),
            String(data.tool),
            String(data.argument ?? ''),
            JSON.parse(env.CONNECTOR_CONFIG ?? '{}')
          )
        : await dispatch(env.DB, id, data);
    if (data.action === 'complete' && data.review)
      await dispatchQueuedReview(env).catch(() => null);
    return Response.json(result);
  } catch (e) {
    if (e instanceof InputError || e instanceof SyntaxError)
      return Response.json(
        { error: 'Unavailable or invalid turn' },
        { status: 409 }
      );
    throw e;
  }
};
