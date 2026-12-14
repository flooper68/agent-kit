import { useEffect, useRef, useState } from 'react';
import type { UsageWindow } from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import { Ellipsis, Link2, Plus, Trash2 } from 'lucide-react';
import type { Client } from './client.ts';
import { useAttempt } from './hooks.ts';
import { RemoveMachine, WorksWith } from './Machines.tsx';
import { agentState, MachineIcon } from './places.tsx';
import { ConnectionBanner } from './Service.tsx';
import { Button, IconButton, MenuItem, WithCode } from './ui.tsx';
import { agentName, dayAndTime, listOf } from './words.ts';

const STATES = {
  online: ['bg-success', 'Online'],
  connecting: ['border-[1.5px] border-muted-foreground', 'Connecting'],
  offline: ['border-[1.5px] border-muted-foreground', 'Offline'],
  refused: ['bg-warning', 'Not accepted'],
  mismatch: ['bg-warning', 'Update needed'],
} as const;

const Windows = ({ windows }: { windows: UsageWindow[] }) => (
  <ul className="mt-1 flex flex-col gap-0.5 text-xs">
    {windows.map(({ name, percent, resetsAt }) => (
      <li key={name} className="flex items-center gap-2.5">
        <span className="w-[132px] shrink-0 truncate" title={name}>
          {name}
        </span>
        <span className="h-1 w-[72px] shrink-0 overflow-hidden rounded-full bg-muted">
          <span
            className={`block h-full ${percent >= 80 ? 'bg-warning' : 'bg-muted-foreground'}`}
            style={{ width: `${Math.min(100, percent)}%` }}
          />
        </span>
        <span
          className={`w-[64px] shrink-0 tabular-nums ${percent >= 80 ? 'text-warning-text' : ''}`}
        >
          {Math.round(percent)}% used
        </span>
        <span className="truncate">
          {resetsAt && `resets ${dayAndTime(resetsAt)}`}
        </span>
      </li>
    ))}
  </ul>
);

