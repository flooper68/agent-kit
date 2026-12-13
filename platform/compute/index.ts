import { isApiBinding } from '../packages/features/src/credential-ref';
import { inventory, readBinding, validProviderValue } from './credentials';
import type {
  References,
  SecretRef,
} from '../packages/features/src/credential-ref';
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import {
  chatDefaults,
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
  GUEST: DurableObjectNamespace<RunGuest>;
  CHAT_TOOLS: Fetcher;
}
type Setup = ReviewConfig & {
  providerIdentity?: { id: string; version: number };
  environment: string;
  chat?: boolean;
  credentials: References;
};

// Only Git's read protocol for the selected repository can receive GitHub auth.
export class ReviewNetwork extends WorkerEntrypoint<
  Env,
  { repository: string; privateRepo: boolean; github: SecretRef | null }
> {
  async fetch(request: Request) {
    const url = new URL(request.url);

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
    if (this.ctx.props.privateRepo) {
      const token = await readBinding(
        this.env,
        'github',
        this.ctx.props.github
      );
      if (!token) return new Response(null, { status: 403 });
      headers.set('Authorization', 'Basic ' + btoa('x-access-token:' + token));
    }
    return fetch(request, { headers, redirect: 'manual' });
  }
}

// Only package metadata and archives from the image's signed Debian sources.
export class PackageNetwork extends WorkerEntrypoint<Env> {
  fetch(request: Request) {
    const u = new URL(request.url);
    if (
      u.origin !== 'https://deb.debian.org' ||
      !/^\/debian(-security)?\/(dists|pool)\//.test(u.pathname) ||
      u.search ||
      !['HEAD', 'GET'].includes(request.method)
    )
      return new Response(null, { status: 403 });
    return fetch(request, { redirect: 'manual' });
  }
}

export class ClaudeNetwork extends WorkerEntrypoint<Env> {
  fetch(request: Request) {
    if (new URL(request.url).origin !== 'https://api.anthropic.com')
      return new Response(null, { status: 403 });
    return fetch(request, { redirect: 'manual' });
  }
}

// The guest has no web session or OAuth token. Only Chat gets this private route.
export class EnvironmentNetwork extends WorkerEntrypoint<
  Env,
  { message: string }
> {
  fetch(request: Request) {
    if (
      request.url !== 'http://agentkit.internal/tools' ||
      request.method !== 'POST'
    )
      return new Response(null, { status: 403 });
    return this.env.CHAT_TOOLS.fetch(
      'https://internal/' + this.ctx.props.message,
      { method: 'POST', body: request.body }
    );
  }
}

