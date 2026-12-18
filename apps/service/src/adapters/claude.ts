import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  query,
  type EffortLevel,
  type Options,
  type PermissionMode,
  type PermissionResult,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  AgentInfo,
  McpAppToolInfo,
  PermissionLevel,
  Question,
  RequestAnswer,
} from '@agent-kit/protocol';
import { UserError, within } from '../common.ts';
import {
  extractResourceHtml,
  extractUiResourceUri,
  isAppCallable,
  isUiUri,
  parseMcpToolName,
} from '../mcp-apps.ts';
import { agentEnv, findProgram, notFound, THREAD_ENV } from '../system.ts';
import {
  contextOf,
  createClaudeMapper,
  instructionFiles,
  toCommands,
  toWindows,
} from './claude-map.ts';
import { runAccount, signInWithLink } from './login.ts';
import { startGuarded } from './guard.ts';
import { createRecorder } from './record.ts';
import type {
  AgentAdapter,
  AgentEvent,
  AgentSession,
  SessionConfig,
  Setup,
  UserInput,
} from './types.ts';

const START_MS = 60_000;

const MODES: Record<PermissionLevel, PermissionMode> = {
  ask: 'default',
  edits: 'acceptEdits',
  auto: 'auto',
  full: 'bypassPermissions',
};

const TITLES: Record<string, string> = {
  Bash: 'Run a command',
  Edit: 'Change a file',
  Write: 'Write a file',
  NotebookEdit: 'Change a notebook',
  Read: 'Read a file',
  WebFetch: 'Open a web page',
  WebSearch: 'Search the web',
  ExitPlanMode: 'Start on this plan',
};

