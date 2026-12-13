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
  checkpoint?: string;
  reviewBase?: string;
  thread?: string;
  message?: string;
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
  private active?: string;
  private saved?: string;
  private patch?: string;
  private workspace?: Record<string, string | number | string[]>;
  private async begin(message: string, checkpoint?: string) {
    const c = this.ctx.container!;
    if (this.active && this.active !== message) throw Error('Busy');
    this.active = message;
    this.stopped = false;
    if (await this.ctx.storage.get('closed:' + message))
      throw Error('Cancelled');
    if (c.running && (!checkpoint || this.saved !== checkpoint))
      await c.destroy();
    this.saved = undefined;
    this.workspace = undefined;
    if (!checkpoint) return;
    const record = await this.ctx.storage.get<{
      snapshot: ContainerSnapshot;
      workspace?: Record<string, string | number | string[]>;
    }>('snapshot:' + checkpoint);
    if (!record) throw Error('No matching checkpoint');
    this.workspace = record.workspace;
    if (!c.running)
      c.start({
        containerSnapshot: record.snapshot,
        enableInternet: false,
        instance: 'standard-1',
      });
    await c.setInactivityTimeout(600000);
  }
  private async finish(
    message: string,
    result: Record<string, string | number | string[]>
  ) {
    if (result.failure || this.stopped || this.active !== message)
      return result;
    const c = this.ctx.container!;
    try {
      const snapshot = await c.snapshotContainer();
      if (this.stopped || this.active !== message) throw Error();
      await this.ctx.storage.put('snapshot:' + message, {
        snapshot,
        workspace: this.workspace,
      });
      await c.setInactivityTimeout(180000);
      this.saved = message;
      return { ...result, checkpoint: message };
    } catch {
      return { ...result, failure: 'session' };
    }
  }
  async cleanup(message: string, cancel = false) {
    if (cancel) await this.ctx.storage.put('closed:' + message, true);
    if (this.active !== message) return;
    if (cancel || this.saved !== message) await this.stop();
    this.active = undefined;
    this.ready = undefined;
    this.patch = undefined;
  }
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
    if (
      output.exitCode ||
      output.stdout.byteLength > (phase === 'prepare' ? 1000000 : 65536)
    )
      throw Error('Guest failed');
    return JSON.parse(new TextDecoder().decode(output.stdout));
  }
  images() {
    return Object.keys(this.ctx.container!.images);
  }
  async chat(message: string, prompt: string, thread?: string) {
    const c = this.ctx.container!;
    const { credentials, environment, checkpoint, ...question } =
      JSON.parse(prompt);
    if (
      environment !== 'chat' ||
      credentials?.claude?.environment !== null ||
      credentials.github
    )
      throw Error('Chat scope mismatch');
    const token = await readBinding(this.env, 'claude', credentials?.claude);
    if (!token || !validProviderValue(token) || !this.env.CHAT_TOOLS)
      throw Error('Chat unavailable');
    try {
      await this.begin(message, checkpoint);
      await c.interceptOutboundHttps(
        'api.anthropic.com',
        this.ctx.exports.ClaudeNetwork
      );
      await c.interceptOutboundHttp(
        'agentkit.internal',
        this.ctx.exports.EnvironmentNetwork({ props: { message } })
      );
      // A stop can race the asynchronous interceptor registration.
      if ((await this.ctx.storage.get('closed:' + message)) || this.stopped)
        throw Error('Chat closed');
      if (!c.running)
        c.start({
          image: c.images.runner,
          instance: 'standard-1',
          enableInternet: false,
        });
      await c.setInactivityTimeout(600000);
      const result = await this.run(
        'chat',
        { ...chatDefaults, prompt: question, thread, checkpoint },
        token,
        isApiBinding(credentials.claude.user, credentials.claude.slot)
      );
      return thread ? await this.finish(message, result) : result;
    } finally {
      await this.cleanup(message);
    }
  }
  async prepare(config: Setup) {
    const c = this.ctx.container!;
    if (!validReview(config) || !config.message) throw Error('Unavailable');
    try {
      await this.begin(config.message, config.checkpoint);
      if (config.checkpoint) {
        if (!this.workspace || this.workspace.sha !== config.ref)
          throw Error('Commit mismatch');
        this.ready = config;
        return this.workspace;
      }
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
        reviewBase: config.reviewBase,
      });
      this.patch = typeof versions.patch === 'string' ? versions.patch : '';
      delete versions.patch;
      if (config.reviewBase && !this.patch) return { failure: 'diff' };
      if (config.reviewBase) versions.reviewBase = config.reviewBase;
      if (versions.failure) {
        await this.stop();
        return versions;
      }
      this.ready = config;
      this.workspace = versions;
      return versions;
    } catch {
      await this.stop();
      throw Error('Checkout failed');
    }
  }
  async review(body: string, message: string) {
    const setup = this.ready;
    this.ready = undefined;
    if (
      !setup ||
      setup.message !== message ||
      this.active !== message ||
      !this.ctx.container?.running
    )
      throw Error('No checkout');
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
      const result = await this.run(
        'review',
        {
          prompt: question,
          model: setup.model,
          effort: setup.effort,
          thread: setup.thread,
          checkpoint: setup.checkpoint,
          reviewBase: setup.reviewBase,
          patch: this.patch,
        },
        token,
        isApiBinding(credentials.claude.user, credentials.claude.slot)
      );
      return setup.thread && !setup.reviewBase
        ? await this.finish(message, result)
        : result;
    } finally {
      await this.cleanup(message);
    }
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
      const thread =
        new URL(request.url).searchParams.get('thread') || undefined;
      if (thread && !/^[a-f0-9-]{36}$/.test(thread))
        return new Response(null, { status: 400 });
      const guest = env.GUEST.get(
        env.GUEST.idFromName(thread ? 'thread-' + thread : 'review-' + route[2])
      );
      try {
        if (route[1] === 'cleanup') {
          await guest.cleanup(route[2]);
          return new Response(null, { status: 204 });
        }
        if (route[1] === 'stop') {
          await guest.cleanup(route[2], true);
          return new Response(null, { status: 204 });
        }
        if (route[1] === 'chat')
          return Response.json(
            await guest.chat(route[2], await request.text(), thread)
          );
        if (route[1] === 'review')
          return Response.json(
            await guest.review(await request.text(), route[2])
          );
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
            continuity: 1,
            chat: !!env.CHAT_TOOLS,
            scoped: true,
          });
        if (!validReview(config)) return new Response(null, { status: 400 });
        if (!(await guest.images()).includes(config.image || 'runner'))
          return Response.json({ failure: 'image' });
        const workspace = await guest.prepare({
          ...config,
          thread,
          message: route[2],
        });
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
