import { useState } from 'react';
import type { AgentInfo, AgentKind } from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import {
  Bot,
  Folder,
  FolderOpen,
  FolderX,
  Laptop,
  Monitor,
  Plus,
} from 'lucide-react';
import type { Client } from './client.ts';
import { useStored } from './hooks.ts';
import type { Choices } from './Pickers.tsx';
import {
  Button,
  Dialog,
  Field,
  Input,
  MenuItem,
  Pick,
  WithCode,
} from './ui.tsx';
import {
  agentName,
  capital,
  clock,
  folderName,
  mostUsed,
  shortPath,
} from './words.ts';

// Where a new thread works: the machine, the folder and the agent.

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

/** The last choices are the next ones, as far as this machine has them. */
export function usePlace(clients: Client[]) {
  const [stored, setPlace] = useStored<Place>('last-choices', FIRST);
  const last = { ...FIRST, ...stored };
  const client =
    clients.find((c) => c.connection.id === last.machine) ?? clients[0];
  const agents = client?.machine?.agents ?? [];
  const agent =
    agents.find((a) => a.kind === last.agent) ??
    agents.find((a) => !a.problem) ??
    agents[0];
  const change = (part: Partial<Place>) => setPlace({ ...last, ...part });
  return {
    client,
    agents,
    agent,
    place: last,
    change,
    chooseAgent: (kind: AgentKind) => {
      const next = agents.find((a) => a.kind === kind);
      change({
        agent: kind,
        ...(kind !== agent?.kind && { model: null, effort: null }),
        ...(next &&
          !next.permissions.includes(last.permission) && {
            permission: next.permissions[0] ?? 'ask',
          }),
      });
    },
    chooseMachine: (id: string) =>
      change({ machine: id, folder: null, model: null, effort: null }),
  };
}
export type Chosen = ReturnType<typeof usePlace>;

/** The system's own dialog for this Mac, a path to type for another machine. */
export function useFolderDialog(client: Client | undefined) {
  const [typing, setTyping] = useState<((path: string) => void) | null>(null);
  const [path, setPath] = useState('~/');
  const pick = async (onPick: (path: string) => void) => {
    if (!client?.local) return setTyping(() => onPick);
    const picked = await window.desktop.pickFolder();
    if (picked) onPick(picked);
  };
  const dialog = typing && (
    <Dialog
      title={`Choose a folder on ${client?.name}`}
      onClose={() => setTyping(null)}
      onSubmit={() => {
        typing(path.trim());
        setTyping(null);
      }}
      buttons={
        <>
          <Button kind="second" onClick={() => setTyping(null)}>
            Cancel
          </Button>
          <Button type="submit" disabled={!path.trim()}>
            Choose
          </Button>
        </>
      }
    >
      <Field label="Folder" help="It has to exist on that machine.">
        <Input
          autoFocus
          value={path}
          className="font-mono text-xs"
          onChange={(e) => setPath(e.target.value)}
        />
      </Field>
    </Dialog>
  );
  return { pick, dialog };
}

const menu = { align: 'start', side: 'bottom' } as const;
const icon = { size: 14, strokeWidth: 1.75 };

export function FolderPicker({
  chosen: { client, place, change },
  pick,
}: {
  chosen: Chosen;
  pick: ReturnType<typeof useFolderDialog>['pick'];
}) {
  const folders = client?.machine?.folders ?? [];
  const { folder } = place;
  const choose = (path: string | null) => change({ folder: path });
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Pick aria-label="Folder">
          {folder ? <Folder {...icon} /> : <FolderX {...icon} />}
          <b>{folder ? folderName(folder) : 'No folder'}</b>
        </Pick>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content {...menu} className="w-[360px]">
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
        <MenuItem icon={FolderOpen} onSelect={() => void pick(choose)}>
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
        <Pick aria-label="Machine">
          <MachineIcon client={client} />
          <span className="truncate">{client.name}</span>
        </Pick>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content {...menu} className="w-[340px]">
        {clients.map((each) => {
          const ready = each.machine?.agents.filter((a) => !a.problem) ?? [];
          const online = each.state === 'online';
          return (
            <MenuItem
              key={each.connection.id}
              icon={each.local ? Laptop : Monitor}
              about={
                online
                  ? [
                      each.local && 'This Mac',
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
              {each.name}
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

/** `Signed in · Max plan`, or what is in the way. */
export const agentState = ({ problem, plan }: AgentInfo) =>
  problem ??
  ['Signed in', plan && `${capital(plan)} plan`].filter(Boolean).join(' · ');

export function AgentPicker({
  chosen: { agents, agent, chooseAgent },
}: {
  chosen: Chosen;
}) {
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Pick aria-label="Agent" disabled={!agents.length}>
          <Bot {...icon} />
          {agent ? agentName(agent.kind) : 'No agent'}
        </Pick>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content {...menu} className="w-[340px]">
        {agents.map((each) => (
          <MenuItem
            key={each.kind}
            icon={Bot}
            about={
              <WithCode
                text={[
                  agentState(each),
                  !each.problem && mostUsed(each.windows),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
            }
            disabled={Boolean(each.problem)}
            chosen={each === agent}
            onSelect={() => chooseAgent(each.kind)}
          >
            {agentName(each.kind)}
          </MenuItem>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}
