import type {
  SDKBackgroundTasksChangedMessage,
  SDKControlGetContextUsageResponse,
  SDKMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  Command,
  ContextDetail,
  ContextList,
  ContextPart,
  McpApp,
  Outcome,
  SessionSetup,
  UsageWindow,
} from '@agent-kit/protocol';
import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { extractEmbeddedUiResource, parseMcpToolName } from '../mcp-apps.ts';
import type { AgentEvent } from './types.ts';

/** Sent by Claude Code 2.1.346 and missing from the SDK's types. */
interface Lifecycle {
  type: 'command_lifecycle';
  command_uuid: string;
  state: 'queued' | 'started' | 'completed' | string;
}

type Raw = SDKMessage | Lifecycle;

interface Block {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

interface RateWindow {
  utilization: number | null;
  resets_at: string | null;
}

/** The windows that people know from Claude Code's own `/usage`. */
export const toWindows = (
  limits:
    | {
        five_hour?: RateWindow | null;
        seven_day?: RateWindow | null;
        model_scoped?: (RateWindow & { display_name: string })[] | null;
      }
    | null
    | undefined
): UsageWindow[] =>
  [
    { name: '5 hours', minutes: 300, window: limits?.five_hour },
    { name: 'Week', minutes: 10_080, window: limits?.seven_day },
    ...(limits?.model_scoped ?? []).map((window) => ({
      name: `Week, ${window.display_name}`,
      minutes: 10_080,
      window,
    })),
  ].flatMap(({ name, minutes, window }) =>
    typeof window?.utilization === 'number'
      ? {
          name,
          percent: window.utilization,
          minutes,
          resetsAt: window.resets_at ? Date.parse(window.resets_at) : null,
        }
      : []
  );

export interface RawClaudeCommand {
  name: string;
  description: string;
  argumentHint?: string;
  builtin?: boolean;
}

export const toCommands = (
  list: RawClaudeCommand[],
  skills?: Iterable<string>
): Command[] => {
  const skillSet = new Set([...(skills ?? [])].map((s) => s.toLowerCase()));
  const seen = new Set<string>();
  const out: Command[] = [];
  for (const { name, description, argumentHint, builtin } of list) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const kind: Command['kind'] =
      builtin === false ||
      skillSet.has(key) ||
      / \((user|project)\)$/.test(description)
        ? 'skill'
        : 'command';
    out.push({
      name,
      description: description.replace(/ \((user|project|bundled)\)$/, ''),
      ...(argumentHint ? { argumentHint } : {}),
      kind,
    });
  }
  for (const name of skills ?? []) {
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ name, description: 'Skill', kind: 'skill' });
    }
  }
  return out;
};

const STATES: Record<string, SessionSetup['servers'][number]['state']> = {
  'needs-auth': 'sign-in',
  failed: 'failed',
};

/** Names and states from the first message of a session, nothing else. */
export const toSetup = (init: {
  mcp_servers?: { name: string; status: string }[];
  skills?: string[];
  plugins?: { name: string }[];
  memory_paths?: unknown;
}): SessionSetup => {
  const paths = Array.isArray(init.memory_paths)
    ? init.memory_paths
    : init.memory_paths && typeof init.memory_paths === 'object'
      ? Object.values(init.memory_paths)
      : [];
  return {
    servers: (init.mcp_servers ?? [])
      .filter(({ status }) => status !== 'disabled')
      .map(({ name, status }) => ({ name, state: STATES[status] ?? 'ready' })),
    skills: init.skills ?? [],
    plugins: (init.plugins ?? []).map(({ name }) => name),
    files: paths.flatMap((p: unknown) =>
      typeof p === 'string'
        ? [p]
        : p && typeof (p as { path?: unknown }).path === 'string'
          ? [(p as { path: string }).path]
          : []
    ),
  };
};

