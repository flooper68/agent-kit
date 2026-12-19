import { useRef, useState } from 'react';
import type {
  AgentInfo,
  AgentKind,
  ElasticMachineSummary,
  WorkspaceSource,
} from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import {
  Box,
  Folder,
  FolderOpen,
  FolderX,
  GitBranch,
  Laptop,
  Monitor,
  Plus,
  Server,
} from 'lucide-react';
import { fitting, type Choices } from './choices.ts';
import type { Client } from './client.ts';
import { FolderDialog } from './FolderDialog.tsx';
import { readStored, useStored } from './hooks.ts';
import { ShortHint, shortOf } from './Short.tsx';
import { Button, Dialog, Field, Input, MenuItem, Pick } from './ui.tsx';
import { agentName, clock, folderName, shortPath } from './words.ts';
import { computer } from './computer.ts';

// Where a new thread works: the machine (physical or scalable), the folder or
// workspace source, the agent and its model.

export interface Place extends Choices {
  machine: string | null;
  elasticMachine?: string | null;
  workspace?: WorkspaceSource | null;
  agent: AgentKind | null;
  folder: string | null;
}

const FIRST: Place = {
  machine: null,
  elasticMachine: null,
  workspace: null,
  agent: null,
  folder: null,
  model: null,
  effort: null,
  permission: 'ask',
};

export const syntheticElasticAgent = (
  kind: AgentKind,
  hostInfo?: AgentInfo
): AgentInfo => ({
  kind,
  name: agentName(kind),
  installed: true,
  signedIn: true,
  version: hostInfo?.version ?? null,
  plan: null,
  windows: [],
  models: hostInfo?.models ?? [],
  permissions: ['ask', 'edits', 'auto', 'full'],
  commands: hostInfo?.commands ?? [],
  problem: null,
});

/** What the last new thread was started with. */
export const lastPlace = (): Place => ({
  ...FIRST,
  ...readStored<Place>('last-choices', FIRST),
});

/** The next new thread is on this machine. */
export function choosePlace(machine: string) {
  const last = readStored<Place>('last-choices', FIRST);
  if (last.machine === machine && !last.elasticMachine) return;
  const next = {
    ...last,
    machine,
    elasticMachine: null,
    workspace: null,
    folder: null,
  };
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

  const elasticList = client?.machine?.elasticMachines ?? [];
  const elastic: ElasticMachineSummary | null = last.elasticMachine
    ? (elasticList.find((m) => m.id === last.elasticMachine) ?? null)
    : null;

  // When targeting an elastic machine, bypass host provider off/uninstalled gates
  // so elastic Claude works even when host Claude is disabled.
  const hostAgents = client?.machine?.agents ?? [];
  const here: AgentInfo[] = elastic
    ? (elastic.agents.length
        ? elastic.agents
        : (['claude'] as AgentKind[])
      ).map((kind) =>
        syntheticElasticAgent(
          kind,
          hostAgents.find((a) => a.kind === kind)
        )
      )
    : hostAgents;

  const on = here.filter((a) => !a.off);
  const agents = on.length ? on : here;
  const agent =
    agents.find((a) => a.kind === last.agent) ??
    agents.find((a) => !a.problem) ??
    agents[0];
  const place: Place = { ...last };
  if (client) {
    place.machine = client.connection.id;
    // The folder was on a machine that has been removed.
    if (last.machine && last.machine !== place.machine) {
      place.folder = null;
      place.elasticMachine = null;
      place.workspace = null;
    }
  }
  if (last.elasticMachine && !elastic && client?.state === 'online') {
    place.elasticMachine = null;
    place.workspace = null;
    place.folder = null;
  }
  if (agent) {
    if (last.agent && last.agent !== agent.kind)
      place.model = place.effort = null;
    Object.assign(place, { agent: agent.kind }, fitting(agent, place));
  }
  const change = (part: Partial<Place>) => setPlace({ ...place, ...part });
  return {
    client,
    elastic,
    agents,
    agent,
    place,
    change,
    chooseAgent: (kind: AgentKind, model: string | null) => {
      const next = agents.find((a) => a.kind === kind);
      const choices = { ...place, model, effort: null };
      change({ agent: kind, ...(next ? fitting(next, choices) : choices) });
    },
    chooseMachine: (id: string) =>
      change({
        machine: id,
        elasticMachine: null,
        workspace: null,
        folder: null,
      }),
    chooseElastic: (clientId: string, summary: ElasticMachineSummary) =>
      change({
        machine: clientId,
        elasticMachine: summary.id,
        workspace: summary.browseFolders
          ? { kind: 'folder', path: summary.defaultCwd || '/workspace' }
          : { kind: 'blank' },
        folder: summary.defaultCwd || '/workspace',
      }),
  };
}
export type Chosen = ReturnType<typeof usePlace>;

