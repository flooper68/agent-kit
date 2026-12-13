import { handle } from '@astrojs/cloudflare/handler';
import {
  expireStale,
  tick,
  processCheck,
  processReview,
  dispatchQueuedReview,
  failCheck,
  type JobEnvelope,
} from '@agent-kit/features';
import type { AppEnv } from './server/env';

export default {
  async fetch(request, env, ctx) {
    const res = await handle(request, env, ctx);
    const headers = new Headers(res.headers);
    headers.set('cache-control', 'private, no-store');
    headers.set('referrer-policy', 'same-origin');
    headers.set('x-frame-options', 'DENY');
    headers.set('x-content-type-options', 'nosniff');
    headers.set(
      'content-security-policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    );
    return new Response(res.body, { status: res.status, headers });
  },
  async queue(batch, env) {
    for (const message of batch.messages) {
      try {
        if (message.body.kind === 'cloud.review') {
          await processReview(env, message.body.id);
          await dispatchQueuedReview(env).catch(() => null);
          message.ack();
          continue;
        }
        await processCheck(
          env,
          message.body,
          env.CF_VERSION_METADATA?.id ?? 'local'
        );
        console.log(
          JSON.stringify({
            event: 'job.completed',
            id: message.body.id,
            attempt: message.attempts,
          })
        );
        message.ack();
      } catch {
        console.error(
          JSON.stringify({
            event: 'job.error',
            id: message.body.id,
            attempt: message.attempts,
          })
        );
        if (message.body.kind === 'pipeline.check' && message.attempts >= 4)
          await failCheck(env.DB, message.body.id);
        message.retry({ delaySeconds: 10 });
      }
    }
  },
  async scheduled(_controller, env) {
    const now = _controller.scheduledTime;
    await expireStale(env.DB, now);
    await tick(env.DB, now);
    await dispatchQueuedReview(env);
    if (new Date(now).getUTCMinutes() !== 0) return;
    await env.DB.batch([
      env.DB.prepare('DELETE FROM verification WHERE expires_at < ?').bind(now),
      env.DB.prepare('DELETE FROM request_nonces WHERE at < ?').bind(
        now - 300000
      ),
      env.DB.prepare('DELETE FROM session WHERE expires_at < ?').bind(now),
    ]);
  },
} satisfies ExportedHandler<AppEnv, JobEnvelope>;

// Named service binding only. This class has no public Astro route.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { agentEnvironmentRequest } from './server/environment-tools';

export class ChatTools extends WorkerEntrypoint<AppEnv> {
  async fetch(request: Request) {
    const id = new URL(request.url).pathname.slice(1);
    if (request.method !== 'POST' || !/^[a-f0-9-]{36}$/.test(id))
      return new Response(null, { status: 403 });
    try {
      const data = await request.text();
      if (data.length > 16000) return new Response(null, { status: 413 });
      return Response.json(
        await agentEnvironmentRequest(
          this.env,
          { controller: 'cloud-review', message: id },
          JSON.parse(data)
        )
      );
    } catch {
      return new Response(null, { status: 403 });
    }
  }
}