/** Where an administrator puts the instructions for everyone on the computer. */
const POLICY: Record<string, string> = {
  darwin: '/Library/Application Support/ClaudeCode/CLAUDE.md',
  linux: '/etc/claude-code/CLAUDE.md',
  win32: 'C:\\Program Files\\ClaudeCode\\CLAUDE.md',
};

const listRules = (dir: string) => {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.md'))
      .sort();
  } catch {
    return [];
  }
};

/**
 * The instruction files Claude Code loads for a folder, as far as they exist:
 * the administrator's, the user's, then from below the top of the disk down to
 * the folder, each with its rules. Its first message names only the memory
 * folders; one counts as its index file. Files a file imports with `@` are
 * not named.
 */
export const instructionFiles = (
  folder: string,
  config: string,
  memory: string[],
  disk: {
    exists: (path: string) => boolean;
    list: (dir: string) => string[];
    platform: string;
  } = { exists: existsSync, list: listRules, platform: process.platform }
): string[] => {
  const dirs: string[] = [];
  // Up to the top of the disk, which itself is left out, as Claude Code does.
  for (let dir = resolve(folder); dirname(dir) !== dir; dir = dirname(dir))
    dirs.unshift(dir);
  const rules = (dir: string) =>
    disk.list(join(dir, 'rules')).map((name) => join(dir, 'rules', name));
  const files = [
    ...(POLICY[disk.platform] ? [POLICY[disk.platform]!] : []),
    join(config, 'CLAUDE.md'),
    ...rules(config),
    ...dirs.flatMap((dir) => [
      join(dir, 'CLAUDE.md'),
      join(dir, '.claude', 'CLAUDE.md'),
      ...rules(join(dir, '.claude')),
      join(dir, 'CLAUDE.local.md'),
    ]),
    ...memory.map((path) =>
      path.endsWith('/') ? join(path, 'MEMORY.md') : path
    ),
  ];
  return [...new Set(files)].filter((file) => disk.exists(file));
};

const toolOutput = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as Block[])
    .map((block) => (block.type === 'text' ? block.text : `[${block.type}]`))
    .join('\n');
};

const ENDS = {
  completed: 'completed',
  failed: 'failed',
  stopped: 'interrupted',
} as const;

const LIMITS: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'weekly limit',
  seven_day_opus: 'weekly Opus limit',
  seven_day_sonnet: 'weekly Sonnet limit',
};

const thousands = (tokens: number) => `${Math.round(tokens / 1000)}k`;

/**
 * Turns the SDK's messages into Agent Kit events. It keeps what it needs from
 * earlier messages and touches nothing else, so recordings can be replayed.
 */
/** Our names of Claude's parts. Claude's own words would change with it. */
const PARTS: Record<string, string> = {
  messages: 'Messages',
  mcp_tools: 'MCP tools',
  system_tools: 'System tools',
  system_prompt: 'System prompt',
  skills: 'Skills',
  mcp_instructions: 'MCP server instructions',
  memory_files: 'Memory files',
  custom_agents: 'Custom agents',
  autocompact_buffer: 'Autocompact buffer',
  compact_buffer: 'Compact buffer',
  free_space: 'Free space',
  mcp_tools_deferred: 'MCP tools, not loaded',
  system_tools_deferred: 'System tools, not loaded',
};

/**
 * What the context is made of: names, counts and tokens, nothing of what the
 * tools or files say. A server's tools are counted, never listed.
 */