/** Messages for the agent. Stays open for as long as the session lives. */
function createInput() {
  const list: SDKUserMessage[] = [];
  let wake = () => {};
  let ended = false;
  return {
    push(message: SDKUserMessage) {
      list.push(message);
      wake();
    },
    end() {
      ended = true;
      wake();
    },
    async *stream() {
      for (;;) {
        while (list.length) yield list.shift()!;
        if (ended) return;
        await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
}

const toMessage = async (
  input: UserInput,
  how: 'turn' | 'steer'
): Promise<SDKUserMessage> => {
  const images = await Promise.all(
    input.images.map(async ({ path, mimeType }) => ({
      type: 'image' as const,
      source: {
        type: 'base64' as const,
        media_type: mimeType as 'image/png',
        data: await readFile(path, 'base64'),
      },
    }))
  );
  return {
    type: 'user',
    uuid: randomUUID(),
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: images.length
        ? [
            ...images,
            ...(input.text
              ? [{ type: 'text' as const, text: input.text }]
              : []),
          ]
        : input.text,
    },
    ...(how === 'steer' ? { priority: 'next' as const } : {}),
  };
};

const missing: Omit<AgentInfo, 'problem'> = {
  kind: 'claude',
  name: 'Claude',
  installed: false,
  signedIn: false,
  version: null,
  plan: null,
  windows: [],
  models: [],
  permissions: ['ask', 'edits', 'auto', 'full'],
  commands: [],
};

const envOf = (setup: Setup) => ({
  ...(setup.home ? { CLAUDE_CONFIG_DIR: setup.home } : {}),
  ...setup.env,
});

const settingsOf = (window: number | null | undefined, fast?: boolean) =>
  window || fast !== undefined
    ? {
        settings: {
          ...(window && { autoCompactWindow: window }),
          ...(fast !== undefined && { fastMode: fast }),
        },
        settingsDelivery: 'argv' as const,
      }
    : {};

/** How the owner wants Claude Code to start, for a thread and for a look at it. */
export const launch = (
  setup: Setup,
  on: {
    thread?: string;
    /** For a thread always said: the owner's own setting does not count here. */
    fast?: boolean;
    /** The thread's own window to compact at, in place of the owner's setting. */
    compactAt?: number | null;
    pid?: (pid?: number) => void;
    error?: (text: string) => void;
  } = {}
): Options => ({
  // Claude goes on with its turn when its input ends. After a crash of the
  // service nobody would see it, and the thread may be continued meanwhile.
  spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
    const { child, kill } = startGuarded({ path: command, args, cwd, env });
    child.stderr!.setEncoding('utf8').on('data', (text) => on.error?.(text));
    signal.addEventListener('abort', kill);
    on.pid?.(child.pid);
    return Object.assign(child, {
      stdin: child.stdin!,
      stdout: child.stdout!,
      kill: () => (kill(), true),
    });
  },
  env: {
    ...agentEnv(),
    // Without it Claude has no tools for a plan. The owner can take it back.
    CLAUDE_CODE_ENABLE_TODO_TOOLS: '1',
    // Claude Code leaves out its Artifact tools when a program starts it,
    // unless this is set. The owner can take it back too, with "0".
    CLAUDE_CODE_ARTIFACT: '1',
    ...envOf(setup),
    ...(on.thread && { [THREAD_ENV]: on.thread }),
  },
  // Before the service's own, which therefore win.
  executableArgs: setup.args,
  ...settingsOf(on.compactAt ?? setup.compactAfter, on.fast),
});

/** The words beside the switch. No price: it changes, and the program does not say it. */
export const CLAUDE_FAST =
  'Up to 2.5 times faster. Costs extra: paid from your usage credits, not from your plan.';

/** Why a turn that should have been fast was not, in the words of the chat. */
export const slowBecause = (
  state: string | undefined,
  reason: string | undefined
) =>
  state === 'cooldown'
    ? 'Claude worked at normal speed: it pauses after a limit.'
    : reason === 'extra_usage_disabled'
      ? 'Claude worked at normal speed: usage credits are turned off.'
      : `Claude worked at normal speed${reason ? ` (${reason.replaceAll('_', ' ')})` : ''}.`;

/** What the program wrote last can arrive after its end. */
const lastWords = () => new Promise((resolve) => setTimeout(resolve, 100));

async function probe(setup: Setup): Promise<AgentInfo> {
  const path = findProgram('claude', setup.path);
  if (!path)
    return {
      ...missing,
      problem: notFound('Claude Code', setup.path),
    };
  const input = createInput();
  const session = query({
    prompt: input.stream(),
    options: {
      ...launch(setup),
      cwd: homedir(),
      pathToClaudeCodeExecutable: path,
      permissionMode: 'default',
      settingSources: ['user'],
      strictMcpConfig: true,
      persistSession: false,
    },
  });
  try {
    const init = await within(
      session.initializationResult(),
      START_MS,
      'Claude Code did not start in time.'
    );
    const { account } = init;
    const signedIn = Boolean(
      account.subscriptionType ||
        account.tokenSource ||
        account.apiKeySource ||
        (account.apiProvider && account.apiProvider !== 'firstParty')
    );
    // The SDK may change this call at any time. Without it nothing else is missing.
    const usage =
      signedIn && setup.usage
        ? await within(
            session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
              skipBehaviors: true,
            }),
            10_000,
            ''
          ).catch(() => null)
        : null;
    return {
      ...missing,
      installed: true,
      signedIn,
      windows: toWindows(usage?.rate_limits),
      version: init.claude_code_version ?? null,
      plan: account.subscriptionType ?? null,
      problem: signedIn
        ? null
        : 'Claude Code is not signed in. Run `claude` in a terminal on this machine and sign in.',
      models: init.models.map((model) => ({
        id: model.value,
        name: model.displayName,
        description: model.description,
        efforts: model.supportedEffortLevels ?? [],
        ...(model.supportsFastMode && { fast: CLAUDE_FAST }),
      })),
      commands: toCommands(init.commands),
    };
  } catch (error) {
    return {
      ...missing,
      installed: true,
      problem: `Claude Code did not start. ${(error as Error).message}`,
    };
  } finally {
    input.end();
    session.close();
  }
}

