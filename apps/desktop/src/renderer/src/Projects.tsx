import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  AgentColor,
  Channel,
  Member,
  Project,
  ProjectColor,
  ProjectIcon,
} from '@agent-kit/protocol';
import { cn, DropdownMenu, Popover } from '@agent-kit/ui';
import {
  Archive,
  ArchiveRestore,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Crown,
  Ellipsis,
  Folder,
  Hash,
  House,
  MessageSquare,
  MessagesSquare,
  Monitor,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import type { Client } from './client.ts';
import type { Drag } from './drag.ts';
import { useHoverCard, type HoverCardData } from './HoverCard.tsx';
import { useAttempt, useStored } from './hooks.ts';
import { step } from './order.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { PermissionPicker } from './Pickers.tsx';
import {
  FolderPicker,
  lastPlace,
  MachinePicker,
  usePlace,
  type Place,
} from './places.tsx';
import {
  addChannel,
  addMember,
  changeChannel,
  changeMember,
  changeProject,
  channelsOf,
  clientOf,
  directThreadsOf,
  membersOf,
  moveMember,
  newProject,
  pausedOf,
  removeChannel,
  removeMember,
  removeProject,
  saveProject,
  threadsOf,
  threadsOfChannel,
  useProjects,
} from './projects.ts';
import { MoveItems } from './ThreadMenu.tsx';
import { Header } from './ThreadView.tsx';
import {
  Button,
  Dialog,
  Field,
  IconButton,
  Input,
  MenuItem,
  Option,
  Spin,
  TextArea,
} from './ui.tsx';
import { isUnread } from './When.tsx';
import { ago, count, dayAndTime, folderName } from './words.ts';
import {
  AgentAppearancePicker,
  AgentAvatar,
  clearThreadManuallyUnread,
  elapsedOf,
  getChannelReadAt,
  isChannelTopicManualUnread,
  markChannelTopicsRead,
  projectAppearance,
  ProjectAppearancePicker,
  ProjectBadge,
  shortFolderPath,
  useChannelStats,
  type ChannelStat,
} from './slack.tsx';
import { looked } from './looked.ts';
import { inbox, useWorld, waits, type Entry } from './world.ts';

// Projects in the app: the sidebar section, Home, the page of a project and
// the dialogs that change them. Each change has its tool for the agents and its
// `agent-kit` command, which use the same records.

export const by = (author: string, project: Project) =>
  author === 'owner'
    ? 'you'
    : (project.members.find((m) => m.id === author)?.name ?? author);

const AGENT_LABELS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

function agentDisplay(member: Member): string {
  const base = AGENT_LABELS[member.agent] ?? member.agent;
  return member.model ? `${base} · ${member.model}` : base;
}

/** The topics of these agents that the person has not read. */
const unreadOf = (all: Entry[], members: Member[]) =>
  members.flatMap((m) => threadsOf(all, m).filter((e) => isUnread(e.thread)));

function buildMemberCard(
  project: Project,
  member: Member,
  memberClient: Client | undefined,
  all: Entry[],
  now: number,
  unread: boolean
): HoverCardData {
  const online = memberClient?.state === 'online';
  const paused = pausedOf(project, member);
  const mine = threadsOf(all, member);
  const working = online
    ? mine.find(
        (e) => e.client.state === 'online' && e.thread.status === 'working'
      )
    : undefined;
  const state: HoverCardData['state'] = working
    ? { label: paused ? 'Working · paused' : 'Working', tone: 'working' }
    : paused
      ? { label: 'Paused', tone: 'paused' }
      : !online
        ? { label: 'Offline', tone: 'offline' }
        : unread
          ? { label: 'Unread', tone: 'unread' }
          : { label: 'Idle', tone: 'muted' };

  const meta: HoverCardData['meta'] = [
    {
      icon: <ProjectBadge project={project} size="xs" />,
      text: `${project.name}${project.head === member.id ? ' · Head of staff' : ''}`,
    },
    {
      icon: <Monitor size={13} strokeWidth={1.75} />,
      text: `${memberClient?.name ?? member.machine} · ${online ? 'online' : 'offline'}`,
    },
  ];
  if (member.folder) {
    meta.push({
      icon: <Folder size={13} strokeWidth={1.75} />,
      text: shortFolderPath(member.folder),
    });
  }
  meta.push({
    icon: <AgentIcon kind={member.agent} size={13} />,
    text: agentDisplay(member),
  });

  const ordered = [
    ...(working ? [working] : []),
    ...mine
      .filter((e) => e !== working && !e.thread.archived)
      .sort((a, b) => b.thread.updatedAt - a.thread.updatedAt),
  ];
  const items: NonNullable<HoverCardData['items']> = ordered
    .slice(0, 3)
    .map((e) => {
      const isWork =
        e.client.state === 'online' && e.thread.status === 'working';
      return {
        kind: isWork ? 'working' : isUnread(e.thread) ? 'unread' : 'done',
        text: e.thread.title,
        time: isWork
          ? elapsedOf(e.thread.startedAt, now) || undefined
          : e.thread.updatedAt > 0
            ? ago(e.thread.updatedAt, now)
            : undefined,
      };
    });

  return {
    title: member.name,
    state,
    meta,
    items,
    more: ordered.length > 3 ? `+${ordered.length - 3} more` : undefined,
  };
}

function buildChannelCard(
  project: Project,
  channel: Channel,
  stat: ChannelStat | undefined,
  unread: boolean,
  now: number
): HoverCardData {
  const members = membersOf(project);
  const participants =
    channel.members && channel.members.length > 0
      ? members.filter((m) => channel.members!.includes(m.id))
      : members;
  const meta: HoverCardData['meta'] = [
    {
      icon: <ProjectBadge project={project} size="xs" />,
      text: project.name,
    },
  ];
  if (participants.length > 0) {
    meta.push({
      icon: <Users size={13} strokeWidth={1.75} />,
      text: participants.map((m) => m.name).join(', '),
    });
  }
  if (channel.description) {
    meta.push({
      icon: <MessageSquare size={13} strokeWidth={1.75} />,
      text: channel.description,
    });
  }
  const items: NonNullable<HoverCardData['items']> = (stat?.recent ?? []).map(
    (msg) => {
      const rootId = msg.replyTo ?? msg.id;
      const msgUnread =
        msg.author.kind !== 'person' &&
        msg.createdAt > getChannelReadAt(rootId);
      const body =
        msg.text.replace(/\s+/g, ' ').trim() ||
        (msg.attachments?.length ? 'Sent an attachment' : '');
      return {
        kind: msgUnread ? 'unread' : 'muted',
        text: `${msg.author.kind === 'person' ? 'You' : msg.author.name}: ${body}`,
        time: msg.createdAt > 0 ? ago(msg.createdAt, now) : undefined,
      };
    }
  );
  return {
    title: `# ${channel.name}`,
    state: unread
      ? { label: 'Unread', tone: 'unread' }
      : { label: 'Caught up', tone: 'muted' },
    meta,
    items,
  };
}

function buildProjectCard(
  project: Project,
  all: Entry[],
  clients: Client[],
  now: number,
  unread: boolean
): HoverCardData {
  const channels = channelsOf(project);
  const members = membersOf(project);
  const workingRuns = members.flatMap((m) =>
    threadsOf(all, m).filter(
      (e) => e.client.state === 'online' && e.thread.status === 'working'
    )
  );
  const machineNames = [
    ...new Set(members.map((m) => clientOf(clients, m)?.name ?? m.machine)),
  ];
  const firstFolder = members.find((m) => m.folder)?.folder;
  const state: HoverCardData['state'] = project.paused
    ? { label: 'Paused', tone: 'paused' }
    : workingRuns.length > 0
      ? { label: `${workingRuns.length} working`, tone: 'working' }
      : unread
        ? { label: 'Unread', tone: 'unread' }
        : { label: 'All read', tone: 'muted' };
  const meta: HoverCardData['meta'] = [];
  if (firstFolder) {
    meta.push({
      icon: <Folder size={13} strokeWidth={1.75} />,
      text: shortFolderPath(firstFolder),
    });
  }
  if (machineNames.length > 0) {
    meta.push({
      icon: <Monitor size={13} strokeWidth={1.75} />,
      text: machineNames.join(', '),
    });
  }
  meta.push({
    icon: <Hash size={13} strokeWidth={1.75} />,
    text: `${count(channels.length, 'channel')} · ${count(members.length, 'agent')}`,
  });

  const allRuns = members
    .flatMap((m) =>
      threadsOf(all, m)
        .filter((e) => !e.thread.archived)
        .map((e) => ({ member: m, entry: e }))
    )
    .sort((a, b) => {
      const aw =
        a.entry.client.state === 'online' && a.entry.thread.status === 'working'
          ? 1
          : 0;
      const bw =
        b.entry.client.state === 'online' && b.entry.thread.status === 'working'
          ? 1
          : 0;
      if (aw !== bw) return bw - aw;
      return b.entry.thread.updatedAt - a.entry.thread.updatedAt;
    });
  const items: NonNullable<HoverCardData['items']> = allRuns
    .slice(0, 3)
    .map(({ member, entry }) => {
      const isWork =
        entry.client.state === 'online' && entry.thread.status === 'working';
      return {
        kind: isWork ? 'working' : isUnread(entry.thread) ? 'unread' : 'done',
        text: `${member.name}: ${entry.thread.title}`,
        time: isWork
          ? elapsedOf(entry.thread.startedAt, now) || undefined
          : entry.thread.updatedAt > 0
            ? ago(entry.thread.updatedAt, now)
            : undefined,
      };
    });

  return {
    title: project.name,
    state,
    meta,
    items,
    more: allRuns.length > 3 ? `+${allRuns.length - 3} more` : undefined,
  };
}

/** "Mark as read" for all of them, each on its own machine. */
export function useMarkRead() {
  const attempt = useAttempt();
  return (entries: Entry[]) =>
    void attempt(
      Promise.all(
        entries.map(({ client, thread, key }) => {
          clearThreadManuallyUnread(key);
          return client.call('PATCH', `threads/${thread.id}`, {
            unread: false,
          });
        })
      )
    );
}

/** Unread channel topic roots across all online clients for the given channels. */
export function unreadChannelUpdates(
  clients: readonly Client[],
  channelIds: readonly string[]
): { rootId: string; at: number }[] {
  const byRoot = new Map<string, number>();
  const now = Date.now();
  for (const chId of channelIds) {
    for (const c of clients) {
      for (const m of c.channelMessagesOf(chId)) {
        const rootId = m.replyTo ?? m.id;
        const manual = isChannelTopicManualUnread(rootId);
        if (m.author.kind === 'person' && !manual) continue;
        const at = Math.max(m.createdAt, now);
        if (manual || m.createdAt > getChannelReadAt(rootId)) {
          byRoot.set(rootId, Math.max(byRoot.get(rootId) ?? 0, at));
        }
      }
    }
  }
  return [...byRoot.entries()].map(([rootId, at]) => ({ rootId, at }));
}

function ReadItem({
  entries,
  channelIds = [],
}: {
  entries: Entry[];
  channelIds?: readonly string[];
}) {
  const { clients } = useProjects();
  const markRead = useMarkRead();
  const channelUpdates = unreadChannelUpdates(clients, channelIds);
  const hasAny = entries.length > 0 || channelUpdates.length > 0;
  return (
    <MenuItem
      icon={CheckCheck}
      about={hasAny ? undefined : 'Nothing new to read'}
      disabled={!hasAny}
      onSelect={() => {
        if (entries.length) markRead(entries);
        if (channelUpdates.length) markChannelTopicsRead(channelUpdates);
      }}
    >
      Mark as read
    </MenuItem>
  );
}

/** What the app does with projects, wherever it is asked. */
export type Ask =
  | { kind: 'new' }
  | { kind: 'add'; project: Project }
  | { kind: 'edit'; project: Project; member: Member }
  | { kind: 'remove-member'; project: Project; member: Member }
  | { kind: 'new-channel'; project: Project }
  | { kind: 'edit-channel'; project: Project; channel: Channel }
  | { kind: 'remove-channel'; project: Project; channel: Channel }
  | { kind: 'remove'; project: Project }
  | { kind: 'description'; project: Project };

export function ProjectMenu({
  project,
  onAsk,
  trigger,
  move,
  onArchiveChange,
  open,
  at,
  onOpenChange,
  onClosed,
}: {
  project: Project;
  onAsk: (ask: Ask) => void;
  trigger?: ReactNode | null;
  move?: { up?: () => void; down?: () => void };
  onArchiveChange?: (archived: boolean) => void;
  open?: boolean;
  at?: { x: number; y: number } | null;
  onOpenChange?: (open: boolean) => void;
  onClosed?: () => void;
}) {
  const { showPage, clients } = useProjects();
  const { all } = useWorld();
  const attempt = useAttempt();
  const agents = project.members.length;
  const virtual = trigger === null || Boolean(at);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      {at && trigger}
      <DropdownMenu.Trigger asChild>
        {virtual ? (
          <span
            aria-hidden
            className={
              at
                ? 'pointer-events-none fixed'
                : 'pointer-events-none absolute right-2 top-1/2'
            }
            style={at ? { left: at.x, top: at.y } : undefined}
          />
        ) : (
          trigger
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        align="start"
        sideOffset={at ? 0 : undefined}
        className="min-w-[232px]"
        onCloseAutoFocus={
          onClosed &&
          ((e) => {
            e.preventDefault();
            onClosed();
          })
        }
      >
        <MenuItem
          icon={projectAppearance(project).icon}
          onSelect={() => showPage({ kind: 'project', id: project.id })}
        >
          Open the project
        </MenuItem>
        <ReadItem
          entries={unreadOf(all, project.members)}
          channelIds={channelsOf(project).map((c) => c.id)}
        />
        <MenuItem
          icon={UserPlus}
          onSelect={() => onAsk({ kind: 'add', project })}
        >
          Add an agent…
        </MenuItem>
        <MenuItem
          icon={Hash}
          onSelect={() => onAsk({ kind: 'new-channel', project })}
        >
          New channel…
        </MenuItem>
        <MenuItem
          icon={Pencil}
          onSelect={() => onAsk({ kind: 'description', project })}
        >
          Edit the description
        </MenuItem>
        <MoveItems move={move} />
        <MenuItem
          icon={project.paused ? Play : Pause}
          about={
            project.paused
              ? 'Its agents start what waits'
              : 'Its agents finish their turns and start nothing'
          }
          onSelect={() =>
            void attempt(
              saveProject(
                clients,
                changeProject(project, { paused: !project.paused })
              )
            )
          }
        >
          {project.paused ? 'Resume the project' : 'Pause the project'}
        </MenuItem>
        <MenuItem
          icon={project.archived ? ArchiveRestore : Archive}
          about={
            project.archived
              ? 'Show in Projects again'
              : 'Move to Archived in the sidebar'
          }
          onSelect={() => {
            const nextArchived = !project.archived;
            void attempt(
              saveProject(
                clients,
                changeProject(project, { archived: nextArchived })
              )
            ).then((ok) => {
              if (ok) onArchiveChange?.(nextArchived);
            });
          }}
        >
          {project.archived ? 'Restore project' : 'Archive project'}
        </MenuItem>
        <DropdownMenu.Separator />
        <MenuItem
          icon={Trash2}
          danger={!agents}
          about={
            agents
              ? `Remove its ${agents === 1 ? 'agent' : `${agents} agents`} first`
              : undefined
          }
          disabled={agents > 0}
          onSelect={() => onAsk({ kind: 'remove', project })}
        >
          Remove the project…
        </MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

/** One place up or down among the agents of its project, below the head of staff. */
function useMoveMember() {
  const { clients } = useProjects();
  const attempt = useAttempt();
  return (project: Project, member: Member) => {
    const shown = membersOf(project)
      .filter((m) => m.id !== project.head)
      .map((m) => m.id);
    const by = (to: -1 | 1) => {
      const at = step(shown, member.id, to);
      return at
        ? () =>
            void attempt(
              saveProject(clients, moveMember(project, member.id, at.before))
            )
        : undefined;
    };
    return { up: by(-1), down: by(1) };
  };
}

export function MemberMenu({
  project,
  member,
  onAsk,
  onOpen,
  trigger,
  inRow = false,
  open,
  at,
  onOpenChange,
  onClosed,
}: {
  project: Project;
  member: Member;
  onAsk: (ask: Ask) => void;
  onOpen?: () => void;
  trigger?: ReactNode | null;
  /** In a row of the sidebar, whose keys lead here. */
  inRow?: boolean;
  open?: boolean;
  at?: { x: number; y: number } | null;
  onOpenChange?: (open: boolean) => void;
  /** It is gone, and the focus goes back to its row. */
  onClosed?: () => void;
}) {
  const { clients } = useProjects();
  const { all } = useWorld();
  const head = project.members.find((m) => m.id === project.head);
  const move = useMoveMember()(project, member);
  const defaultTrigger = (
    <IconButton
      icon={Ellipsis}
      size={15}
      label={`Actions for ${member.name}`}
      tip="More"
      tabIndex={inRow ? -1 : undefined}
      className={inRow ? undefined : 'member-more'}
    />
  );
  const visibleTrigger = trigger === null ? null : (trigger ?? defaultTrigger);
  const virtual = trigger === null || Boolean(at);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      {at && visibleTrigger}
      <DropdownMenu.Trigger asChild>
        {virtual ? (
          <span
            aria-hidden
            className={
              at
                ? 'pointer-events-none fixed'
                : 'pointer-events-none absolute right-2 top-1/2'
            }
            style={at ? { left: at.x, top: at.y } : undefined}
          />
        ) : (
          visibleTrigger
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        align={at || inRow ? 'start' : 'end'}
        sideOffset={at ? 0 : undefined}
        className="min-w-[232px]"
        onCloseAutoFocus={
          onClosed &&
          ((e) => {
            e.preventDefault();
            onClosed();
          })
        }
      >
        {onOpen && (
          <MenuItem icon={MessagesSquare} onSelect={onOpen}>
            Open its life
          </MenuItem>
        )}
        <ReadItem entries={unreadOf(all, [member])} />
        <MenuItem
          icon={Pencil}
          onSelect={() => onAsk({ kind: 'edit', project, member })}
        >
          Edit the agent
        </MenuItem>
        <MoveItems move={move} />
        {project.head !== member.id && (
          <MenuItem
            icon={Crown}
            about={head && `${head.name} stays an agent of the project`}
            onSelect={() =>
              void saveProject(
                clients,
                changeProject(project, { head: member.id })
              )
            }
          >
            Make head of staff
          </MenuItem>
        )}
        <MenuItem
          icon={member.paused ? Play : Pause}
          about={
            member.paused
              ? project.paused
                ? 'The project stays paused'
                : 'It starts what waits'
              : 'It finishes its turn and starts nothing'
          }
          onSelect={() =>
            void saveProject(
              clients,
              changeMember(project, member.id, { paused: !member.paused })
            )
          }
        >
          {member.paused ? 'Resume the agent' : 'Pause the agent'}
        </MenuItem>
        <DropdownMenu.Separator />
        <MenuItem
          icon={Trash2}
          danger
          onSelect={() => onAsk({ kind: 'remove-member', project, member })}
        >
          Remove from the project…
        </MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

/** Opens a channel page. */
export function useOpenChannel() {
  const { showPage } = useProjects();
  return (project: Project, channel: Channel) =>
    showPage({ kind: 'channel', project: project.id, id: channel.id });
}

export function ChannelMenu({
  project,
  channel,
  onAsk,
  trigger,
  inRow = false,
  open,
  at,
  onOpenChange,
  onClosed,
}: {
  project: Project;
  channel: Channel;
  onAsk: (ask: Ask) => void;
  trigger?: ReactNode | null;
  inRow?: boolean;
  open?: boolean;
  at?: { x: number; y: number } | null;
  onOpenChange?: (open: boolean) => void;
  onClosed?: () => void;
}) {
  const openChannel = useOpenChannel();
  const { all } = useWorld();
  const unread = threadsOfChannel(all, project, channel).filter((e) =>
    isUnread(e.thread)
  );
  const defaultTrigger = (
    <IconButton
      icon={Ellipsis}
      size={15}
      label={`Actions for #${channel.name}`}
      tip="More"
      tabIndex={inRow ? -1 : undefined}
      className={inRow ? undefined : 'member-more'}
    />
  );
  const visibleTrigger = trigger === null ? null : (trigger ?? defaultTrigger);
  const virtual = trigger === null || Boolean(at);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      {at && visibleTrigger}
      <DropdownMenu.Trigger asChild>
        {virtual ? (
          <span
            aria-hidden
            className={
              at
                ? 'pointer-events-none fixed'
                : 'pointer-events-none absolute right-2 top-1/2'
            }
            style={at ? { left: at.x, top: at.y } : undefined}
          />
        ) : (
          visibleTrigger
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        align={at || inRow ? 'start' : 'end'}
        sideOffset={at ? 0 : undefined}
        className="min-w-[220px]"
        onCloseAutoFocus={
          onClosed &&
          ((e) => {
            e.preventDefault();
            onClosed();
          })
        }
      >
        <MenuItem icon={Hash} onSelect={() => openChannel(project, channel)}>
          Open channel
        </MenuItem>
        <ReadItem entries={unread} channelIds={[channel.id]} />
        <MenuItem
          icon={Pencil}
          onSelect={() => onAsk({ kind: 'edit-channel', project, channel })}
        >
          Edit channel…
        </MenuItem>
        <DropdownMenu.Separator />
        <MenuItem
          icon={Trash2}
          danger
          onSelect={() => onAsk({ kind: 'remove-channel', project, channel })}
        >
          Remove channel…
        </MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

/** Opens the life of an agent. */
export function useOpenMember() {
  const { showPage } = useProjects();
  return (member: Member) => showPage({ kind: 'member', id: member.id });
}

export function ProjectsSection({
  now,
  selected,
  onAsk,
  drag,
  onMoves,
  onMenuClosed,
  channelStats,
}: {
  now: number;
  selected: string | null;
  onAsk: (ask: Ask) => void;
  /** An agent can be dragged to another place in its project. */
  drag: Drag;
  /** The row of `key` may move, and the focus has to follow it. */
  onMoves: (key: string) => void;
  onMenuClosed: () => void;
  channelStats: Map<string, ChannelStat>;
}) {
  const { all } = useWorld();
  const { projects, clients, page, showPage, moveProject } = useProjects();
  const openMember = useOpenMember();
  const openChannel = useOpenChannel();
  const [showProjects, setShowProjects] = useStored('projects-open', true);
  const [folded, setFolded] = useStored<Record<string, boolean>>(
    'project-folds',
    {}
  );
  const [showArchived, setShowArchived] = useStored(
    'archived-projects-open',
    false
  );
  const activeProjects = projects.filter((p) => !p.archived);
  const archivedProjects = projects
    .filter((p) => p.archived)
    .sort((a, b) => b.updated - a.updated);
  const activeIds = activeProjects.map((p) => p.id);
  const moveFor = (id: string) => {
    const by = (to: -1 | 1) => {
      const at = step(activeIds, id, to);
      return at ? () => moveProject(id, at.before) : undefined;
    };
    return { up: by(-1), down: by(1) };
  };
  const focusAfterArchive = (projectId: string, archived: boolean) => {
    setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const target = archived
        ? (document.querySelector<HTMLElement>(
            `nav [data-archived-projects-toggle]`
          ) ??
          document.querySelector<HTMLElement>(`nav [aria-label="New project"]`))
        : document.querySelector<HTMLElement>(
            `nav [data-project-id="${CSS.escape(projectId)}"] .project-open`
          );
      target?.focus();
    }, 0);
  };
  return (
    <>
      <div className="section" {...drag.target('projects', null)}>
        <button
          type="button"
          aria-expanded={showProjects}
          className="flex items-center gap-1 hover:text-foreground"
          onClick={() => setShowProjects(!showProjects)}
        >
          Projects
          {showProjects ? (
            <ChevronDown size={14} strokeWidth={1.75} />
          ) : (
            <ChevronRight size={14} strokeWidth={1.75} />
          )}
        </button>
        <IconButton
          icon={Plus}
          size={14}
          label="New project"
          className="section-add"
          onClick={() => onAsk({ kind: 'new' })}
        />
      </div>
      {showProjects && (
        <ul className="rows" aria-label="Projects">
          {activeProjects.map((project) => {
            const open = !folded[project.id];
            const channels = channelsOf(project);
            const members = membersOf(project);
            const hasChildren = members.length > 0 || channels.length > 0;
            const on = page?.kind === 'project' && page.id === project.id;
            const hasChannelUnread = channels.some((ch) => {
              const mine = threadsOfChannel(all, project, ch);
              return (
                mine.some((e) => isUnread(e.thread)) ||
                Boolean(channelStats.get(ch.id)?.hasUnread)
              );
            });
            const hasMemberUnread = members.some((m) => {
              const mine =
                channels.length > 0
                  ? directThreadsOf(all, m)
                  : threadsOf(all, m);
              return mine.some((e) => isUnread(e.thread));
            });
            const foldedUnread = !open && (hasChannelUnread || hasMemberUnread);
            const anyWorking = members.some((m) =>
              threadsOf(all, m).some(
                (e) =>
                  e.client.state === 'online' && e.thread.status === 'working'
              )
            );
            return (
              <li key={project.id} {...drag.target('projects', project.id)}>
                <ProjectRow
                  project={project}
                  open={open}
                  hasChildren={hasChildren}
                  selected={on}
                  unread={foldedUnread}
                  working={!open && anyWorking}
                  now={now}
                  all={all}
                  clients={clients}
                  drag={drag.source('projects', project.id)}
                  move={moveFor(project.id)}
                  onToggle={() => setFolded({ ...folded, [project.id]: open })}
                  onOpen={() => showPage({ kind: 'project', id: project.id })}
                  onAsk={onAsk}
                  onArchiveChange={(archived) =>
                    focusAfterArchive(project.id, archived)
                  }
                />
                {open && hasChildren && (
                  <ul className="project-kids">
                    {channels.map((channel) => {
                      const mine = threadsOfChannel(all, project, channel);
                      const stat = channelStats.get(channel.id);
                      const chUnread =
                        mine.some((e) => isUnread(e.thread)) ||
                        Boolean(stat?.hasUnread);
                      return (
                        <li key={channel.id}>
                          <ChannelRow
                            project={project}
                            channel={channel}
                            selected={
                              page?.kind === 'channel' &&
                              page.project === project.id &&
                              page.id === channel.id
                            }
                            unread={chUnread}
                            stat={stat}
                            now={now}
                            onMenuOpen={() =>
                              onMoves(`channel/${project.id}/${channel.id}`)
                            }
                            onMenuClosed={onMenuClosed}
                            onAsk={onAsk}
                            onOpen={() => openChannel(project, channel)}
                          />
                        </li>
                      );
                    })}
                    {members.map((member, idx) => {
                      const allMine = threadsOf(all, member);
                      const directMine =
                        channels.length > 0
                          ? directThreadsOf(all, member)
                          : allMine;
                      const working = allMine.some(
                        (e) =>
                          e.client.state === 'online' &&
                          e.thread.status === 'working'
                      );
                      const zone = `agents:${project.id}`;
                      const head = project.head === member.id;
                      const memberSelected =
                        (page?.kind === 'member' && page.id === member.id) ||
                        allMine.some((e) => e.key === selected);
                      return (
                        <li
                          key={member.id}
                          className={
                            idx === 0 && channels.length > 0
                              ? 'project-kids-gap'
                              : undefined
                          }
                          {...drag.target(zone, head ? null : member.id)}
                        >
                          <MemberRow
                            project={project}
                            member={member}
                            selected={memberSelected}
                            unread={directMine.some((e) => isUnread(e.thread))}
                            working={working}
                            all={all}
                            now={now}
                            drag={drag.source(zone, member.id, !head)}
                            onMenuOpen={() => onMoves(`member/${member.id}`)}
                            onMenuClosed={onMenuClosed}
                            onAsk={onAsk}
                            onOpen={() => openMember(member)}
                          />
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {archivedProjects.length > 0 && (
        <>
          <div className="section">
            <button
              type="button"
              data-archived-projects-toggle
              aria-expanded={showArchived}
              className="flex items-center gap-1 hover:text-foreground"
              onClick={() => setShowArchived(!showArchived)}
            >
              Archived
              {showArchived ? (
                <ChevronDown size={14} strokeWidth={1.75} />
              ) : (
                <ChevronRight size={14} strokeWidth={1.75} />
              )}
            </button>
            <span className="ml-auto pr-1 font-normal">
              {archivedProjects.length}
            </span>
          </div>
          {showArchived && (
            <ul className="rows" aria-label="Archived projects">
              {archivedProjects.map((project) => (
                <li key={project.id}>
                  <ArchivedProjectRow
                    project={project}
                    selected={
                      page?.kind === 'project' && page.id === project.id
                    }
                    unread={unreadOf(all, project.members).length > 0}
                    now={now}
                    all={all}
                    clients={clients}
                    onOpen={() => showPage({ kind: 'project', id: project.id })}
                    onAsk={onAsk}
                    onArchiveChange={(archived) =>
                      focusAfterArchive(project.id, archived)
                    }
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

function ProjectRow({
  project,
  open,
  hasChildren,
  selected,
  unread,
  working,
  now,
  all,
  clients,
  drag,
  move,
  onToggle,
  onOpen,
  onAsk,
  onArchiveChange,
}: {
  project: Project;
  open: boolean;
  hasChildren: boolean;
  selected: boolean;
  unread: boolean;
  working: boolean;
  now: number;
  all: Entry[];
  clients: Client[];
  drag: object;
  move: { up?: () => void; down?: () => void };
  onToggle: () => void;
  onOpen: () => void;
  onAsk: (ask: Ask) => void;
  onArchiveChange: (archived: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const hover = useHoverCard(() =>
    buildProjectCard(project, all, clients, now, unread)
  );
  return (
    <div
      ref={box}
      className="project-row"
      data-project-id={project.id}
      data-selected={selected || undefined}
      data-unread={unread || undefined}
      data-menu={menu || undefined}
      aria-current={selected ? 'page' : undefined}
      {...drag}
      {...hover}
      onContextMenu={(e) => {
        if (!box.current?.contains(e.target as Element)) return;
        e.preventDefault();
        setAt(e.button < 0 ? null : { x: e.clientX, y: e.clientY });
        setMenu(true);
      }}
      onClick={(e) => {
        const on = e.target as Element;
        if (!e.currentTarget.contains(on)) return;
        if (on.closest('button')) return;
        onOpen();
        if (hasChildren && !open) onToggle();
      }}
      onKeyDown={(e) => {
        if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
          e.preventDefault();
          setAt(null);
          setMenu(true);
        }
      }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-0.5">
        <button
          type="button"
          aria-label={project.name}
          className="project-open"
          onClick={() => {
            onOpen();
            if (hasChildren && !open) onToggle();
          }}
        >
          <ProjectBadge project={project} size="xs" />
          <span className="truncate">{project.name}</span>
        </button>
        {hasChildren && (
          <button
            type="button"
            className="project-fold-chevron"
            aria-label={
              open ? `Collapse ${project.name}` : `Expand ${project.name}`
            }
            aria-expanded={open}
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
          >
            {open ? (
              <ChevronDown size={14} strokeWidth={1.75} />
            ) : (
              <ChevronRight size={14} strokeWidth={1.75} />
            )}
          </button>
        )}
      </div>
      <DropdownMenu>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className="project-add"
            aria-label={`Add to ${project.name}`}
            onClick={(e) => e.stopPropagation()}
          >
            <Plus size={13} strokeWidth={2} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" className="min-w-[172px]">
          <MenuItem
            icon={Hash}
            onSelect={() => onAsk({ kind: 'new-channel', project })}
          >
            New channel…
          </MenuItem>
          <MenuItem
            icon={UserPlus}
            onSelect={() => onAsk({ kind: 'add', project })}
          >
            Add an agent…
          </MenuItem>
          <MenuItem icon={projectAppearance(project).icon} onSelect={onOpen}>
            Open the project
          </MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu>
      {project.paused ? (
        <span role="img" aria-label="Paused" className="row-status">
          <Pause size={12} strokeWidth={2} />
        </span>
      ) : working ? (
        <span role="img" aria-label="Working" className="row-status">
          <Spin size={12} />
        </span>
      ) : null}
      <ProjectMenu
        project={project}
        onAsk={onAsk}
        move={move}
        trigger={null}
        open={menu}
        at={at}
        onOpenChange={(next) => {
          if (!next) setAt(null);
          setMenu(next);
        }}
        onClosed={() =>
          box.current?.querySelector<HTMLElement>('.project-open')?.focus()
        }
        onArchiveChange={onArchiveChange}
      />
    </div>
  );
}

function ArchivedProjectRow({
  project,
  selected,
  unread,
  now,
  all,
  clients,
  onOpen,
  onAsk,
  onArchiveChange,
}: {
  project: Project;
  selected: boolean;
  unread: boolean;
  now: number;
  all: Entry[];
  clients: Client[];
  onOpen: () => void;
  onAsk: (ask: Ask) => void;
  onArchiveChange: (archived: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const hover = useHoverCard(() =>
    buildProjectCard(project, all, clients, now, unread)
  );
  return (
    <div
      ref={box}
      className="project-row"
      data-project-id={project.id}
      data-selected={selected || undefined}
      data-unread={unread || undefined}
      data-menu={menu || undefined}
      aria-current={selected ? 'page' : undefined}
      {...hover}
      onContextMenu={(e) => {
        if (!box.current?.contains(e.target as Element)) return;
        e.preventDefault();
        setAt(e.button < 0 ? null : { x: e.clientX, y: e.clientY });
        setMenu(true);
      }}
      onKeyDown={(e) => {
        if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
          e.preventDefault();
          setAt(null);
          setMenu(true);
        }
      }}
    >
      <button
        type="button"
        className="project-open text-muted-foreground"
        onClick={onOpen}
      >
        <Archive size={14} strokeWidth={1.75} className="shrink-0" />
        <span className="truncate">{project.name}</span>
      </button>
      {project.paused && (
        <span role="img" aria-label="Paused" className="row-status">
          <Pause size={12} strokeWidth={2} />
        </span>
      )}
      <ProjectMenu
        project={project}
        onAsk={onAsk}
        trigger={null}
        open={menu}
        at={at}
        onOpenChange={(next) => {
          if (!next) setAt(null);
          setMenu(next);
        }}
        onClosed={() =>
          box.current?.querySelector<HTMLElement>('.project-open')?.focus()
        }
        onArchiveChange={onArchiveChange}
      />
    </div>
  );
}

function ChannelRow({
  project,
  channel,
  selected,
  unread,
  stat,
  now,
  onMenuOpen,
  onMenuClosed,
  onAsk,
  onOpen,
}: {
  project: Project;
  channel: Channel;
  selected: boolean;
  unread: boolean;
  stat: ChannelStat | undefined;
  now: number;
  onMenuOpen: () => void;
  onMenuClosed: () => void;
  onAsk: (ask: Ask) => void;
  onOpen: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const hover = useHoverCard(() =>
    buildChannelCard(project, channel, stat, unread, now)
  );
  return (
    <div
      ref={box}
      className="row channel-row"
      data-line
      data-key={`channel/${project.id}/${channel.id}`}
      data-selected={selected || undefined}
      data-unread={unread || undefined}
      data-menu={menu || undefined}
      {...hover}
      onClick={(e) => {
        const on = e.target as Element;
        if (!e.currentTarget.contains(on)) return;
        if (!on.closest('button:not(.row-open)')) onOpen();
      }}
      onContextMenu={(e) => {
        if (!box.current?.contains(e.target as Element)) return;
        e.preventDefault();
        setAt(e.button < 0 ? null : { x: e.clientX, y: e.clientY });
        onMenuOpen();
        setMenu(true);
      }}
      onKeyDown={(e) => {
        if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
          e.preventDefault();
          setAt(null);
          onMenuOpen();
          setMenu(true);
        }
      }}
    >
      <div className="row-first">
        <span className="row-mark text-muted-foreground">
          <Hash size={13} strokeWidth={2} />
        </span>
        <button type="button" tabIndex={-1} className="row-open">
          {channel.name}
        </button>
      </div>
      <ChannelMenu
        project={project}
        channel={channel}
        onAsk={onAsk}
        inRow
        trigger={null}
        open={menu}
        at={at}
        onOpenChange={(open) => {
          if (open) onMenuOpen();
          else setAt(null);
          setMenu(open);
        }}
        onClosed={onMenuClosed}
      />
    </div>
  );
}

function MemberRow({
  project,
  member,
  selected,
  unread,
  working,
  all,
  now,
  drag,
  onMenuOpen,
  onMenuClosed,
  onAsk,
  onOpen,
}: {
  project: Project;
  member: Member;
  selected: boolean;
  unread: boolean;
  working: boolean;
  all: Entry[];
  now: number;
  drag: object;
  onMenuOpen: () => void;
  onMenuClosed: () => void;
  onAsk: (ask: Ask) => void;
  onOpen: () => void;
}) {
  const { clients } = useProjects();
  const box = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const memberClient = clientOf(clients, member);
  const online = memberClient?.state === 'online';
  const paused = pausedOf(project, member);
  const hover = useHoverCard(() =>
    buildMemberCard(project, member, memberClient, all, now, unread)
  );
  return (
    <div
      ref={box}
      className="row member-row"
      data-line
      data-key={`member/${member.id}`}
      data-selected={selected || undefined}
      data-unread={unread || undefined}
      data-menu={menu || undefined}
      {...drag}
      {...hover}
      onClick={(e) => {
        // Not on its menu, nor in a dialog that the menu opened.
        const on = e.target as Element;
        if (!e.currentTarget.contains(on)) return;
        if (!on.closest('button:not(.row-open)')) onOpen();
      }}
      onContextMenu={(e) => {
        if (!box.current?.contains(e.target as Element)) return;
        e.preventDefault();
        setAt(e.button < 0 ? null : { x: e.clientX, y: e.clientY });
        onMenuOpen();
        setMenu(true);
      }}
      onKeyDown={(e) => {
        if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
          e.preventDefault();
          setAt(null);
          onMenuOpen();
          setMenu(true);
        }
      }}
    >
      <div className="row-first">
        <span className="row-mark">
          <AgentAvatar
            name={member.name}
            color={member.color}
            icon={member.icon}
            size="xs"
            offline={!online}
          />
        </span>
        <button type="button" tabIndex={-1} className="row-open">
          {member.name}
        </button>
        {working ? (
          <span role="img" aria-label="Working" className="row-status">
            <Spin size={12} />
          </span>
        ) : paused ? (
          <span role="img" aria-label="Paused" className="row-status">
            <Pause size={12} strokeWidth={2} />
          </span>
        ) : null}
      </div>
      <MemberMenu
        project={project}
        member={member}
        onAsk={onAsk}
        onOpen={onOpen}
        inRow
        trigger={null}
        open={menu}
        at={at}
        onOpenChange={(open) => {
          if (open) onMenuOpen();
          else setAt(null);
          setMenu(open);
        }}
        onClosed={onMenuClosed}
      />
    </div>
  );
}

function HomeAgentChip({
  project,
  member,
  all,
  clients,
  now,
  onOpen,
}: {
  project: Project;
  member: Member;
  all: Entry[];
  clients: Client[];
  now: number;
  onOpen: () => void;
}) {
  const mClient = clientOf(clients, member);
  const online = mClient?.state === 'online';
  const paused = pausedOf(project, member);
  const working =
    online &&
    threadsOf(all, member).some(
      (e) => e.client.state === 'online' && e.thread.status === 'working'
    );
  const unread = directThreadsOf(all, member).some((e) => isUnread(e.thread));
  const hover = useHoverCard(() =>
    buildMemberCard(project, member, mClient, all, now, unread)
  );
  return (
    <button
      type="button"
      className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-accent/55 px-2 py-1 text-xs transition-colors hover:bg-accent"
      onClick={onOpen}
      {...hover}
    >
      <AgentAvatar
        name={member.name}
        color={member.color}
        icon={member.icon}
        size="xs"
        offline={!online}
      />
      <span
        className={cn(
          'truncate font-medium',
          paused ? 'text-muted-foreground' : 'text-foreground'
        )}
      >
        {member.name}
      </span>
      {paused ? (
        <span role="img" aria-label="Paused" className="text-muted-foreground">
          <Pause size={11} strokeWidth={2} />
        </span>
      ) : working ? (
        <span role="img" aria-label="Working" className="text-muted-foreground">
          <Spin size={11} />
        </span>
      ) : null}
    </button>
  );
}

function HomeProjectCard({
  project,
  all,
  clients,
  waiting,
  channelStats,
  now,
  onAsk,
  onOpenProject,
  onOpenInbox,
  onOpenMember,
  onOpenChannel,
}: {
  project: Project;
  all: Entry[];
  clients: Client[];
  waiting: ReturnType<typeof inbox>;
  channelStats: Map<string, ChannelStat>;
  now: number;
  onAsk: (ask: Ask) => void;
  onOpenProject: () => void;
  onOpenInbox: () => void;
  onOpenMember: (m: Member) => void;
  onOpenChannel: (ch: Channel) => void;
}) {
  const [menu, setMenu] = useState(false);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const accent = projectAppearance(project);
  const channels = channelsOf(project);
  const ordered = membersOf(project);
  const working = ordered.filter((m) =>
    threadsOf(all, m).some(
      (e) => e.client.state === 'online' && e.thread.status === 'working'
    )
  ).length;
  const threadMentions = waiting.filter((i) =>
    project.members.some((m) => m.id === i.entry.thread.member)
  ).length;
  const channelMentions = channels.reduce(
    (sum, ch) => sum + (channelStats.get(ch.id)?.mentions ?? 0),
    0
  );
  const mentionCount = threadMentions + channelMentions;
  const channelUnreadTotal = channels.reduce(
    (sum, ch) => sum + (channelStats.get(ch.id)?.unread ?? 0),
    0
  );
  const unreadCount =
    unreadOf(all, project.members).length + channelUnreadTotal;
  const firstFolder = ordered.find((m) => m.folder)?.folder;
  const subline = [
    firstFolder && folderName(firstFolder),
    count(project.members.length, 'agent'),
    count(channels.length, 'channel'),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <article
      data-project-card={project.id}
      aria-label={project.name}
      className="home-project-card"
      onContextMenu={(e) => {
        e.preventDefault();
        setAt(e.button < 0 ? null : { x: e.clientX, y: e.clientY });
        setMenu(true);
      }}
    >
      <div className={cn('h-[3px] w-full', accent.bar)} />
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-start gap-2.5">
          <button
            type="button"
            className="group flex min-w-0 flex-1 items-start gap-2.5 text-left"
            onClick={onOpenProject}
          >
            <ProjectBadge project={project} />
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[15px] font-semibold leading-5 text-foreground group-hover:underline">
                {project.name}
              </b>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                {subline}
              </span>
            </span>
          </button>
          <ProjectMenu
            project={project}
            onAsk={onAsk}
            open={menu}
            at={at}
            onOpenChange={(next) => {
              if (!next) setAt(null);
              setMenu(next);
            }}
            trigger={
              <IconButton
                icon={Ellipsis}
                size={15}
                label={`Actions for ${project.name}`}
                tip="More"
                className="-mr-1 -mt-0.5 h-7 w-7"
                onClick={() => {
                  setAt(null);
                  setMenu(true);
                }}
              />
            }
          />
        </div>

        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            className="home-kpi transition-colors hover:brightness-95"
            data-warm={mentionCount > 0 || undefined}
            aria-label={`${mentionCount} ${mentionCount === 1 ? 'mention' : 'mentions'} in ${project.name}`}
            onClick={onOpenInbox}
          >
            <span
              className={cn(
                'text-[16px] font-semibold leading-5 tabular-nums',
                mentionCount > 0
                  ? 'text-amber-700 dark:text-amber-300'
                  : 'text-foreground'
              )}
            >
              {mentionCount}
            </span>
            <span
              className={cn(
                'mt-0.5 text-[11.5px]',
                mentionCount > 0
                  ? 'text-amber-700/90 dark:text-amber-300/90'
                  : 'text-muted-foreground'
              )}
            >
              mention you
            </span>
          </button>
          <div className="home-kpi">
            <span className="text-[16px] font-semibold leading-5 tabular-nums text-foreground">
              {working} of {project.members.length}
            </span>
            <span className="mt-0.5 text-[11.5px] text-muted-foreground">
              work now
            </span>
          </div>
          <div className="home-kpi">
            <span className="text-[16px] font-semibold leading-5 tabular-nums text-foreground">
              {unreadCount}
            </span>
            <span className="mt-0.5 text-[11.5px] text-muted-foreground">
              new messages
            </span>
          </div>
        </div>

        {ordered.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {ordered.map((m) => (
              <HomeAgentChip
                key={m.id}
                project={project}
                member={m}
                all={all}
                clients={clients}
                now={now}
                onOpen={() => onOpenMember(m)}
              />
            ))}
          </div>
        )}

        {channels.length > 0 && (
          <div className="mt-auto flex flex-wrap gap-1.5 border-t pt-2.5">
            {channels.map((ch) => {
              const chUnread =
                threadsOfChannel(all, project, ch).some((e) =>
                  isUnread(e.thread)
                ) || Boolean(channelStats.get(ch.id)?.hasUnread);
              return (
                <button
                  key={ch.id}
                  type="button"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md bg-accent/55 px-2 py-0.5 text-xs transition-colors hover:bg-accent',
                    chUnread
                      ? 'font-bold text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  onClick={() => onOpenChannel(ch)}
                >
                  <Hash size={11} strokeWidth={chUnread ? 2.4 : 2} />
                  <span>{ch.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </article>
  );
}

export function Home({ before, now }: { before: ReactNode; now: number }) {
  const { all } = useWorld();
  const { projects, showPage, clients } = useProjects();
  const openMember = useOpenMember();
  const openChannel = useOpenChannel();
  const activeProjects = useMemo(
    () => projects.filter((p) => !p.archived),
    [projects]
  );
  const archivedCount = projects.length - activeProjects.length;
  const [ask, setAsk] = useState<Ask | null>(null);
  const channelStats = useChannelStats(activeProjects, clients);

  const activeMembers = useMemo(
    () => new Set(activeProjects.flatMap((p) => p.members.map((m) => m.id))),
    [activeProjects]
  );
  const archivedMembers = useMemo(
    () =>
      new Set(
        projects
          .filter((p) => p.archived)
          .flatMap((p) => p.members.map((m) => m.id))
      ),
    [projects]
  );
  const waiting = inbox(all)
    .filter(waits)
    .filter(
      (i) =>
        !i.entry.thread.member || !archivedMembers.has(i.entry.thread.member)
    );
  const totalChannelMentions = [...channelStats.values()].reduce(
    (sum, s) => sum + s.mentions,
    0
  );
  const totalMentions = waiting.length + totalChannelMentions;
  const agentsWorking = new Set(
    all
      .filter(
        (e) =>
          e.client.state === 'online' &&
          e.thread.member &&
          activeMembers.has(e.thread.member) &&
          e.thread.status === 'working'
      )
      .map((e) => e.thread.member)
  ).size;

  const handleAsk = (next: Ask) => {
    if (next.kind === 'description') {
      showPage({
        kind: 'project',
        id: next.project.id,
        editInstructions: true,
      });
      return;
    }
    setAsk(next);
  };

  return (
    <>
      <Header before={before}>
        <House size={16} strokeWidth={1.75} className="text-muted-foreground" />
        <h1 className="font-medium">Home</h1>
        {looked.at && (
          <span className="ml-auto hidden text-xs text-muted-foreground sm:inline">
            You last looked {dayAndTime(looked.at, now)}
          </span>
        )}
      </Header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8 pt-4">
        <div className="mx-auto max-w-[1040px]">
          {activeProjects.length === 0 ? (
            <div className="mt-8 max-w-[440px]">
              <h2 className="text-xl font-semibold leading-7 tracking-[-0.01em]">
                {archivedCount > 0 ? 'No active project' : 'No project yet'}
              </h2>
              <p className="mt-3 text-muted-foreground">
                {archivedCount > 0
                  ? `${count(archivedCount, 'project')} ${archivedCount === 1 ? 'is' : 'are'} archived in the sidebar. Restore one any time, or start a new one.`
                  : 'A project brings together instructions, channels, and agents that work on it. Your ordinary threads stay as they are.'}
              </p>
              <Button className="mt-4" onClick={() => setAsk({ kind: 'new' })}>
                <Plus size={14} strokeWidth={2} />
                New project
              </Button>
            </div>
          ) : (
            <>
              <p className="mb-4 text-[14.5px] text-foreground">
                {count(activeProjects.length, 'project')} ·{' '}
                {agentsWorking === 0
                  ? '0 agents work'
                  : agentsWorking === 1
                    ? '1 agent works'
                    : `${agentsWorking} agents work`}
                {totalMentions > 0 && (
                  <>
                    {' · '}
                    <button
                      type="button"
                      className="font-medium text-info-text hover:underline"
                      onClick={() => showPage({ kind: 'inbox' })}
                    >
                      {totalMentions === 1
                        ? '1 mentions you in the Inbox'
                        : `${totalMentions} mention you in the Inbox`}
                    </button>
                  </>
                )}
              </p>

              <section
                className="grid grid-cols-2 gap-4 max-[820px]:grid-cols-1"
                aria-label="Projects"
              >
                {activeProjects.map((project) => (
                  <HomeProjectCard
                    key={project.id}
                    project={project}
                    all={all}
                    clients={clients}
                    waiting={waiting}
                    channelStats={channelStats}
                    now={now}
                    onAsk={handleAsk}
                    onOpenProject={() =>
                      showPage({ kind: 'project', id: project.id })
                    }
                    onOpenInbox={() => showPage({ kind: 'inbox' })}
                    onOpenMember={openMember}
                    onOpenChannel={(ch) => openChannel(project, ch)}
                  />
                ))}
              </section>
            </>
          )}
        </div>
      </div>
      <Asked ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

/** The dialog that a menu or a button asked for. */
export function Asked({
  ask,
  onClose,
}: {
  ask: Ask | null;
  onClose: () => void;
}) {
  if (!ask) return null;
  switch (ask.kind) {
    case 'new':
      return <NewProject onClose={onClose} />;
    case 'add':
      return <AgentDialog project={ask.project} onClose={onClose} />;
    case 'edit':
      return (
        <AgentDialog
          project={ask.project}
          member={ask.member}
          onClose={onClose}
        />
      );
    case 'remove-member':
      return (
        <RemoveMember
          project={ask.project}
          member={ask.member}
          onClose={onClose}
        />
      );
    case 'new-channel':
      return <ChannelDialog project={ask.project} onClose={onClose} />;
    case 'edit-channel':
      return (
        <ChannelDialog
          project={ask.project}
          channel={ask.channel}
          onClose={onClose}
        />
      );
    case 'remove-channel':
      return (
        <RemoveChannel
          project={ask.project}
          channel={ask.channel}
          onClose={onClose}
        />
      );
    case 'remove':
      return <RemoveProject project={ask.project} onClose={onClose} />;
    case 'description':
      return null;
  }
}

/** Saves, or says why it could not. */
function useSave(onClose: () => void) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (save: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await save();
      onClose();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { problem, busy, run };
}

function NewProject({ onClose }: { onClose: () => void }) {
  const { clients } = useProjects();
  const { showPage } = useProjects();
  const nameId = useId();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState<ProjectColor | undefined>(undefined);
  const [icon, setIcon] = useState<ProjectIcon | undefined>(undefined);
  const { problem, busy, run } = useSave(onClose);
  return (
    <Dialog
      title="New project"
      about="A project has no machine and no folder. Its agents have."
      wide
      onClose={onClose}
      onSubmit={() =>
        run(async () => {
          const base = newProject(name, description);
          const project: Project = {
            ...base,
            ...(color !== undefined && { color }),
            ...(icon !== undefined && { icon }),
          };
          await saveProject(clients, project);
          showPage({ kind: 'project', id: project.id });
        })
      }
      buttons={
        <>
          <Button kind="second" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim() || busy}>
            Create
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameId} className="font-medium">
            Name
          </label>
          <div className="flex items-center gap-2.5">
            <Popover.Root modal>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  aria-label="Choose icon and colour"
                  data-tip="Choose icon and colour"
                  className="rounded-lg ring-1 ring-border ring-offset-2 ring-offset-background transition-shadow hover:ring-foreground/50"
                >
                  <ProjectBadge
                    name={name.trim() || 'Project'}
                    color={color}
                    icon={icon}
                    size="md"
                  />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="start"
                  sideOffset={6}
                  className="z-[60] w-[320px] rounded-xl border bg-popover p-3 shadow-pop"
                >
                  <ProjectAppearancePicker
                    name={name.trim() || 'Project'}
                    color={color}
                    icon={icon}
                    onChange={(next) => {
                      if (next.color !== undefined) setColor(next.color);
                      if (next.icon !== undefined) setIcon(next.icon);
                    }}
                  />
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            <Input
              id={nameId}
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="flex-1"
            />
          </div>
        </div>
        <Field
          label="Description"
          help="Goes into every thread of this project. Say what it is, where things are, and your rules. Documents stay where they are: put a link here."
          problem={problem}
        >
          <TextArea
            rows={7}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}

/** Where a new agent works: like the first agent of the project. */
const placeOf = (clients: Client[], project: Project): Partial<Place> => {
  const first = project.members[0];
  const last = lastPlace();
  if (!first) return { ...last, workspace: null };
  const client = clientOf(clients, first);
  return {
    ...last,
    machine: client?.connection.id ?? last.machine,
    elasticMachine: first.elasticMachine ?? null,
    workspace: null,
    folder: first.folder,
    agent: first.agent,
    model: first.model,
    effort: first.effort,
    permission: first.permission,
  };
};

function AgentDialog({
  project,
  member,
  onClose,
}: {
  project: Project;
  member?: Member;
  onClose: () => void;
}) {
  const { clients } = useProjects();
  const nameId = useId();
  const [state, setState] = useState<Partial<Place>>(() =>
    member
      ? {
          machine: clientOf(clients, member)?.connection.id ?? null,
          elasticMachine: member.elasticMachine ?? null,
          folder: member.folder,
          agent: member.agent,
          model: member.model,
          effort: member.effort,
          permission: member.permission,
        }
      : placeOf(clients, project)
  );
  const chosen = usePlace(clients, [state, setState]);
  const { client, agent, agents, place, change, chooseAgent } = chosen;
  const [name, setName] = useState(member?.name ?? '');
  const [role, setRole] = useState(member?.role ?? '');
  const [color, setColor] = useState<AgentColor | undefined>(member?.color);
  const [icon, setIcon] = useState<ProjectIcon | undefined>(member?.icon);
  const [head, setHead] = useState(!project.head);
  const { problem, busy, run } = useSave(onClose);
  const picker = {
    agent,
    value: place,
    onChange: change,
    side: 'bottom',
    disabled: client?.state !== 'online',
  } as const;
  const save = () =>
    run(async () => {
      if (!client || !place.agent) throw new Error('Choose a machine.');
      const targetFolder =
        place.folder || (place.elasticMachine ? '/workspace' : null);
      if (!targetFolder) throw new Error('Choose a folder.');
      const fields = {
        name: name.trim(),
        role,
        machine: client.name,
        ...(place.elasticMachine && { elasticMachine: place.elasticMachine }),
        folder: targetFolder,
        agent: place.agent,
        model: place.model,
        effort: place.effort,
        permission: place.permission,
        ...(color !== undefined && { color }),
      };
      const taken = project.members.some(
        (m) =>
          m.id !== member?.id &&
          m.name.toLowerCase() === fields.name.toLowerCase()
      );
      if (taken)
        throw new Error(`${project.name} already has an agent ${fields.name}.`);
      await saveProject(
        clients,
        member
          ? changeMember(project, member.id, {
              ...fields,
              elasticMachine: place.elasticMachine ?? null,
              icon: icon ?? null,
            })
          : addMember(
              project,
              { ...fields, ...(icon !== undefined && { icon }) },
              head
            )
      );
    });
  const box = 'flex h-[34px] items-center rounded-lg border px-1';
  return (
    <Dialog
      title={member ? `Edit ${member.name}` : `Add an agent to ${project.name}`}
      wide
      onClose={onClose}
      onSubmit={() => void save()}
      buttons={
        <>
          <Button kind="second" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim() || busy}>
            {member ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameId} className="font-medium">
            Name
          </label>
          <div className="flex items-center gap-2.5">
            <Popover.Root modal>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  aria-label="Choose icon and colour"
                  data-tip="Choose icon and colour"
                  className="rounded-lg ring-1 ring-border ring-offset-2 ring-offset-background transition-shadow hover:ring-foreground/50"
                >
                  <AgentAvatar
                    name={name.trim() || 'Agent'}
                    color={color}
                    icon={icon}
                    size="md"
                  />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="start"
                  sideOffset={6}
                  className="z-[60] w-[320px] rounded-xl border bg-popover p-3 shadow-pop"
                >
                  <AgentAppearancePicker
                    name={name.trim() || 'Agent'}
                    color={color}
                    icon={icon}
                    onChange={(next) => {
                      if (next.color !== undefined) setColor(next.color);
                      if (next.icon !== undefined)
                        setIcon(next.icon ?? undefined);
                    }}
                  />
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            <Input
              id={nameId}
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="flex-1"
            />
          </div>
        </div>
        <Field label="Role" help="Goes into every thread of this agent, whole.">
          <TextArea
            rows={3}
            value={role}
            onChange={(e) => setRole(e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">Machine</span>
            <div className={box}>
              {clients.length > 1 ||
              clients.some(
                (c) => (c.machine?.elasticMachines?.length ?? 0) > 0
              ) ? (
                <MachinePicker chosen={chosen} clients={clients} />
              ) : (
                <span className="px-2">{client?.name}</span>
              )}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">Folder</span>
            <div className={box}>
              <FolderPicker chosen={chosen} allowWorkspace={false} />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">Model</span>
            <div className={box}>
              <ModelPicker
                {...picker}
                agents={agents}
                onAgent={chooseAgent}
                onOpen={() => client?.refresh()}
                done
              />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">Permission</span>
            <div className={box}>
              <PermissionPicker {...picker} />
            </div>
          </div>
        </div>
        {!member && (
          <Option
            role="checkbox"
            on={head}
            about={
              project.head
                ? 'It gets what you write to the project.'
                : 'The first agent of a project is its head of staff. You can change that later.'
            }
            disabled={!project.head}
            className="!border-transparent !bg-transparent !p-0"
            onClick={() => setHead(!head)}
          >
            Head of staff
          </Option>
        )}
        {problem && (
          <p role="alert" className="text-xs text-destructive-text">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function RemoveMember({
  project,
  member,
  onClose,
}: {
  project: Project;
  member: Member;
  onClose: () => void;
}) {
  const { clients } = useProjects();
  const { problem, busy, run } = useSave(onClose);
  return (
    <Dialog
      title={`Remove ${member.name} from ${project.name}?`}
      onClose={onClose}
      buttons={
        <>
          <Button kind="second" autoFocus onClick={onClose}>
            Cancel
          </Button>
          <Button
            kind="danger"
            disabled={busy}
            onClick={() =>
              void run(() =>
                saveProject(clients, removeMember(project, member.id))
              )
            }
          >
            Remove
          </Button>
        </>
      }
    >
      <p>
        Its threads stay, under Threads. Its summary stays on {member.machine}.
        {project.head === member.id && project.members.length > 1
          ? ` ${project.members.find((m) => m.id !== member.id)!.name} becomes the head of staff.`
          : ''}
      </p>
      {problem && (
        <p role="alert" className="text-xs text-destructive-text">
          {problem}
        </p>
      )}
    </Dialog>
  );
}

function ChannelDialog({
  project,
  channel,
  onClose,
}: {
  project: Project;
  channel?: Channel;
  onClose: () => void;
}) {
  const { clients, showPage } = useProjects();
  const [name, setName] = useState(channel?.name ?? '');
  const [description, setDescription] = useState(channel?.description ?? '');
  const [allAgents, setAllAgents] = useState(channel?.members === undefined);
  const [picked, setPicked] = useState<string[]>(
    channel?.members !== undefined
      ? channel.members
      : project.members.map((m) => m.id)
  );
  const { problem, busy, run } = useSave(onClose);
  const clean = name
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .replace(/^#+/, '')
    .trim();
  const needsSelection =
    project.members.length > 0 && !allAgents && picked.length === 0;
  const toggleMember = (id: string) =>
    setPicked((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  const save = () =>
    run(async () => {
      if (!clean) throw new Error('Give the channel a name.');
      if (needsSelection)
        throw new Error(
          'Choose at least one agent, or select All project agents.'
        );
      const taken = (project.channels ?? []).some(
        (c) =>
          c.id !== channel?.id &&
          !c.archived &&
          c.name.toLowerCase() === clean.toLowerCase()
      );
      if (taken)
        throw new Error(`${project.name} already has a channel #${clean}.`);
      const members = allAgents || !project.members.length ? undefined : picked;
      if (channel) {
        await saveProject(
          clients,
          changeChannel(project, channel.id, {
            name: clean,
            description,
            members,
          })
        );
      } else {
        const { project: next, channel: created } = addChannel(project, {
          name: clean,
          description,
          members,
        });
        await saveProject(clients, next);
        showPage({ kind: 'channel', project: next.id, id: created.id });
      }
    });
  return (
    <Dialog
      title={
        channel ? `Edit #${channel.name}` : `New channel in ${project.name}`
      }
      about="A shared topical channel where project agents collaborate in one timeline."
      wide
      onClose={onClose}
      onSubmit={() => void save()}
      buttons={
        <>
          <Button kind="second" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!clean || needsSelection || busy}>
            {channel ? 'Save' : 'Create'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field
          label="Name"
          help="Short topic name, such as release-0-4 or design."
        >
          <Input
            autoFocus
            placeholder="parser-rewrite"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label="Description"
          help="Optional. Shared with every agent that starts a topic in this channel."
        >
          <TextArea
            rows={3}
            placeholder="Goal, scope, or links for this channel"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        {project.members.length > 0 && (
          <div className="flex flex-col gap-2">
            <span className="font-medium">Participating agents</span>
            <Option
              role="checkbox"
              on={allAgents}
              about="Includes every agent of the project, including ones added later."
              className="!border-transparent !bg-transparent !p-0"
              onClick={() => setAllAgents(!allAgents)}
            >
              All project agents
            </Option>
            {!allAgents && (
              <>
                <div className="flex flex-wrap gap-2 pt-1">
                  {membersOf(project).map((m) => {
                    const on = picked.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[13px] transition-colors',
                          on
                            ? 'border-foreground bg-accent font-medium text-foreground'
                            : 'border-border text-muted-foreground hover:text-foreground'
                        )}
                        onClick={() => toggleMember(m.id)}
                      >
                        <AgentIcon kind={m.agent} size={12} />
                        {m.name}
                      </button>
                    );
                  })}
                </div>
                {needsSelection && (
                  <p className="text-xs text-muted-foreground">
                    Choose at least one agent, or select All project agents.
                  </p>
                )}
              </>
            )}
          </div>
        )}
        {problem && (
          <p role="alert" className="text-xs text-destructive-text">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function RemoveChannel({
  project,
  channel,
  onClose,
}: {
  project: Project;
  channel: Channel;
  onClose: () => void;
}) {
  const { clients, page, showPage } = useProjects();
  const { problem, busy, run } = useSave(onClose);
  return (
    <Dialog
      title={`Remove #${channel.name}?`}
      onClose={onClose}
      buttons={
        <>
          <Button kind="second" autoFocus onClick={onClose}>
            Cancel
          </Button>
          <Button
            kind="danger"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await saveProject(clients, removeChannel(project, channel.id));
                if (
                  page?.kind === 'channel' &&
                  page.project === project.id &&
                  page.id === channel.id
                )
                  showPage({ kind: 'project', id: project.id });
              })
            }
          >
            Remove
          </Button>
        </>
      }
    >
      <p>
        Its threads stay under their agents and in All threads. The channel
        itself is removed from every machine.
      </p>
      {problem && (
        <p role="alert" className="text-xs text-destructive-text">
          {problem}
        </p>
      )}
    </Dialog>
  );
}

function RemoveProject({
  project,
  onClose,
}: {
  project: Project;
  onClose: () => void;
}) {
  const { clients } = useProjects();
  const { showPage } = useProjects();
  const { problem, busy, run } = useSave(onClose);
  return (
    <Dialog
      title={`Remove ${project.name}?`}
      onClose={onClose}
      buttons={
        <>
          <Button kind="second" autoFocus onClick={onClose}>
            Cancel
          </Button>
          <Button
            kind="danger"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await removeProject(clients, project.id);
                showPage({ kind: 'home' });
              })
            }
          >
            Remove
          </Button>
        </>
      }
    >
      <p>Its description goes from every machine.</p>
      {problem && (
        <p role="alert" className={cn('text-xs text-destructive-text')}>
          {problem}
        </p>
      )}
    </Dialog>
  );
}