export const contextOf = (
  use: SDKControlGetContextUsageResponse
): ContextDetail => {
  const parts: ContextPart[] = use.categories
    .filter((c) => c.tokens > 0)
    .map((c) => ({
      id: c.id ?? c.name,
      name: (c.id && PARTS[c.id]) || c.name,
      kind: c.kind,
      tokens: c.tokens,
    }));
  const servers = new Map<string, { count: number; tokens: number }>();
  for (const tool of use.mcpTools) {
    if (tool.isLoaded === false) continue;
    const server = servers.get(tool.serverName) ?? { count: 0, tokens: 0 };
    server.count += 1;
    server.tokens += tool.tokens;
    servers.set(tool.serverName, server);
  }
  const lists: ContextList[] = [
    {
      kind: 'mcp' as const,
      items: [...servers].map(([name, { count, tokens }]) => ({
        name,
        count,
        tokens,
      })),
    },
    {
      kind: 'memory' as const,
      items: use.memoryFiles.map(({ path, tokens }) => ({
        name: basename(path),
        path,
        tokens,
      })),
    },
    {
      kind: 'skills' as const,
      items: (use.skills?.skillFrontmatter ?? []).map(({ name, tokens }) => ({
        name,
        tokens,
      })),
    },
    {
      kind: 'agents' as const,
      items: use.agents.map(({ agentType, tokens }) => ({
        name: agentType,
        tokens,
      })),
    },
  ].filter((list) => list.items.length > 0);
  return {
    used: use.totalTokens,
    total: use.maxTokens,
    parts,
    lists,
    ...(use.isAutoCompactEnabled &&
      use.autoCompactThreshold && { compactsAt: use.autoCompactThreshold }),
  };
};

