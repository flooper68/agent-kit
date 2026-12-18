import { readFile } from 'node:fs/promises';
import type {
  AgentInfo,
  PermissionLevel,
  RequestAnswer,
} from '@agent-kit/protocol';
import { UserError } from '../../common.ts';
import { findProgram, notFound, runProgram, THREAD_ENV } from '../../system.ts';
import { runAccount, signInWithLink } from '../login.ts';
import { createRecorder } from '../record.ts';
import { RpcError, startRpc, type Incoming, type Rpc } from '../rpc.ts';
import type {
  AgentAdapter,
  AgentEvent,
  AgentSession,
  SessionConfig,
  Setup,
  UserInput,
} from '../types.ts';
import {
  createAntigravityMapper,
  toFormContent,
  toModels,
  toQuestions,
  toTool,
  toWindows,
  type Form,
  type ToolCall,
  type Update,
} from './map.ts';

// `agy acp` speaks the Agent Client Protocol. One process per thread. It uses
// the sign-in of the `agy` terminal app, unless the owner chose another way.

const MODES: Record<PermissionLevel, string | null> = {
  ask: 'default',
  edits: 'accept-edits',
  auto: 'auto',
  // A flag of the process, not a mode.
  full: null,
};

const SIGN_IN =
  'Antigravity is not signed in. Run `agy` in a terminal on this machine.';

/** The owner's way to sign in, as `agy` calls it. It saves nothing about it. */
const METHODS = {
  google: null,
  key: 'gemini-api-key',
  platform: 'agent-platform',
} as const;

const PLATFORM =
  'Gemini Enterprise needs a project and a location. Set them in Settings, Providers.';
const NO_KEY = 'Antigravity has no API key. Set it in Settings, Providers.';

const envOf = (setup: Setup) => ({
  ...setup.env,
  ...(setup.project ? { GOOGLE_CLOUD_PROJECT: setup.project } : {}),
  ...(setup.location ? { GOOGLE_CLOUD_LOCATION: setup.location } : {}),
});

const HELLO = {
  protocolVersion: 1,
  clientInfo: { name: 'agent-kit', title: 'Agent Kit', version: '1.0.0' },
  clientCapabilities: { elicitation: { form: {} } },
};

/** Not in the environment: there the agent's own commands could read the key. */
const signIn = async (rpc: Rpc, setup: Setup) => {
  const methodId = METHODS[setup.signIn];
  if (!methodId) return;
  await rpc.call('authenticate', {
    methodId,
    ...(setup.signIn === 'key' ? { _meta: { apiKey: setup.key } } : {}),
  });
};

/** What is missing for the chosen way, before anything is started. */
const unready = ({ signIn, key, project, location }: Setup) =>
  signIn === 'key' && !key
    ? NO_KEY
    : signIn === 'platform' && !(project && location)
      ? PLATFORM
      : null;

/** Signs in and leaves, to see whether it works. Starts no conversation. */
const trySignIn = async (path: string, setup: Setup) => {
  const rpc = startRpc(
    { name: 'Antigravity', path, args: ['acp'], env: envOf(setup) },
    () => {},
    () => {}
  );
  try {
    await rpc.call('initialize', HELLO, 20_000);
    await signIn(rpc, setup);
    return null;
  } catch (error) {
    return (error as Error).message;
  } finally {
    rpc.kill();
  }
};

const info: Omit<AgentInfo, 'problem'> = {
  kind: 'antigravity',
  name: 'Antigravity',
  installed: false,
  signedIn: false,
  version: null,
  plan: null,
  windows: [],
  models: [],
  permissions: ['ask', 'edits', 'auto', 'full'],
  // A session says which others there are.
  commands: [
    {
      name: 'compact',
      description: 'Shorten the conversation to free context',
      kind: 'command',
    },
  ],
};

async function probe(setup: Setup): Promise<AgentInfo> {
  const path = findProgram('agy', setup.path);
  if (!path) return { ...info, problem: notFound('Antigravity', setup.path) };
  const env = envOf(setup);
  const own = setup.signIn !== 'google';
  const missing = unready(setup);
  const run = (args: string[], more = {}) =>
    runProgram(path, args, undefined, { ...env, ...more });
  const [version, listed, usage, refused] = await Promise.all([
    run(['--version']),
    missing
      ? { output: '' }
      : setup.signIn === 'key'
        ? run(['--settings', '{"modelProvider":"gemini"}', 'models'], {
            GEMINI_API_KEY: setup.key!,
          })
        : run(['models'], own ? { AGY_ADC_AUTH: '1' } : {}),
    setup.usage && !own ? run(['usage', '--json']) : { output: '' },
    own && !missing ? trySignIn(path, setup) : null,
  ]);
  const found = {
    ...info,
    installed: true,
    version: version.output.match(/\d+\.\d+\.\d+\S*/)?.[0] ?? null,
  };
  if (missing) return { ...found, problem: missing };
  if (refused)
    return { ...found, problem: `Antigravity could not sign in: ${refused}` };
  const models = toModels(listed.output);
  if (models.length || own)
    return {
      ...found,
      signedIn: true,
      problem: null,
      models,
      windows: toWindows(usage.output),
    };
  if (/sign in/i.test(listed.output)) return { ...found, problem: SIGN_IN };
  const reason = listed.output.split('\n').at(-1) || 'it listed no models';
  return { ...found, problem: `Antigravity did not start: ${reason}` };
}

