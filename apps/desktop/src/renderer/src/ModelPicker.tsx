import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { fold, type AgentInfo, type AgentKind } from '@agent-kit/protocol';
import { cn, Popover } from '@agent-kit/ui';
import { Check, Search, Star } from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import { useStored } from './hooks.ts';
import type { PickerProps } from './Pickers.tsx';
import { Pick, WithCode } from './ui.tsx';
import {
  agentName,
  agentState,
  effortName,
  modelName,
  mostUsed,
} from './words.ts';

const isDefault = (id: string | null) => !id || id === 'default';
const same = (a: string | null, b: string | null) =>
  a === b || (isDefault(a) && isDefault(b));

/** Agents name their newest models first, and Claude has a dozen older ones. */
const FIRST = 6;

interface Line {
  agent: AgentInfo;
  id: string | null;
  name: string;
}
const keyOf = ({ agent, id }: Line) => `${agent.kind}/${id ?? 'default'}`;

const linesOf = (agent: AgentInfo): Line[] =>
  agent.problem
    ? []
    : [
        { agent, id: null, name: 'Default model' },
        ...agent.models
          .filter((m) => !isDefault(m.id))
          .map(({ id, name }) => ({ agent, id, name })),
      ];

/** Up and down within a column, left and right between the columns. */
function moveFocus(e: KeyboardEvent<HTMLElement>) {
  const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 }[
    e.key
  ];
  if (!step) return;
  const at = document.activeElement as HTMLElement;
  const typing = at instanceof HTMLInputElement;
  const sideways = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
  if (typing && sideways) return;
  e.preventDefault();
  const columns = [...e.currentTarget.querySelectorAll('[data-column]')].map(
    (column) => [...column.querySelectorAll<HTMLElement>('[data-stop]')]
  );
  const here = columns.findIndex((column) => column.includes(at));
  const column = columns[here] ?? [];
  if (sideways) {
    const next = columns[here + step];
    (next?.find((el) => el.ariaChecked === 'true') ?? next?.[0])?.focus();
  } else column[column.indexOf(at) + step]?.focus();
}

function Row({
  on,
  children,
  onClick,
}: {
  on: boolean;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      data-stop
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
 * people often choose more than one of them.
 */
export function ModelPicker({
  agents,
  agent,
  value,
  onChange,
  onAgent,
  disabled,
  side = 'top',
  align = 'end',
}: PickerProps & {
  /** A thread keeps its agent, so there it is the only one. */
  agents: AgentInfo[];
  onAgent?: (kind: AgentKind, model: string | null) => void;
  align?: 'start' | 'end';
}) {
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<AgentKind | 'stars' | null>(null);
  const [more, setMore] = useState(false);
  const [stars, setStars] = useStored<string[]>('favourite-models', []);

  const models = agent?.models ?? [];
  const chosen = models.find((m) => same(m.id, value.model));
  const efforts = (chosen ?? models[0])?.efforts ?? [];
  const name =
    isDefault(value.model) && agent
      ? `${agentName(agent.kind)} default`
      : modelName(models, value.model);

  const words = fold(query.trim());
  const all = agents.flatMap(linesOf);
  const shownTab = tab ?? agent?.kind;
  const shownAgent = agents.find((a) => a.kind === shownTab);
  const lines = words
    ? all.filter((l) =>
        fold(`${agentName(l.agent.kind)} ${l.name}`).includes(words)
      )
    : shownTab === 'stars'
      ? all.filter((l) => stars.includes(keyOf(l)))
      : shownAgent
        ? linesOf(shownAgent)
        : [];
  const shorter = !words && !more && shownAgent && lines.length > FIRST + 1;
  const shown = shorter
    ? lines.filter(
        (l, i) =>
          i < FIRST || (l.agent.kind === agent?.kind && same(l.id, value.model))
      )
    : lines;
  const nothing = words
    ? 'No model has this name.'
    : shownTab === 'stars'
      ? 'Press the star beside a model to keep it here.'
      : (shownAgent?.problem ?? '');

  const choose = ({ agent: { kind, models }, id }: Line) => {
    setTab(shownTab === 'stars' ? 'stars' : kind);
    if (kind !== agent?.kind) return onAgent?.(kind, id);
    const next = models.find((m) => same(m.id, id)) ?? models[0];
    const keeps = !value.effort || next?.efforts.includes(value.effort);
    onChange({ model: id, ...(!keeps && { effort: null }) });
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
      onOpenChange={() => {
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
          <b>{name}</b>
          {value.effort && effortName(value.effort)}
        </Pick>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          aria-label="Model and effort"
          className="model-picker"
          onKeyDown={moveFocus}
        >
          {agents.length > 1 && (
            <div className="rail" data-column>
              <button
                {...tabProps('stars')}
                aria-label="Favourites"
                title="Favourites"
              >
                <Star size={16} strokeWidth={1.75} />
              </button>
              <hr className="w-5" />
              {agents.map((each) => (
                <button
                  key={each.kind}
                  {...tabProps(each.kind)}
                  data-off={each.problem ? true : undefined}
                  aria-label={agentName(each.kind)}
                  title={agentName(each.kind)}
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
                  if (e.key === 'Enter' && words && lines[0]) choose(lines[0]);
                }}
              />
            </label>
            <div
              role="radiogroup"
              aria-label="Models"
              className="min-h-0 flex-1 overflow-y-auto p-1.5"
            >
              {shown.map((line) => {
                const key = keyOf(line);
                const on =
                  line.agent.kind === agent?.kind && same(line.id, value.model);
                return (
                  <div key={key} className="group relative">
                    <Row on={on} onClick={() => choose(line)}>
                      <AgentIcon kind={line.agent.kind} />
                      <span className="min-w-0 truncate">{line.name}</span>
                    </Row>
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-pressed={stars.includes(key)}
                      aria-label={`Favourite: ${line.name}`}
                      title={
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
                  className="menu-line text-muted-foreground"
                  onClick={() => setMore(true)}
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
            {shownAgent && !words && !shownAgent.problem && (
              <p className="truncate border-t px-3.5 py-2 text-xs text-muted-foreground">
                {[agentState(shownAgent), mostUsed(shownAgent.windows)]
                  .filter(Boolean)
                  .join(' · ')}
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
                    onClick={() => onChange({ effort })}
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
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
