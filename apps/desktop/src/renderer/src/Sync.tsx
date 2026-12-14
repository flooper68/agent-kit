import { useState, type ReactNode } from 'react';
import type { AgentKind } from '@agent-kit/protocol';
import { ArrowRight, Check, CircleX, X } from 'lucide-react';
import type { Client } from './client.ts';
import { useNarrow } from './hooks.ts';
import { MachineIcon } from './places.tsx';
import { setsOf, tooOld } from './standing.ts';
import { compare, shared, type Change, type Difference } from './compare.ts';
import { Button, Dialog, IconButton, Spin, Strip } from './ui.tsx';
import { agentName, count, listOf } from './words.ts';

// Copies the provider settings of one machine to the others, once. The app
// writes to each machine itself, and nothing is sent later.

/** Longer than this a machine does not get. */
const WAIT_MS = 20_000;

/** One other machine: what changes there, or why it is left out. */
interface Target {
  client: Client;
  difference: Difference | null;
  why: string;
}

const targetsOf = (
  clients: Client[],
  source: Client,
  kind: AgentKind | null
): Target[] => {
  const from = setsOf(source).filter((s) => !kind || s.kind === kind);
  return clients
    .filter((c) => c !== source)
    .map((client) => {
      const skipped = (why: string) => ({ client, difference: null, why });
      if (tooOld(client)) return skipped('needs a newer service');
      if (client.state === 'offline') return skipped('is offline');
      if (client.state !== 'online') return skipped('is not connected');
      const to = setsOf(client);
      const each = from.flatMap((one) => {
        const other = to.find((s) => s.kind === one.kind);
        return other ? compare(one.kind, one.provider, other.provider) : [];
      });
      return {
        client,
        difference: {
          changes: each.flatMap((d) => d.changes),
          kept: each.flatMap((d) => d.kept),
        },
        why: '',
      };
    });
};

const away = (targets: Target[]) =>
  targets.filter((t) => !t.difference).map((t) => `${t.client.name} ${t.why}`);

/** `Claude, launch arguments`. Names of others keep their letters. */
const title = ({ kind, what, variable }: Change, all: boolean) => {
  if (!what) return agentName(kind);
  if (!all) return what;
  const name =
    variable || what.startsWith('GCP')
      ? what
      : what[0]!.toLowerCase() + what.slice(1);
  return `${agentName(kind)}, ${name}`;
};

const Value = ({ code, children }: { code?: boolean; children: string }) =>
  code ? <code className="break-all">{children}</code> : <>{children}</>;

const Line = ({ change, all }: { change: Change; all: boolean }) => (
  <div className="grid grid-cols-[190px_minmax(0,1fr)] gap-3 pl-[23px] pt-1">
    <dt className="min-w-0 break-words text-muted-foreground">
      {title(change, all)}
    </dt>
    <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
      {change.before !== undefined && (
        <>
          <s className="text-muted-foreground">
            <Value code={change.code || change.variable}>
              {change.before || '(empty)'}
            </Value>
          </s>
          <ArrowRight
            size={12}
            strokeWidth={2}
            aria-label="becomes"
            className="text-muted-foreground"
          />
        </>
      )}
      <b className="font-medium">
        <Value code={change.code}>{change.after}</Value>
      </b>
    </dd>
  </div>
);

