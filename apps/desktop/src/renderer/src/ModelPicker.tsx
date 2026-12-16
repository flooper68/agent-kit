import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { fold, type AgentInfo, type AgentKind } from '@agent-kit/protocol';
import { cn, Popover } from '@agent-kit/ui';
import { Check, ChevronRight, Search, Star, Zap } from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import { isDefault, sameModel } from './choices.ts';
import { useStored } from './hooks.ts';
import type { PickerProps } from './Pickers.tsx';
import { Pick, Toggle, WithCode } from './ui.tsx';
import {
  agentName,
  agentState,
  capital,
  effortName,
  modelName,
  mostUsed,
} from './words.ts';
import { useWorld } from './world.ts';

/** Agents name their newest models first, and Claude has a dozen older ones. */
const FIRST = 6;

interface Line {
  agent: AgentInfo;
  id: string | null;
  name: string;
}
const keyOf = ({ agent, id }: Line) => `${agent.kind}/${id ?? 'default'}`;

const linesOf = (
  agent: AgentInfo,
  { problem, models }: AgentInfo = agent
): Line[] =>
  problem
    ? []
    : [
        { agent, id: null, name: 'Default model' },
        ...models
          .filter((m) => !isDefault(m.id))
          .map(({ id, name }) => ({ agent, id, name })),
      ];

/** Up and down within a column, left and right between the columns. */
function moveFocus(e: KeyboardEvent<HTMLElement>) {
  const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 }[
    e.key
  ];
  if (!step) return;
  const focused = document.activeElement as HTMLElement;
  // A star counts as the line it is in.
  const at =
    focused.closest('[data-line]')?.querySelector<HTMLElement>('[data-stop]') ??
    focused;
  const sideways = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
  // In a word that is typed, these move the cursor.
  if (sideways && at instanceof HTMLInputElement && at.value) return;
  e.preventDefault();
  const columns = [...e.currentTarget.querySelectorAll('[data-column]')].map(
    (column) => [...column.querySelectorAll<HTMLElement>('[data-stop]')]
  );
  const here = columns.findIndex((column) => column.includes(at));
  const column = columns[here] ?? [];
  if (sideways) {
    const next = columns[here + step];
    const chosen = next?.find(
      (el) => el.ariaChecked === 'true' || el.ariaPressed === 'true'
    );
    (chosen ?? next?.[0])?.focus();
  } else column[column.indexOf(at) + step]?.focus();
}

function Row({
  on,
  next,
  children,
  onClick,
}: {
  on: boolean;
  /** Enter in the search takes this one. */
  next?: boolean;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      data-stop
      data-next={next || undefined}
      className="menu-line"
      onClick={onClick}
    >
      {children}
      {on && <Check size={14} strokeWidth={2} aria-hidden />}
    </button>
  );
}

/**
 * The agent, its model and the effort in one panel. It stays open, because
 * people often choose more than one of them; in a form (`done`) it closes
 * when the effort is chosen, the last of them, so that it frees the fields below.
 */
