import type {
  AgentInfo,
  Command,
  McpAppToolInfo,
  McpAppToolResult,
  Model as ModelInfo,
  PermissionLevel,
  RequestAnswer,
} from '@agent-kit/protocol';
import { UserError } from '../../common.ts';
import { extractResourceHtml, isAppCallable, isUiUri } from '../../mcp-apps.ts';
import {
  findProgram,
  notFound,
  privateFiles,
  runProgram,
  serviceHome,
  THREAD_ENV,
} from '../../system.ts';
import { runAccount } from '../login.ts';
import { createRecorder } from '../record.ts';
import { startRpc, type Incoming, type RequestId, type Rpc } from '../rpc.ts';
import type {
  AgentAdapter,
  AgentEvent,
  AgentSession,
  SessionConfig,
  Setup,
  SignInEnd,
  SignInEvents,
  SignInRun,
  UserInput,
} from '../types.ts';
import {
  changesOf,
  createCodexMapper,
  plainCommand,
  toCommands,
  toLimit,
  toWindows,
  toSetup,
} from './map.ts';
import type { InitializeParams } from './protocol/InitializeParams.ts';
import type { Account } from './protocol/v2/Account.ts';
import type { CommandExecutionRequestApprovalParams } from './protocol/v2/CommandExecutionRequestApprovalParams.ts';
import type { FileChangeRequestApprovalParams } from './protocol/v2/FileChangeRequestApprovalParams.ts';
import type { McpServerElicitationRequestParams } from './protocol/v2/McpServerElicitationRequestParams.ts';
import type { LoginAccountResponse } from './protocol/v2/LoginAccountResponse.ts';
import type { Model } from './protocol/v2/Model.ts';
import type { PermissionsRequestApprovalParams } from './protocol/v2/PermissionsRequestApprovalParams.ts';
import type { RateLimitSnapshot } from './protocol/v2/RateLimitSnapshot.ts';
import type { ThreadItem } from './protocol/v2/ThreadItem.ts';
import type { ThreadResumeParams } from './protocol/v2/ThreadResumeParams.ts';
import type { ThreadStartParams } from './protocol/v2/ThreadStartParams.ts';
import type { ToolRequestUserInputQuestion } from './protocol/v2/ToolRequestUserInputQuestion.ts';
import type { TurnStartParams } from './protocol/v2/TurnStartParams.ts';

/** With no thread open for this long, the Codex process is ended. */
const IDLE_MS = 5 * 60_000;

const PERMISSIONS: Record<
  PermissionLevel,
  Pick<ThreadStartParams, 'approvalPolicy' | 'approvalsReviewer'>