async function open(
  config: SessionConfig,
  setup: Setup,
  emit: (event: AgentEvent) => void
): Promise<AgentSession> {
  const path = findProgram('claude', setup.path);
  if (!path) throw new Error(notFound('Claude Code', setup.path));
  const record = createRecorder('claude', config.threadId);
  const mapper = createClaudeMapper();
  const input = createInput();
  const requests = new Map<
    string,
    { tool: Record<string, unknown>; resolve: (r: PermissionResult) => void }
  >();
  let closed = false;
  let errors = '';
  /** Waits until the conversation is shorter. */
  let after: SDKUserMessage | null = null;

  const canUseTool: Options['canUseTool'] = (name, tool, options) =>
    new Promise((resolve) => {
      const requestId = options.toolUseID;
      requests.set(requestId, { tool, resolve });
      options.signal.addEventListener('abort', () => {
        if (!requests.delete(requestId)) return;
        emit({ type: 'request_resolved', requestId });
        resolve({ behavior: 'deny', message: 'The turn was stopped.' });
      });
      record({ type: 'can_use_tool', name, input: tool });
      if (name === 'AskUserQuestion') {
        const questions = tool.questions as Question[];
        emit({
          type: 'request',
          requestId,
          content: { kind: 'question', questions },
        });
        return;
      }
      emit({
        type: 'request',
        requestId,
        content: {
          kind: 'approval',
          title:
            options.title ??
            TITLES[name] ??
            `Use ${options.displayName ?? name}`,
          tool: name,
          input: tool,
          reason: options.decisionReason,
          callId: options.toolUseID,
        },
      });
    });

  let pid: number | undefined;
  const options: Options = {
    ...launch(setup, {
      thread: config.threadId,
      fast: config.fast,
      compactAt: config.compactAt,
      pid: (id) => (pid = id),
      error: (text) => (errors = `${errors}${text}`.slice(-2_000)),
    }),
    cwd: config.folder,
    pathToClaudeCodeExecutable: path,
    settingSources: ['user', 'project', 'local'],
    permissionMode: MODES[config.permission],
    allowDangerouslySkipPermissions: config.permission === 'full',
    tools: { type: 'preset', preset: 'claude_code' },
    allowedTools: [
      ...(config.tools ? ['mcp__agent-kit__*'] : []),
      // Two slashes: from the top of the disk, and not of the folder.
      ...(config.attachments ? [`Read(/${config.attachments}/**)`] : []),
    ],
    // Claude Code's own list of sessions on this computer. Agents confuse it with threads.
    disallowedTools: ['ListAgents'],
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      ...(config.instructions ? { append: config.instructions } : {}),
    },
    thinking: { type: 'adaptive', display: 'summarized' },
    includePartialMessages: true,
    forwardSubagentText: true,
    canUseTool,
    ...(config.model ? { model: config.model } : {}),
    ...(config.effort ? { effort: config.effort as Options['effort'] } : {}),
    ...(config.sessionId
      ? { resume: config.sessionId }
      : { sessionId: randomUUID() }),
  };
  const session = query({ prompt: input.stream(), options });

  /** Cached MCP server tool descriptors for MCP Apps (SEP-1865). */
  type ToolDescriptor = McpAppToolInfo & {
    server: string;
    resourceUri?: string;
  };
  let mcpCatalog = new Map<string, Map<string, ToolDescriptor>>();
  let catalogLoaded = false;
  let catalogLoading: Promise<void> | null = null;
  const startedToolNames = new Map<string, string>();
  const normServer = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, '_');

  const refreshMcpCatalog = () => {
    const run = (async () => {
      try {
        const statuses = await session.mcpServerStatus();
        const next = new Map<string, Map<string, ToolDescriptor>>();
        for (const srv of statuses) {
          const tools = new Map<string, ToolDescriptor>();
          for (const t of srv.tools ?? []) {
            const uri = extractUiResourceUri(t._meta);
            tools.set(t.name, {
              server: srv.name,
              name: t.name,
              description: t.description,
              readOnly: Boolean(t.annotations?.readOnly),
              callable: isAppCallable(t._meta),
              ...(uri && { resourceUri: uri }),
            });
          }
          next.set(srv.name, tools);
          const norm = normServer(srv.name);
          if (norm !== srv.name && !next.has(norm)) next.set(norm, tools);
        }
        mcpCatalog = next;
        catalogLoaded = true;
      } catch {
        // Older CLI or closed session: leave cache as-is.
      }
    })();
    catalogLoading = run;
    return run;
  };

  const lookupTool = (server: string, tool: string) =>
    mcpCatalog.get(server)?.get(tool) ??
    mcpCatalog.get(normServer(server))?.get(tool);

  const enrichMcpApp = async (event: AgentEvent) => {
    if (event.type === 'tool_started') {
      startedToolNames.set(event.callId, event.name);
      if (event.mcpApp) return;
      const parsed = parseMcpToolName(event.name);
      if (!parsed) return;
      if (catalogLoading && !catalogLoaded)
        await within(catalogLoading, 1_500, '').catch(() => {});
      const desc = lookupTool(parsed.server, parsed.tool);
      if (desc?.resourceUri) {
        event.mcpApp = {
          server: desc.server,
          tool: parsed.tool,
          resourceUri: desc.resourceUri,
        };
      }
      return;
    }
    if (event.type === 'tool_ended') {
      const name = startedToolNames.get(event.callId);
      startedToolNames.delete(event.callId);
      if (event.isError || !name) return;
      const parsed = parseMcpToolName(name);
      if (!parsed) return;
      if (catalogLoading && !catalogLoaded)
        await within(catalogLoading, 1_500, '').catch(() => {});
      const desc = lookupTool(parsed.server, parsed.tool);
      if (event.mcpApp) {
        // Prefer the raw server name from mcpServerStatus when available.
        if (desc?.server) event.mcpApp.server = desc.server;
      } else if (desc?.resourceUri) {
        event.mcpApp = {
          server: desc.server,
          tool: parsed.tool,
          resourceUri: desc.resourceUri,
        };
      }
    }
  };

  const usage = async () => {
    const use = await session.getContextUsage({ detail: 'summary' });
    emit({
      type: 'usage',
      usage: { used: use.totalTokens, total: use.maxTokens },
    });
  };

  const read = async () => {
    try {
      for await (const message of session) {
        record(message);
        // Asked for, but this turn was not fast.
        if (
          config.fast &&
          message.type === 'result' &&
          message.fast_mode_state &&
          message.fast_mode_state !== 'on'
        )
          emit({
            type: 'notice',
            text: slowBecause(
              message.fast_mode_state,
              message.fast_mode_disabled_reason
            ),
          });
        for (const event of mapper.map(message)) {
          if (event.type === 'turn_ended' && after) {
            const next = after;
            after = null;
            if (event.outcome !== 'interrupted') {
              mapper.begin();
              input.push(next);
              continue;
            }
          }
          // The size is asked for before the turn ends, while the process is surely there.
          if (event.type === 'turn_ended')
            await within(usage(), 3_000, '').catch(() => {});
          if (event.type === 'setup') {
            event.setup.files = instructionFiles(
              config.folder,
              setup.home ?? join(homedir(), '.claude'),
              event.setup.files
            );
            void refreshMcpCatalog();
          }
          await enrichMcpApp(event);
          emit(event);
        }
      }
      if (!closed) emit({ type: 'closed', error: errors.trim() || undefined });
    } catch (error) {
      await lastWords();
      if (!closed)
        emit({
          type: 'closed',
          error: errors.trim() || (error as Error).message,
        });
    }
  };

  const close = async () => {
    closed = true;
    input.end();
    for (const { resolve } of requests.values())
      resolve({ behavior: 'deny', message: 'The session was closed.' });
    requests.clear();
    session.close();
  };

  try {
    const init = await within(
      session.initializationResult(),
      START_MS,
      'Claude Code did not start in time.'
    );
    emit({ type: 'commands', commands: mapper.seedCommands(init.commands) });
    // Added after the start, so that the token is not in the process arguments.
    if (config.tools) {
      const { errors } = await session.setMcpServers({
        'agent-kit': {
          type: 'http',
          url: config.tools.url,
          headers: { Authorization: `Bearer ${config.tools.token}` },
          alwaysLoad: true,
        },
      });
      if (errors['agent-kit'])
        emit({
          type: 'notice',
          text: 'This thread has no access to other threads: the agent tools could not be added.',
        });
    }
  } catch (error) {
    await lastWords();
    await close();
    if (
      config.sessionId &&
      /no conversation found/i.test(`${(error as Error).message} ${errors}`)
    ) {
      emit({
        type: 'notice',
        text: 'Claude no longer has the earlier conversation and starts without it.',
      });
      return open({ ...config, sessionId: null }, setup, emit);
    }
    throw new Error(errors.trim() || (error as Error).message);
  }
  void read();

  return {
    async send(message, how) {
      if (how === 'steer' && after) throw new Error('It compacts first.');
      const prepared = await toMessage(message, how);
      if (how === 'turn') mapper.begin();
      if (how === 'turn' && message.compactFirst) {
        after = prepared;
        input.push(await toMessage({ text: '/compact', images: [] }, 'turn'));
      } else input.push(prepared);
    },
    async interrupt() {
      const result = await session.interrupt();
      if (!result?.still_queued.length) return;
      // Claude would answer these in a new turn, right after it was told to stop.
      emit({
        type: 'notice',
        text: 'Stopped before Claude read your last message.',
      });
      await close();
      emit({ type: 'closed' });
    },
    async answer(requestId: string, answer: RequestAnswer) {
      const request = requests.get(requestId);
      if (!request) return;
      requests.delete(requestId);
      if (answer.kind === 'question')
        request.resolve({
          behavior: 'allow',
          updatedInput: { ...request.tool, answers: answer.answers },
        });
      else if (answer.approved)
        request.resolve({ behavior: 'allow', updatedInput: request.tool });
      else
        request.resolve({
          behavior: 'deny',
          message: answer.message?.trim() || 'The user declined this action.',
        });
    },
    async update({ model, effort, permission }) {
      // A session that did not start with full access never gets it.
      if (permission === 'full' && config.permission !== 'full') return false;
      if (permission) await session.setPermissionMode(MODES[permission]);
      if (model !== undefined) await session.setModel(model ?? undefined);
      // Null is the model's own effort.
      if (effort !== undefined)
        await session.applyFlagSettings({ effortLevel: effort as EffortLevel });
      return true;
    },
    endTask: (id) => session.stopTask(id),
    async mcpAppReadResource(server, uri) {
      if (!isUiUri(uri))
        throw new UserError('MCP App resources must use the ui:// scheme.');
      if (typeof session.readMcpResource !== 'function')
        throw new UserError(
          'This Claude Code version does not support reading MCP App resources.',
          501
        );
      try {
        const res = await session.readMcpResource(server, uri);
        return extractResourceHtml(res?.contents, uri);
      } catch (error) {
        if (error instanceof UserError) throw error;
        throw new UserError(
          (error as Error).message || 'Could not load MCP App resource.',
          502
        );
      }
    },
    async mcpAppGetToolInfo(server, tool) {
      if (!catalogLoaded || !lookupTool(server, tool)) {
        await refreshMcpCatalog();
      }
      const desc = lookupTool(server, tool);
      if (!desc) return null;
      return {
        name: desc.name,
        ...(desc.description ? { description: desc.description } : {}),
        readOnly: desc.readOnly,
        callable: desc.callable,
      };
    },
    // The quick estimate: no turn, nothing sent to the token count.
    context: async () =>
      contextOf(await session.getContextUsage({ detail: 'summary' })),
    pid: () => pid,
    close,
  };
}

