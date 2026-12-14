import { useState } from 'react';
import { Dialog } from '@agent-kit/ui';
import { X } from 'lucide-react';
import type { Client } from './client.ts';
import { useNow } from './hooks.ts';
import { MachineCard } from './MachineCard.tsx';
import { waits } from './Meters.tsx';
import { mostRoom } from './resources.ts';
import { shortOf } from './Short.tsx';
import { tooOld } from './standing.ts';
import { IconButton } from './ui.tsx';
import { useResources } from './useResources.ts';
import { listOf } from './words.ts';
import { doing, useWorld, waitingForYou } from './world.ts';

// The page over the window that says what runs on which machine.

/** This Mac, then by name, and those that are away last. Never by load. */
const inOrder = (clients: Client[]) => {
  const away = (c: Client) => c.state !== 'online' && c.state !== 'mismatch';
  return [...clients].sort(
    (a, b) =>
      Number(b.local) - Number(a.local) ||
      Number(away(a)) - Number(away(b)) ||
      a.name.localeCompare(b.name)
  );
};

export function Overview({
  clients,
  onNeeds,
  onNew,
  onMachines,
  onClose,
}: {
  clients: Client[];
  onNeeds: () => void;
  onNew: (client: Client) => void;
  onMachines: () => void;
  onClose: () => void;
}) {
  const { all, open } = useWorld();
  const now = useNow(true);
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  /** Goes there, and leaves this page. */
  const leave =
    <T extends unknown[]>(go: (...to: T) => void) =>
    (...to: T) => {
      onClose();
      go(...to);
    };

  const work = all.filter(
    ({ client, thread }) =>
      client.state === 'online' &&
      (thread.startedAt !== null || thread.background)
  );
  const known = useResources(
    clients,
    work
      .map((e) => e.key)
      .sort()
      .join()
  );
  const asked = clients.filter(
    (c) => c.state === 'online' && !tooOld(c) && !known[c.connection.id]?.old
  );
  const measuring = asked.some((c) => waits(known[c.connection.id], now));
  const room = mostRoom(
    asked.map((client) => ({
      id: client.connection.id,
      known: known[client.connection.id],
      short: shortOf(client) !== null,
    })),
    now
  );
  const shortOn = (what: 'memory' | 'disk') =>
    listOf(
      inOrder(clients)
        .filter((c) => c.state === 'online' && c.machine?.short?.includes(what))
        .map((c) => c.name)
    );
  const [memory, disk] = [shortOn('memory'), shortOn('disk')];
  const scarce =
    memory && memory === disk
      ? `Memory and disk are short on ${memory}`
      : memory
        ? `Memory is short on ${memory}${disk && `, disk on ${disk}`}`
        : disk && `Disk is short on ${disk}`;
  const waiting = new Set(waitingForYou(all).map((e) => e.key));
  const needs = waiting.size;
  const active = work.filter((e) => e.thread.status !== 'needs_you');
  const machines = new Set(active.map((e) => e.client)).size;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content
        className="flex h-[min(720px,100vh-64px)] w-[min(1040px,100vw-64px)] max-w-none flex-col gap-0 overflow-hidden bg-background p-0 max-[799px]:w-[calc(100vw-32px)]"
        aria-describedby={undefined}
        // Back to where the focus was, unless another panel took its place.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (!document.querySelector('[role="dialog"]')) before?.focus();
        }}
      >
        <header className="usage-head">
          <Dialog.Title className="flex-1 text-[15px] font-semibold leading-5">
            Overview
          </Dialog.Title>
          {asked.length > 0 && (
            <span className="mr-1 text-xs text-muted-foreground">
              {measuring ? 'Measuring' : 'New numbers every 5 seconds'}
            </span>
          )}
          <IconButton icon={X} label="Close" onClick={onClose} />
        </header>
        <div className="usage-body">
          <p className="mb-4 text-pretty text-[15px] leading-[22px]">
            <b className="font-semibold">
              {doing(work, 0).join(', ') || 'Nothing works now'}
            </b>
            {machines > 1 && ` on ${machines} machines`}
            {needs > 0 && (
              <>
                ,{' '}
                <button
                  type="button"
                  className="font-medium text-warning-text hover:underline"
                  onClick={leave(onNeeds)}
                >
                  {needs} {needs === 1 ? 'needs' : 'need'} you
                </button>
              </>
            )}
            .
            {room && (
              <>
                {' '}
                Most room:{' '}
                <b className="font-semibold">
                  {clients.find((c) => c.connection.id === room)!.name}
                </b>
                .
              </>
            )}
            {scarce && (
              <span className="font-medium text-warning-text"> {scarce}.</span>
            )}
          </p>
          <div
            className="ov-cards"
            data-one={clients.length === 1 || undefined}
          >
            {inOrder(clients).map((client) => {
              const { id } = client.connection;
              return (
                <MachineCard
                  key={id}
                  client={client}
                  entries={all.filter((e) => e.client === client)}
                  waiting={waiting}
                  known={known[id]}
                  old={known[id]?.old || tooOld(client)}
                  room={id === room}
                  now={now}
                  onOpen={leave(open)}
                  onNew={leave(() => onNew(client))}
                  onMachines={leave(onMachines)}
                />
              );
            })}
          </div>
          {asked.some((c) => known[c.connection.id]?.report?.threads) && (
            <p className="mt-4 text-xs text-muted-foreground">
              A thread counts with the programs that it started, such as a dev
              server or a test run. One that left its thread is in “Other
              programs”.
            </p>
          )}
        </div>
      </Dialog.Content>
    </Dialog>
  );
}