function Question({
  source,
  kind,
  targets,
  busy,
  onSync,
  onClose,
}: {
  source: Client;
  kind: AgentKind | null;
  targets: Target[];
  busy: boolean;
  onSync: () => void;
  onClose: () => void;
}) {
  const changing = targets.filter((t) => t.difference?.changes.length);
  const skipped = away(targets);
  const what = kind ? `${agentName(kind)} settings` : 'provider settings';
  if (!changing.length) {
    const names = targets.flatMap((t) => (t.difference ? t.client.name : []));
    return (
      <Dialog
        title="Nothing to sync"
        onClose={onClose}
        onSubmit={onClose}
        buttons={<Button type="submit">Done</Button>}
      >
        <p>
          {listOf(names)} already {names.length > 1 ? 'have' : 'has'} the {what}{' '}
          of {source.name}.{skipped.length > 0 && ` ${listOf(skipped)}.`}
        </p>
      </Dialog>
    );
  }
  return (
    <Dialog
      title={`Use ${kind ? 'the' : 'all'} ${what} of ${source.name} on ${targets.length > 1 ? 'the other machines' : targets[0]!.client.name}?`}
      about="This replaces the settings below, once. After that each machine can be changed on its own again."
      className="w-[560px]"
      // It ends by itself, and then says what happened.
      onClose={() => !busy && onClose()}
      onSubmit={() => !busy && onSync()}
      buttons={
        <>
          <Button kind="second" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy && <Spin />}
            Sync {count(changing.length, 'machine')}
          </Button>
        </>
      }
    >
      <div
        // Scrolls with the keyboard too.
        tabIndex={0}
        role="group"
        aria-label="What is replaced"
        className="max-h-[min(340px,45vh)] overflow-y-auto rounded-xl border"
      >
        {targets.map(({ client, difference, why }) => {
          const changes = difference?.changes ?? [];
          return (
            <section
              key={client.connection.id}
              aria-label={client.name}
              className="border-t px-3.5 py-2.5 first:border-t-0"
            >
              <h3 className="flex min-h-5 items-center gap-2">
                <span className="text-muted-foreground">
                  <MachineIcon client={client} />
                </span>
                <span className="truncate font-medium">{client.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {!difference
                    ? `Skipped, it ${why}`
                    : changes.length
                      ? count(changes.length, 'change')
                      : 'Nothing changes'}
                </span>
              </h3>
              <dl>
                {changes.map((change) => (
                  <Line
                    key={`${change.kind}/${change.what}`}
                    change={change}
                    all={!kind}
                  />
                ))}
              </dl>
              {difference?.kept.map((name) => (
                <p key={name} className="pl-[23px] pt-1 text-muted-foreground">
                  <code>{name}</code> keeps its hidden value there
                </p>
              ))}
            </section>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Never copied or removed: sign-ins, API keys, sensitive values, paths and
        versions.
      </p>
    </Dialog>
  );
}

interface Result {
  source: Client;
  kind: AgentKind | null;
  done: string[];
  failed: { client: Client; reason: string }[];
  /** `travel-mac is offline` */
  skipped: string[];
  /** `On attic-box, type the value of REVIEW_TOKEN.` */
  todo: string[];
}

const ResultStrip = ({
  result: { source, done, failed, skipped, todo },
  busy,
  onAgain,
  onClose,
}: {
  result: Result;
  busy: boolean;
  onAgain: () => void;
  onClose: () => void;
}) => {
  const rest = [
    ...failed.map(({ reason }) => reason),
    failed.length > 0 &&
      done.length > 0 &&
      `${listOf(done)} ${done.length > 1 ? 'are' : 'is'} synced.`,
    skipped.length > 0 &&
      `${listOf(skipped)}, sync again when ${skipped.length > 1 ? 'they are' : 'it is'} ready.`,
    ...todo,
  ].filter(Boolean);
  return (
    <Strip
      icon={failed.length ? CircleX : Check}
      problem={failed.length > 0}
      action={
        <span className="flex items-center gap-1">
          {failed.length > 0 && (
            <Button
              small
              kind="second"
              disabled={busy || source.state !== 'online'}
              onClick={onAgain}
            >
              {busy && <Spin />}
              Try again
            </Button>
          )}
          <IconButton
            icon={X}
            label="Close this message"
            className="-my-1 -mr-1.5"
            onClick={onClose}
          />
        </span>
      }
    >
      <b className="font-medium">
        {failed.length
          ? `${listOf(failed.map((f) => f.client.name))} ${failed.length > 1 ? 'were' : 'was'} not synced.`
          : `Synced to ${listOf(done)}.`}
      </b>{' '}
      <span className="text-muted-foreground">{rest.join(' ')}</span>
    </Strip>
  );
};

/** The button for the header, and what the last sync did for the page below. */
export function useSync(
  clients: Client[],
  source: Client | undefined,
  kind: AgentKind | null
): { button: ReactNode; result: ReactNode } {
  const narrow = useNarrow();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  /** `only` are the ones that failed before. */
  const sync = async (
    source: Client,
    kind: AgentKind | null,
    only?: Client[]
  ) => {
    setBusy(true);
    const body = Object.fromEntries(
      setsOf(source)
        .filter((s) => !kind || s.kind === kind)
        .map((s) => [s.kind, shared(s.provider)])
    );
    const targets = targetsOf(clients, source, kind);
    const chosen = targets.filter((t) =>
      only ? only.includes(t.client) : t.difference?.changes.length
    );
    const next: Result = {
      source,
      kind,
      // What worked the first time is still true.
      done: only ? (result?.done ?? []) : [],
      todo: only ? (result?.todo ?? []) : [],
      failed: [],
      skipped: away(targets.filter((t) => !only?.includes(t.client))),
    };
    await Promise.all(
      chosen.map(async ({ client, difference }) => {
        const { name } = client;
        try {
          await client.call('POST', 'providers', body, WAIT_MS);
          next.done = [...next.done, name];
          const unset = (difference?.changes ?? []).flatMap((c) =>
            c.unset ? c.what! : []
          );
          if (unset.length)
            next.todo = [
              ...next.todo,
              `On ${name}, type the value of ${listOf([...new Set(unset)])}.`,
            ];
        } catch (error) {
          const { message, status } = error as Error & { status?: number };
          next.failed.push({
            client,
            // Without an answer nobody knows whether it was too late.
            reason: status
              ? `${message} It keeps its old settings.`
              : `${message} Look at its settings when it is back.`,
          });
        }
      })
    );
    setResult(next);
    setBusy(false);
    setAsking(false);
  };

  const usable = source && setsOf(source).length > 0 && clients.length > 1;
  const targets = usable ? targetsOf(clients, source, kind) : [];
  const reached = targets.filter((t) => t.difference);
  const differ = reached.filter((t) => t.difference!.changes.length);
  return {
    button: usable && (
      <>
        {differ.length > 0 && !narrow && (
          <span className="truncate text-xs text-muted-foreground">
            Different from{' '}
            {differ.length > 1
              ? count(differ.length, 'machine')
              : differ[0]!.client.name}
          </span>
        )}
        <Button
          small
          kind="second"
          disabled={!reached.length || busy}
          data-tip={
            reached.length ? undefined : 'No other machine can be synced now'
          }
          onClick={() => setAsking(true)}
        >
          Sync {kind ? agentName(kind) : 'all'}…
        </Button>
        {asking && (
          <Question
            source={source}
            kind={kind}
            targets={targets}
            busy={busy}
            onSync={() => void sync(source, kind)}
            onClose={() => setAsking(false)}
          />
        )}
      </>
    ),
    result: result && (
      <ResultStrip
        result={result}
        busy={busy}
        onAgain={() =>
          void sync(
            result.source,
            result.kind,
            result.failed.map((f) => f.client)
          )
        }
        onClose={() => setResult(null)}
      />
    ),
  };
}
