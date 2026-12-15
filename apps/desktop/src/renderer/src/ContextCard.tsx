import { useEffect, useState, type ReactNode } from 'react';
import {
  tokensText,
  type ContextDetail,
  type ContextList,
  type ContextPart,
} from '@agent-kit/protocol';
import { cn, DropdownMenu, Popover } from '@agent-kit/ui';
import { ChevronDown, ChevronRight, FoldVertical } from 'lucide-react';
import { useAttempt } from './hooks.ts';
import { Button, MenuItem } from './ui.tsx';
import { agentName } from './words.ts';
import type { Entry } from './world.ts';

const tokens = tokensText;

/** Each of these parts has its own colour; every other used part is grey. */
const COLOURS: Record<string, string> = {
  messages: 'var(--cx-1)',
  mcp_tools: 'var(--cx-2)',
  system_tools: 'var(--cx-3)',
  system_prompt: 'var(--cx-4)',
};
const colourOf = (part: ContextPart) =>
  COLOURS[part.id] ?? 'hsl(var(--muted-foreground) / 0.55)';

/** The windows Claude may compact at. It takes none under 100K. */
const WINDOWS = [200_000, 400_000, 1_000_000];

const LISTS: Record<ContextList['kind'], string> = {
  mcp: 'MCP tools',
  memory: 'Memory files',
  skills: 'Skills',
  agents: 'Custom agents',
};

/**
 * How full the context of a thread is, opened from the composer's ring or the
 * panel's Context row. Asked when it opens and after each turn, never kept.
 */