const toPrompt = async ({ text, images }: UserInput) => [
  ...(await Promise.all(
    images.map(async ({ path, mimeType }) => ({
      type: 'image',
      mimeType,
      data: (await readFile(path)).toString('base64'),
    }))
  )),
  ...(text ? [{ type: 'text', text }] : []),
];

const TITLES: Record<string, string> = {
  Bash: 'Run a command',
  Write: 'Change files',
  Edit: 'Change files',
  Read: 'Read a file',
  WebSearch: 'Search the web',
  Agent: 'Start a helper',
};

async function open(
  config: SessionConfig,
  setup: Setup,
  emit: (event: AgentEvent) => void
): Promise<AgentSession> {
  const path = findProgram('agy', setup.path);
  if (!path) throw new Error(notFound('Antigravity', setup.path));
  const missing = unready(setup);
  if (missing) throw new Error(missing);
  const record = createRecorder('antigravity', config.threadId);
  const { map, endText } = createAntigravityMapper();
  const requests = new Map<
    string,
    { answer: (reply: RequestAnswer) => void; cancel: () => void }
  >();
  let sessionId = config.sessionId;
  let closed = false;
  /** The newest prompt. One sent during a turn ends the one before it early. */
  let prompt: { settled: Promise<void> } | null = null;

  const rpc = startRpc(
    {
      name: 'Antigravity',
      path,
      args: [
        'acp',
        ...(config.permission === 'full'
          ? ['--dangerously-skip-permissions']
          : []),
      ],
      env: { ...envOf(setup), [THREAD_ENV]: config.threadId },
      cwd: config.folder,
    },
    (message) => {
      record(message);
      if (message.id !== undefined) return onRequest(message);
      if (message.method !== 'session/update' || closed) return;
      for (const event of map(message.params.update as Update)) emit(event);
    },
    (reason) => {
      if (closed) return;
      closed = true;
      emit({ type: 'closed', error: reason });
    }
  );

  const onRequest = ({ id, method, params }: Incoming) => {
    const requestId = String(id);
    const ask = (
      content: Extract<AgentEvent, { type: 'request' }>['content'],
      reply: (answer: RequestAnswer) => object,
      none: object
    ) => {
      requests.set(requestId, {
        answer: (answer) => rpc.answer(id!, reply(answer)),
        cancel: () => rpc.answer(id!, none),
      });
      emit({ type: 'request', requestId, content });
    };

    if (method === 'session/request_permission') {
      const call = params.toolCall as ToolCall;
      const options = params.options as { optionId: string; kind: string }[];
      const choose = (approved: boolean) => {
        const kind = approved ? 'allow_once' : 'reject_once';
        const option = options.find((o) => o.kind === kind);
        return {
          outcome: option
            ? { outcome: 'selected', optionId: option.optionId }
            : { outcome: 'cancelled' },
        };
      };
      const { name, input, server } = toTool(call);
      // The service itself decides what its own tools may do.
      if (server === 'agent-kit') return rpc.answer(id!, choose(true));
      return ask(
        {
          kind: 'approval',
          title: server
            ? `Use ${server}`
            : (TITLES[name] ?? call.title ?? `Use ${name}`),
          tool: name,
          input,
          callId: call.toolCallId,
        },
        (answer) => choose(answer.kind === 'approval' && answer.approved),
        { outcome: { outcome: 'cancelled' } }
      );
    }
    if (method === 'elicitation/create' && params.mode === 'form') {
      const form = params.requestedSchema as Form;
      return ask(
        { kind: 'question', questions: toQuestions(form) },
        (answer) =>
          answer.kind === 'question'
            ? {
                action: 'accept',
                content: toFormContent(form, answer.answers),
              }
            : { action: 'decline' },
        { action: 'cancel' }
      );
    }
    return rpc.refuse(id!, 'Agent Kit cannot answer this.');
  };

  /** The agent no longer waits for these answers. */
  const dropRequests = () => {
    for (const [requestId, { cancel }] of requests) {
      cancel();
      emit({ type: 'request_resolved', requestId });
    }
    requests.clear();
  };

  const endTurn = (event: Extract<AgentEvent, { type: 'turn_ended' }>) => {
    for (const e of endText()) emit(e);
    dropRequests();
    emit(event);
  };

  const startPrompt = async (input: UserInput) => {
    const content = await toPrompt(input);
    const run = rpc.call<{ stopReason: string }>(
      'session/prompt',
      { sessionId, prompt: content },
      0
    );
    const mine = { settled: run.then(() => {}) };
    prompt = mine;
    run.then(
      ({ stopReason }) => {
        if (prompt !== mine || closed) return;
        prompt = null;
        if (stopReason === 'end_turn' && input.text.trim() === '/compact')
          emit({ type: 'notice', text: 'Conversation compacted' });
        if (stopReason === 'end_turn')
          return endTurn({ type: 'turn_ended', outcome: 'completed' });
        if (stopReason === 'cancelled')
          return endTurn({ type: 'turn_ended', outcome: 'interrupted' });
        endTurn({
          type: 'turn_ended',
          outcome: 'failed',
          error: `Antigravity stopped: ${stopReason.replaceAll('_', ' ')}`,
        });
      },
      (error: Error) => {
        if (prompt !== mine || closed) return;
        prompt = null;
        endTurn({
          type: 'turn_ended',
          outcome: 'failed',
          error: error.message,
        });
      }
    );
    return mine;
  };

  const settings = {
    cwd: config.folder,
    ...(config.attachments && {
      additionalDirectories: [config.attachments],
    }),
    mcpServers: config.tools
      ? [
          {
            type: 'http',
            name: 'agent-kit',
            url: config.tools.url,
            headers: [
              { name: 'Authorization', value: `Bearer ${config.tools.token}` },
            ],
          },
        ]
      : [],
    ...(config.instructions
      ? {
          _meta: {
            antigravity: { systemPrompt: { append: config.instructions } },
          },
        }
      : {}),
  };
  const configure = (configId: string, value: string) =>
    rpc.call('session/set_config_option', { sessionId, configId, value });

  try {
    await rpc.call('initialize', HELLO);
    await signIn(rpc, setup);
    if (sessionId)
      try {
        await rpc.call('session/resume', { ...settings, sessionId });
      } catch (error) {
        if (!/read session|not found/i.test((error as Error).message))
          throw error;
        sessionId = null;
        emit({
          type: 'notice',
          text: 'Antigravity no longer has the earlier conversation and starts without it.',
        });
      }
    if (!sessionId) {
      const created = await rpc.call<{ sessionId: string }>(
        'session/new',
        settings
      );
      sessionId = created.sessionId;
      emit({ type: 'session', sessionId });
    }
    const mode = MODES[config.permission];
    if (mode) await rpc.call('session/set_mode', { sessionId, modeId: mode });
    if (config.model) await configure('model', config.model);
    if (config.effort) await configure('thought_level', config.effort);
  } catch (error) {
    closed = true;
    rpc.kill();
    if (
      setup.signIn === 'google' &&
      error instanceof RpcError &&
      /auth|sign in/i.test(error.message)
    )
      throw new Error(SIGN_IN);
    throw error;
  }

  return {
    async send(input, how) {
      if (how === 'turn') {
        await startPrompt(input);
        return;
      }
      const before = prompt;
      if (!before) throw new Error('No turn is running.');
      await startPrompt(input);
      // Antigravity ends the earlier prompt when it has taken the new message.
      await before.settled;
    },
    async interrupt() {
      rpc.notify('session/cancel', { sessionId });
      dropRequests();
    },
    async answer(requestId, reply) {
      const request = requests.get(requestId);
      requests.delete(requestId);
      request?.answer(reply);
    },
    // A new model or permission comes with the next turn's session.
    update: async () => false,
    // A turn lasts until its commands and helpers have finished.
    pid: rpc.pid,
    async close() {
      if (closed) return;
      closed = true;
      await rpc.call('session/close', { sessionId }, 2_000).catch(() => {});
      rpc.kill();
    },
  };
}

const account = (setup: Setup, ...args: string[]) => {
  const path = findProgram('agy', setup.path);
  if (!path) throw new UserError(notFound('Antigravity', setup.path));
  return { path, args, env: envOf(setup) };
};

export const antigravityAdapter: AgentAdapter = {
  kind: 'antigravity',
  probe,
  open,
  signIn: (setup, on) =>
    signInWithLink(account(setup, 'login', '--no-browser'), on),
  signOut: (setup) => runAccount(account(setup, 'logout')),
};
