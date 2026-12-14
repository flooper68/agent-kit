import { useState, type ReactNode } from 'react';
import type { AgentKind, Machine, Program } from '@agent-kit/protocol';
import { Clock } from 'lucide-react';
import type { Client } from './client.ts';
import { useAttempt } from './hooks.ts';
import { canUpdate, setsOf, updateOf, type SetUp } from './standing.ts';
import { threadsOf } from './TurnSwitch.tsx';
import { Button, CopyButton, Spin } from './ui.tsx';
import { agentName, count } from './words.ts';

// Installing and updating the programs of the providers. Nothing starts
// without a click, and an update waits for the threads that use the program.

/** Installs or updates the program, or takes that back. */
export function useProgram(client: Client, kind: AgentKind) {
  const attempt = useAttempt();
  const [busy, setBusy] = useState(false);
  const call = (method: string) => {
    setBusy(true);
    void attempt(
      client.call<Machine>(method, `providers/${kind}/program`)
    ).finally(() => setBusy(false));
  };
  return { busy, run: () => call('POST'), cancel: () => call('DELETE') };
}

export const workingWith = (client: Client, kind: AgentKind) =>
  threadsOf(client, kind).filter((t) => t.startedAt !== null).length;

const WHY: Record<NonNullable<Program['failed']>, string> = {
  disk: 'its disk is full',
  network: 'the download did not work',
  same: 'it still has the old version',
  other: 'its installer ended with an error',
};
/** `Claude on attic-box was not updated, its disk is full` */
export const failedText = (client: Client, { kind, provider, info }: SetUp) => {
  const why = provider.program?.failed;
  const what = info?.installed ? 'updated' : 'installed';
  return (
    why && `${agentName(kind)} on ${client.name} was not ${what}, ${WHY[why]}`
  );
};

/** What is done with the program now. */
export function JobLine({ client, set }: { client: Client; set: SetUp }) {
  const { kind, provider } = set;
  const { busy, cancel } = useProgram(client, kind);
  const job = provider.program?.job;
  if (!job) return null;
  const threads = workingWith(client, kind);
  const version = job.version ?? `The ${job.kind}`;
  return (
    <div className="mt-2 flex min-h-7 items-center gap-2 pl-8 text-muted-foreground">
      {job.state === 'waiting' ? (
        <Clock size={14} strokeWidth={2} className="shrink-0" />
      ) : (
        <Spin />
      )}
      <span role="status" className="min-w-0 flex-1 truncate">
        {job.state === 'running'
          ? `Installing ${job.version ?? agentName(kind)}`
          : threads
            ? `${version} waits until ${count(threads, 'thread')} ${threads > 1 ? 'finish' : 'finishes'}`
            : `${version} begins now`}
      </span>
      <Button small kind="second" disabled={busy} onClick={cancel}>
        Cancel
      </Button>
    </div>
  );
}

/** A program that is not there, and how it gets there. */
export function InstallCard({ client, set }: { client: Client; set: SetUp }) {
  const { kind, provider } = set;
  const { busy, run, cancel } = useProgram(client, kind);
  const name = agentName(kind);
  const job = provider.program?.job;
  return (
    <>
      <div className="card mt-4 flex items-center gap-3 p-3.5">
        {job && <Spin size={16} />}
        <div role="status" className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">
            {job ? `Installing ${name}` : `${name} is not installed`}
          </span>
          <span className="text-xs text-muted-foreground">
            {job
              ? 'You can close this, it goes on.'
              : (failedText(client, set) ??
                `From its maker, for your user on ${client.name} only.`)}
          </span>
        </div>
        {job ? (
          <Button small kind="second" disabled={busy} onClick={cancel}>
            Cancel
          </Button>
        ) : (
          <Button small disabled={busy || Boolean(provider.path)} onClick={run}>
            {provider.program?.failed ? 'Try again' : 'Install'}
          </Button>
        )}
      </div>
      <p className="mt-3 text-muted-foreground">
        {provider.path
          ? 'Empty the binary path below to install it.'
          : `Then you sign in to ${name} on ${client.name}.`}
      </p>
    </>
  );
}

/** What the page says about the version. */
export const versionText = (client: Client, set: SetUp, checked: string) => {
  const version = updateOf(set);
  const { program } = set.provider;
  if (!program?.newest) return checked;
  if (!version) return `Up to date. ${checked}`;
  if (program.command) return `${version} is available.`;
  const threads = workingWith(client, set.kind);
  return `${version} is available.${
    threads
      ? ` Installs when ${count(threads, 'thread')} ${threads > 1 ? 'are' : 'is'} done.`
      : ''
  }`;
};

/** For a program that did not come from its maker's installer. */
export const CommandLine = ({
  client,
  command,
}: {
  client: Client;
  command: string;
}) => (
  <div className="flex flex-col gap-1.5 border-t px-3.5 py-3">
    <span className="text-xs text-muted-foreground">
      It was installed another way. Run this in a terminal on {client.name}:
    </span>
    <div className="flex items-center rounded-lg bg-code py-1 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 break-all">{command}</code>
      <CopyButton text={command} label="Copy" />
    </div>
  </div>
);

/** Under the list: the updates of all machines, or what went wrong. */
export function Updates({ clients }: { clients: Client[] }) {
  const attempt = useAttempt();
  const [busy, setBusy] = useState(false);
  const all = clients.flatMap((client) =>
    setsOf(client).map((set) => ({ client, set }))
  );
  const start = (which: typeof all) => {
    setBusy(true);
    void Promise.all(
      which.map(({ client, set }) =>
        attempt(client.call('POST', `providers/${set.kind}/program`))
      )
    ).finally(() => setBusy(false));
  };
  const line = (text: ReactNode, button: string, which: typeof all) => (
    <>
      <span role="status" className="min-w-0 flex-1 truncate text-right">
        {text}
      </span>
      <Button small kind="second" disabled={busy} onClick={() => start(which)}>
        {button}
      </Button>
    </>
  );
  const failed = all.filter(
    ({ set }) => set.provider.program?.failed && !set.provider.program.job
  );
  if (failed[0]) {
    const more = failed.length - 1;
    return line(
      `${failedText(failed[0].client, failed[0].set)}${more ? `, and ${more} more` : ''}`,
      'Try again',
      failed
    );
  }
  const updates = all.filter(
    ({ set }) => set.provider.enabled && canUpdate(set)
  );
  if (!updates.length) return null;
  const machines = new Set(updates.map((u) => u.client)).size;
  return line(
    `${count(updates.length, 'update')} on ${count(machines, 'machine')}`,
    'Update all',
    updates
  );
}

/** The one button that a program needs in the list. */
export function ProgramButton({
  client,
  set,
  onOpen,
}: {
  client: Client;
  set: SetUp;
  /** Its page says what to type. */
  onOpen: () => void;
}) {
  const { busy, run } = useProgram(client, set.kind);
  const { program, path, enabled } = set.provider;
  if (!program || program.job || !enabled || !set.info) return null;
  if (!set.info.installed)
    return path ? null : (
      <Button small kind="second" disabled={busy} onClick={run}>
        Install
      </Button>
    );
  if (!updateOf(set)) return null;
  return (
    <Button
      small
      kind="second"
      disabled={busy}
      onClick={program.command ? onOpen : run}
    >
      {program.command ? 'Update…' : 'Update'}
    </Button>
  );
}
