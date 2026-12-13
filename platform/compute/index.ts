import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import {
  validReview,
  type ReviewConfig,
} from '../packages/features/src/review-config';

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import('./index');
    }
  }
}
interface Env {
  CLAUDE_CODE_OAUTH_TOKEN?: string;
  [key: `CLAUDE_CODE_OAUTH_TOKEN_${string}`]: string | undefined;
  GITHUB_READ_TOKEN?: string;

  GUEST: DurableObjectNamespace<RunGuest>;
}
type Setup = ReviewConfig & { profile: string };
function credential(env: Env, profile: string) {
  if (!/^[a-z][a-z0-9_]{0,30}$/.test(profile)) return;
  return profile === 'default'
    ? env.CLAUDE_CODE_OAUTH_TOKEN
    : env[`CLAUDE_CODE_OAUTH_TOKEN_${profile.toUpperCase()}`];
}

// Only Git's read protocol for the selected repository can receive GitHub auth.
export class ReviewNetwork extends WorkerEntrypoint<
  Env,
  { repository: string; privateRepo: boolean }
> {
  fetch(request: Request) {
    const url = new URL(request.url);
    if (url.origin === 'https://api.anthropic.com')
      return fetch(request, { redirect: 'manual' });
    const root = '/' + this.ctx.props.repository + '.git/';
    if (
      url.origin !== 'https://github.com' ||
      !(
        (request.method === 'GET' &&
          url.pathname === root + 'info/refs' &&
          url.search === '?service=git-upload-pack') ||
        (request.method === 'POST' &&
          url.pathname === root + 'git-upload-pack' &&
          !url.search)
      )
    )
      return new Response(null, { status: 403 });
    const headers = new Headers(request.headers);
    if (this.ctx.props.privateRepo && this.env.GITHUB_READ_TOKEN)
      headers.set(
        'Authorization',
        'Basic ' + btoa('x-access-token:' + this.env.GITHUB_READ_TOKEN)
      );
    return fetch(request, { headers, redirect: 'manual' });
  }
}

export class RunGuest extends DurableObject<Env> {
  private ready?: Setup;
  private async run(
    phase: 'prepare' | 'review',
    data: unknown,
    token?: string
  ): Promise<Record<string, string | number>> {
    const task = await this.ctx.container!.exec(
      ['node', '/workspace/review.mjs', phase],
      {
        user: 'node',
        env: {
          CLOUDFLARE_CA: '/etc/cloudflare/certs/cloudflare-containers-ca.crt',
          ...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}),
        },
        stdin: new Response(JSON.stringify(data)).body!,
        stderr: 'ignore',
        signal: AbortSignal.timeout(token ? 570000 : 120000),
      }
    );
    const output = await task.output();
    if (output.exitCode || output.stdout.byteLength > 65536)
      throw Error('Guest failed');
    return JSON.parse(new TextDecoder().decode(output.stdout));
  }
  async prepare(config: Setup) {
    const c = this.ctx.container!;
    if (c.running || !validReview(config)) throw Error('Unavailable');
    try {
      const network = this.ctx.exports.ReviewNetwork({
        props: {
          repository: config.repository,
          privateRepo: config.privateRepo,
        },
      });
      await c.interceptOutboundHttps('github.com', network);
      await c.interceptOutboundHttps('api.anthropic.com', network);
      c.start({
        image: c.images.runner,
        instance: 'standard-1',
        enableInternet: false,
      });
      await c.setInactivityTimeout(180000);
      const versions = await this.run('prepare', {
        repository: config.repository,
        ref: config.ref,
      });
      this.ready = config;
      return versions;
    } catch {
      await this.stop();
      throw Error('Checkout failed');
    }
  }
  async review(body: string) {
    const setup = this.ready;
    this.ready = undefined;
    if (!setup || !this.ctx.container?.running) throw Error('No checkout');
    try {
      const token = credential(this.env, setup.profile);
      if (!token) throw Error('No profile');
      await this.ctx.container.setInactivityTimeout(600000);
      return await this.run(
        'review',
        { prompt: JSON.parse(body), model: setup.model, effort: setup.effort },
        token
      );
    } finally {
      await this.stop();
    }
  }
  async stop() {
    this.ready = undefined;
    if (this.ctx.container?.running) await this.ctx.container.destroy();
  }
  async check(): Promise<{ os: string; checks: number; digest: string }> {
    const container = this.ctx.container;
    if (!container) throw new Error('No guest');
    if (container.running) throw new Error('Already running');
    container.start({
      image: container.images.runner,
      instance: 'basic',
      enableInternet: false,
    });
    try {
      await container.setInactivityTimeout(60000);
      const task = await container.exec(['node', '/workspace/verify.mjs'], {
        signal: AbortSignal.timeout(45000),
      });
      const output = await task.output();
      if (output.exitCode !== 0)
        throw new Error('Guest returned non-zero exit');
      const report = JSON.parse(new TextDecoder().decode(output.stdout));
      if (
        report.os !== 'linux' ||
        report.checks !== 2 ||
        !/^[a-f0-9]{64}$/.test(report.digest)
      )
        throw new Error('Invalid receipt');
      return report;
    } finally {
      await container.destroy();
    }
  }
}
// Only accessible through the service binding of the owner Worker.
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const route = /^\/(ready|prepare|review|stop|test)\/([0-9a-f-]{36})$/.exec(
      path
    );
    if (route) {
      const guest = env.GUEST.get(env.GUEST.idFromName('review-' + route[2]));
      try {
        if (route[1] === 'stop') {
          await guest.stop();
          return new Response(null, { status: 204 });
        }
        if (route[1] === 'review')
          return Response.json(await guest.review(await request.text()));
        const config = await request.json<Setup>();
        const configured = !!credential(env, config.profile);
        if (!configured && route[1] !== 'test')
          return Response.json({ failure: 'profile' });
        if (config.privateRepo && !env.GITHUB_READ_TOKEN)
          return Response.json({ failure: 'github' });
        if (route[1] === 'ready') return Response.json({ configured });
        const workspace = await guest.prepare(config);
        if (route[1] === 'test') await guest.stop();
        return Response.json({ workspace, configured });
      } catch {
        return new Response(null, { status: 502 });
      }
    }
    if (!/^\/check\/[0-9a-f-]{36}$/.test(path))
      return new Response(null, { status: 404 });
    const guest = env.GUEST.get(env.GUEST.idFromName('owner-slot'));
    return Response.json(await guest.check());
  },
} satisfies ExportedHandler<Env>;