export function ContextCard({
  entry,
  trigger,
  side = 'top',
}: {
  entry: Entry;
  trigger: ReactNode;
  side?: 'top' | 'left';
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side={side}
          align={side === 'top' ? 'end' : 'start'}
          sideOffset={side === 'top' ? 6 : 12}
          collisionPadding={8}
          aria-label="Context"
          className="context-card"
        >
          <ContextView entry={entry} onDone={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ContextView({ entry, onDone }: { entry: Entry; onDone: () => void }) {
  const { client, thread } = entry;
  const attempt = useAttempt();
  const [detail, setDetail] = useState<ContextDetail | null>(null);
  const working = thread.startedAt !== null;
  const online = client.state === 'online';
  const off = Boolean(
    client.machine?.agents.find((a) => a.kind === thread.agent)?.off
  );
  // Asked fresh when it opens, and again when a turn has ended.
  useEffect(() => {
    let live = true;
    client
      .call<ContextDetail>('GET', `threads/${thread.id}/context`)
      .then((answer) => live && setDetail(answer))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [client, thread.id, working]);

  const shown = detail ?? thread.usage;
  if (!shown?.total)
    return <p className="text-muted-foreground">Not known yet.</p>;
  const { used, total } = shown;
  const percent = Math.min(100, Math.round((used / total) * 100));
  const parts = detail?.parts;
  const claude = thread.agent === 'claude' || thread.agent === 'fake';
  const share = (count: number) => `${((count / total) * 100).toFixed(1)}%`;
  const of = (kind: ContextPart['kind']) =>
    (parts ?? []).filter((p) => p.kind === kind);

  return (
    <>
      <h2 className="title">Context</h2>
      <div className="used">
        <b className={cn(percent >= 80 && 'text-warning-text')}>
          {percent}% used
        </b>
        <span className="tabular-nums text-muted-foreground">
          {tokens(used)} / {tokens(total)}
        </span>
      </div>
      <Bar parts={parts} used={used} total={total} />
      {claude && online && (
        <CompactAt entry={entry} auto={thread.compactAt ? null : total} />
      )}
      {parts ? (
        <>
          <ul className="parts">
            {of('used').map((part) => (
              <PartRow key={part.id} part={part} share={share(part.tokens)} />
            ))}
          </ul>
          {of('buffer').length + of('free').length > 0 && (
            <ul className="parts">
              {[...of('buffer'), ...of('free')].map((part) => (
                <PartRow key={part.id} part={part} share={share(part.tokens)} />
              ))}
            </ul>
          )}
          {of('deferred').length > 0 && (
            <ul className="parts">
              <li className="group-title">Not loaded, not in the context</li>
              {of('deferred').map((part) => (
                <PartRow key={part.id} part={part} share="–" />
              ))}
            </ul>
          )}
          {detail?.lists?.length ? (
            <ul className="parts">
              {detail.lists.map((list) => (
                <ListRows key={list.kind} list={list} />
              ))}
            </ul>
          ) : null}
        </>
      ) : !detail ? null : (
        <p className="text-muted-foreground">
          {claude
            ? 'What it is made of shows while its session is open.'
            : `${agentName(thread.agent)} does not say what the context is made of.`}
        </p>
      )}
      <footer>
        <Button
          kind="second"
          small
          disabled={working || !online || off}
          onClick={() => {
            onDone();
            void attempt(
              client.call('POST', `threads/${thread.id}/messages`, {
                text: '/compact',
              })
            );
          }}
        >
          <FoldVertical size={14} strokeWidth={1.75} />
          Compact now
        </Button>
        <span className="text-muted-foreground">
          {off
            ? `${agentName(thread.agent)} is turned off`
            : working
              ? 'When this turn has ended'
              : 'Summarizes older messages now'}
        </span>
      </footer>
    </>
  );
}

/** Claude: its parts in their colours, the buffer hatched, then what is free. */
function Bar({
  parts,
  used,
  total,
}: {
  parts?: ContextPart[];
  used: number;
  total: number;
}) {
  const width = (count: number) => `${Math.min(100, (count / total) * 100)}%`;
  return (
    <div className="context-meter" aria-hidden="true">
      {parts ? (
        [
          ...parts.filter((p) => p.kind === 'used'),
          ...parts.filter((p) => p.kind === 'buffer'),
        ].map((part) => (
          <i
            key={part.id}
            data-buffer={part.kind === 'buffer' || undefined}
            style={{ width: width(part.tokens), background: colourOf(part) }}
          />
        ))
      ) : (
        <i data-one style={{ width: width(used) }} />
      )}
    </div>
  );
}

function PartRow({ part, share }: { part: ContextPart; share: string }) {
  return (
    <li className="part">
      <i
        className="square"
        data-kind={part.kind}
        style={part.kind === 'used' ? { background: colourOf(part) } : {}}
      />
      <span className={cn(part.kind !== 'used' && 'text-muted-foreground')}>
        {part.name}
      </span>
      <span className="tabular-nums text-muted-foreground">
        {tokens(part.tokens)}
      </span>
      <span className="tabular-nums">{share}</span>
    </li>
  );
}

/** Folded: its name and how many; open: one row each, never single tools. */
function ListRows({ list }: { list: ContextList }) {
  const [open, setOpen] = useState(false);
  const Fold = open ? ChevronDown : ChevronRight;
  const count =
    list.kind === 'mcp'
      ? `${list.items.length} ${list.items.length === 1 ? 'server' : 'servers'}`
      : String(list.items.length);
  return (
    <>
      <li>
        <button
          type="button"
          className="part fold"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Fold
            size={13}
            strokeWidth={1.75}
            className="text-muted-foreground"
          />
          <span>{LISTS[list.kind]}</span>
          <span />
          <span className="tabular-nums">{count}</span>
        </button>
      </li>
      {open &&
        list.items.map((item, i) => (
          <li key={i} className="part inner" data-tip={item.path}>
            <span />
            <span className="truncate">{item.name}</span>
            <span className="tabular-nums text-muted-foreground">
              {item.count !== undefined &&
                `${item.count} ${item.count === 1 ? 'tool' : 'tools'}`}
            </span>
            <span className="tabular-nums">{tokens(item.tokens)}</span>
          </li>
        ))}
    </>
  );
}

/** Claude: where it compacts this thread, from the next start of its session. */
function CompactAt({ entry, auto }: { entry: Entry; auto: number | null }) {
  const { client, thread } = entry;
  const attempt = useAttempt();
  const now = thread.compactAt ?? null;
  const name = (value: number | null) =>
    value === null ? `Auto${auto ? ` (${tokens(auto)})` : ''}` : tokens(value);
  const set = (value: number | null) =>
    void attempt(
      client.call('PATCH', `threads/${thread.id}`, { compactAt: value })
    );
  return (
    <div className="compact-at">
      <div className="flex items-center justify-between">
        <span>Auto-compact at</span>
        <DropdownMenu>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              className="pick-small"
              aria-label={`Auto-compact at: ${name(now)}`}
              disabled={client.state !== 'online'}
            >
              {name(now)}
              <ChevronDown size={13} strokeWidth={1.75} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" className="w-[160px]">
            {[null, ...WINDOWS].map((value) => (
              <MenuItem
                key={String(value)}
                chosen={value === now}
                onSelect={() => set(value)}
              >
                {name(value)}
              </MenuItem>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu>
      </div>
      <p className="text-xs text-muted-foreground">
        From the next start of the session. Lower keeps the context small:
        Claude summarizes older messages sooner.
      </p>
    </div>
  );
}
