import type {
  Command,
  Limit,
  McpApp,
  SessionSetup,
  UsageWindow,
} from '@agent-kit/protocol';
import {
  extractEmbeddedUiResource,
  extractUiResourceUri,
  isUiUri,
} from '../../mcp-apps.ts';
import type { AgentEvent } from '../types.ts';
import type { RateLimitSnapshot } from './protocol/v2/RateLimitSnapshot.ts';
import type { ThreadItem } from './protocol/v2/ThreadItem.ts';
import type { ThreadTokenUsage } from './protocol/v2/ThreadTokenUsage.ts';
import type { Turn } from './protocol/v2/Turn.ts';

// From Codex's notifications to the events every agent shares.

type Json = Record<string, unknown>;
type ToolCall = {
  name: string;
  input: Json;
  output?: string;
  failed: boolean;
  mcpApp?: McpApp;
};

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((part: Json) =>
          typeof part?.text === 'string' ? part.text : `[${part?.type}]`
        )
        .join('\n')
    : '';

/** Codex wraps every command as `/bin/zsh -lc '…'`, quoted for a shell. */
export const plainCommand = (command: string) => {
  const inner = command.match(/^\S*\/(?:ba|z)?sh -l?c ([\s\S]+)$/)?.[1];
  if (!inner) return command;
  return inner.replace(
    /'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g,
    (_, single?: string, double?: string, escaped?: string) =>
      single ?? double?.replace(/\\(["\\$`])/g, '$1') ?? escaped ?? ''
  );
};

export const changesOf = (
  item: Extract<ThreadItem, { type: 'fileChange' }>
) => ({
  file_path: item.changes.map((c) => c.path).join(', '),
  diff: item.changes
    .map((c) =>
      c.kind.type === 'update'
        ? `--- ${c.path}\n+++ ${c.kind.move_path ?? c.path}\n${c.diff}`
        : c.kind.type === 'add'
          ? `+++ ${c.path}\n${c.diff.replace(/^(?!\+)/gm, '+')}`
          : `--- ${c.path}\n(deleted)`
    )
    .join('\n'),
});

/** The items that are something the agent did, not something it said. */
export const toolCall = (item: ThreadItem): ToolCall | null => {
  switch (item.type) {
    case 'commandExecution':
      return {
        name: 'Bash',
        input: { command: plainCommand(item.command) },
        output: item.aggregatedOutput ?? undefined,
        failed: item.status === 'failed' || item.status === 'declined',
      };
    case 'fileChange':
      return {
        name: 'Edit',
        input: changesOf(item),
        failed: item.status === 'failed' || item.status === 'declined',
      };
    case 'mcpToolCall': {
      const embedded = extractEmbeddedUiResource(item.result?.content);
      const resourceUri =
        (isUiUri(item.mcpAppUi?.resourceUri) && item.mcpAppUi!.resourceUri) ||
        (isUiUri(item.mcpAppResourceUri) && item.mcpAppResourceUri) ||
        (isUiUri(item.appContext?.resourceUri) &&
          item.appContext!.resourceUri) ||
        extractUiResourceUri(item.result?._meta) ||
        embedded?.uri ||
        null;
      const structured =
        item.result?.structuredContent &&
        typeof item.result.structuredContent === 'object' &&
        !Array.isArray(item.result.structuredContent)
          ? (item.result.structuredContent as Record<string, unknown>)
          : undefined;
      const mcpApp: McpApp | undefined = resourceUri
        ? {
            server: item.server,
            tool: item.tool,
            resourceUri,
            ...(embedded?.html ? { html: embedded.html } : {}),
            ...(embedded?.csp ? { csp: embedded.csp } : {}),
            ...(structured ? { structuredContent: structured } : {}),
          }
        : undefined;
      return {
        name: `mcp__${item.server}__${item.tool}`,
        input: (item.arguments ?? {}) as Json,
        output: item.error?.message ?? textOf(item.result?.content),
        failed: item.status === 'failed',
        ...(mcpApp ? { mcpApp } : {}),
      };
    }
    case 'dynamicToolCall':
      return {
        name: item.tool,
        input: (item.arguments ?? {}) as Json,
        output: textOf(item.contentItems),
        failed: item.success === false,
      };
    case 'webSearch':
      // Opening a page is a search item too: it is kept as the page it was.
      return item.action?.type === 'openPage' && item.action.url
        ? { name: 'WebFetch', input: { url: item.action.url }, failed: false }
        : { name: 'WebSearch', input: { query: item.query }, failed: false };
    case 'imageView':
      return { name: 'Read', input: { file_path: item.path }, failed: false };
    case 'imageGeneration':
      return { name: 'Create an image', input: {}, failed: false };
    case 'collabAgentToolCall':
      return item.tool === 'spawnAgent'
        ? {
            name: 'Agent',
            input: { description: item.prompt?.split('\n')[0] ?? 'Helper' },
            failed: item.status === 'failed',
          }
        : null;
    default:
      return null;
  }
};

export interface CodexSkillListEntry {
  skills: {
    name: string;
    description?: string | null;
    shortDescription?: string | null;
    enabled: boolean;
    interface?: {
      displayName?: string | null;
      shortDescription?: string | null;
    } | null;
  }[];
}

/** Combines Codex's built-in commands with enabled skills for the slash menu. */
export const toCommands = (
  base: Command[],
  skills: CodexSkillListEntry[]
): Command[] => {
  const seen = new Set(base.map((c) => c.name.toLowerCase()));
  const out: Command[] = base.map((c) => ({ ...c, kind: c.kind ?? 'command' }));
  for (const entry of skills) {
    for (const s of entry.skills ?? []) {
      if (!s.enabled || !s.name) continue;
      const key = s.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const description =
        s.interface?.shortDescription?.trim() ||
        s.shortDescription?.trim() ||
        s.description?.trim() ||
        'Skill';
      out.push({ name: s.name, description, kind: 'skill' });
    }
  }
  return out;
};

/** What Codex says it has, as names and states: never addresses or keys. */
export const toSetup = (
  servers: {
    name: string;
    runtimeStatus?: string | null;
    authStatus?: string;
    toolsError?: string | null;
  }[],
  skills: CodexSkillListEntry[],
  plugins: {
    plugins: {
      id?: string;
      name: string;
      installed: boolean;
      enabled: boolean;
      interface?: { displayName?: string | null } | null;
    }[];
  }[],
  files: string[]
): SessionSetup => {
  const installed = plugins.flatMap((m) =>
    (m.plugins ?? []).filter((p) => p.installed && p.enabled)
  );
  // Plugins of apps are named by an id; their display name is what a person knows.
  const labels = new Map<string, string>();
  for (const p of installed) {
    const label = p.interface?.displayName || p.name;
    labels.set(p.name, label);
    if (p.id) labels.set(p.id, label);
  }
  const skillName = (s: {
    name: string;
    interface?: { displayName?: string | null } | null;
  }) => {
    if (s.interface?.displayName) return s.interface.displayName;
    const at = s.name.lastIndexOf(':');
    const owner = at > 0 ? labels.get(s.name.slice(0, at)) : undefined;
    return owner ? `${owner}:${s.name.slice(at + 1)}` : s.name;
  };
  return {
    servers: servers
      .filter(({ runtimeStatus }) => runtimeStatus !== 'disabled')
      .map(({ name, runtimeStatus, authStatus, toolsError }) => ({
        name,
        state:
          runtimeStatus === 'authenticationRequired' ||
          authStatus === 'notLoggedIn'
            ? 'sign-in'
            : runtimeStatus === 'failed' || toolsError
              ? 'failed'
              : 'ready',
      })),
    skills: [
      ...new Set(
        skills.flatMap((entry) =>
          (entry.skills ?? []).filter((s) => s.enabled).map(skillName)
        )
      ),
    ],
    plugins: [...new Set(installed.map((p) => labels.get(p.name)!))],
    files,
  };
};

export const toUsage = (usage: ThreadTokenUsage) =>
  usage.modelContextWindow
    ? { used: usage.last.totalTokens, total: usage.modelContextWindow }
    : null;

const windowName = (minutes: number | null) =>
  minutes === null
    ? 'Limit'
    : minutes % 10_080 === 0
      ? minutes === 10_080
        ? 'Week'
        : `${minutes / 10_080} weeks`
      : minutes % 1440 === 0
        ? `${minutes / 1440} days`
        : `${Math.round(minutes / 60)} hours`;

export const toWindows = (limits: RateLimitSnapshot | null): UsageWindow[] =>
  [limits?.primary, limits?.secondary].flatMap((w) =>
    w
      ? {
          name: windowName(w.windowDurationMins),
          percent: w.usedPercent,
          ...(w.windowDurationMins && { minutes: w.windowDurationMins }),
          resetsAt: w.resetsAt && w.resetsAt * 1000,
        }
      : []
  );

/** The window that is used up, or the one that comes nearest to it. */
export const toLimit = (
  limits: RateLimitSnapshot | null,
  text: string
): Limit => {
  const windows = [limits?.primary, limits?.secondary].flatMap((w) => w ?? []);
  const [full] = windows.sort((a, b) => b.usedPercent - a.usedPercent);
  return { text, resetsAt: full?.resetsAt ? full.resetsAt * 1000 : null };
};

/** Turns one thread's notifications into events. Keeps what is needed to pair them. */
export function createCodexMapper() {
  const outputs = new Map<string, string>();
  const reasoning = new Map<string, Set<string>>();

  const item = (
    value: ThreadItem,
    ended: boolean,
    parentCall?: string
  ): AgentEvent[] => {
    const child = parentCall ? { parentCall } : {};
    const tool = toolCall(value);
    if (tool) {
      const { name, input, output, failed, mcpApp } = tool;
      const imageHint =
        value.type === 'imageView' ? { viewedImage: true as const } : {};
      const appHint = mcpApp ? { mcpApp } : {};
      if (!ended)
        return [
          {
            type: 'tool_started',
            callId: value.id,
            name,
            input,
            ...child,
            ...imageHint,
            ...appHint,
          },
        ];
      outputs.delete(value.id);
      return [
        // A search says what it looked for only at the end.
        { type: 'tool_updated', callId: value.id, input },
        {
          type: 'tool_ended',
          callId: value.id,
          output,
          isError: failed,
          ...imageHint,
          ...appHint,
        },
      ];
    }
    if (!ended) return [];
    switch (value.type) {
      case 'agentMessage':
      case 'plan':
        return [
          {
            type: 'text_ended',
            id: value.id,
            kind: 'text',
            text: value.text,
            ...child,
          },
        ];
      case 'reasoning': {
        const ids = reasoning.get(value.id);
        reasoning.delete(value.id);
        const streamed = [...(ids ?? [])];
        return value.summary.map((text, i) => ({
          type: 'text_ended',
          id: streamed[i] ?? `${value.id}-${i}`,
          kind: 'reasoning',
          text,
          ...child,
        }));
      }
      case 'contextCompaction':
        return [{ type: 'notice', text: 'Conversation compacted' }];
      default:
        return [];
    }
  };

  return (method: string, params: Json, parentCall?: string): AgentEvent[] => {
    const child = parentCall ? { parentCall } : {};
    const itemId = params.itemId as string;
    switch (method) {
      case 'item/started':
        return item(params.item as ThreadItem, false, parentCall);
      case 'item/completed':
        return item(params.item as ThreadItem, true, parentCall);
      case 'item/agentMessage/delta':
      case 'item/plan/delta':
        return [
          {
            type: 'text_delta',
            id: itemId,
            text: params.delta as string,
            ...child,
          },
        ];
      case 'item/reasoning/summaryTextDelta': {
        const id = `${itemId}-${params.summaryIndex as number}`;
        const ids = reasoning.get(itemId) ?? new Set();
        reasoning.set(itemId, ids.add(id));
        return [
          {
            type: 'reasoning_delta',
            id,
            text: params.delta as string,
            ...child,
          },
        ];
      }
      case 'item/commandExecution/outputDelta': {
        // The window shows the end while it runs; the whole comes at the end.
        const output =
          `${outputs.get(itemId) ?? ''}${params.delta as string}`.slice(
            -100_000
          );
        outputs.set(itemId, output);
        return [{ type: 'tool_updated', callId: itemId, output }];
      }
      case 'thread/tokenUsage/updated': {
        // A helper has a context of its own.
        const usage =
          !parentCall && toUsage(params.tokenUsage as ThreadTokenUsage);
        return usage ? [{ type: 'usage', usage }] : [];
      }
      case 'turn/completed': {
        if (parentCall) return [];
        const { status, error } = params.turn as Turn;
        return [
          {
            type: 'turn_ended',
            outcome: status === 'inProgress' ? 'completed' : status,
            ...(error
              ? {
                  error: [error.message, error.additionalDetails]
                    .filter(Boolean)
                    .join('\n'),
                }
              : {}),
          },
        ];
      }
      default:
        return [];
    }
  };
}