export function ModelPicker({
  agents,
  agent,
  value,
  onChange,
  onAgent,
  onOpen,
  disabled,
  side = 'top',
  working,
  conversation,
  own,
  locked,
  done,
}: PickerProps & {
  /** In a form: closes after the effort, or a model with one effort only. */
  done?: boolean;
  /** In a thread: the agent that works there now. */
  own?: AgentKind;
  /** Why another agent cannot take over now. */
  locked?: ((kind: AgentKind) => string) | null;
  /** The thread has one already, which Claude reads again at the other speed. */
  conversation?: boolean;
  agents: AgentInfo[];
  onAgent?: (kind: AgentKind, model: string | null) => void;
  /** Time to ask the agents what they have now. */
  onOpen: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<AgentKind | 'stars' | null>(null);
  const [more, setMore] = useState(false);
  /** As they were when the panel opened, so that no line moves under the pointer. */
  const [held, setHeld] = useState<AgentInfo[]>([]);
  const [stars, setStars] = useStored<string[]>('favourite-models', []);

  const models = agent?.models ?? [];
  const chosen = models.find((m) => sameModel(m.id, value.model));
  const efforts = (chosen ?? models[0])?.efforts ?? [];
  const fast = (chosen ?? models[0])?.fast;
  const name =
    isDefault(value.model) && agent
      ? `${agentName(agent.kind)} default`
      : modelName(models, value.model);

  const words = fold(query.trim());
  const nowOf = (agent: AgentInfo) =>
    linesOf(
      agent,
      held.find((a) => a.kind === agent.kind && !a.problem)
    );
  const shut = (kind: AgentKind) => Boolean(own && locked && kind !== own);
  const all = agents.filter((a) => !shut(a.kind)).flatMap(nowOf);
  const shownTab = tab ?? agent?.kind;
  const shownAgent = agents.find((a) => a.kind === shownTab);
  const other = own && !words && shownAgent && shownAgent.kind !== own;
  const lines = words
    ? all.filter((l) =>
        fold(`${agentName(l.agent.kind)} ${l.name}`).includes(words)
      )
    : shownTab === 'stars'
      ? all.filter((l) => stars.includes(keyOf(l)))
      : shownAgent && !shut(shownAgent.kind)
        ? nowOf(shownAgent)
        : [];
  const shorter = !words && !more && shownAgent && lines.length > FIRST + 1;
  const shown = shorter
    ? lines.filter(
        (l, i) =>
          i < FIRST ||
          (l.agent.kind === agent?.kind && sameModel(l.id, value.model))
      )
    : lines;
  const nothing = words
    ? 'No model has this name.'
    : shownTab === 'stars'
      ? 'Press the star beside a model to keep it here.'
      : shownAgent && shut(shownAgent.kind)
        ? locked!(shownAgent.kind)
        : (shownAgent?.problem ?? '');

  const usage = mostUsed(shownAgent?.windows);
  const { openLimits } = useWorld();
  const choose = ({ agent: { kind, models }, id }: Line) => {
    setTab(shownTab === 'stars' ? 'stars' : kind);
    if (kind !== agent?.kind) return onAgent?.(kind, id);
    const next = models.find((m) => sameModel(m.id, id)) ?? models[0];
    const keeps = !value.effort || next?.efforts.includes(value.effort);
    if (done && !next?.efforts.length) setOpen(false);
    onChange({
      model: id,
      ...(!keeps && { effort: null }),
      // A model without it turns it off.
      ...(value.fast && !next?.fast && { fast: false }),
    });
  };
  /** The button goes away, so the first new line gets the focus. */
  const showMore = (lines: HTMLElement) => {
    flushSync(() => setMore(true));
    lines.querySelectorAll<HTMLElement>('[role="radio"]')[FIRST]?.focus();
  };
  const star = (line: Line) => {
    const key = keyOf(line);
    setStars(
      stars.includes(key) ? stars.filter((s) => s !== key) : [...stars, key]
    );
  };
  const tabProps = (id: AgentKind | 'stars') => ({
    type: 'button' as const,
    'data-stop': true,
    'aria-pressed': !words && shownTab === id,
    className: 'rail-button',
    onClick: () => {
      setTab(id);
      setMore(false);
      setQuery('');
    },
  });

  return (
    <Popover.Root
      modal
      open={open}
      onOpenChange={(open) => {
        setOpen(open);
        if (open) onOpen();
        setHeld(open ? agents : []);
        setTab(null);
        setMore(false);
        setQuery('');
      }}
    >
      <Popover.Trigger asChild>
        <Pick
          aria-label="Model"
          disabled={disabled || !agent}
          className="min-w-0 max-w-[280px]"
        >
          {agent && <AgentIcon kind={agent.kind} />}
          {value.fast && fast && (
            <Zap
              size={12}
              strokeWidth={1.75}
              fill="currentColor"
              aria-label="Fast"
              data-tip="Fast"
              className="shrink-0"
            />
          )}
          <b>{name}</b>
          {value.effort && effortName(value.effort)}
        </Pick>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side={side}
          align="end"
          sideOffset={6}
          collisionPadding={8}
          aria-label="Model and effort"
          className="model-picker"
          onKeyDown={moveFocus}
        >
          <div className="flex min-h-0 flex-1">
            {agents.length > 1 && (
              <div className="rail" data-column>
                <button
                  {...tabProps('stars')}
                  aria-label="Favourites"
                  data-tip="Favourites"
                >
                  <Star size={16} strokeWidth={1.75} />
                </button>
                <hr className="w-5" />
                {agents.map((each) => (
                  <button
                    key={each.kind}
                    {...tabProps(each.kind)}
                    data-off={
                      each.problem || shut(each.kind) ? true : undefined
                    }
                    aria-label={agentName(each.kind)}
                    data-tip={agentName(each.kind)}
                  >
                    <AgentIcon kind={each.kind} size={18} />
                  </button>
                ))}
              </div>
            )}
            <div className="flex min-w-0 flex-1 flex-col" data-column>
              <label className="picker-head">
                <Search
                  size={14}
                  strokeWidth={1.75}
                  className="text-muted-foreground"
                />
                <input
                  autoFocus
                  data-stop
                  value={query}
                  aria-label="Search models"
                  placeholder="Search models…"
                  className="min-w-0 flex-1 bg-transparent placeholder:text-muted-foreground"
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && words && lines[0])
                      choose(lines[0]);
                  }}
                />
              </label>
              <div
                role="radiogroup"
                aria-label="Models"
                className="min-h-0 flex-1 overflow-y-auto p-1.5"
              >
                {shown.map((line, i) => {
                  const key = keyOf(line);
                  const on =
                    line.agent.kind === agent?.kind &&
                    sameModel(line.id, value.model);
                  return (
                    <div key={key} data-line className="group relative">
                      <Row
                        on={on}
                        next={Boolean(words) && i === 0}
                        onClick={() => choose(line)}
                      >
                        <AgentIcon kind={line.agent.kind} />
                        <span className="min-w-0 truncate">{line.name}</span>
                      </Row>
                      <button
                        type="button"
                        aria-pressed={stars.includes(key)}
                        aria-label={`Favourite: ${line.name}`}
                        data-tip={
                          stars.includes(key)
                            ? 'Remove from favourites'
                            : 'Add to favourites'
                        }
                        className={cn(
                          'icon-button absolute right-1 top-[3px] h-6 w-6 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
                          stars.includes(key) && 'opacity-100'
                        )}
                        onClick={() => star(line)}
                      >
                        <Star
                          size={13}
                          strokeWidth={1.75}
                          fill={stars.includes(key) ? 'currentColor' : 'none'}
                        />
                      </button>
                    </div>
                  );
                })}
                {shorter && (
                  <button
                    type="button"
                    data-stop
                    className="menu-line menu-more"
                    onClick={(e) => showMore(e.currentTarget.parentElement!)}
                  >
                    Show more
                  </button>
                )}
                {!lines.length && (
                  <p className="px-2 py-1.5 text-muted-foreground">
                    <WithCode text={nothing} />
                  </p>
                )}
              </div>
              {other && lines.length > 0 && (
                <p className="shrink-0 border-t px-3.5 py-2 text-xs text-muted-foreground">
                  {agentName(shownAgent.kind)} gets the messages of this thread,
                  not {agentName(own)}’s thoughts and commands.
                </p>
              )}
              {working && !other && (
                <p className="shrink-0 border-t px-3.5 py-2 text-xs text-muted-foreground">
                  Counts from the next turn at the latest.
                </p>
              )}
              {shownAgent && !words && lines.length > 0 && usage && (
                <Popover.Close
                  data-tip="Open Usage, Limits"
                  className="flex shrink-0 items-center gap-2 border-t px-3.5 py-2 text-left text-xs text-muted-foreground hover:text-foreground"
                  onClick={openLimits}
                >
                  <span className="flex-1 truncate">
                    {shownAgent.plan && `${capital(shownAgent.plan)} plan · `}
                    <span className={cn(usage.high && 'text-warning-text')}>
                      {usage.text}
                    </span>
                  </span>
                  <ChevronRight size={13} strokeWidth={1.75} />
                </Popover.Close>
              )}
              {shownAgent && !words && lines.length > 0 && !usage && (
                <p className="shrink-0 truncate border-t px-3.5 py-2 text-xs text-muted-foreground">
                  {agentState(shownAgent)}
                </p>
              )}
            </div>
            <div
              className="flex w-[164px] shrink-0 flex-col border-l"
              data-column
            >
              <div className="picker-head justify-between text-muted-foreground">
                <span>Effort</span>
                <span className="truncate text-xs">{name}</span>
              </div>
              <div
                role="radiogroup"
                aria-label="Effort"
                className="min-h-0 flex-1 overflow-y-auto p-1.5"
              >
                {efforts.length ? (
                  [null, ...efforts].map((effort) => (
                    <Row
                      key={effort ?? 'default'}
                      on={effort === value.effort}
                      onClick={() => {
                        onChange({ effort });
                        if (done) setOpen(false);
                      }}
                    >
                      <span className="flex-1">{effortName(effort)}</span>
                    </Row>
                  ))
                ) : (
                  <p className="px-2 py-1.5 text-muted-foreground">
                    This model has one effort only.
                  </p>
                )}
              </div>
            </div>
          </div>
          {fast && agent && (
            <div
              className="flex shrink-0 items-center gap-3 border-t py-2.5 pl-3.5 pr-3"
              data-column
            >
              <Zap
                size={14}
                strokeWidth={1.75}
                className="shrink-0 self-start mt-0.5 text-muted-foreground"
              />
              <p id="fast-words" className="min-w-0 flex-1 text-xs">
                <span className="text-[13px] font-medium">Fast</span>{' '}
                <span className="text-[13px] text-muted-foreground">
                  {name}
                </span>
                <br />
                {fast}
                {agent.kind === 'claude' &&
                  conversation &&
                  ' The conversation so far is paid again.'}
              </p>
              <Toggle
                on={Boolean(value.fast)}
                label="Fast"
                aria-describedby="fast-words"
                data-stop
                onClick={() => onChange({ fast: !value.fast })}
              />
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
