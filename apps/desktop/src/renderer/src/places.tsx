import { useRef, useState } from 'react';
import type { AgentKind } from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import {
  Folder,
  FolderOpen,
  FolderX,
  Laptop,
  Monitor,
  Plus,
} from 'lucide-react';
import { fitting, type Choices } from './choices.ts';
import type { Client } from './client.ts';
import { FolderDialog } from './FolderDialog.tsx';
import { readStored, useStored } from './hooks.ts';
import { ShortHint, shortOf } from './Short.tsx';
import { MenuItem, Pick } from './ui.tsx';
import { agentName, clock, folderName, shortPath } from './words.ts';
import { computer } from './computer.ts';

// Where a new thread works: the machine, the folder, the agent and its model.

export interface Place extends Choices {
  machine: string | null;
  agent: AgentKind | null;
  folder: string | null;
}

const FIRST: Place = {
  machine: null,
  agent: null,
  folder: null,
  model: null,
  effort: null,
  permission: 'ask',
};

/** What the last new thread was started with. */
export const lastPlace = (): Place => ({
  ...FIRST,
  ...readStored<Place>('last-choices', FIRST),
});

/** The next new thread is on this machine. */
export function choosePlace(machine: string) {
  const last = readStored<Place>('last-choices', FIRST);
  if (last.machine === machine) return;
  const next = { ...last, machine, folder: null };
  localStorage.setItem('last-choices', JSON.stringify(next));
}

/**
 * The last choices are the next ones, as far as the machine has them. A dialog
 * gives its own state instead.
 */
export function usePlace(
  clients: Client[],
  own?: readonly [Partial<Place>, (place: Place) => void]
) {
  const remembered = useStored<Place>('last-choices', FIRST);
  const [stored, setPlace] = own ?? remembered;
  const last = { ...FIRST, ...stored };
  const client =
    clients.find((c) => c.connection.id === last.machine) ?? clients[0];
  // One that is off is not offered, as long as there is another.
  const here = client?.machine?.agents ?? [];
  const on = here.filter((a) => !a.off);
  const agents = on.length ? on : here;
  const agent =
    agents.find((a) => a.kind === last.agent) ??
    agents.find((a) => !a.problem) ??
    agents[0];
  const place = { ...last };
  if (client) {
    place.machine = client.connection.id;
    // The folder was on a machine that has been removed.
    if (last.machine && last.machine !== place.machine) place.folder = null;
  }
  if (agent) {
    if (last.agent && last.agent !== agent.kind)
      place.model = place.effort = null;
    Object.assign(place, { agent: agent.kind }, fitting(agent, place));
  }
  const change = (part: Partial<Place>) => setPlace({ ...place, ...part });
  return {
    client,
    agents,
    agent,
    place,
    change,
    chooseAgent: (kind: AgentKind, model: string | null) => {
      const next = agents.find((a) => a.kind === kind);
      const choices = { ...place, model, effort: null };
      change({ agent: kind, ...(next ? fitting(next, choices) : choices) });
    },
    chooseMachine: (id: string) => change({ machine: id, folder: null }),
  };
}
export type Chosen = ReturnType<typeof usePlace>;

const menu = { align: 'start', side: 'bottom' } as const;
const icon = { size: 14, strokeWidth: 1.75 };

export function FolderPicker({
  chosen: { client, place, change },
}: {
  chosen: Chosen;
}) {
  const [browsing, setBrowsing] = useState(false);
  const browse = useRef(false);
  const folders = client?.machine?.folders ?? [];
  const { folder } = place;
  const choose = (path: string | null) => change({ folder: path });
  const online = client?.state === 'online';
  return (
    <>
      <DropdownMenu>
        <DropdownMenu.Trigger asChild>
          <Pick aria-label="Folder">
            {folder ? <Folder {...icon} /> : <FolderX {...icon} />}
            <b>{folder ? folderName(folder) : 'No folder'}</b>
          </Pick>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content
          {...menu}
          className="w-[360px]"
          // The menu lets go of the focus before the dialog takes it.
          onCloseAutoFocus={() => {
            if (browse.current) setBrowsing(true);
            browse.current = false;
          }}
        >
          {folders.length > 0 && (
            <>
              <DropdownMenu.Label>Recent on {client?.name}</DropdownMenu.Label>
              {folders.slice(0, 8).map((path) => (
                <MenuItem
                  key={path}
                  icon={Folder}
                  note={shortPath(path)}
                  chosen={path === folder}
                  onSelect={() => choose(path)}
                >
                  {folderName(path)}
                </MenuItem>
              ))}
              <DropdownMenu.Separator />
            </>
          )}
          <MenuItem
            icon={FolderOpen}
            disabled={!online}
            onSelect={() => (browse.current = true)}
          >
            Choose another folder…
          </MenuItem>
          <MenuItem
            icon={FolderX}
            about="The thread gets its own empty folder"
            chosen={!folder}
            onSelect={() => choose(null)}
          >
            No folder
          </MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu>
      {browsing && client && (
        <FolderDialog
          client={client}
          from={folder ?? folders[0] ?? null}
          onChoose={choose}
          onClose={() => setBrowsing(false)}
        />
      )}
    </>
  );
}

export function MachineIcon({
  client,
  size = 14,
}: {
  client: Client;
  size?: number;
}) {
  const Icon = client.local ? Laptop : Monitor;
  return <Icon size={size} strokeWidth={1.75} className="shrink-0" />;
}

export function MachinePicker({
  clients,
  chosen: { client, chooseMachine },
  onAdd,
}: {
  clients: Client[];
  chosen: Chosen;
  onAdd?: () => void;
}) {
  if (!client || (clients.length < 2 && !onAdd)) return null;
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Pick aria-label="Machine" className="shrink-0">
          <MachineIcon client={client} />
          <b>{client.name}</b>
        </Pick>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content {...menu} className="w-[340px]">
        {clients.map((each) => {
          const ready = each.machine?.agents.filter((a) => !a.problem) ?? [];
          const online = each.state === 'online';
          const short = shortOf(each);
          return (
            <MenuItem
              key={each.connection.id}
              icon={each.local ? Laptop : Monitor}
              about={
                online
                  ? [
                      each.local && `This ${computer()}`,
                      ready.map((a) => agentName(a.kind)).join(', ') ||
                        'No agent is ready',
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : each.state === 'mismatch'
                    ? 'Update needed'
                    : each.lastSeen
                      ? `Offline since ${clock(each.lastSeen)}`
                      : 'Offline'
              }
              disabled={!online}
              chosen={each === client}
              onSelect={() => chooseMachine(each.connection.id)}
            >
              {short ? (
                <span className="flex items-center gap-2">
                  <span className="truncate">{each.name}</span>
                  <ShortHint text={short} />
                </span>
              ) : (
                each.name
              )}
            </MenuItem>
          );
        })}
        {onAdd && (
          <>
            <DropdownMenu.Separator />
            <MenuItem icon={Plus} onSelect={onAdd}>
              Add a machine…
            </MenuItem>
          </>
        )}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}
