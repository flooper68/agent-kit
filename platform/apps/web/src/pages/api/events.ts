import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import {
  receiveBusinessEvent,
  activeRules,
  eventKey,
  route,
  verifyHook,
} from '@agent-kit/features';

export const POST: APIRoute = async ({ request }) => {
  if (!env.WEBHOOK_SECRET || env.WEBHOOK_SECRET.length < 32)
    return new Response('Not configured', { status: 503 });
  const size = Number(request.headers.get('content-length'));
  if (!size || size > 262144) return new Response(null, { status: 413 });
  const raw = new Uint8Array(await request.arrayBuffer());
  if (
    !(await verifyHook(
      env.WEBHOOK_SECRET,
      raw,
      request.headers.get('x-hub-signature-256') ?? ''
    ))
  )
    return new Response(null, { status: 401 });
  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return new Response(null, { status: 400 });
  }
  let count = (await receiveBusinessEvent(env.DB, input)) ? 1 : 0;
  for (const rule of await activeRules(env.DB)) {
    const key = eventKey(input, rule.source);
    if (key && (await route(env.DB, rule.id, key, 'webhook'))) count++;
  }
  return Response.json({ queued: count }, { status: 202 });
};
