import {
  createContext,
  Fragment,
  useCallback,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  fold,
  type AgentKind,
  type Attachment,
  type Item,
  type Member,
} from '@agent-kit/protocol';
import { cn, MarkdownRenderer } from '@agent-kit/ui';
import {
  Ban,
  Bot,
  Brain,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CircleStop,
  CircleX,
  Clock,
  Copy,
  CornerDownRight,
  GitBranch,
  Image as ImageIcon,
  ImageOff,
  Images,
  Layers,
  MailOpen,
  RotateCw,
  Send,
  SquareTerminal,
  WifiOff,
} from 'lucide-react';
import type { Client, Timeline as Items } from './client.ts';
import type { FindPlace } from './FindBar.tsx';
import { isPicture } from './attached.ts';
import { FileChip, ShotButton } from './FileChip.tsx';
import { useNow, useSignal } from './hooks.ts';
import { Log } from './Log.tsx';
import type { Shown as MediaShown } from './media.ts';
import { withMentions } from './mentions.tsx';
import { isKind, newFrom, toLines, toRows, type Row } from './messages.ts';
import { useLoaded, useSmall } from './Preview.tsx';
import { Safe } from './Safe.tsx';
import { Visual } from './Visual.tsx';
import { McpAppFrame } from './McpAppFrame.tsx';
import { rememberMcpAppServer, useMcpAppHidden } from './mcpAppPrefs.ts';
import { FILES, FileLink } from './opening.tsx';
import {
  describeTool,
  fileOf,
  readable,
  stepKinds,
  toolDetails,
  toolName,
} from './tools.ts';
import { AgentAvatar } from './slack.tsx';
import {
  Button,
  contextPoint,
  CopyButton,
  MenuItem,
  PointMenu,
  Spin,
  WithCode,
} from './ui.tsx';
import {
  agentName,
  clock,
  count,
  duration,
  firstLine,
  folderName,
  modelName,
  noticeText,
  pathIn,
  threadFolder,
} from './words.ts';
import { findEntry, useWorld } from './world.ts';

type RowOf<K extends Row['kind']> = Extract<Row, { kind: K }>;
interface Place {
  client: Client;
  /** Whose thread it is. */
  agent: AgentKind;
  /** The thread's folder: paths inside it are shown short. */
  folder: string;
  onHelper: (callId: string) => void;
  /** Project agent owning this thread (shows Seen by receipts on processed user messages). */
  seenBy?: Member;
  /** Current unread state of the thread (for manual Mark read / Mark unread on messages). */
  unread?: boolean;
  onToggleUnread?: (nextUnread: boolean) => void;
}

const small = { size: 14, strokeWidth: 1.75 } as const;

/**
 * What a person opened, by the key of its row. Rows far from the window are
 * not drawn and lose their own state, so it is kept here until the thread is
 * left.
 */
const Opened = createContext<Map<string, boolean>>(new Map());

/** The question of an agent that waits for the person, and how to answer it. */
export interface Asking {
  /** The tool call of the question that still waits. */
  open?: string;
  answer?: (text: string) => Promise<void>;
}
const AskingContext = createContext<Asking>({});

/** An agent of a project asked or told you, after which its topic went on. */
function AskCard({ row }: { row: RowOf<'ask'> }) {
  const { open, answer } = useContext(AskingContext);
  const [busy, setBusy] = useState(false);
  const { input } = row.item.content;
  const answers = Array.isArray(input.answers) ? input.answers.map(String) : [];
  const wanted = input.wanted !== false;
  const waiting = open === row.key;
  return (
    <div
      aria-label="To you"
      className={cn(
        'card px-3.5 py-2.5 text-[13px] leading-5',
        waiting && wanted && 'border-warning-text/40'
      )}
    >
      <p className="mb-0.5 text-xs text-muted-foreground">
        {waiting ? 'To you · Also in your Inbox' : 'To you'}
      </p>
      <p className="whitespace-pre-wrap break-words">
        {String(input.text ?? '')}
      </p>
      {waiting && wanted && answer && answers.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {answers.map((words) => (
            <Button
              key={words}
              small
              kind="second"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void answer(words).finally(() => setBusy(false));
              }}
            >
              {words}
            </Button>
          ))}
        </div>
      )}
      {row.answeredAt !== undefined && wanted && (
        <p className="mt-1 text-xs text-muted-foreground">
          You answered at {clock(row.answeredAt)}
        </p>
      )}
    </div>
  );
}
/**
 * What Find opened to show its place, and the step of that place. It folds
 * again when Find moves on, unless the person opened it too.
 */
const Shown = createContext<{ keys: Set<string>; item: string | null }>({
  keys: new Set(),
  item: null,
});
function useOpen<T extends boolean | null>(key: string, first: T) {
  const opened = useContext(Opened);
  const shown = useContext(Shown);
  const [open, setOpen] = useState<boolean | T>(opened.get(key) ?? first);
  // Folded by hand while Find shows it.
  const [letGo, setLetGo] = useState<object | null>(null);
  const forced = shown.keys.has(key) && letGo !== shown;
  return [
    (forced || open) as boolean | T,
    (now: boolean) => {
      if (forced) setLetGo(shown);
      opened.set(key, now);
      setOpen(now);
    },
  ] as const;
}

const Fold = ({ open }: { open: boolean }) =>
  open ? (
    <ChevronDown size={13} strokeWidth={1.75} />
  ) : (
    <ChevronRight size={13} strokeWidth={1.75} />
  );

function TurnLine({ row: { item } }: { row: RowOf<'turn'> }) {
  const { endedAt, outcome } = item.content;
  const now = useNow(!endedAt);
  const took = duration((endedAt ?? now) - item.createdAt);
  if (!endedAt)
    return (
      <div className="turn-line" role="status">
        <Spin />
        Working for {took}
      </div>
    );
  const word =
    outcome === 'failed'
      ? 'Failed after'
      : outcome === 'interrupted'
        ? 'Stopped after'
        : 'Worked for';
  return (
    <div className="turn-line">
      {word} {took}
    </div>
  );
}

/**
 * A step that came short is asked for whole once it is wanted. Says how that
 * goes, while it is short.
 */
function useWhole(client: Client, item: Item | undefined, wanted: boolean) {
  const short = item?.content.kind === 'tool' && Boolean(item.content.short);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!wanted || !short) return;
    setFailed(false);
    client.whole(item!).catch(() => setFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each short one
  }, [wanted, short, item?.id]);
  return wanted && short ? (failed ? 'failed' : 'coming') : null;
}