const menu = { align: 'start', side: 'bottom' } as const;
const icon = { size: 14, strokeWidth: 1.75 };

function GitWorkspaceDialog({
  initial,
  onChoose,
  onClose,
}: {
  initial?: { repo: string; ref?: string };
  onChoose: (ws: WorkspaceSource) => void;
  onClose: () => void;
}) {
  const [repo, setRepo] = useState(initial?.repo ?? '');
  const [ref, setRef] = useState(initial?.ref ?? '');
  return (
    <Dialog
      title="Clone git repository into container"
      onClose={onClose}
      onSubmit={() => {
        const cleanRepo = repo.trim();
        if (!cleanRepo) return;
        const cleanRef = ref.trim();
        onChoose({
          kind: 'git',
          repo: cleanRepo,
          ...(cleanRef && { ref: cleanRef }),
        });
        onClose();
      }}
      buttons={
        <>
          <Button kind="second" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!repo.trim()}>
            Use repository
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <Field
          label="Repository"
          help="GitHub owner/repo or https:// URL cloned shallowly into /workspace."
        >
          <Input
            autoFocus
            value={repo}
            placeholder="owner/repo or https://github.com/owner/repo.git"
            onChange={(e) => setRepo(e.target.value)}
          />
        </Field>
        <Field
          label="Branch, tag, or commit (optional)"
          help="Leave blank to check out the repository default branch."
        >
          <Input
            value={ref}
            placeholder="main"
            onChange={(e) => setRef(e.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}

export function FolderPicker({
  chosen: { client, elastic, place, change },
  allowWorkspace = true,
}: {
  chosen: Chosen;
  /** False in Project Agent setup where `Member` only stores `folder`, not `workspace`. */
  allowWorkspace?: boolean;
}) {
  const [browsing, setBrowsing] = useState(false);
  const [gitDialog, setGitDialog] = useState(false);
  const browse = useRef(false);
  const openGit = useRef(false);

  // Scalable machines without host folder browsing offer a Workspace picker (or fixed cwd for Project Agents).
  if (elastic && !elastic.browseFolders) {
    if (!allowWorkspace) {
      return (
        <span className="inline-flex items-center gap-1.5 px-2 text-xs text-muted-foreground">
          <Folder {...icon} />
          <span className="truncate font-mono">
            {elastic.defaultCwd || '/workspace'}
          </span>
        </span>
      );
    }
    const ws = place.workspace ?? { kind: 'blank' as const };
    const isGit = ws.kind === 'git';
    const label = isGit
      ? `${ws.repo}${ws.ref ? `@${ws.ref}` : ''}`
      : elastic.defaultCwd || '/workspace';
    return (
      <>
        <DropdownMenu>
          <DropdownMenu.Trigger asChild>
            <Pick aria-label="Workspace">
              {isGit ? <GitBranch {...icon} /> : <Folder {...icon} />}
              <b className="max-w-[200px] truncate">{label}</b>
            </Pick>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content
            {...menu}
            className="w-[340px]"
            onCloseAutoFocus={() => {
              if (openGit.current) setGitDialog(true);
              openGit.current = false;
            }}
          >
            <DropdownMenu.Label>Container workspace</DropdownMenu.Label>
            <MenuItem
              icon={Folder}
              about={`Fresh empty directory at ${elastic.defaultCwd || '/workspace'}`}
              chosen={!isGit}
              onSelect={() =>
                change({
                  workspace: { kind: 'blank' },
                  folder: elastic.defaultCwd || '/workspace',
                })
              }
            >
              Blank workspace
            </MenuItem>
            <MenuItem
              icon={GitBranch}
              about="Shallow clone a repository when the container boots"
              chosen={isGit}
              onSelect={() => (openGit.current = true)}
            >
              Git repository…
            </MenuItem>
          </DropdownMenu.Content>
        </DropdownMenu>
        {gitDialog && (
          <GitWorkspaceDialog
            initial={isGit ? ws : undefined}
            onChoose={(nextWs) =>
              change({
                workspace: nextWs,
                folder: elastic.defaultCwd || '/workspace',
              })
            }
            onClose={() => setGitDialog(false)}
          />
        )}
      </>
    );
  }

  const isManaged = Boolean(elastic?.browseFolders);
  const managedFolders =
    isManaged && client && elastic
      ? [
          ...new Set([
            elastic.defaultCwd || '/workspace',
            ...[...client.threads.values()]
              .filter((t) => t.elastic?.machineId === elastic.id && t.folder)
              .sort((a, b) => b.createdAt - a.createdAt)
              .map((t) => t.folder),
          ]),
        ]
      : [];
  const folders = isManaged ? managedFolders : (client?.machine?.folders ?? []);
  const { folder } = place;
  const choose = (path: string | null) =>
    isManaged
      ? change({
          folder: path || elastic?.defaultCwd || '/workspace',
          workspace: {
            kind: 'folder',
            path: path || elastic?.defaultCwd || '/workspace',
          },
        })
      : change({ folder: path });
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
              <DropdownMenu.Label>
                {isManaged
                  ? `Folders on ${elastic!.name}`
                  : `Recent on ${client?.name}`}
              </DropdownMenu.Label>
              {folders.slice(0, 8).map((path) => (
                <MenuItem
                  key={path}
                  icon={Folder}
                  note={isManaged ? path : shortPath(path)}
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
          {!isManaged && (
            <MenuItem
              icon={FolderX}
              about="The thread gets its own empty folder"
              chosen={!folder}
              onSelect={() => choose(null)}
            >
              No folder
            </MenuItem>
          )}
        </DropdownMenu.Content>
      </DropdownMenu>
      {browsing && client && (
        <FolderDialog
          client={client}
          elastic={isManaged ? (elastic ?? undefined) : undefined}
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

const driverLabel = (id: string) =>
  ({ docker: 'Docker', k8s: 'Kubernetes', kubernetes: 'Kubernetes' })[id] ?? id;

export function MachinePicker({
  clients,
  chosen: { client, elastic, chooseMachine, chooseElastic },
  onAdd,
}: {
  clients: Client[];
  chosen: Chosen;
  onAdd?: () => void;
}) {
  const elasticTargets = clients.flatMap((each) =>
    each.state === 'online'
      ? (each.machine?.elasticMachines ?? []).map((summary) => ({
          host: each,
          summary,
        }))
      : []
  );

  const managedTargets = elasticTargets.filter(
    ({ summary }) => summary.kind === 'managed'
  );
  const scalableTargets = elasticTargets.filter(
    ({ summary }) => summary.kind !== 'managed'
  );

  if (!client || (clients.length < 2 && elasticTargets.length === 0 && !onAdd))
    return null;

  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Pick aria-label="Machine" className="shrink-0">
          {elastic ? (
            elastic.kind === 'managed' ? (
              <Server {...icon} />
            ) : (
              <Box {...icon} />
            )
          ) : (
            <MachineIcon client={client} />
          )}
          <b>{elastic ? elastic.name : client.name}</b>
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
              chosen={each === client && !elastic}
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
        {managedTargets.length > 0 && (
          <>
            <DropdownMenu.Separator />
            <DropdownMenu.Label>Managed machines</DropdownMenu.Label>
            {managedTargets.map(({ host, summary }) => (
              <MenuItem
                key={`${host.connection.id}:${summary.id}`}
                icon={Server}
                about={[
                  driverLabel(summary.driver),
                  clients.length > 1 && `on ${host.name}`,
                  summary.activeInstances > 0
                    ? 'Running'
                    : summary.sleepingInstances > 0
                      ? 'Paused'
                      : 'Ready',
                ]
                  .filter(Boolean)
                  .join(' · ')}
                chosen={elastic?.id === summary.id && host === client}
                onSelect={() => chooseElastic(host.connection.id, summary)}
              >
                {summary.name}
              </MenuItem>
            ))}
          </>
        )}
        {scalableTargets.length > 0 && (
          <>
            <DropdownMenu.Separator />
            <DropdownMenu.Label>Scalable machines</DropdownMenu.Label>
            {scalableTargets.map(({ host, summary }) => (
              <MenuItem
                key={`${host.connection.id}:${summary.id}`}
                icon={Box}
                about={[
                  driverLabel(summary.driver),
                  clients.length > 1 && `on ${host.name}`,
                  `${summary.activeInstances}/${summary.maxInstances} running`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                chosen={elastic?.id === summary.id && host === client}
                onSelect={() => chooseElastic(host.connection.id, summary)}
              >
                {summary.name}
              </MenuItem>
            ))}
          </>
        )}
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