> = {
  ask: { approvalPolicy: 'untrusted', approvalsReviewer: 'user' },
  edits: { approvalPolicy: 'on-request', approvalsReviewer: 'user' },
  // Like Claude's: a model decides what needs a person.
  auto: { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' },
  full: { approvalPolicy: 'never', approvalsReviewer: 'user' },
};

const PROFILE = 'agent-kit';
/**
 * Our permission profile: Codex's own for work in a folder, without the
 * service's private files. The rest of the service's folder stays readable,
 * because attachments and the folders of threads are in it.
 */
export const profileOf = (level: PermissionLevel) => ({
  extends: ':workspace',
  filesystem: Object.fromEntries(
    privateFiles(serviceHome()).map((file) => [file, 'deny'])
  ),
  network: { enabled: level === 'auto' },
});

type Where = Pick<ThreadStartParams, 'sandbox' | 'config'> & {
  /** The generated types leave out what Codex still calls experimental. */
  permissions?: string;
};
/** Where a thread may read and write. Codex refuses a sandbox beside a profile. */
const withProfile = (level: PermissionLevel): Where => ({
  permissions: PROFILE,
  config: {
    // Codex reads the settings again for each turn, and then without the name above.
    default_permissions: PROFILE,
    [`permissions.${PROFILE}`]: profileOf(level),
  },
});
const withSandbox = (level: PermissionLevel): Where => ({
  sandbox: level === 'full' ? 'danger-full-access' : 'workspace-write',
  config:
    level === 'auto' ? { 'sandbox_workspace_write.network_access': true } : {},
});

const COMMANDS: Command[] = [
  {
    name: 'compact',
    description: 'Shorten the conversation to free context',
    kind: 'command',
  },
];

type Params = Record<string, unknown>;
interface Server {
  rpc: Rpc;
  /** Who listens to which Codex thread. */
  threads: Map<string, (message: Incoming) => void>;
  ended: Set<(reason: string) => void>;
  limits: RateLimitSnapshot | null;
  /** This Codex does not take our permission profile. */
  noProfile?: boolean;
  /** Ended by the service, so that a new setup counts. */
  replaced?: boolean;
}

// --- the one process for all Codex threads

let running: Promise<Server> | null = null;
let runningWith = '';
/** How long a restart waits for Codex to answer before it ends the program. */
const ANSWER_MS = 3_000;
let idle: NodeJS.Timeout | null = null;

const envOf = (setup: Setup) => ({
  ...(setup.home ? { CODEX_HOME: setup.home } : {}),
  ...setup.env,
});

const HELLO: InitializeParams = {
  clientInfo: { name: 'agent-kit', title: 'Agent Kit', version: '1.0.0' },
  capabilities: { experimentalApi: true, requestAttestation: false },
};

const boot = async (setup: Setup): Promise<Server> => {
  const path = findProgram('codex', setup.path);
  if (!path) throw new Error(notFound('Codex', setup.path));
  const threads: Server['threads'] = new Map();
  const ended: Server['ended'] = new Set();
  const record = createRecorder('codex', 'server');
  const server: Server = {
    threads,
    ended,
    limits: null,
    rpc: startRpc(
      {
        name: 'Codex',
        path,
        args: ['app-server', ...setup.args, '-c', 'thread_unload_delay_secs=0'],
        env: envOf(setup),
      },
      (message) => {
        record(message);
        if (message.method === 'account/rateLimits/updated')
          server.limits = {
            ...server.limits,
            ...(message.params.rateLimits as RateLimitSnapshot),
          };
        const listen = threads.get(message.params.threadId as string);
        if (listen) listen(message);
        else if (message.id !== undefined)
          server.rpc.refuse(message.id, 'Agent Kit cannot answer this.');
      },
      (reason) => {
        if (!server.replaced) running = null;
        for (const end of [...ended]) end(reason);
      }
    ),
  };
  await server.rpc.call('initialize', HELLO);
  server.rpc.notify('initialized');
  return server;
};

/**
 * A new setup needs a new process. The service gives one only when no Codex
 * thread works, so this ends nobody's turn.
 */
const connect = (setup: Setup) => {
  if (idle) clearTimeout(idle);
  idle = null;
  const wanted = JSON.stringify([
    setup.path,
    setup.args,
    envOf(setup),
    setup.start,
  ]);
  if (running && runningWith !== wanted) {
    void running.then(
      (server) => {
        server.replaced = true;
        server.rpc.kill();
      },
      () => {}
    );
    running = null;
  }
  if (!running) {
    runningWith = wanted;
    const mine = boot(setup).catch((error) => {
      if (running === mine) running = null;
      throw error;
    });
    running = mine;
  }
  return running;
};
const release = (server: Server) => {
  if (server.ended.size || idle) return;
  idle = setTimeout(() => {
    idle = null;
    if (!server.ended.size) server.rpc.kill();
  }, IDLE_MS);
  idle.unref();
};

// --- what is installed

const info: Omit<AgentInfo, 'problem'> = {
  kind: 'codex',
  name: 'Codex',
  installed: false,
  signedIn: false,
  version: null,
  plan: null,
  windows: [],
  models: [],
  permissions: ['ask', 'edits', 'auto', 'full'],
  commands: COMMANDS,
};

/** The id of the Fast tier of each model, by name; null is the default model. */
const fastTiers = new Map<string | null, string>();

const modelsOf = async (rpc: Rpc) => {
  const models: ModelInfo[] = [];
  let cursor: string | null = null;
  do {
    const page: { data: Model[]; nextCursor: string | null } = await rpc.call(
      'model/list',
      { cursor }
    );
    for (const model of page.data) {
      const fast = model.serviceTiers?.find((tier) => tier.name === 'Fast');
      if (fast) {
        fastTiers.set(model.model, fast.id);
        if (model.isDefault) fastTiers.set(null, fast.id);
      }
      if (!model.hidden)
        models.push({
          id: model.model,
          name: model.displayName,
          description: model.description,
          efforts: model.supportedReasoningEfforts.map(
            (e) => e.reasoningEffort
          ),
          // Codex's own words, such as "2x speed, increased usage".
          ...(fast && { fast: fast.description || 'Faster, at more usage.' }),
        });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return models;
};

const SIGN_IN =
  'Codex is not signed in. Run `codex login` in a terminal on this machine.';

/** The account, or null when Codex needs one and has none. */
const accountOf = async (rpc: Rpc) => {
  const { account, requiresOpenaiAuth } = await rpc.call<{
    account: Account | null;
    requiresOpenaiAuth: boolean;
  }>('account/read', { refreshToken: false });
  return account || !requiresOpenaiAuth ? { account } : null;
};

async function probe(setup: Setup): Promise<AgentInfo> {
  const path = findProgram('codex', setup.path);
  if (!path) return { ...info, problem: notFound('Codex', setup.path) };
  // At once: a later call may bring a newer setup, and this one must not undo it.
  const connecting = connect(setup);
  connecting.catch(() => {});
  const { output } = await runProgram(path, ['--version']);
  const found = {
    ...info,
    installed: true,
    version: output.match(/\d+\.\d+\.\d+\S*/)?.[0] ?? null,
  };
  try {
    const server = await connecting;
    const signedIn = await accountOf(server.rpc);
    release(server);
    if (!signedIn) return { ...found, problem: SIGN_IN };
    const { account } = signedIn;
    const limits = setup.usage
      ? await server.rpc
          .call<{ rateLimits: RateLimitSnapshot }>('account/rateLimits/read', {
            excludeResetCreditDetails: true,
          })
          .catch(() => null)
      : null;
    if (limits) server.limits = limits.rateLimits;
    return {
      ...found,
      signedIn: true,
      plan: account?.type === 'chatgpt' ? account.planType : null,
      problem: null,
      windows: toWindows(server.limits),
      models: await modelsOf(server.rpc),
    };
  } catch (error) {
    return {
      ...found,
      problem: `Codex did not start: ${(error as Error).message}`,
    };
  }
}

// --- one thread

const toInput = (input: UserInput): TurnStartParams['input'] => [
  ...input.images.map(({ path }) => ({ type: 'localImage' as const, path })),
  ...(input.text
    ? [{ type: 'text' as const, text: input.text, text_elements: [] }]
    : []),
];

async function open(
  config: SessionConfig,
  setup: Setup,
  emit: (event: AgentEvent) => void
): Promise<AgentSession> {
  const server = await connect(setup);
  const { rpc, threads, ended } = server;
  const map = createCodexMapper();
  const requests = new Map<string, (answer: RequestAnswer) => unknown>();
  const waiting = new Map<string, RequestId>();
  const changes = new Map<string, Params>();
  let turnId: string | null = null;
  let closed = false;

  /** Also counts helpers, whose notifications carry their own thread's id. */
  const mine = new Set<string>();
  const listen = (id: string, parentCall?: string) => {
    mine.add(id);
    threads.set(id, (message) => onMessage(message, parentCall));
  };

  const ask = (
    message: Incoming,
    content: Extract<AgentEvent, { type: 'request' }>['content'],
    answer: (reply: RequestAnswer) => unknown
  ) => {
    const requestId = String(message.id);
    requests.set(requestId, answer);
    waiting.set(requestId, message.id!);
    emit({ type: 'request', requestId, content });
  };
  const decision = (reply: RequestAnswer) => ({
    decision:
      reply.kind === 'approval' && reply.approved ? 'accept' : 'decline',
  });

  const onRequest = (message: Incoming) => {
    const { params } = message;
    switch (message.method) {
      case 'item/commandExecution/requestApproval': {
        const p = params as unknown as CommandExecutionRequestApprovalParams;
        const host = p.networkApprovalContext?.host;
        return ask(
          message,
          {
            kind: 'approval',
            title: host ? `Connect to ${host}` : 'Run a command',
            tool: 'Bash',
            input: { command: plainCommand(p.command ?? '') },
            reason: p.reason ?? undefined,
            callId: p.itemId,
          },
          decision
        );
      }
      case 'item/fileChange/requestApproval': {
        const p = params as unknown as FileChangeRequestApprovalParams;
        return ask(
          message,
          {
            kind: 'approval',
            title: 'Change files',
            tool: 'Edit',
            input: changes.get(p.itemId) ?? {},
            reason: p.reason ?? undefined,
            callId: p.itemId,
          },
          decision
        );
      }
      case 'item/permissions/requestApproval': {
        const p = params as unknown as PermissionsRequestApprovalParams;
        return ask(
          message,
          {
            kind: 'approval',
            title: 'Work outside the folder',
            tool: 'Permissions',
            input: { ...p.permissions },
            reason: p.reason ?? undefined,
          },
          (reply) => ({
            permissions:
              reply.kind === 'approval' && reply.approved
                ? Object.fromEntries(
                    Object.entries(p.permissions).filter(([, v]) => v)
                  )
                : {},
            scope: 'turn',
          })
        );
      }
      case 'item/tool/requestUserInput': {
        const questions = params.questions as ToolRequestUserInputQuestion[];
        return ask(
          message,
          {
            kind: 'question',
            questions: questions.map((q) => ({
              question: q.question,
              header: q.header,
              options: q.options ?? [],
              multiSelect: false,
            })),
          },
          (reply) => ({
            answers: Object.fromEntries(
              questions.map((q) => [
                q.id,
                {
                  answers:
                    reply.kind === 'question' && reply.answers[q.question]
                      ? [reply.answers[q.question]]
                      : [],
                },
              ])
            ),
          })
        );
      }
      case 'mcpServer/elicitation/request': {
        const p = params as unknown as McpServerElicitationRequestParams;
        const empty =
          p.mode === 'form' &&
          !Object.keys(p.requestedSchema.properties ?? {}).length;
        // A form with fields, or a page to sign in on. Agent Kit has neither.
        if (!empty)
          return rpc.answer(message.id!, {
            action: 'decline',
            content: null,
            _meta: null,
          });
        return ask(
          message,
          {
            kind: 'approval',
            title: `Use ${p.serverName}`,
            tool: `mcp__${p.serverName}`,
            input: {},
            reason: p.message,
          },
          (reply) => ({
            action:
              reply.kind === 'approval' && reply.approved
                ? 'accept'
                : 'decline',
            content: {},
            _meta: null,
          })
        );
      }
      default:
        return rpc.refuse(message.id!, 'Agent Kit cannot answer this.');
    }
  };

  const onMessage = (message: Incoming, parentCall?: string) => {
    if (closed) return;
    const { method, params } = message;
    if (message.id !== undefined) return onRequest(message);
    const item = params.item as ThreadItem | undefined;
    if (item?.type === 'fileChange') changes.set(item.id, changesOf(item));
    if (item?.type === 'collabAgentToolCall' && item.tool === 'spawnAgent')
      for (const id of item.receiverThreadIds)
        if (!mine.has(id)) listen(id, item.id);
    if (!parentCall) {
      if (method === 'turn/started') {
        turnId = (params.turn as { id: string }).id;
        emit({ type: 'turn_started' });
      }
      if (method === 'turn/completed') {
        turnId = null;
        changes.clear();
        const { error } = params.turn as {
          error: { codexErrorInfo: unknown; message: string } | null;
        };
        if (error?.codexErrorInfo === 'usageLimitExceeded')
          emit({ type: 'limit', limit: toLimit(server.limits, error.message) });
      }
    }
    if (method === 'serverRequest/resolved') {
      const requestId = String(params.requestId);
      waiting.delete(requestId);
      if (requests.delete(requestId))
        emit({ type: 'request_resolved', requestId });
      return;
    }
    for (const event of map(method, params, parentCall)) emit(event);
  };

  const onEnded = (reason: string) => {
    if (closed) return;
    closed = true;
    detach();
    emit({ type: 'closed', error: reason });
  };
  const detach = () => {
    for (const id of mine) threads.delete(id);
    ended.delete(onEnded);
    release(server);
  };
  ended.add(onEnded);

  const settings = (where: Where): ThreadStartParams & Where => ({
    cwd: config.folder,
    model: config.model,
    // Null is the normal speed, also when the owner's settings say otherwise.
    serviceTier:
      (config.fast &&
        fastTiers.get(config.model === 'default' ? null : config.model)) ||
      null,
    developerInstructions: config.instructions,
    ...PERMISSIONS[config.permission],
    ...where,
    config: {
      ...(config.effort ? { model_reasoning_effort: config.effort } : {}),
      ...where.config,
      // All threads share one process, so it cannot be in its own variables.
      [`shell_environment_policy.set.${THREAD_ENV}`]: config.threadId,
      ...(config.tools
        ? {
            'mcp_servers.agent-kit': {
              url: config.tools.url,
              http_headers: { Authorization: `Bearer ${config.tools.token}` },
              default_tools_approval_mode: 'approve',
            },
          }
        : {}),
    },
  });

  interface Opened {
    thread: { id: string };
    activePermissionProfile?: { id: string } | null;
    instructionSources?: string[];
  }
  /** The error is about what we ask for, and not about the thread. */
  const refusesProfile = (error: unknown) =>
    /permission|profile|configuration/i.test((error as Error).message);

  const resume = async (threadId: string, where: Where) => {
    const params: ThreadResumeParams & Where = {
      ...settings(where),
      threadId,
      excludeTurns: true,
    };
    // Codex needs a moment to let go of a thread that was just closed.
    for (let attempt = 0; ; attempt++)
      try {
        return await rpc.call<Opened>('thread/resume', params);
      } catch (error) {
        if (where.permissions && refusesProfile(error)) throw error;
        const { message } = error as Error;
        if (/no rollout found|not found/i.test(message)) return null;
        if (attempt === 5) throw error;
        await new Promise((r) => setTimeout(r, 300));
      }
  };
  const resumeOrStart = async (where: Where) => {
    const old = config.sessionId && (await resume(config.sessionId, where));
    if (old) return { ...old, fresh: false };
    const started = await rpc.call<Opened>('thread/start', settings(where));
    return { ...started, fresh: true };
  };
  /** An older Codex, or one with rules of its own, works as it did before. */
  const openThread = async () => {
    const level = config.permission;
    if (level === 'full' || server.noProfile)
      return resumeOrStart(withSandbox(level));
    let why = 'it does not know it';
    try {
      const opened = await resumeOrStart(withProfile(level));
      if (opened.activePermissionProfile?.id === PROFILE) return opened;
      const threadId = opened.thread.id;
      await rpc.call('thread/unsubscribe', { threadId }).catch(() => {});
    } catch (error) {
      if (!refusesProfile(error)) throw error;
      why = (error as Error).message;
    }
    const opened = await resumeOrStart(withSandbox(level));
    server.noProfile = true;
    config.log?.(`Codex works without our permission profile: ${why}`);
    return opened;
  };

  let id = config.sessionId;
  let opened: Opened & { fresh: boolean };
  try {
    // Without this Codex tries for a while and then shows a web address.
    if (!(await accountOf(rpc))) throw new Error(SIGN_IN);
    if (id) listen(id);
    opened = await openThread();
    if (opened.fresh) {
      if (id) {
        threads.delete(id);
        mine.delete(id);
        emit({
          type: 'notice',
          text: 'Codex no longer has the earlier conversation and starts without it.',
        });
      }
      id = opened.thread.id;
      listen(id);
      emit({ type: 'session', sessionId: id });
    }
  } catch (error) {
    closed = true;
    detach();
    throw error;
  }
  const threadId = id!;
  // What it has, for whoever looks. It may take a while, and may fail.
  void Promise.all([
    rpc
      .call<{ data: Parameters<typeof toSetup>[0] }>('mcpServerStatus/list', {
        detail: 'toolsAndAuthOnly',
        threadId,
      })
      .then((r) => r?.data ?? [])
      .catch(() => []),
    rpc
      .call<{ data: Parameters<typeof toSetup>[1] }>('skills/list', {
        cwds: [config.folder],
      })
      .then((r) => r?.data ?? [])
      .catch(() => []),
    rpc
      .call<{ marketplaces: Parameters<typeof toSetup>[2] }>(
        'plugin/installed',
        { cwds: [config.folder] }
      )
      .then((r) => r?.marketplaces ?? [])
      .catch(() => []),
  ]).then(([servers, skills, plugins]) => {
    if (closed) return;
    emit({
      type: 'setup',
      setup: toSetup(servers, skills, plugins, opened.instructionSources ?? []),
    });
    emit({
      type: 'commands',
      commands: toCommands(COMMANDS, skills),
    });
  });

  const close = async () => {
    if (closed) return;
    closed = true;
    detach();
    await rpc.call('thread/unsubscribe', { threadId }).catch(() => {});
  };

  return {
    async send(input, how) {
      if (how === 'steer') {
        if (!turnId) throw new Error('No turn is running.');
        await rpc.call('turn/steer', {
          threadId,
          expectedTurnId: turnId,
          input: toInput(input),
        });
        return;
      }
      if (input.text.trim() === '/compact') {
        await rpc.call('thread/compact/start', { threadId });
        return;
      }
      const { turn } = await rpc.call<{ turn: { id: string } }>('turn/start', {
        threadId,
        input: toInput(input),
        summary: 'auto',
      });
      turnId ??= turn.id;
    },
    async interrupt() {
      for (const [requestId] of waiting) requests.delete(requestId);
      waiting.clear();
      if (turnId) await rpc.call('turn/interrupt', { threadId, turnId });
    },
    async answer(requestId, reply) {
      const rpcId = waiting.get(requestId);
      const answer = requests.get(requestId);
      waiting.delete(requestId);
      requests.delete(requestId);
      if (rpcId !== undefined && answer) rpc.answer(rpcId, answer(reply));
    },
    // Codex keeps the permission of a running turn. All that is new counts with
    // the session of the next one.
    update: async () => false,
    async mcpAppReadResource(server, uri) {
      if (closed) throw new UserError('This session is not running.', 409);
      if (!isUiUri(uri))
        throw new UserError('MCP App resources must use the ui:// scheme.');
      try {
        const res = await rpc.call<{ contents?: unknown[] }>(
          'mcpResource/read',
          { server, uri, threadId }
        );
        return extractResourceHtml(res?.contents, uri);
      } catch (error) {
        if (error instanceof UserError) throw error;
        throw new UserError(
          (error as Error).message || 'Could not load MCP App resource.',
          502
        );
      }
    },
    async mcpAppGetToolInfo(server, tool): Promise<McpAppToolInfo | null> {
      if (closed) throw new UserError('This session is not running.', 409);
      type ServerEntry = {
        name: string;
        tools?: Record<
          string,
          {
            description?: string;
            annotations?: { readOnlyHint?: boolean; readOnly?: boolean };
            _meta?: Record<string, unknown>;
          }
        >;
      };
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const list = await rpc
          .call<{ data?: ServerEntry[]; nextCursor?: string | null }>(
            'mcpServerStatus/list',
            {
              detail: 'toolsAndAuthOnly',
              threadId,
              ...(cursor ? { cursor } : {}),
            }
          )
          .catch(() => ({ data: [], nextCursor: null }));
        const found = list.data?.find((s) => s.name === server);
        if (found) {
          if (!found.tools || !Object.hasOwn(found.tools, tool)) return null;
          const desc = found.tools[tool];
          if (!desc) return null;
          return {
            name: tool,
            ...(desc.description ? { description: desc.description } : {}),
            readOnly: Boolean(
              desc.annotations?.readOnlyHint ?? desc.annotations?.readOnly
            ),
            callable: isAppCallable(desc._meta),
          };
        }
        if (!list.nextCursor) break;
        cursor = list.nextCursor;
      }
      return null;
    },
    async mcpAppCallTool(server, tool, args): Promise<McpAppToolResult> {
      if (closed) throw new UserError('This session is not running.', 409);
      try {
        const res = await rpc.call<{
          content?: unknown[];
          structuredContent?: Record<string, unknown>;
          isError?: boolean;
        }>('mcpServer/toolCall', {
          server,
          tool,
          arguments: args,
          threadId,
        });
        return {
          content: Array.isArray(res?.content) ? res.content : [],
          ...(res?.structuredContent && {
            structuredContent: res.structuredContent,
          }),
          ...(res?.isError !== undefined && { isError: res.isError }),
        };
      } catch (error) {
        if (error instanceof UserError) throw error;
        throw new UserError(
          (error as Error).message || 'Could not call MCP App tool.',
          502
        );
      }
    },
    pid: rpc.pid,
    close,
    /** One program serves all Codex threads. It ends only if it hangs. */
    async restart() {
      const answers = await rpc.call('thread/loaded/list', {}, ANSWER_MS).then(
        () => true,
        () => false
      );
      if (answers) return close();
      closed = true;
      detach();
      if (running && (await running.catch(() => null)) === server)
        running = null;
      rpc.kill('Codex was restarted, because it did not answer.');
    },
  };
}

// --- the account

const account = (setup: Setup, ...args: string[]) => {
  const path = findProgram('codex', setup.path);
  if (!path) throw new UserError(notFound('Codex', setup.path));
  return { path, args, env: envOf(setup) };
};

/**
 * In a process of its own: the one for the threads may still work. Its messages
 * are not recorded, the code is in them.
 */
function signIn(setup: Setup, on: SignInEvents): SignInRun {
  let loginId = '';
  let over = false;
  const end = (why: SignInEnd) => {
    if (over) return;
    over = true;
    rpc.kill();
    on.ended(why);
  };
  const rpc = startRpc(
    { name: 'Codex', ...account(setup, 'app-server', ...setup.args) },
    ({ method, params }) => {
      if (method === 'account/login/completed' && params.loginId === loginId)
        end(params.success ? null : 'other');
    },
    () => end('other')
  );
  const begin = async () => {
    await rpc.call('initialize', HELLO);
    rpc.notify('initialized');
    const login = await rpc.call<LoginAccountResponse>('account/login/start', {
      type: 'chatgptDeviceCode',
    });
    if (login.type !== 'chatgptDeviceCode') return end('other');
    loginId = login.loginId;
    if (over) return;
    on.link({ url: login.verificationUrl, code: login.userCode });
  };
  begin().catch((error: Error) =>
    end(
      /not (enabled|allowed)|40[34]/i.test(error.message) ? 'devices' : 'other'
    )
  );
  return {
    cancel: () => {
      over = true;
      rpc
        .call('account/login/cancel', { loginId }, 2_000)
        .catch(() => {})
        .finally(rpc.kill);
    },
  };
}

export const codexAdapter: AgentAdapter = {
  kind: 'codex',
  probe,
  open,
  signIn,
  signOut: (setup) => runAccount(account(setup, 'logout')),
};
