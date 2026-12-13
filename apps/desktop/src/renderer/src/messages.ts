import type { Item } from '@agent-kit/protocol';
import type { MessagePart, TaskMessage } from '@agent-kit/ui';

/** What the chat shows, in order. */
export type Block =
  | { kind: 'agent'; id: string; message: TaskMessage }
  /** A person's message, an answered request, a notice or an error. */
  | { kind: 'item'; id: string; item: Item };

type ToolItem = Item & { content: { kind: 'tool' } };
const isTool = (item: Item): item is ToolItem => item.content.kind === 'tool';
const isAgent = ({ content: { kind } }: Item) =>
  kind === 'text' || kind === 'reasoning' || kind === 'tool';
const parentOf = (item: Item) =>
  'parentCall' in item.content ? item.content.parentCall : undefined;

const describe = (item: Item | undefined) => {
  if (!item) return undefined;
  if ('text' in item.content) return item.content.text.slice(-200);
  if (!isTool(item)) return undefined;
  const { name, input } = item.content;
  const detail = input.description ?? input.command ?? input.file_path;
  return typeof detail === 'string' ? `${name}: ${detail}` : name;
};

const toParts = (item: Item, helped: Map<string, Item[]>): MessagePart[] => {
  const { content, id } = item;
  switch (content.kind) {
    case 'text':
      return [{ type: 'text', id, content: content.text }];
    case 'reasoning':
      return content.text.trim()
        ? [{ type: 'reasoning', id, content: content.text }]
        : [];
    case 'tool': {
      const children = helped.get(content.callId);
      const { callId, input, name } = content;
      const failed = content.isError || item.state === 'cancelled';
      const output =
        content.output ??
        (item.state === 'cancelled' ? 'Stopped before it finished.' : null);
      return [
        {
          type: 'tool_invocation',
          id,
          toolName: name,
          toolCallId: callId,
          args: input,
          state:
            item.state === 'open' ? 'running' : failed ? 'error' : 'completed',
          // Whatever the tool is called: a call that others belong to runs a helper.
          ...(children && {
            helper: {
              name: String(input.description ?? input.subagent_type ?? name),
              latestAction: describe(children.at(-1)),
            },
          }),
        },
        ...(output !== null
          ? [
              {
                type: 'tool_result' as const,
                id: `${id}-result`,
                toolCallId: callId,
                result: output,
                isError: failed,
              },
            ]
          : []),
      ];
    }
    default:
      return [];
  }
};

/** Remembers what it returned, so that unchanged messages are not drawn again. */
export type BlockCache = Map<string, { items: Item[]; block: Block }>;

/**
 * Groups a thread's items into messages. With `within`, only what the helper
 * agent behind that tool call did.
 */
export function toBlocks(
  all: Iterable<Item>,
  cache: BlockCache,
  within?: string
): Block[] {
  const items = [...all].sort((a, b) => a.order - b.order);
  const helped = new Map<string, Item[]>();
  for (const item of items) {
    const parent = parentOf(item);
    if (parent) helped.set(parent, [...(helped.get(parent) ?? []), item]);
  }
  const descendants = (item: Item): Item[] =>
    isTool(item)
      ? (helped.get(item.content.callId) ?? []).flatMap((child) => [
          child,
          ...descendants(child),
        ])
      : [];

  const groups: Item[][] = [];
  let agent: Item[] | null = null;
  for (const item of items) {
    if (parentOf(item) !== within || item.state === 'queued') continue;
    if (isAgent(item)) {
      if (!agent) groups.push((agent = []));
      agent.push(item);
      continue;
    }
    const { kind } = item.content;
    // Open requests are shown above the composer.
    if ((kind === 'approval' || kind === 'question') && item.state === 'open')
      continue;
    agent = null;
    groups.push([item]);
  }

  return groups.map((group) => {
    const first = group[0]!;
    const used = group.flatMap((item) => [item, ...descendants(item)]);
    const known = cache.get(first.id);
    if (
      known?.items.length === used.length &&
      used.every((item, i) => item === known.items[i])
    )
      return known.block;
    const block: Block = isAgent(first)
      ? agentBlock(group, helped)
      : { kind: 'item', id: first.id, item: first };
    cache.set(first.id, { items: used, block });
    return block;
  });
}

const agentBlock = (group: Item[], helped: Map<string, Item[]>): Block => ({
  kind: 'agent',
  id: group[0]!.id,
  message: {
    id: group[0]!.id,
    role: 'assistant',
    parts: group.flatMap((item) => toParts(item, helped)),
    createdAt: new Date(group.at(-1)!.createdAt),
  },
});