const account = (setup: Setup, ...args: string[]) => {
  const path = findProgram('claude', setup.path);
  if (!path) throw new UserError(notFound('Claude Code', setup.path));
  return { path, args: ['auth', ...args], env: envOf(setup) };
};

/**
 * Claude without tools, settings of the owner or a project, and without a
 * conversation that is kept: it reads the text and answers once.
 */
async function write(
  prompt: { system: string; text: string },
  model: string | null,
  setup: Setup
) {
  const path = findProgram('claude', setup.path);
  if (!path) throw new Error(notFound('Claude Code', setup.path));
  const session = query({
    prompt: prompt.text,
    options: {
      ...launch(setup),
      cwd: tmpdir(),
      pathToClaudeCodeExecutable: path,
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      tools: [],
      systemPrompt: prompt.system,
      thinking: { type: 'disabled' },
      maxTurns: 1,
      ...(model ? { model } : {}),
    },
  });
  try {
    for await (const message of session)
      if (message.type === 'result') {
        if (message.subtype === 'success' && !message.is_error)
          return message.result;
        throw new Error(`Claude did not answer (${message.subtype}).`);
      }
    throw new Error('Claude ended without an answer.');
  } finally {
    session.close();
  }
}

export const claudeAdapter: AgentAdapter = {
  kind: 'claude',
  probe,
  open,
  write,
  signIn: (setup, on) =>
    signInWithLink(account(setup, 'login', '--claudeai'), on, /full code/i),
  signOut: (setup) => runAccount(account(setup, 'logout')),
};