const withoutFile = (input: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(input).filter(([key]) => !/^(file|notebook)_path$/.test(key))
  );

function ToolLine({
  row: { key, item, approval },
  folder,
  client,
  agent,
}: { row: RowOf<'tool'> } & Place) {
  const [open, setOpen] = useOpen(key, false);
  const rest = useWhole(client, item, open);
  const { content, state } = item;
  const tool = describeTool(content, state, folder);
  const answer = approval?.content.answer;
  const declined = answer?.kind === 'approval' && !answer.approved;
  const asking = approval?.state === 'open';
  const stopped = state === 'cancelled';
  const failed = Boolean(content.isError) && !declined;
  const running = state === 'open' && !asking;
  const now = useNow(running);
  const took = now - item.createdAt;
  const paths = fileOf(content);
  const details = open && [
    ...toolDetails(
      toolName(content.name),
      // The file has a part of its own.
      paths.length ? withoutFile(content.input) : content.input,
      folder,
      state === 'done' && !failed && !declined
    ),
    ...(content.output && !declined
      ? [{ title: 'Output', text: readable(content.output, content.short) }]
      : []),
  ];
  const Icon = declined
    ? Ban
    : stopped
      ? CircleStop
      : asking
        ? CircleHelp
        : failed
          ? CircleX
          : tool.icon;
  return (
    <div>
      <button
        type="button"
        className="line"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {state === 'open' && !asking ? (
          <Spin />
        ) : (
          <Icon
            {...small}
            className={cn(
              asking && 'text-warning-text',
              failed && !stopped && 'text-destructive-text'
            )}
          />
        )}
        <span className="shrink-0">
          {declined
            ? 'Declined'
            : stopped
              ? 'Stopped'
              : asking
                ? tool.before
                : tool.verb}
        </span>
        <code className="truncate">{tool.arg}</code>
        {running && took >= 2000 && (
          <span className="shrink-0 text-xs">{duration(took)}</span>
        )}
        {asking && (
          <span className="shrink-0 text-xs text-warning-text">
            Waiting for you
          </span>
        )}
        {failed && !stopped && (
          <span className="shrink-0 text-xs text-destructive-text">Failed</span>
        )}
        {answer && !declined && !failed && (
          <span className="shrink-0 text-xs">Approved</span>
        )}
        {tool.note && <span className="shrink-0 text-xs">{tool.note}</span>}
        <Fold open={open} />
      </button>
      {details && (
        <div className="details">
          {paths.length > 0 && (
            <div>
              <h4>{paths.length > 1 ? 'Files' : 'File'}</h4>
              {paths.map((path) => (
                <p key={path} className="font-mono text-xs leading-[18px]">
                  <FileLink path={path}>{pathIn(folder, path)}</FileLink>
                </p>
              ))}
            </div>
          )}
          {details.map(({ title, text }) => (
            <div key={title}>
              <h4>{title}</h4>
              {running && title === 'Output' ? (
                <Following text={text} />
              ) : (
                <pre>{text}</pre>
              )}
            </div>
          ))}
          {running && !content.output && agent !== 'codex' && (
            <div>
              <h4>Output</h4>
              <p className="text-xs text-muted-foreground">
                {agentName(agent)} shows the output when the command ends.
              </p>
            </div>
          )}
          {!details.length && !paths.length && (
            <div className="text-xs text-muted-foreground">
              Nothing more to show
            </div>
          )}
          {rest === 'coming' && <Spin />}
          {rest === 'failed' && (
            <div className="text-xs text-muted-foreground">
              The rest is on {client.name}, which does not answer.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Output that grows, at its end until the person scrolls up in it. */
function Following({ text }: { text: string }) {
  const box = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    if (following.current && box.current)
      box.current.scrollTop = box.current.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={box}
      onScroll={() => {
        const { scrollTop, scrollHeight, clientHeight } = box.current!;
        following.current = scrollHeight - scrollTop - clientHeight < 4;
      }}
    >
      {text}
    </pre>
  );
}

function Thinking({ row: { key, item, endedAt } }: { row: RowOf<'thinking'> }) {
  const [open, setChosen] = useOpen(key, false);
  return (
    <div>
      <button
        type="button"
        className="line"
        aria-expanded={open}
        onClick={() => setChosen(!open)}
      >
        <Brain {...small} />
        <span>
          {endedAt === null
            ? 'Thinking'
            : `Thought for ${duration(Math.max(1000, endedAt - item.createdAt))}`}
        </span>
        <Fold open={open} />
      </button>
      {open && (
        <div className="mb-1 ml-[22px] mt-0.5 flex flex-col gap-2 whitespace-pre-wrap text-[13px] leading-5 text-muted-foreground">
          {item.content.text
            .trim()
            .split(/\n{2,}/)
            .map((paragraph, i) => (
              <p key={i}>{paragraph}</p>
            ))}
        </div>
      )}
    </div>
  );
}

/** One outlined line about another agent or thread. */
function Event({
  icon,
  title,
  about,
  note,
  onOpen,
}: {
  icon: ReactNode;
  title: string;
  about: string;
  note?: string;
  onOpen?: () => void;
}) {
  const inside = (
    <>
      {icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{title}</span>
        {about && (
          <span className="truncate text-xs text-muted-foreground">
            {about}
          </span>
        )}
      </span>
      {note && (
        <span className="shrink-0 text-xs text-muted-foreground">{note}</span>
      )}
      {onOpen && <ChevronRight {...small} className="text-muted-foreground" />}
    </>
  );
  return onOpen ? (
    <button type="button" className="event" onClick={onOpen}>
      {inside}
    </button>
  ) : (
    <div className="event">{inside}</div>
  );
}
const quiet = {
  size: 16,
  strokeWidth: 1.75,
  className: 'text-muted-foreground',
} as const;

const lastStep = (last: Item | undefined, folder: string) => {
  if (!last) return '';
  if (isKind(last, 'tool')) {
    const { verb, arg } = describeTool(last.content, last.state, folder);
    return `${verb} ${arg}`;
  }
  return 'text' in last.content ? firstLine(last.content.text) : '';
};

function Helper({
  row: { item, last },
  folder,
  onHelper,
}: { row: RowOf<'helper'> } & Place) {
  const { input, output, isError, callId, name } = item.content;
  const runs = item.state === 'open';
  return (
    <Event
      icon={
        runs ? (
          <Spin size={16} />
        ) : isError ? (
          <CircleX {...quiet} className="text-destructive-text" />
        ) : (
          <Bot {...quiet} />
        )
      }
      title={String(input.description ?? input.subagent_type ?? name)}
      about={runs || !output ? lastStep(last, folder) : firstLine(output)}
      note={
        runs
          ? 'Helper'
          : `Helper · ${isError ? 'failed' : item.state === 'cancelled' ? 'stopped' : 'finished'}`
      }
      onOpen={() => onHelper(callId)}
    />
  );
}

/** A picture that the agent drew. A short one is asked for whole when it is near. */
function VisualRow({
  row: { item },
  client,
  agent,
}: { row: RowOf<'visual'> } & Place) {
  const waiting = useWhole(client, item, item.state !== 'open');
  return <Visual item={item} agent={agent} waiting={waiting} />;
}

/** An interactive MCP App widget, or standard tool output when hidden for its MCP server. */
function McpAppRow(props: { row: RowOf<'mcp_app'> } & Place) {
  const { row, client } = props;
  const server = row.item.content.mcpApp?.server ?? '';
  const [hidden, setHidden] = useMcpAppHidden(server);
  useEffect(() => {
    if (server) rememberMcpAppServer(server);
  }, [server]);

  if (!server || hidden) {
    return (
      <div className="flex flex-col gap-1">
        <ToolLine {...props} row={{ ...row, kind: 'tool' }} />
        {server && (
          <div className="flex items-center gap-2 pl-6 text-xs text-muted-foreground">
            <span>Interactive app from {server} hidden</span>
            <button
              type="button"
              className="font-medium text-foreground underline underline-offset-2 hover:opacity-80"
              onClick={() => setHidden(false)}
            >
              Show
            </button>
          </div>
        )}
      </div>
    );
  }
  return <McpAppFrame item={row.item} client={client} />;
}

/** A thread this one started, or a message it sent to one. */
function OtherThread({
  row: { item },
  client,
}: { row: RowOf<'thread'> } & Place) {
  const { all, open } = useWorld();
  const { input, output = '', name } = item.content;
  const started = toolName(name) === 'thread_start';
  const ref = started
    ? /^Started (\S+?)[.,]?(\s|$)/.exec(output)?.[1]
    : String(input.thread ?? '');
  const entry = ref ? findEntry(all, ref, client) : undefined;
  const message = firstLine(String(input.message ?? ''));
  const waits = / A person has to let your message through\./.test(output);
  // `name`: from when threads could have one.
  const title = String(
    entry?.thread.title ?? input.title ?? input.name ?? input.thread ?? message
  );
  const onOpen = entry && (() => open(entry.key));
  if (!started)
    return (
      <Event
        icon={<Send {...quiet} />}
        title={`Sent to ${title}`}
        about={
          waits && (!entry || entry.thread.queued)
            ? 'Waits there until you let it through'
            : message
        }
        note={clock(item.createdAt)}
        onOpen={onOpen}
      />
    );
  return (
    <Event
      icon={<GitBranch {...quiet} />}
      title={title}
      about={
        entry
          ? [
              threadFolder(entry.thread),
              agentName(entry.thread.agent),
              entry.client !== client && entry.client.machine?.name,
            ]
              .filter(Boolean)
              .join(' · ')
          : message
      }
      note="Started"
      onOpen={onOpen}
    />
  );
}

const OUTCOMES = {
  completed: { word: 'finished', Icon: CircleCheck, tone: '' },
  interrupted: { word: 'was stopped', Icon: CircleStop, tone: '' },
  failed: { word: 'failed', Icon: CircleX, tone: 'text-destructive-text' },
};

const BACKGROUND = {
  word: 'still runs something in the background',
  Icon: SquareTerminal,
  tone: '',
};

/** What a restart did, for the person. The agent was told more. */
function Restarted({
  id,
  own,
  others,
  told,
  at,
}: {
  id: string;
  own: boolean;
  others: number;
  told: string;
  at: number;
}) {
  const [open, setOpen] = useOpen(`told/${id}`, false);
  return (
    <div className="card mt-3 rounded-xl px-3.5 py-2.5">
      <div className="meta mb-1">
        <RotateCw size={13} strokeWidth={1.75} />
        After a restart of the service
        <span className="ml-auto">{clock(at)}</span>
      </div>
      <p>
        {own
          ? `The restart interrupted this thread${others ? ` and ${others} that it had started` : ''}. The agent checks first what is done, and then goes on.`
          : 'The restart interrupted threads that this one had started. The agent decides which go on.'}
      </p>
      <button
        type="button"
        className="meta mt-1.5 hover:text-foreground"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Fold open={open} />
        What the agent was told
      </button>
      {open && (
        <div className="mt-1.5 text-muted-foreground">
          <MarkdownRenderer className="md" content={told} />
        </div>
      )}
    </div>
  );
}

function UserMessage({
  row: { item },
  client,
  seenBy,
  unread,
  onToggleUnread,
}: { row: RowOf<'user'> } & Place) {
  const { all, open } = useWorld();
  const [ctxAt, setCtxAt] = useState<{ x: number; y: number } | null>(null);
  const { from, text, attachments, steered } = item.content;
  const entry = 'ref' in from ? findEntry(all, from.ref, client) : undefined;
  const onOpen = entry && (() => open(entry.key));
  const pictures = attachments.filter((a) => isPicture(a.mimeType));
  const files = attachments.filter((a) => !isPicture(a.mimeType));
  const seen = Boolean(seenBy && item.state !== 'queued');

  if (from.kind === 'report' && from.removed)
    return (
      <Event
        icon={<CircleX {...quiet} />}
        title={`Not sent to ${from.title}`}
        about="You removed it there."
        note={clock(item.createdAt)}
        onOpen={onOpen}
      />
    );
  if (from.kind === 'report') {
    const { word, Icon, tone } =
      from.background && from.outcome === 'completed'
        ? BACKGROUND
        : OUTCOMES[from.outcome];
    const still =
      from.background && from.outcome !== 'completed'
        ? ', something still runs in the background'
        : '';
    return (
      <Event
        icon={<Icon {...quiet} className={tone || quiet.className} />}
        title={`${from.title} ${word}${still}`}
        about={firstLine(text)}
        note={clock(item.createdAt)}
        onOpen={onOpen}
      />
    );
  }
  if (from.kind === 'restart')
    return (
      <Restarted
        id={item.id}
        own={from.own}
        others={from.others ?? 0}
        told={text}
        at={item.createdAt}
      />
    );
  if (from.kind === 'schedule' || from.kind === 'outside') {
    const Icon = { schedule: Clock, outside: SquareTerminal }[from.kind];
    return (
      <div className="card mt-3 rounded-xl px-3.5 py-2.5">
        <div className="meta mb-1">
          <Icon size={13} strokeWidth={1.75} />
          {from.kind === 'schedule' ? (
            from.by ? (
              <>
                Scheduled by
                <span className="truncate font-medium text-foreground">
                  {from.by}
                </span>
              </>
            ) : (
              'Scheduled message'
            )
          ) : (
            <>
              From
              <span className="truncate font-medium text-foreground">
                {from.title}
              </span>
              outside Agent Kit
            </>
          )}
          <span className="ml-auto">{clock(item.createdAt)}</span>
        </div>
        <MarkdownRenderer className="md" content={text} parts={FILES} math />
      </div>
    );
  }
  if (from.kind === 'thread')
    return (
      <div className="card mt-3 rounded-xl px-3.5 py-2.5">
        <button
          type="button"
          disabled={!onOpen}
          onClick={onOpen}
          className="meta mb-1 max-w-full hover:underline disabled:no-underline"
        >
          <CornerDownRight size={13} strokeWidth={1.75} />
          From
          <span className="truncate font-medium text-foreground">
            {from.title}
          </span>
        </button>
        <MarkdownRenderer className="md" content={text} parts={FILES} math />
      </div>
    );
  return (
    <div
      className="group relative mt-3 flex flex-col items-end gap-1 hover:z-10 focus-within:z-10"
      data-pictures=""
      onContextMenu={(e) => {
        if (window.getSelection()?.toString()) return;
        if (!text && !onToggleUnread) return;
        e.preventDefault();
        setCtxAt(contextPoint(e));
      }}
    >
      <PointMenu at={ctxAt} onClose={() => setCtxAt(null)}>
        {text && (
          <MenuItem
            icon={Copy}
            onSelect={() => void navigator.clipboard.writeText(text)}
          >
            Copy message
          </MenuItem>
        )}
        {onToggleUnread && (
          <MenuItem
            icon={unread ? CheckCheck : MailOpen}
            onSelect={() => onToggleUnread(!unread)}
          >
            {unread ? 'Mark read' : 'Mark unread'}
          </MenuItem>
        )}
      </PointMenu>
      {pictures.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2">
          {pictures.map(({ id, name }) => (
            <ShotButton
              key={id}
              client={client}
              id={id}
              name={name}
              className="small-shot"
              image="max-h-60 max-w-xs"
            />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex max-w-[560px] flex-wrap justify-end gap-1.5">
          {files.map((file) => (
            <FileChip key={file.id} {...file} opens={{ client, id: file.id }} />
          ))}
        </div>
      )}
      {steered && (
        <span className="meta">
          <CornerDownRight size={12} strokeWidth={1.75} />
          Steered
        </span>
      )}
      {text && (
        <div className="flex items-end gap-1.5">
          <div className="bubble">
            {withMentions(
              text,
              (ref) => findEntry(all, ref, client)?.thread.title
            )}
          </div>
          {seen && seenBy && (
            <span
              className="inline-flex shrink-0 pb-0.5"
              data-tip={`Seen by ${seenBy.name}`}
              aria-label={`Seen by ${seenBy.name}`}
            >
              <AgentAvatar
                name={seenBy.name}
                color={seenBy.color}
                icon={seenBy.icon}
                size="xs"
              />
            </span>
          )}
        </div>
      )}
      <div className="meta pointer-events-none absolute right-0 top-full h-[22px] opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
        <span
          data-tip={new Date(item.createdAt).toLocaleString(
            window.desktop.locale
          )}
        >
          {clock(item.createdAt)}
        </span>
        {text && <CopyButton text={text} label="Copy message" />}
        {onToggleUnread && (
          <button
            type="button"
            className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label={unread ? 'Mark read' : 'Mark unread'}
            data-tip={unread ? 'Mark read' : 'Mark unread'}
            onClick={() => onToggleUnread(!unread)}
          >
            {unread ? (
              <CheckCheck size={13} strokeWidth={1.75} />
            ) : (
              <MailOpen size={13} strokeWidth={1.75} />
            )}
          </button>
        )}
      </div>
    </div>
  );
}

function Answered({ row: { item } }: { row: RowOf<'question'> }) {
  const { questions, answer } = item.content;
  const answers = answer?.kind === 'question' ? answer.answers : {};
  return (
    <dl className="flex flex-col gap-2 rounded-xl border px-3.5 py-2.5 text-[13px] leading-[18px]">
      {questions.map(({ question }) => (
        <div key={question} className="flex flex-col gap-0.5">
          <dt className="text-muted-foreground">{question}</dt>
          <dd>{answers[question] ?? 'Not answered'}</dd>
        </div>
      ))}
    </dl>
  );
}

function OldApproval({ row: { item } }: { row: RowOf<'approval'> }) {
  const { title, answer } = item.content;
  const approved = answer?.kind === 'approval' && answer.approved;
  const Icon = approved ? CircleCheck : Ban;
  return (
    <p className="line">
      <Icon {...small} />
      {approved ? 'Approved' : answer ? 'Declined' : 'Not answered'}
      <span className="truncate">{title}</span>
    </p>
  );
}

const Problem = ({ text }: { text: string }) => (
  <div role="alert" className="problem">
    <CircleAlert
      size={16}
      strokeWidth={1.75}
      className="text-destructive-text"
    />
    <div className="flex min-w-0 flex-col gap-0.5">
      <p className="whitespace-pre-wrap break-words font-medium text-destructive-text">
        <WithCode text={text.replace(/\.$/, '')} />
      </p>
      <p>
        The work up to here is kept. Your next message continues the
        conversation.
      </p>
    </div>
  </div>
);

const VIEWED_IMAGE_MAX = 25_000_000;
const VIEWED_NEAR = '600px';

/** One thumbnail inside a Viewed N images strip, lazy-loaded and linked to Preview. */
function ViewedThumb({
  item,
  attachment,
  client,
  folder,
}: {
  item: RowOf<'images'>['items'][number];
  attachment?: NonNullable<
    RowOf<'images'>['items'][number]['content']['images']
  >[number];
  client: Client;
  folder: string;
}) {
  const shownCtx = useContext(Shown);
  const filePath =
    typeof item.content.input.file_path === 'string'
      ? item.content.input.file_path
      : '';
  const name = attachment?.name || (filePath ? folderName(filePath) : 'image');
  const tip = filePath ? pathIn(folder, filePath) : name;
  const target: MediaShown = useMemo(
    () =>
      attachment
        ? { name, client, at: { file: attachment.id } }
        : {
            name,
            client,
            at: { thread: item.threadId, folder, path: filePath },
          },
    [attachment, client, filePath, folder, item.threadId, name]
  );
  const place = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const { url, why, again } = useLoaded(near ? target : null, VIEWED_IMAGE_MAX);
  const smallAttrs = useSmall(target);
  useEffect(() => {
    if (near || !place.current) return;
    const observer = new IntersectionObserver(
      (seen) => seen.some((s) => s.isIntersecting) && setNear(true),
      {
        root: place.current.closest('[role="log"]'),
        rootMargin: VIEWED_NEAR,
      }
    );
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [near]);

  const foundHere = shownCtx.item === item.id;
  const broken = Boolean(url && brokenUrl === url);

  if (why?.large && filePath) {
    return (
      <button
        type="button"
        data-key={item.id}
        className="viewed-tile viewed-tile-error cursor-pointer hover:border-foreground/30"
        data-tip={`${tip} (larger than 25 MB — click to open)`}
        data-found={foundHere || undefined}
        aria-label={`Open ${name}`}
        onClick={() =>
          void window.desktop.openFile({
            connection: client.connection.id,
            machine: client.name,
            thread: item.threadId,
            folder,
            path: filePath,
          })
        }
      >
        <ImageIcon size={16} strokeWidth={1.75} />
        <span className="max-w-full truncate text-[11px]">{name}</span>
        <span className="text-[10px] text-muted-foreground">Open file</span>
      </button>
    );
  }

  if (why || broken) {
    const Icon = why?.again ? WifiOff : ImageOff;
    const label = why?.text ?? `${name} cannot be shown here.`;
    return (
      <span
        data-key={item.id}
        className="viewed-tile viewed-tile-error"
        data-tip={label}
        aria-label={label}
        data-found={foundHere || undefined}
      >
        <Icon size={16} strokeWidth={1.75} />
        <span className="max-w-full truncate text-[11px]">{name}</span>
        {why?.again && (
          <button
            type="button"
            className="text-[11px] font-medium text-foreground underline underline-offset-2"
            onClick={again}
          >
            Try again
          </button>
        )}
      </span>
    );
  }

  if (!url)
    return (
      <span
        ref={place}
        data-key={item.id}
        className="viewed-tile viewed-tile-loading"
        data-tip={tip}
        data-found={foundHere || undefined}
        aria-busy="true"
      />
    );

  return (
    <button
      type="button"
      data-key={item.id}
      className="viewed-tile"
      data-tip={tip}
      data-found={foundHere || undefined}
      aria-label={name}
      {...smallAttrs}
    >
      <img src={url} alt="" onError={() => setBrokenUrl(url)} />
    </button>
  );
}

/** Consecutive images the agent viewed: collapsible thumbnail strip, open by default. */
function ViewedImages({
  row: { key, items },
  client,
  folder,
}: { row: RowOf<'images'> } & Place) {
  const [open, setOpen] = useOpen(`${key}:images`, true);
  const entries = useMemo<
    {
      key: string;
      item: RowOf<'images'>['items'][number];
      attachment?: Attachment;
    }[]
  >(
    () =>
      items.flatMap((item) =>
        item.content.images?.length
          ? item.content.images.map((attachment, i) => ({
              key: `${item.id}:${i}`,
              item,
              attachment,
            }))
          : [{ key: `${item.id}:0`, item }]
      ),
    [items]
  );
  const Icon = entries.length === 1 ? ImageIcon : Images;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        className="line"
        onClick={() => setOpen(!open)}
      >
        <Icon {...small} className="shrink-0" />
        <span className="min-w-0 truncate">
          Viewed {count(entries.length, 'image')}
        </span>
        <Fold open={open} />
      </button>
      {open && (
        <div className="viewed-strip" data-pictures="">
          {entries.map(({ key: entryKey, item, attachment }) => (
            <ViewedThumb
              key={entryKey}
              item={item}
              attachment={attachment}
              client={client}
              folder={folder}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Lines that follow each other have no gap, outlined rows a small one. */
const spacing = (row: Row, before: Row | undefined) => {
  const line = (r?: Row) =>
    r?.kind === 'tool' ||
    r?.kind === 'approval' ||
    r?.kind === 'thinking' ||
    r?.kind === 'steps' ||
    r?.kind === 'images';
  const event = (r?: Row) =>
    r?.kind === 'helper' ||
    r?.kind === 'thread' ||
    (r?.kind === 'user' && r.item.content.from.kind === 'report');
  if (line(row) && line(before)) return '-mt-3';
  if (event(row) && event(before)) return '-mt-1';
  return '';
};

/** How a step ended, for the counts of its line. */
const endOf = (row: RowOf<'steps'>['rows'][number]) => {
  if (row.kind !== 'tool') return 'done';
  const answer = row.approval?.content.answer;
  if (answer?.kind === 'approval' && !answer.approved) return 'declined';
  if (row.item.state === 'cancelled') return 'stopped';
  if (row.item.content.isError) return 'failed';
  return 'done';
};

/** Steps that follow each other, folded into one line. */
function StepsLine({ row: line, ...place }: { row: RowOf<'steps'> } & Place) {
  const { key, rows, live } = line;
  // The first step has the same key, and is opened on its own.
  const [open, setOpen] = useOpen(`${key}:steps`, false);
  const shown = useContext(Shown);
  const now = useNow(live);
  const ends = rows.map(endOf);
  const count = (end: string) => ends.filter((e) => e === end).length;
  const kinds = stepKinds(
    rows.flatMap((row, i) =>
      row.kind === 'tool' && ends[i] === 'done' ? [row.item.content.name] : []
    ),
    rows.filter((row) => row.kind === 'thinking').length
  );
  const last = rows.at(-1)!;
  const asking = rows.find(
    (row) => row.kind === 'tool' && row.approval?.state === 'open'
  );
  const running = live && last.kind === 'tool' && last.item.state === 'open';
  const steps = `${rows.length} steps`;
  const tool =
    (asking ?? (running ? last : undefined))?.kind === 'tool'
      ? (asking ?? last)
      : undefined;
  const said =
    tool?.kind === 'tool'
      ? describeTool(tool.item.content, tool.item.state, place.folder)
      : undefined;
  const took = tool && now - tool.item.createdAt;
  return (
    <div>
      <button
        type="button"
        className="line"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {asking ? (
          <CircleHelp {...small} className="text-warning-text" />
        ) : live ? (
          <Spin />
        ) : (
          <Layers {...small} />
        )}
        {said && !open ? (
          <>
            <span className="shrink-0">{asking ? said.before : said.verb}</span>
            <code className="truncate">{said.arg}</code>
            {asking ? (
              <span className="shrink-0 text-xs text-warning-text">
                Waiting for you
              </span>
            ) : (
              took! >= 2000 && (
                <span className="shrink-0 text-xs">{duration(took!)}</span>
              )
            )}
            <span className="shrink-0 text-xs">{steps}</span>
          </>
        ) : live && !open ? (
          <>
            <span className="shrink-0">Thinking</span>
            <span className="shrink-0 text-xs">{steps}</span>
          </>
        ) : (
          <>
            <span className="shrink-0">{steps}</span>
            <span className="truncate text-xs">{kinds.join(', ')}</span>
            {count('failed') > 0 && (
              <span className="shrink-0 text-xs text-destructive-text">
                {count('failed')} failed
              </span>
            )}
            {(['declined', 'stopped'] as const).map(
              (end) =>
                count(end) > 0 && (
                  <span key={end} className="shrink-0 text-xs">
                    {count(end)} {end}
                  </span>
                )
            )}
          </>
        )}
        <Fold open={open} />
      </button>
      {open && (
        <div className="steps">
          {rows.map((row, i) => (
            <RowView
              key={row.key}
              row={row}
              // Lines without gaps; an opened thought keeps a little.
              className={cn(
                row.kind === 'thinking' && i > 0 && 'mt-0.5',
                row.key === shown.item && 'found-here'
              )}
              {...place}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function AssistantMessage({
  row,
  foundHere,
  unread,
  onToggleUnread,
}: {
  row: RowOf<'text'>;
  foundHere?: boolean;
  unread?: boolean;
  onToggleUnread?: (nextUnread: boolean) => void;
}) {
  const { item } = row;
  const text = item.content.text;
  const live = item.state === 'open';
  const at = row.at ?? item.createdAt;
  const [ctxAt, setCtxAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <div
      className="group relative hover:z-10 focus-within:z-10"
      data-agent-message=""
      onContextMenu={(e) => {
        if (window.getSelection()?.toString()) return;
        if (live || (!text.trim() && !onToggleUnread)) return;
        e.preventDefault();
        setCtxAt(contextPoint(e));
      }}
    >
      <PointMenu at={ctxAt} onClose={() => setCtxAt(null)}>
        {text.trim() && (
          <MenuItem
            icon={Copy}
            onSelect={() => void navigator.clipboard.writeText(text)}
          >
            Copy reply
          </MenuItem>
        )}
        {onToggleUnread && (
          <MenuItem
            icon={unread ? CheckCheck : MailOpen}
            onSelect={() => onToggleUnread(!unread)}
          >
            {unread ? 'Mark read' : 'Mark unread'}
          </MenuItem>
        )}
      </PointMenu>
      <div data-key={row.key} className={foundHere ? 'found-here' : undefined}>
        <MarkdownRenderer
          className="md"
          content={text}
          parts={FILES}
          math
          data-pictures=""
          data-live={live || undefined}
        />
      </div>
      {!live && text.trim() && (
        <div
          className="meta pointer-events-none mt-0.5 h-[22px] opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
          data-agent-controls=""
        >
          <CopyButton text={text} label="Copy reply" className="-ml-1" />
          {onToggleUnread && (
            <button
              type="button"
              className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label={unread ? 'Mark read' : 'Mark unread'}
              data-tip={unread ? 'Mark read' : 'Mark unread'}
              onClick={() => onToggleUnread(!unread)}
            >
              {unread ? (
                <CheckCheck size={13} strokeWidth={1.75} />
              ) : (
                <MailOpen size={13} strokeWidth={1.75} />
              )}
            </button>
          )}
          <span data-tip={new Date(at).toLocaleString(window.desktop.locale)}>
            {clock(at)}
          </span>
        </div>
      )}
    </div>
  );
}

function RowBody(props: { row: Row; foundHere?: boolean } & Place) {
  const { row, client, foundHere } = props;
  switch (row.kind) {
    case 'user':
      return <UserMessage {...props} row={row} />;
    case 'turn':
      return <TurnLine row={row} />;
    case 'text':
      return (
        <AssistantMessage
          row={row}
          foundHere={foundHere}
          unread={props.unread}
          onToggleUnread={props.onToggleUnread}
        />
      );
    case 'thinking':
      return <Thinking row={row} />;
    case 'tool':
      return <ToolLine {...props} row={row} />;
    case 'steps':
      return <StepsLine {...props} row={row} />;
    case 'helper':
      return <Helper {...props} row={row} />;
    case 'thread':
      return <OtherThread {...props} row={row} />;
    case 'visual':
      return <VisualRow {...props} row={row} />;
    case 'mcp_app':
      return <McpAppRow {...props} row={row} />;
    case 'images':
      return <ViewedImages {...props} row={row} />;
    case 'ask':
      return <AskCard row={row} />;
    case 'approval':
      return <OldApproval row={row} />;
    case 'question':
      return <Answered row={row} />;
    case 'notice':
      return <p className="notice">{noticeText(row.text, row.at)}</p>;
    case 'start':
      return <StartBox text={row.text} />;
    case 'model':
      return (
        <p className="notice">
          Model changed to{' '}
          {modelName(
            client.machine?.agents.flatMap((a) => a.models) ?? [],
            row.model
          )}
        </p>
      );
    case 'error':
      return <Problem text={row.item.content.text} />;
  }
}

/** The parts of what a thread of an agent started with, and their lines. */
export const startParts = (text: string) =>
  text
    .split(/^# /m)
    .filter((part) => part.trim())
    .map((part) => {
      const [title = '', ...rest] = part.split('\n');
      const lines = rest.filter((l) => l.trim()).length;
      return { title: title.replace(/:.*$/, ''), lines };
    });

/** Folded: what the agent knew when this thread started. */
function StartBox({ text }: { text: string }) {
  const parts = startParts(text);
  return (
    <details className="start-box">
      <summary>
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-foreground">
            This thread started with
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {parts
              .map(
                (p) =>
                  `${p.title} · ${p.lines} ${p.lines === 1 ? 'line' : 'lines'}`
              )
              .join(' · ')}
          </span>
        </span>
        <ChevronRight
          size={14}
          strokeWidth={1.75}
          className="start-box-chev shrink-0 text-muted-foreground transition-transform"
        />
      </summary>
      <div className="mt-2 whitespace-pre-wrap border-t pt-2">{text}</div>
    </details>
  );
}

const RowView = memo(
  function RowView({
    className,
    ...props
  }: { row: Row; className: string; foundHere?: boolean } & Place) {
    const { row } = props;
    return (
      <div
        data-key={row.key}
        data-sent={row.kind === 'user' ? '' : undefined}
        className={cn('flex flex-col', className)}
      >
        <Safe
          of={row}
          instead={<p className="notice">This could not be shown.</p>}
        >
          <RowBody {...props} />
        </Safe>
      </div>
    );
  },
  (a, b) =>
    a.className === b.className &&
    a.foundHere === b.foundHere &&
    a.client === b.client &&
    a.folder === b.folder &&
    sameRow(a.row, b.row)
);

/** Items are replaced when they change, so the same ones look the same. */
const sameRow = (a: Row, b: Row): boolean =>
  a.kind === 'steps' && b.kind === 'steps'
    ? a.live === b.live &&
      a.rows.length === b.rows.length &&
      a.rows.every((row, i) => sameRow(row, b.rows[i]!))
    : a.kind === 'images' && b.kind === 'images'
      ? a.key === b.key &&
        a.items.length === b.items.length &&
        a.items.every((item, i) => item === b.items[i])
      : Object.entries(a).every(
          ([key, value]) => value === b[key as keyof Row]
        ) && Object.keys(a).length === Object.keys(b).length;

/**
 * Marks the words of Find in its place, and moves them into view: also inside
 * a box that scrolls on its own, such as a long result.
 */
function useMarks(found: FindPlace | undefined, version: number) {
  const moved = useRef<string | null>(null);
  useEffect(() => {
    const highlights = CSS.highlights;
    if (!found) {
      moved.current = null;
      highlights.delete('find');
      return;
    }
    // The innermost: a line of steps has the key of its first step.
    const place = [
      ...document.querySelectorAll<HTMLElement>(
        `[role="log"] [data-key="${CSS.escape(found.item)}"]`
      ),
    ]
      .filter((el) => el.offsetParent)
      .at(-1);
    if (!place) return;
    const ranges = marked(place, fold(found.words.trim()));
    highlights.set('find', new Highlight(...ranges));
    const now = `${found.item} ${found.words}`;
    if (moved.current === now) return;
    if (ranges[0]) {
      moved.current = now;
      reveal(ranges[0]);
    } else if (moved.current !== `${now} row`) {
      // Its words come with the rest of a long result.
      moved.current = `${now} row`;
      place.scrollIntoView({ block: 'center' });
    }
  });
  useEffect(() => () => void CSS.highlights.delete('find'), []);
  void version;
}

/** Where the folded words stand in the text of an element. */
function marked(element: Element, words: string): Range[] {
  if (!words) return [];
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest('[data-agent-controls], .meta')) continue;
    nodes.push(node);
  }
  const starts: number[] = [];
  let text = '';
  for (const node of nodes) {
    starts.push(text.length);
    text += fold(node.data);
  }
  const at = (index: number) => {
    let i = starts.length - 1;
    while (i > 0 && starts[i]! > index) i--;
    return [nodes[i]!, Math.min(index - starts[i]!, nodes[i]!.length)] as const;
  };
  const ranges: Range[] = [];
  for (
    let i = text.indexOf(words);
    i >= 0;
    i = text.indexOf(words, i + words.length)
  ) {
    const range = new Range();
    range.setStart(...at(i));
    // The end belongs to the node where the last character is.
    const [node, offset] = at(i + words.length - 1);
    range.setEnd(node, offset + 1);
    ranges.push(range);
  }
  return ranges;
}

/** Into the middle of each box that scrolls, from the inside out. */
function reveal(range: Range) {
  for (
    let box = range.startContainer.parentElement;
    box;
    box = box.parentElement
  ) {
    if (box.scrollHeight <= box.clientHeight + 1) continue;
    if (!/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
    const r = range.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    box.scrollTop += r.top - b.top - (b.height - r.height) / 2;
  }
}

const NO_ASKING: Asking = {};

/** Above what came since the person last read the thread. */
export function NewLine({ unreadCount }: { unreadCount?: number } = {}) {
  return (
    <div
      role="separator"
      aria-label="New"
      className="new-line"
      data-unread={unreadCount && unreadCount > 0 ? 'true' : undefined}
      data-unread-count={
        unreadCount && unreadCount > 0 ? unreadCount : undefined
      }
    >
      New
    </div>
  );
}

/** How many rows are added at once, and how many are drawn at most. */
const STEP = 100;
const MOST = 400;

export function Timeline({
  items,
  within,
  from,
  follow,
  goTo,
  found,
  asking,
  since,
  ...place
}: {
  items: Items;
  /**
   * The thread was not read when it opened: a "New" line stands above what
   * came after this time, and it opens there. Null: read before it was kept.
   */
  since?: number | null;
  /** The question to you that waits, in a thread of an agent. */
  asking?: Asking;
  /** Only what the helper behind this tool call did. */
  within?: string;
  /** The title of the thread that gave the helper its task. */
  from?: string;
  follow: number;
  /** The message that a search found. */
  goTo?: string;
  /** The place that Find shows. */
  found?: FindPlace;
} & Place) {
  const version = useSignal(items.changed);
  const rows = useMemo(
    () => toLines(toRows(items.items.values(), within)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the map changes in place
    [items, version, within]
  );
  const task = within
    ? [...items.items.values()].find(
        (i) => isKind(i, 'tool') && i.content.callId === within
      )
    : undefined;
  useWhole(place.client, task, true);
  const opened = useRef(new Map<string, boolean>()).current;

  // Only the rows near the window are drawn. Null is the end: `from` null
  // the last rows, `to` null all to the end.
  const [part, setPart] = useState<{
    from: number | null;
    to: number | null;
  }>({ from: null, to: null });
  const last = (from: number | null) => from ?? Math.max(0, rows.length - STEP);
  const [followed, setFollowed] = useState(follow);
  if (followed !== follow) {
    // A sent message: back to the end.
    setFollowed(follow);
    setPart({ from: null, to: null });
  }
  // A place of Find may be a step inside a line of steps or a viewed-image strip.
  const line = found
    ? rows.find(
        (row) =>
          row.key === found.item ||
          (row.kind === 'steps' &&
            row.rows.some((r) => r.key === found.item)) ||
          (row.kind === 'images' &&
            (row.items.some((it) => it.id === found.item) ||
              Boolean(row.aliasOf?.[found.item])))
      )
    : undefined;
  const resolvedFound =
    found && line?.kind === 'images' && line.aliasOf?.[found.item]
      ? { ...found, item: line.aliasOf[found.item]! }
      : found;
  // The "New" line is placed once, when the timeline has come, and stays.
  const [fresh, setFresh] = useState<string | null | undefined>(undefined);
  if (fresh === undefined && since !== undefined && rows.length > 0)
    setFresh(newFrom(rows, since));
  const [caughtUp, setCaughtUp] = useState(false);
  const [jumpFresh, setJumpFresh] = useState(false);
  // It is where the thread opens, once; later only Find and search move it.
  const shownNew = useRef(false);
  const target = resolvedFound
    ? line?.key
    : jumpFresh && fresh
      ? fresh
      : (goTo ?? (shownNew.current ? undefined : (fresh ?? undefined)));
  const shown = useMemo(
    () => ({
      keys: new Set(
        resolvedFound && line
          ? [
              resolvedFound.item,
              ...(line.kind === 'steps' ? [`${line.key}:steps`] : []),
              ...(line.kind === 'images' ? [`${line.key}:images`] : []),
            ]
          : []
      ),
      item: resolvedFound?.item ?? null,
    }),
    [resolvedFound, line?.key, line?.kind] // eslint-disable-line react-hooks/exhaustive-deps -- the line by its key
  );
  const at = target ? rows.findIndex((row) => row.key === target) : -1;
  const [placed, setPlaced] = useState<string>();
  if (at >= 0 && placed !== target) {
    // A found row is drawn with what stands around it.
    setPlaced(target);
    if (at < last(part.from) || at >= (part.to ?? rows.length))
      setPart({
        from: Math.max(0, at - STEP / 2),
        to: at + STEP / 2 >= rows.length ? null : at + STEP / 2,
      });
  }
  const start = Math.min(last(part.from), Math.max(0, rows.length - 1));
  const stop = part.to ?? rows.length;
  const onNear = (side: 'top' | 'bottom' | 'end') =>
    setPart((now) => {
      const from = last(now.from);
      const end = now.to ?? rows.length;
      if (side === 'top') {
        if (from === 0) return now;
        const first = Math.max(0, from - STEP);
        return { from: first, to: end - first > MOST ? end - STEP : now.to };
      }
      if (side === 'end')
        // It follows, and lets go of what is far above.
        return now.to === null && end - from > MOST
          ? { from: end - MOST + STEP, to: null }
          : now;
      if (now.to === null) return now;
      const to = now.to + STEP >= rows.length ? null : now.to + STEP;
      const first = (to ?? rows.length) - from > MOST ? from + STEP : from;
      return { from: first, to };
    });
  const onEnd = () => setPart({ from: null, to: null });
  const onStart = useCallback(
    () => setPart({ from: 0, to: rows.length > MOST ? MOST - STEP : null }),
    [rows.length]
  );
  const drawn = rows.slice(start, stop);
  const freshIndex = fresh ? rows.findIndex((row) => row.key === fresh) : -1;
  const freshUnreadCount =
    freshIndex >= 0 && !caughtUp
      ? Math.max(
          1,
          rows.slice(freshIndex).filter((row) => row.kind !== 'steps').length
        )
      : 0;
  const freshAboveWindow =
    freshUnreadCount > 0 && freshIndex < start ? freshUnreadCount : 0;
  const freshBelowWindow =
    freshUnreadCount > 0 && freshIndex >= stop ? freshUnreadCount : 0;
  useMarks(resolvedFound, version);
  useEffect(() => {
    if (fresh && drawn.some((row) => row.key === fresh)) {
      shownNew.current = true;
      if (jumpFresh) setJumpFresh(false);
    }
  });

  return (
    <Log
      follow={follow}
      goTo={drawn.some((row) => row.key === target) ? target : undefined}
      atEnd={stop === rows.length}
      unreadSignature={
        fresh && freshUnreadCount > 0 ? `${fresh}:${freshUnreadCount}` : ''
      }
      unreadExtraAbove={freshAboveWindow}
      unreadExtraBelow={freshBelowWindow}
      onJumpUnreadOutside={() => {
        if (!fresh) return;
        setJumpFresh(true);
        setPart({ from: null, to: null });
      }}
      onReachedBottom={() => {
        if (fresh && shownNew.current && !caughtUp) setCaughtUp(true);
      }}
      onNear={onNear}
      onEnd={onEnd}
      onStart={onStart}
    >
      <Opened.Provider value={opened}>
        <AskingContext.Provider value={asking ?? NO_ASKING}>
          <Shown.Provider value={shown}>
            {isKind(task, 'tool') &&
              typeof task.content.input.prompt === 'string' && (
                <div className="card whitespace-pre-wrap px-3.5 py-2.5 text-[13px] leading-5">
                  <p className="mb-0.5 text-xs text-muted-foreground">
                    Task from {from}
                  </p>
                  {task.content.input.prompt}
                </div>
              )}
            {drawn.map((row, i) => (
              <Fragment key={row.key}>
                {row.key === fresh && (
                  <NewLine
                    unreadCount={freshUnreadCount > 0 ? freshUnreadCount : 0}
                  />
                )}
                <RowView
                  row={row}
                  foundHere={row.key === found?.item}
                  className={cn(
                    spacing(row, rows[start + i - 1]),
                    row.key === goTo && 'found',
                    row.key === found?.item &&
                      row.kind !== 'steps' &&
                      row.kind !== 'images' &&
                      row.kind !== 'text' &&
                      'found-here'
                  )}
                  {...place}
                />
              </Fragment>
            ))}
          </Shown.Provider>
        </AskingContext.Provider>
      </Opened.Provider>
    </Log>
  );
}
