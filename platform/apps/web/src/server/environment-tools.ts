import { z } from 'zod';
import {
  assertSetupAccess,
  prepareEnvironment,
  listEnvironments,
  slots,
  listCredentials,
  models,
  efforts,
  InputError,
  type SetupCaller,
  type SetupEnv,
} from '@agent-kit/features';

const tools = {
  list_credentials: {
    description:
      'List your credential aliases, expiry and status. No values are returned. Use aliases when choosing an account.',
    schema: z.strictObject({}),
  },
  list_environments: {
    description:
      'List active cloud revisions, installed runtimes and available credential bindings. No secrets.',
    schema: z.strictObject({}),
  },
  create_environment: {
    description:
      'Test a GitHub checkout and optional Bash setup in disposable Cloudflare compute, then publish a revision pinned to the tested commit. Costs compute, never calls a model. Use for explicit setup requests. Return the start link. Never accept credentials.',
    schema: z.strictObject({
      name: z.string().trim().min(1).max(60),
      repository: z
        .string()
        .trim()
        .max(160)
        .describe('GitHub owner/repository'),
      ref: z.string().trim().min(1).max(160).default('main'),
      githubProfile: z
        .string()
        .regex(/^[a-z][a-z0-9_]{0,30}$/)
        .refine((alias) => alias !== 'gateway')
        .optional()
        .describe(
          'For private checkouts, choose a linked GitHub alias. Defaults to default.'
        ),
      privateRepo: z
        .boolean()
        .default(false)
        .describe(
          'Use the preconfigured read-only GitHub binding only for a requested private repo.'
        ),
      image: z
        .string()
        .default('runner')
        .describe(
          'Deployed image name. runner includes Node 24, pnpm, Bun, Git and FFmpeg.'
        ),
      packages: z
        .array(z.string().max(64))
        .max(12)
        .optional()
        .describe(
          'Extra Debian bookworm packages to install before checkout, e.g. ["jq","imagemagick"]. Names only.'
        ),
      setup: z
        .string()
        .max(4000)
        .optional()
        .describe(
          'Optional unprivileged Bash after checkout on every guest. Egress restricted. Use for setup and assertions, e.g. test -f package.json && ffmpeg -version. No secrets.'
        ),
      profile: z
        .string()
        .default('default')
        .describe('Claude subscription alias, never a credential'),
      model: z.enum(models).default('claude-opus-5-5'),
      effort: z.enum(efforts).default('medium'),
    }),
  },
  test_environment: {
    description:
      'Retest a saved cloud revision and its setup. Reports the commit and runtime. No model is started.',
    schema: z.strictObject({ environment: z.uuid() }),
  },
};
export const environmentTools = Object.entries(tools);

export async function environmentCall(
  env: SetupEnv,
  caller: SetupCaller,
  name: string,
  input: unknown
) {
  const user = await assertSetupAccess(env, caller);
  if (name === 'list_credentials') {
    const rows = await listCredentials(env.DB, user);
    return rows.map(
      ({ id, provider, alias, expires_at, status, version, slot }) => ({
        id,
        provider,
        alias,
        expiresAt: new Date(expires_at).toISOString(),
        status,
        version,
        ...('consent' in caller ? { slot } : {}),
      })
    );
  }
  if (name === 'create_environment') {
    const parsed = tools.create_environment.schema.safeParse(input);
    if (!parsed.success)
      throw new InputError(
        'Check name, repository, profile, model, effort and setup.'
      );
    const repo = parsed.data.repository
      .replace(/^https:\/\/github\.com\//, '')
      .replace(/\.git$/, '');
    return prepareEnvironment(env, caller, {
      ...parsed.data,
      repository: repo,
    });
  }
  const profiles = (await listEnvironments(env.DB)).filter(
    (e) => e.review && !e.revoked
  );
  if (name === 'list_environments') {
    const response = await env.COMPUTE?.fetch('https://internal/images', {
      method: 'POST',
    });
    const runtime = response?.ok
      ? await response.json<{ images: string[] }>()
      : null;
    const available = await slots(env, user).catch(() => []);
    const accounts = (await listCredentials(env.DB, user)).filter(
      (c) => c.status !== 'Expired' && available.some((b) => b.slot === c.slot)
    );
    return {
      runtime: runtime
        ? {
            images: runtime.images,
            githubRead: accounts.some((c) => c.provider === 'github'),
            defaultSubscription: accounts.some(
              (c) => c.provider === 'claude' && c.alias === 'default'
            ),
          }
        : null,
      environments: profiles.map((e) => {
        const { repository, ref, model, effort, image } = JSON.parse(e.review!);
        return {
          id: e.id,
          name: e.name,
          revision: e.revision,
          repository,
          ref,
          model,
          effort,
          profile: e.profile,
          image: image || 'runner',
          start: env.APP_URL + '/app?cloud=' + e.id,
        };
      }),
    };
  }
  if (name === 'test_environment') {
    const parsed = tools.test_environment.schema.safeParse(input);
    const existing = profiles.find(
      (e) => parsed.success && e.id === parsed.data.environment
    );
    if (!existing) throw new InputError('Choose an active cloud environment.');
    return prepareEnvironment(
      env,
      caller,
      {
        ...JSON.parse(existing.review!),
        name: existing.name,
        profile: existing.profile,
      },
      existing.id
    );
  }
  throw new InputError('Unknown environment tool.');
}

// Both native bridges use the same schemas and execution path as the OAuth server.
// The transport supplies the caller. A tool argument cannot select another turn.
export async function agentEnvironmentRequest(
  env: SetupEnv,
  caller: SetupCaller,
  request: { method?: string; name?: string; arguments?: unknown }
) {
  if (request.method === 'tools/list') {
    await assertSetupAccess(env, caller);
    return {
      tools: environmentTools.map(([name, t]) => ({
        name,
        description: t.description,
        inputSchema: z.toJSONSchema(t.schema, { io: 'input' }),
      })),
    };
  }
  if (request.method !== 'tools/call')
    throw new InputError('Unsupported method.');
  try {
    const result = await environmentCall(
      env,
      caller,
      request.name || '',
      request.arguments || {}
    );
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  } catch (e) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text:
            e instanceof InputError
              ? e.message
              : 'Environment setup unavailable.',
        },
      ],
    };
  }
}