export function createClaudeMapper() {
  let inTurn = false;
  let sessionId: string | null = null;
  let said = false;
  let compacted = false;
  let knownSkills: string[] = [];
  let lastRawCommands: RawClaudeCommand[] | null = null;
  let retrying = false;
  /** Messages sent into a running turn that Claude has not read yet. */
  const waiting = new Set<string>();
  /** Maps tool_use_id -> MCP tool name so tool_result can attach embedded ui:// apps. */
  const toolNames = new Map<string, string>();
  /** The open streamed block per conversation: the main one and each helper. */
  const streams = new Map<string, { message: string; block: string | null }>();
  /** The tool call that began a task. The list of tasks does not say it. */
  const calls = new Map<string, string>();
  type Listed = SDKBackgroundTasksChangedMessage['tasks'][number] & {
    /** The helper that started it: then it is part of that helper. */
    parent_task_id?: string;
  };
  let tasks: Listed[] = [];
  /** Helpers by their task, so that their own commands can stand for them. */
  const helpers = new Map<string, Listed>();
  /**
   * A helper says it is done also when it only waits for a command of its own.
   * Whether it is done shows in the list that follows.
   */
  const ending = new Map<string, Outcome>();
  /** What runs: a helper once, also while only its own commands run. */
  const running = () => {
    const shown = new Map<string, Listed>();
    for (const task of tasks) {
      const helper = task.parent_task_id && helpers.get(task.parent_task_id);
      const one = helper || task;
      shown.set(one.task_id, one);
    }
    return [...shown.values()];
  };
  const background = (): AgentEvent => ({
    type: 'background',
    tasks: running().map((task) => ({
      id: task.task_id,
      kind: task.task_type === 'local_agent' ? 'helper' : 'command',
      title: task.description,
      callId: calls.get(task.task_id),
    })),
  });
  /** The helpers that said they are done and are not in the list any more. */
  const ended = (out: AgentEvent[]) => {
    const now = new Set(running().map((task) => task.task_id));
    for (const [id, outcome] of ending) {
      if (!now.has(id)) out.push({ type: 'task_ended', id, outcome });
      ending.delete(id);
    }
  };

  const map = (raw: Raw): AgentEvent[] => {
    const out: AgentEvent[] = [];
    const ensureTurn = () => {
      if (inTurn) return;
      begin();
      out.push({ type: 'turn_started' });
    };
    const adopt = (id: string | undefined) => {
      if (!id || id === sessionId) return;
      sessionId = id;
      out.push({ type: 'session', sessionId: id });
    };

    switch (raw.type) {
      case 'command_lifecycle':
        if (raw.state === 'queued' && inTurn) waiting.add(raw.command_uuid);
        else waiting.delete(raw.command_uuid);
        break;

      case 'conversation_reset':
        adopt(raw.new_conversation_id);
        out.push({
          type: 'notice',
          text: 'Conversation cleared. The agent starts without the messages above.',
        });
        break;

      case 'system':
        switch (raw.subtype) {
          case 'init':
            ended(out);
            ensureTurn();
            adopt(raw.session_id);
            knownSkills = raw.skills ?? [];
            out.push({ type: 'setup', setup: toSetup(raw) });
            if (lastRawCommands) {
              out.push({
                type: 'commands',
                commands: toCommands(lastRawCommands, knownSkills),
              });
            }
            break;
          case 'compact_boundary': {
            compacted = true;
            const { pre_tokens, post_tokens } = raw.compact_metadata;
            const size = post_tokens
              ? ` (${thousands(pre_tokens)} → ${thousands(post_tokens)} tokens)`
              : '';
            out.push({ type: 'notice', text: `Conversation compacted${size}` });
            break;
          }
          case 'status':
            if (raw.compact_result === 'failed')
              out.push({
                type: 'notice',
                text: `Compacting failed. ${raw.compact_error ?? ''}`.trim(),
              });
            break;
          case 'api_retry':
            if (!retrying)
              out.push({
                type: 'notice',
                text: 'Claude’s servers did not answer. Trying again.',
              });
            retrying = true;
            break;
          case 'task_started':
            if (raw.tool_use_id) calls.set(raw.task_id, raw.tool_use_id);
            // It may be in the list already.
            if (running().some((task) => task.task_id === raw.task_id))
              out.push(background());
            break;
          case 'task_notification':
            // A command of a helper is part of the helper.
            if ((raw as { owned_by_subagent?: boolean }).owned_by_subagent)
              break;
            if (helpers.has(raw.task_id))
              ending.set(raw.task_id, ENDS[raw.status]);
            else
              out.push({
                type: 'task_ended',
                id: raw.task_id,
                outcome: ENDS[raw.status],
              });
            break;
          // Always the whole list, so this alone says what runs.
          case 'background_tasks_changed':
            tasks = raw.tasks.filter((task) => !task.ambient);
            for (const task of tasks)
              if (task.task_type === 'local_agent')
                helpers.set(task.task_id, task);
            ended(out);
            out.push(background());
            break;
          case 'commands_changed':
            lastRawCommands = raw.commands;
            out.push({
              type: 'commands',
              commands: toCommands(raw.commands, knownSkills),
            });
            break;
        }
        break;

      case 'rate_limit_event': {
        const info = raw.rate_limit_info;
        if (info.status === 'rejected' && !info.isUsingOverage)
          out.push({
            type: 'limit',
            limit: {
              text: `Claude’s ${LIMITS[info.rateLimitType ?? ''] ?? 'usage limit'} is reached.`,
              resetsAt: info.resetsAt ? info.resetsAt * 1000 : null,
            },
          });
        break;
      }

      case 'stream_event': {
        const parentCall = raw.parent_tool_use_id ?? undefined;
        if (!parentCall) ensureTurn();
        const key = parentCall ?? '';
        const { event } = raw;
        if (event.type === 'message_start')
          streams.set(key, { message: event.message.id, block: null });
        const stream = streams.get(key);
        if (!stream) break;
        if (event.type === 'content_block_start')
          stream.block = `${stream.message}:${event.index}`;
        else if (event.type === 'content_block_stop') stream.block = null;
        else if (event.type === 'content_block_delta' && stream.block) {
          const { delta } = event;
          if (delta.type === 'text_delta' && delta.text)
            out.push({
              type: 'text_delta',
              id: stream.block,
              text: delta.text,
              parentCall,
            });
          else if (delta.type === 'thinking_delta' && delta.thinking)
            out.push({
              type: 'reasoning_delta',
              id: stream.block,
              text: delta.thinking,
              parentCall,
            });
        }
        break;
      }

      // One message per finished block, sent while the block is still open in the stream.
      case 'assistant': {
        const parentCall = raw.parent_tool_use_id ?? undefined;
        if (!parentCall) ensureTurn();
        // The result message carries the same error.
        if (raw.error) break;
        const stream = streams.get(parentCall ?? '');
        // A compaction sends the messages it kept once more. New ones are streamed.
        if (compacted && !parentCall && stream?.message !== raw.message.id)
          break;
        for (const [i, block] of (raw.message.content as Block[]).entries()) {
          const id =
            stream?.message === raw.message.id && stream.block
              ? stream.block
              : `${raw.uuid}:${i}`;
          if (block.type === 'text' && block.text) {
            if (!parentCall) said = true;
            const { text } = block;
            out.push({
              type: 'text_ended',
              id,
              kind: 'text',
              text,
              parentCall,
            });
          } else if (block.type === 'thinking')
            out.push({
              type: 'text_ended',
              id,
              kind: 'reasoning',
              text: block.thinking?.trim(),
              parentCall,
            });
          else if (block.type === 'tool_use') {
            if (block.id && block.name) toolNames.set(block.id, block.name);
            out.push({
              type: 'tool_started',
              callId: block.id!,
              name: block.name!,
              input: (block.input ?? {}) as Record<string, unknown>,
              parentCall,
            });
          }
        }
        break;
      }

      case 'user': {
        const { content } = raw.message;
        if (typeof content === 'string') break;
        for (const block of content as Block[])
          if (block.type === 'tool_result') {
            const viewedImage =
              Array.isArray(block.content) &&
              (block.content as Block[]).some((b) => b.type === 'image');
            const name = block.tool_use_id
              ? toolNames.get(block.tool_use_id)
              : undefined;
            if (block.tool_use_id) toolNames.delete(block.tool_use_id);
            const parsed = name ? parseMcpToolName(name) : null;
            const embedded =
              parsed && !block.is_error
                ? extractEmbeddedUiResource(block.content)
                : null;
            const mcpApp: McpApp | undefined =
              parsed && embedded
                ? {
                    server: parsed.server,
                    tool: parsed.tool,
                    resourceUri: embedded.uri,
                    html: embedded.html,
                    ...(embedded.csp && { csp: embedded.csp }),
                  }
                : undefined;
            out.push({
              type: 'tool_ended',
              callId: block.tool_use_id!,
              output: toolOutput(block.content),
              isError: Boolean(block.is_error),
              ...(viewedImage ? { viewedImage: true } : {}),
              ...(mcpApp ? { mcpApp } : {}),
            });
          }
        break;
      }

      case 'result': {
        if (!inTurn) break;
        const aborted = raw.terminal_reason?.startsWith('aborted');
        const failed = raw.is_error || raw.subtype !== 'success';
        // Claude answers a message it has not read yet in a turn of its own.
        // For the person that is still the same turn.
        if (!aborted && !failed && waiting.size) break;
        if (!failed && !said && raw.subtype === 'success' && raw.result)
          out.push({
            type: 'text_ended',
            id: raw.uuid,
            kind: 'text',
            text: raw.result,
          });
        inTurn = false;
        // Helpers in the background go on writing.
        streams.delete('');
        waiting.clear();
        if (aborted) out.push({ type: 'turn_ended', outcome: 'interrupted' });
        else if (failed)
          out.push({
            type: 'turn_ended',
            outcome: 'failed',
            error:
              (raw.subtype === 'success'
                ? raw.result
                : raw.errors?.filter((e) => !e.startsWith('[')).join('\n')) ||
              `Claude stopped with an error (${raw.subtype}).`,
          });
        else out.push({ type: 'turn_ended', outcome: 'completed' });
        break;
      }
    }
    return out;
  };

  const begin = () => {
    inTurn = true;
    said = false;
    compacted = false;
    retrying = false;
    waiting.clear();
  };

  const seedCommands = (raw: RawClaudeCommand[]) => {
    lastRawCommands = raw;
    return toCommands(raw, knownSkills);
  };

  return { map, begin, seedCommands };
}