export class RunGuest extends DurableObject<Env> {
  private ready?: Setup;
  private stopped = false;
  private async run(
    phase: 'prepare' | 'review' | 'chat',
    data: unknown,
    token?: string,
    apiKey = false
  ): Promise<Record<string, string | number | string[]>> {
    const task = await this.ctx.container!.exec(
      ['node', '/workspace/review.mjs', phase],
      {
        user: phase === 'prepare' ? 'setup' : 'node',
        env: {
          CLOUDFLARE_CA: '/etc/cloudflare/certs/cloudflare-containers-ca.crt',
          ...(token
            ? {
                [apiKey ? 'ANTHROPIC_API_KEY' : 'CLAUDE_CODE_OAUTH_TOKEN']:
                  token,
              }
            : {}),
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
  images() {
    return Object.keys(this.ctx.container!.images);
  }
  async chat(message: string, prompt: string) {
    const c = this.ctx.container!;
    const { credentials, environment, ...question } = JSON.parse(prompt);
    if (
      environment !== 'chat' ||
      credentials?.claude?.environment !== null ||
      credentials.github
    )
      throw Error('Chat scope mismatch');
    const token = await readBinding(this.env, 'claude', credentials?.claude);
    if (
      !token ||
      !validProviderValue(token) ||
      c.running ||
      !this.env.CHAT_TOOLS
    )
      throw Error('Chat unavailable');
    try {
      await c.interceptOutboundHttps(
        'api.anthropic.com',
        this.ctx.exports.ClaudeNetwork
      );
      await c.interceptOutboundHttp(
        'agentkit.internal',
        this.ctx.exports.EnvironmentNetwork({ props: { message } })
      );
      // A stop can race the asynchronous interceptor registration.
      if ((await this.ctx.storage.get('closed')) || this.stopped)
        throw Error('Chat closed');
      c.start({
        image: c.images.runner,
        instance: 'standard-1',
        enableInternet: false,
      });
      await c.setInactivityTimeout(600000);
      return await this.run(
        'chat',
        { ...chatDefaults, prompt: question },
        token,
        isApiBinding(credentials.claude.user, credentials.claude.slot)
      );
    } finally {
      await this.stop();
    }
  }
  async prepare(config: Setup) {
    const c = this.ctx.container!;
    if (c.running || !validReview(config)) throw Error('Unavailable');
    try {
      const network = this.ctx.exports.ReviewNetwork({
        props: {
          repository: config.repository,
          privateRepo: config.privateRepo,
          github: config.credentials?.github ?? null,
        },
      });
      await c.interceptOutboundHttps('github.com', network);
      if (config.packages?.length)
        await c.interceptOutboundHttps(
          'deb.debian.org',
          this.ctx.exports.PackageNetwork
        );
      const image = config.image || 'runner';
      if (!Object.hasOwn(c.images, image)) throw Error('Missing image');
      c.start({
        image: c.images[image],
        instance: 'standard-1',
        enableInternet: false,
      });
      await c.setInactivityTimeout(180000);
      if (config.packages?.length) {
        const signal = AbortSignal.timeout(80000);
        const apt = async (args: string[]) => {
          const task = await c.exec(
            [
              '/usr/bin/apt-get',
              '-o',
              'Acquire::https::CaInfo=/etc/cloudflare/certs/cloudflare-containers-ca.crt',
              '-o',
              'Acquire::Retries=1',
              '-o',
              'Acquire::Languages=none',
              ...args,
            ],
            {
              user: 'root',
              env: { DEBIAN_FRONTEND: 'noninteractive' },
              stdout: 'ignore',
              stderr: 'ignore',
              signal,
            }
          );
          return (await task.exitCode) === 0;
        };
        if (
          !(await apt(['update', '--error-on=any'])) ||
          !(await apt([
            'install',
            '-y',
            '--no-install-recommends',
            '--no-remove',
            '--',
            ...config.packages,
          ]))
        ) {
          await this.stop();
          return { failure: 'packages' };
        }
      }
      const versions = await this.run('prepare', {
        repository: config.repository,
        ref: config.ref,
        image,
        packages: config.packages,
        setup: config.setup,
      });
      if (versions.failure) {
        await this.stop();
        return versions;
      }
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
      const { credentials, environment, ...question } = JSON.parse(body);
      if (
        !setup.providerIdentity ||
        setup.environment !== environment ||
        credentials?.claude?.environment !== null ||
        !!credentials.github ||
        !credentials?.claude ||
        credentials.claude.id !== setup.providerIdentity.id ||
        credentials.claude.version !== setup.providerIdentity.version
      )
        throw Error('Credential changed');
      const token = await readBinding(this.env, 'claude', credentials.claude);
      if (!token || !validProviderValue(token)) throw Error('No profile');
      await this.ctx.container.interceptOutboundHttps(
        'api.anthropic.com',
        this.ctx.exports.ClaudeNetwork
      );
      await this.ctx.container.setInactivityTimeout(600000);
      return await this.run(
        'review',
        { prompt: question, model: setup.model, effort: setup.effort },
        token,
        isApiBinding(credentials.claude.user, credentials.claude.slot)
      );
    } finally {
      await this.stop();
    }
  }
  async cancel() {
    this.stopped = true;
    await this.ctx.storage.put('closed', true);
    await this.stop();
  }
  async stop() {
    this.stopped = true;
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
    if (path === '/credentials') {
      const { user } = await request.json<{ user: string }>();
      if (!user || typeof user !== 'string' || user.length > 128)
        return new Response(null, { status: 400 });
      return Response.json({ bindings: inventory(env, user) });
    }
    if (path === '/images') {
      const guest = env.GUEST.get(env.GUEST.idFromName('image-catalogue'));
      return Response.json({
        images: await guest.images(),
      });
    }
    const route =
      /^\/(ready|prepare|review|stop|cleanup|test|chat)\/([0-9a-f-]{36})$/.exec(
        path
      );
    if (route) {
      const guest = env.GUEST.get(env.GUEST.idFromName('review-' + route[2]));
      try {
        if (route[1] === 'cleanup') {
          await guest.stop();
          return new Response(null, { status: 204 });
        }
        if (route[1] === 'stop') {
          await guest.cancel();
          return new Response(null, { status: 204 });
        }
        if (route[1] === 'chat')
          return Response.json(
            await guest.chat(route[2], await request.text())
          );
        if (route[1] === 'review')
          return Response.json(await guest.review(await request.text()));
        const config = await request.json<Setup>();
        const scope = config.environment;
        if (
          !scope ||
          (scope === 'chat'
            ? route[1] !== 'ready' ||
              config.chat !== true ||
              !!config.credentials?.github
            : !/^[a-f0-9-]{36}$/.test(scope) || config.chat) ||
          (config.credentials?.github &&
            config.credentials.github.environment !== scope) ||
          (config.credentials?.claude &&
            (route[1] !== 'ready' ||
              config.credentials.claude.environment !== null)) ||
          (!config.privateRepo && config.credentials?.github)
        )
          return new Response(null, { status: 403 });
        if (route[1] === 'ready') {
          const value = await readBinding(
            env,
            'claude',
            config.credentials?.claude
          );
          if (!value) return Response.json({ failure: 'profile' });
          if (!validProviderValue(value))
            return Response.json({ failure: 'credential_format' });
        }
        if (
          config.privateRepo &&
          !(await readBinding(env, 'github', config.credentials?.github))
        )
          return Response.json({ failure: 'github' });
        if (route[1] === 'ready')
          return Response.json({
            configured: true,
            chat: !!env.CHAT_TOOLS,
            scoped: true,
          });
        if (!validReview(config)) return new Response(null, { status: 400 });
        if (!(await guest.images()).includes(config.image || 'runner'))
          return Response.json({ failure: 'image' });
        const workspace = await guest.prepare(config);
        if (workspace.failure)
          return Response.json({ failure: workspace.failure });
        if (route[1] === 'test') await guest.stop();
        return Response.json({ workspace });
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
