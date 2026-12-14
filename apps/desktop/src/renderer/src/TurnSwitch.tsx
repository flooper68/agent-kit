import { useState } from 'react';
import type { AgentKind } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { useAttempt } from './hooks.ts';
import { Button, Dialog, Spin, Toggle } from './ui.tsx';
import { agentName, count } from './words.ts';

/** Without the settled ones, unless a scheduled message brings them back. */
export const threadsOf = (client: Client, kind: AgentKind) =>
  [...client.threads.values()].filter(
    (t) => t.agent === kind && (!t.archived || t.schedules.length > 0)
  );

const SHOWN = 3;

/** Turns a provider on or off on one machine. It asks only when a thread feels it. */
export function TurnSwitch({
  client,
  kind,
  on,
  label,
}: {
  client: Client;
  kind: AgentKind;
  on: boolean;
  label: string;
}) {
  const attempt = useAttempt();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const name = agentName(kind);

  const threads = threadsOf(client, kind).sort(
    (a, b) =>
      Number(b.startedAt !== null) - Number(a.startedAt !== null) ||
      b.updatedAt - a.updatedAt
  );
  const working = threads.filter((t) => t.startedAt !== null).length;
  const waiting = threads.reduce((n, t) => n + t.schedules.length, 0);
  const shown = threads.slice(0, Math.max(SHOWN, working));
  const more = threads.length - shown.length;

  const turn = (enabled: boolean) => {
    setAsking(false);
    setBusy(true);
    void attempt(
      client.call('PATCH', `providers/${kind}`, { enabled })
    ).finally(() => setBusy(false));
  };
  return (
    <>
      <Toggle
        on={on}
        label={label}
        disabled={busy}
        onClick={() =>
          on && (working || waiting) ? setAsking(true) : turn(!on)
        }
      />
      {asking && (
        <Dialog
          title={`Turn off ${name} on ${client.name}?`}
          onClose={() => setAsking(false)}
          onSubmit={() => turn(false)}
          buttons={
            <>
              <Button kind="second" onClick={() => setAsking(false)}>
                Cancel
              </Button>
              <Button type="submit">Turn off</Button>
            </>
          }
        >
          <div className="flex flex-col gap-2.5">
            <p>No new threads with {name} there. Other machines keep it.</p>
            <ul className="card max-h-[240px] overflow-y-auto">
              {shown.map(({ id, title, startedAt }) => (
                <li
                  key={id}
                  className="flex items-center gap-2 border-t px-3 py-2 first:border-t-0"
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{title}</span>
                    <span className="text-xs text-muted-foreground">
                      {startedAt === null
                        ? 'Can be read, not continued.'
                        : 'Working. Finishes this turn.'}
                    </span>
                  </span>
                  {startedAt !== null && <Spin />}
                </li>
              ))}
              {more > 0 && (
                <li className="flex flex-col border-t px-3 py-2">
                  {more} more
                  <span className="text-xs text-muted-foreground">
                    Can be read, not continued.
                  </span>
                </li>
              )}
            </ul>
            {waiting > 0 && (
              <p className="text-muted-foreground">
                {count(waiting, 'scheduled message')}{' '}
                {waiting > 1 ? 'wait' : 'waits'} until {name} is on again.
              </p>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