function MachineRow({
  client,
  clients,
  onChanged,
}: {
  client: Client;
  clients: Client[];
  onChanged: () => Promise<void>;
}) {
  const [dialog, setDialog] = useState<'connect' | 'remove' | null>(null);
  const close = () => setDialog(null);
  const online = client.state === 'online';
  // What is used changes all the time, and the service looks only now and then.
  useEffect(() => {
    if (online) client.call('GET', 'machine?refresh').catch(() => {});
  }, [client, online]);
  const { state, machine, name, local, lastSeen } = client;
  const [dot, word] = STATES[state];
  const others = clients.length > 1 || Boolean(machine?.peers.length);
  const worksWith = !machine
    ? ''
    : machine.peers.length
      ? `Works with ${listOf(machine.peers)}`
      : others && 'Works with no other machine';
  const about = [
    local && 'This Mac',
    state !== 'offline' &&
      worksWith &&
      (local ? worksWith.replace('W', 'w') : worksWith),
    state === 'offline' &&
      [
        lastSeen && `Last seen ${dayAndTime(lastSeen)}`,
        'trying again by itself',
      ]
        .filter(Boolean)
        .join(' · '),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="border-t px-3.5 py-3 first:border-t-0">
      <div className="flex items-center gap-2.5">
        <MachineIcon client={client} size={16} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{name}</span>
          {about && (
            <span className="text-xs text-muted-foreground">{about}</span>
          )}
        </div>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <i className={`h-2 w-2 rounded-full ${dot}`} />
          {word}
        </span>
        {(others || !local) && (
          <DropdownMenu>
            <DropdownMenu.Trigger asChild>
              <IconButton icon={Ellipsis} label={`Actions for ${name}`} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" className="min-w-[180px]">
              <MenuItem
                icon={Link2}
                disabled={state !== 'online'}
                onSelect={() => setDialog('connect')}
              >
                Works with…
              </MenuItem>
              {!local && (
                <>
                  <DropdownMenu.Separator />
                  <MenuItem
                    icon={Trash2}
                    danger
                    onSelect={() => setDialog('remove')}
                  >
                    Remove…
                  </MenuItem>
                </>
              )}
            </DropdownMenu.Content>
          </DropdownMenu>
        )}
      </div>
      {dialog === 'connect' && (
        <WorksWith client={client} clients={clients} onClose={close} />
      )}
      {dialog === 'remove' && (
        <RemoveMachine client={client} onRemoved={onChanged} onClose={close} />
      )}
      {state === 'online' ? (
        <dl className="pl-[26px] pt-1.5">
          {machine?.agents.map((agent) => (
            <div key={agent.kind} className="flex gap-2 py-1">
              <dt className="w-[92px] shrink-0">{agentName(agent.kind)}</dt>
              <dd className="min-w-0 flex-1 text-muted-foreground">
                <WithCode text={agentState(agent)} />
                {agent.windows.length > 0 && (
                  <Windows windows={agent.windows} />
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        (local || state !== 'offline') && (
          <div className="pt-2.5">
            <ConnectionBanner client={client} />
          </div>
        )
      )}
    </li>
  );
}

/** How many turns threads may start among themselves before they pause. */
function WorkingAlone({ clients }: { clients: Client[] }) {
  const attempt = useAttempt();
  const online = clients.filter((c) => c.state === 'online');
  const saved = online[0]?.machine?.settings.maxTurnsAlone;
  const [typed, setTyped] = useState<string | null>(null);
  const save = async () => {
    if (typed === null) return;
    const maxTurnsAlone = Number(typed);
    if (typed.trim() && maxTurnsAlone !== saved)
      for (const client of online)
        await attempt(client.call('PATCH', 'machine', { maxTurnsAlone }));
    setTyped(null);
  };
  return (
    <form
      className="flex items-center gap-4 px-3.5 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <span>Pause after this many turns without you</span>
        <span className="text-xs text-muted-foreground">
          For threads that start and wake each other. 0 means no end.
        </span>
      </div>
      <input
        type="number"
        min={0}
        step={1}
        aria-label="Turns"
        disabled={saved === undefined}
        value={typed ?? saved ?? ''}
        className="field w-[72px] text-right [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
        onChange={(e) => setTyped(e.target.value)}
        onBlur={() => void save()}
      />
    </form>
  );
}

/** Off at first: it spends the subscription with nobody there. */
function AfterLimit({ clients }: { clients: Client[] }) {
  const attempt = useAttempt();
  const online = clients.filter((c) => c.state === 'online');
  const on = online[0]?.machine?.settings.continueAfterLimit ?? false;
  const busy = useRef(false);
  const change = async () => {
    if (busy.current) return;
    busy.current = true;
    for (const client of online)
      await attempt(
        client.call('PATCH', 'machine', { continueAfterLimit: !on })
      );
    busy.current = false;
  };
  return (
    <div className="flex items-center gap-4 border-t px-3.5 py-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span id="after-limit">Continue when a limit resets</span>
        <span className="text-xs text-muted-foreground">
          Threads that stopped at a limit of your subscription go on by
          themselves.
        </span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby="after-limit"
        disabled={!online.length}
        className="switch"
        onClick={() => void change()}
      />
    </div>
  );
}

export function Settings({
  clients,
  onAdd,
  onChanged,
}: {
  clients: Client[];
  onAdd: () => void;
  onChanged: () => Promise<void>;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[672px] px-4 pb-8 pt-2">
        <h1 className="mb-5 text-xl font-semibold tracking-[-0.01em]">
          Settings
        </h1>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-medium">Machines</h2>
          <Button small kind="second" onClick={onAdd}>
            <Plus size={14} strokeWidth={1.75} />
            Add a machine
          </Button>
        </div>
        <ul className="card">
          {clients.map((client) => (
            <MachineRow
              key={client.connection.id}
              client={client}
              clients={clients}
              onChanged={onChanged}
            />
          ))}
        </ul>
        <h2 className="mb-2 mt-6 text-sm font-medium">Working alone</h2>
        <div className="card">
          <WorkingAlone clients={clients} />
          <AfterLimit clients={clients} />
        </div>
      </div>
    </div>
  );
}
