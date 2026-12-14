import type { AgentKind, UsageWindow } from '@agent-kit/protocol';
import { AgentIcon } from './AgentIcon.tsx';
import type { Client, Reported } from './client.ts';
import { paceOf } from './pace.ts';
import { Button } from './ui.tsx';
import {
  agentName,
  capital,
  count,
  dayAndTime,
  listOf,
  soon,
} from './words.ts';

// How much of each subscription is used, as its program says it.

/** `at 18:40`, `Thu 09:00` */
const when = (time: number, now: number) => {
  const text = soon(time, now);
  return text.includes(' ') ? text : `at ${text}`;
};

function Row({
  window,
  waiting,
  now,
  onAlone,
}: {
  window: UsageWindow;
  /** Threads that go on by themselves when it is free again. */
  waiting: number;
  now: number;
  onAlone: () => void;
}) {
  const { name, resetsAt } = window;
  const percent = Math.round(window.percent);
  // What was used before the reset says nothing about now.
  const over = resetsAt !== null && resetsAt <= now;
  const full = !over && percent >= 100;
  const high = !over && !full && percent >= 80;
  const { even, warning } = paceOf(window, now);
  return (
    <div className="limit">
      <span className="truncate" title={name}>
        {name}
      </span>
      <span
        role="meter"
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={over ? undefined : Math.min(100, percent)}
        aria-valuetext={over ? 'Not known' : undefined}
        data-full={full || undefined}
        data-high={high || undefined}
      >
        {!over && <i style={{ width: `${Math.min(100, percent)}%` }} />}
        {even !== null && !full && (
          <u
            style={{ left: `${even}%` }}
            title={`Even use would be ${Math.round(even)}% now`}
          />
        )}
      </span>
      <span
        className={`text-right tabular-nums ${full ? 'font-medium text-destructive-text' : high ? 'font-medium text-warning-text' : over ? 'text-muted-foreground' : ''}`}
      >
        {over ? 'Not known' : full ? 'Used up' : `${percent}% used`}
      </span>
      <span
        className="truncate text-right tabular-nums text-muted-foreground"
        title={resetsAt ? capital(dayAndTime(resetsAt, now)) : undefined}
      >
        {resetsAt &&
          `${over ? 'Was reset' : full ? 'Free' : 'Resets'} ${when(resetsAt, now)}`}
      </span>
      {warning && !full && <p className="text-warning-text">{warning}</p>}
      {full && waiting > 0 && (
        <p className="text-muted-foreground">
          {count(waiting, 'thread')}{' '}
          {waiting > 1
            ? 'wait for it and continue'
            : 'waits for it and continues'}{' '}
          then.{' '}
          <button type="button" className="text-link" onClick={onAlone}>
            Change
          </button>
        </p>
      )}
    </div>
  );
}

const waitingOn = (client: Client, kind: AgentKind) =>
  [...client.threads.values()].filter(
    ({ agent, archived, limit, schedules }) =>
      agent === kind && !archived && limit && schedules.some((s) => s.resume)
  ).length;

/** One sign-in on one machine. */
function SignIn({
  client,
  info,
  now,
  onAlone,
}: {
  client: Client;
  info: Reported;
  now: number;
  onAlone: () => void;
}) {
  const { kind, plan } = info;
  const windows = info.windows ?? [];
  const at = client.checkedAt;
  const first = windows.find((w) => Math.round(w.percent) >= 100);
  return (
    <div className="sign-in">
      <p className="mb-2 flex items-center gap-2">
        <span className="font-medium">
          {plan ? `${capital(plan)} plan` : 'Plan not known'}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {client.name}
          {client.state !== 'online' &&
            `, not connected${at ? `. Numbers from ${dayAndTime(at, now).replace(/^on /, '')}` : ''}`}
        </span>
      </p>
      {windows.map((window) => (
        <Row
          key={window.name}
          window={window}
          waiting={window === first ? waitingOn(client, kind) : 0}
          now={now}
          onAlone={onAlone}
        />
      ))}
      {!windows.length && (
        <p className="text-muted-foreground">
          It does not say how much is used.
        </p>
      )}
    </div>
  );
}

const isOff = ({ machine }: Client, kind: AgentKind) =>
  machine?.providers?.[kind]?.usage === false;

export function Limits({
  clients,
  now,
  onAlone,
  onProviders,
}: {
  clients: Client[];
  now: number;
  onAlone: () => void;
  onProviders: () => void;
}) {
  const kinds = [
    ...new Set(clients.flatMap((c) => c.agents.map((a) => a.kind))),
  ];
  const sections = kinds.flatMap((kind) => {
    const all = clients.flatMap((client) => {
      const info = client.agents.find((a) => a.kind === kind);
      // One that is away shows what it said last.
      return info &&
        !info.off &&
        !info.problem &&
        (client.state === 'online' ||
          info.windows?.length ||
          isOff(client, kind))
        ? [{ client, info }]
        : [];
    });
    const shown = all.filter(({ client }) => !isOff(client, kind));
    const off = all.filter(({ client }) => isOff(client, kind));
    return all.length ? [{ kind, shown, off }] : [];
  });
  const away = clients
    .filter(
      (c) => c.state !== 'online' && !c.agents.some((a) => a.windows?.length)
    )
    .map((c) => c.name);
  return (
    <>
      {!sections.length && (
        <p className="text-muted-foreground">
          No program is signed in on a connected machine.{' '}
          <button type="button" className="text-link" onClick={onProviders}>
            Open Providers
          </button>
        </p>
      )}
      {sections.map(({ kind, shown, off }) => (
        <section
          key={kind}
          aria-label={agentName(kind)}
          className="mt-[22px] first:mt-0"
        >
          <h3 className="mb-2 flex items-center gap-2 font-medium">
            <AgentIcon kind={kind} size={16} />
            {agentName(kind)}
          </h3>
          <div className="card">
            {shown.map(({ client, info }) => (
              <SignIn
                key={client.connection.id}
                client={client}
                info={info}
                now={now}
                onAlone={onAlone}
              />
            ))}
            {off.length > 0 && (
              <div className="sign-in flex items-center gap-3">
                <span className="flex-1 text-muted-foreground">
                  Not shown. “Show how much is used” is off on{' '}
                  {listOf(off.map(({ client }) => client.name))}.
                </span>
                <Button small kind="second" onClick={onProviders}>
                  Open Providers
                </Button>
              </div>
            )}
          </div>
        </section>
      ))}
      <div className="mt-4 flex items-start justify-between gap-5 text-xs">
        <span className="text-muted-foreground">
          <i className="mr-1.5 inline-block h-3 w-0.5 bg-foreground align-[-2px]" />
          Where even use would be now
        </span>
        <button type="button" className="text-link" onClick={onAlone}>
          What happens at a limit
        </button>
      </div>
      <p className="mt-2 max-w-[720px] text-xs text-muted-foreground empty:hidden">
        {sections.some(({ shown }) => shown.length > 1) &&
          'Agent Kit cannot tell if two machines use the same account. If they do, they share one limit and show the same numbers.'}
        {away.length > 0 &&
          ` ${listOf(away)} ${away.length > 1 ? 'are' : 'is'} not connected.`}
      </p>
    </>
  );
}
