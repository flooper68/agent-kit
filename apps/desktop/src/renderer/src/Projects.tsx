import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type {
  Channel,
  ChannelMessage,
  Member,
  Project,
  ProjectHistory,
  Version,
} from '@agent-kit/protocol';
import { cn, DropdownMenu } from '@agent-kit/ui';
import {
  Archive,
  ArchiveRestore,
  Boxes,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Crown,
  Ellipsis,
  Hash,
  History,
  House,
  MessagesSquare,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import { mergeChannelStreams } from './channels.ts';
import type { Client } from './client.ts';
import { Composer } from './Composer.tsx';
import type { Drag } from './drag.ts';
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
  channelMembersOf,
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
  summaryOf,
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
  TextArea,
} from './ui.tsx';
import { AllThreads } from './AllThreads.tsx';
import { LatelyPart } from './Lately.tsx';
import { Dot, isUnread, strongestOf, When } from './When.tsx';
import { agentName, ago, count, dayAndTime, folderName } from './words.ts';
import {
  AgentAvatar,
  elapsedOf,
  getChannelReadAt,
  hasYouMention,
  projectAccent,
  ProjectBadge,
  subscribeChannelRead,
} from './slack.tsx';
import { looked } from './looked.ts';
import { inbox, keyOf, useWorld, waits, type Entry } from './world.ts';

// Projects in the app: the sidebar section, Home, the page of a project and
// the dialogs that change them. Each change has its tool for the agents and its
// `agent-kit` command, which use the same records.

const icon = { size: 15, strokeWidth: 1.75 } as const;
export const by = (author: string, project: Project) =>
  author === 'owner'
    ? 'you'
    : (project.members.find((m) => m.id === author)?.name ?? author);

/** The newest activity of a project: a thread of one of its agents. */
const lastOf = (all: Entry[], project: Project) =>
  Math.max(
    project.updated,
    ...project.members.flatMap((m) =>
      threadsOf(all, m).map((e) => e.thread.updatedAt)
    )
  );

/** The topics of these agents that the person has not read. */
const unreadOf = (all: Entry[], members: Member[]) =>
  members.flatMap((m) => threadsOf(all, m).filter((e) => isUnread(e.thread)));

/** Most urgent thread for a row badge: waiting > failed > working > newest. */
const priorityThread = (entries: Entry[]) =>
  entries.find(
    (e) => e.thread.ask?.wanted || e.thread.status === 'needs_you'
  ) ??
  entries.find((e) => e.thread.status === 'failed') ??
  entries.find((e) => e.thread.status === 'working') ??
  entries[0];

/** "Mark as read" for all of them, each on its own machine. */
function useMarkRead() {
  const attempt = useAttempt();
  return (entries: Entry[]) =>
    void attempt(
      Promise.all(
        entries.map(({ client, thread }) =>
          client.call('PATCH', `threads/${thread.id}`, { unread: false })
        )
      )
    );
}

function ReadItem({ entries }: { entries: Entry[] }) {
  const markRead = useMarkRead();
  return (
    <MenuItem
      icon={CheckCheck}
      about={entries.length ? undefined : 'Nothing new to read'}
      disabled={!entries.length}
      onSelect={() => markRead(entries)}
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

function PausedMark() {
  return (
    <span
      role="img"
      aria-label="Paused"
      data-tip="Paused: starts nothing until it is resumed"
      className="shrink-0 text-muted-foreground"
    >
      <Pause size={12} strokeWidth={2} />
    </span>
  );
}

export function useAsk() {
  const [ask, setAsk] = useState<Ask | null>(null);
  return { ask, setAsk };
}

export function ProjectMenu({
  project,
  onAsk,
  trigger,
  move,
  onArchiveChange,
}: {
  project: Project;
  onAsk: (ask: Ask) => void;
  trigger: ReactNode;
  move?: { up?: () => void; down?: () => void };
  onArchiveChange?: (archived: boolean) => void;
}) {
  const { showPage, clients } = useProjects();
  const { all } = useWorld();
  const attempt = useAttempt();
  const agents = project.members.length;
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" className="min-w-[232px]">
        <MenuItem
          icon={Boxes}
          onSelect={() => showPage({ kind: 'project', id: project.id })}
        >
          Open the project
        </MenuItem>
        <ReadItem entries={unreadOf(all, project.members)} />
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
  onOpenChange,
  onClosed,
}: {
  project: Project;
  member: Member;
  onAsk: (ask: Ask) => void;
  onOpen?: () => void;
  trigger?: ReactNode;
  /** In a row of the sidebar, whose keys lead here. */
  inRow?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** It is gone, and the focus goes back to its row. */
  onClosed?: () => void;
}) {
  const { clients } = useProjects();
  const { all } = useWorld();
  const head = project.members.find((m) => m.id === project.head);
  const move = useMoveMember()(project, member);
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        {trigger ?? (
          <IconButton
            icon={Ellipsis}
            size={15}
            label={`Actions for ${member.name}`}
            tip="More"
            tabIndex={inRow ? -1 : undefined}
            className={inRow ? undefined : 'member-more'}
          />
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        align={inRow ? 'start' : 'end'}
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
  onOpenChange,
  onClosed,
}: {
  project: Project;
  channel: Channel;
  onAsk: (ask: Ask) => void;
  trigger?: ReactNode;
  inRow?: boolean;
  onOpenChange?: (open: boolean) => void;
  onClosed?: () => void;
}) {
  const openChannel = useOpenChannel();
  const { all } = useWorld();
  const unread = threadsOfChannel(all, project, channel).filter((e) =>
    isUnread(e.thread)
  );
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        {trigger ?? (
          <IconButton
            icon={Ellipsis}
            size={15}
            label={`Actions for #${channel.name}`}
            tip="More"
            tabIndex={inRow ? -1 : undefined}
            className={inRow ? undefined : 'member-more'}
          />
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        align={inRow ? 'start' : 'end'}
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
        <ReadItem entries={unread} />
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
}: {
  now: number;
  selected: string | null;
  onAsk: (ask: Ask) => void;
  /** An agent can be dragged to another place in its project. */
  drag: Drag;
  /** The row of `key` may move, and the focus has to follow it. */
  onMoves: (key: string) => void;
  onMenuClosed: () => void;
}) {
  const { all } = useWorld();
  const { projects, page, showPage, moveProject } = useProjects();
  const openMember = useOpenMember();
  const openChannel = useOpenChannel();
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
        <h2>Projects</h2>
        <IconButton
          icon={Plus}
          size={15}
          label="New project"
          className="ml-auto h-6 w-6"
          onClick={() => onAsk({ kind: 'new' })}
        />
      </div>
      <ul className="rows" aria-label="Projects">
        {activeProjects.map((project) => {
          const open = !folded[project.id];
          const channels = channelsOf(project);
          const hasChildren = project.members.length > 0 || channels.length > 0;
          const on = page?.kind === 'project' && page.id === project.id;
          // Folded, the project shows the strongest mark of its agents.
          const mark =
            open || !project.members.length
              ? null
              : strongestOf(
                  project.members.flatMap((m) =>
                    threadsOf(all, m).map((e) => e.thread)
                  )
                );
          return (
            <li key={project.id} {...drag.target('projects', project.id)}>
              <div
                className="project-row"
                data-project-id={project.id}
                data-selected={on || undefined}
                data-unread={
                  (mark && unreadOf(all, project.members).length > 0) ||
                  undefined
                }
                aria-current={on ? 'page' : undefined}
                {...drag.source('projects', project.id)}
              >
                <button
                  type="button"
                  className="project-open"
                  onClick={() => showPage({ kind: 'project', id: project.id })}
                >
                  <Boxes {...icon} className="shrink-0 text-muted-foreground" />
                  <span className="truncate font-medium">{project.name}</span>
                </button>
                {project.paused && <PausedMark />}
                <span className="project-end">
                  <span className="when-time">
                    {ago(lastOf(all, project), now)}
                  </span>
                  {mark && <Dot {...mark} />}
                  <ProjectMenu
                    project={project}
                    onAsk={onAsk}
                    move={moveFor(project.id)}
                    onArchiveChange={(archived) =>
                      focusAfterArchive(project.id, archived)
                    }
                    trigger={
                      <IconButton
                        icon={Ellipsis}
                        size={15}
                        label={`Actions for ${project.name}`}
                        tip="More"
                        className="project-more"
                      />
                    }
                  />
                </span>
                {hasChildren && (
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-label={open ? 'Fold' : 'Unfold'}
                    className="project-fold"
                    onClick={() => setFolded({ ...folded, [project.id]: open })}
                  >
                    {open ? (
                      <ChevronDown size={14} strokeWidth={1.75} />
                    ) : (
                      <ChevronRight size={14} strokeWidth={1.75} />
                    )}
                  </button>
                )}
              </div>
              {open && hasChildren && (
                <ul className="kids">
                  {channels.length > 0 && (
                    <>
                      <li className="project-group">
                        <span>Channels</span>
                        <IconButton
                          icon={Plus}
                          size={13}
                          label={`New channel in ${project.name}`}
                          className="ml-auto h-5 w-5"
                          onClick={() =>
                            onAsk({ kind: 'new-channel', project })
                          }
                        />
                      </li>
                      {channels.map((channel) => {
                        const mine = threadsOfChannel(all, project, channel);
                        const newest = priorityThread(mine);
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
                              newest={newest}
                              unread={mine.some((e) => isUnread(e.thread))}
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
                      {project.members.length > 0 && (
                        <li className="project-group">
                          <span>Agents</span>
                        </li>
                      )}
                    </>
                  )}
                  {membersOf(project).map((member) => {
                    // When a project has channels, agent rows highlight 1:1 unread
                    // separately from channel unread; status still surfaces urgent work.
                    const allMine = threadsOf(all, member);
                    const directMine =
                      channels.length > 0
                        ? directThreadsOf(all, member)
                        : allMine;
                    const newest =
                      priorityThread(directMine) ?? priorityThread(allMine);
                    const zone = `agents:${project.id}`;
                    const head = project.head === member.id;
                    return (
                      <li
                        key={member.id}
                        {...drag.target(zone, head ? null : member.id)}
                      >
                        <MemberRow
                          project={project}
                          member={member}
                          selected={
                            (page?.kind === 'member' &&
                              page.id === member.id) ||
                            (newest !== undefined && newest.key === selected)
                          }
                          newest={newest}
                          unread={directMine.some((e) => isUnread(e.thread))}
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
              {archivedProjects.map((project) => {
                const on = page?.kind === 'project' && page.id === project.id;
                const mark = !project.members.length
                  ? null
                  : strongestOf(
                      project.members.flatMap((m) =>
                        threadsOf(all, m).map((e) => e.thread)
                      )
                    );
                return (
                  <li key={project.id}>
                    <div
                      className="project-row"
                      data-project-id={project.id}
                      data-selected={on || undefined}
                      data-unread={
                        (mark && unreadOf(all, project.members).length > 0) ||
                        undefined
                      }
                      aria-current={on ? 'page' : undefined}
                    >
                      <button
                        type="button"
                        className="project-open text-muted-foreground"
                        onClick={() =>
                          showPage({ kind: 'project', id: project.id })
                        }
                      >
                        <Archive
                          size={14}
                          strokeWidth={1.75}
                          className="shrink-0"
                        />
                        <span className="truncate font-medium">
                          {project.name}
                        </span>
                      </button>
                      {project.paused && <PausedMark />}
                      <span className="project-end">
                        <span className="when-time">
                          {ago(lastOf(all, project), now)}
                        </span>
                        {mark && <Dot {...mark} />}
                        <ProjectMenu
                          project={project}
                          onAsk={onAsk}
                          onArchiveChange={(archived) =>
                            focusAfterArchive(project.id, archived)
                          }
                          trigger={
                            <IconButton
                              icon={Ellipsis}
                              size={15}
                              label={`Actions for ${project.name}`}
                              tip="More"
                              className="project-more"
                            />
                          }
                        />
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </>
  );
}

function ChannelRow({
  project,
  channel,
  selected,
  newest,
  unread,
  now,
  onMenuOpen,
  onMenuClosed,
  onAsk,
  onOpen,
}: {
  project: Project;
  channel: Channel;
  selected: boolean;
  newest: Entry | undefined;
  unread: boolean;
  now: number;
  onMenuOpen: () => void;
  onMenuClosed: () => void;
  onAsk: (ask: Ask) => void;
  onOpen: () => void;
}) {
  const [menu, setMenu] = useState(false);
  return (
    <div
      className="row channel-row"
      data-line
      data-key={`channel/${project.id}/${channel.id}`}
      data-selected={selected || undefined}
      data-unread={unread || undefined}
      data-menu={menu || undefined}
      onClick={(e) => {
        const on = e.target as Element;
        if (!e.currentTarget.contains(on)) return;
        if (!on.closest('button:not(.row-open)')) onOpen();
      }}
    >
      <div className="row-first">
        <span className="row-mark text-muted-foreground">
          <Hash size={13} strokeWidth={2} />
        </span>
        <button type="button" tabIndex={-1} className="row-open">
          {channel.name}
        </button>
        <span className="row-end">
          {newest && <When thread={newest.thread} now={now} unread={unread} />}
          <span className="row-buttons">
            <ChannelMenu
              project={project}
              channel={channel}
              onAsk={onAsk}
              inRow
              onOpenChange={(open) => {
                if (open) onMenuOpen();
                setMenu(open);
              }}
              onClosed={onMenuClosed}
            />
          </span>
        </span>
      </div>
    </div>
  );
}

function MemberRow({
  project,
  member,
  selected,
  newest,
  unread,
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
  newest: Entry | undefined;
  /** One of its topics is not read, maybe not the newest. */
  unread: boolean;
  now: number;
  drag: object;
  onMenuOpen: () => void;
  onMenuClosed: () => void;
  onAsk: (ask: Ask) => void;
  onOpen: () => void;
}) {
  const [menu, setMenu] = useState(false);
  return (
    <div
      className="row member-row"
      data-line
      data-key={`member/${member.id}`}
      data-selected={selected || undefined}
      data-unread={unread || undefined}
      data-menu={menu || undefined}
      {...drag}
      onClick={(e) => {
        // Not on its menu, nor in a dialog that the menu opened.
        const on = e.target as Element;
        if (!e.currentTarget.contains(on)) return;
        if (!on.closest('button:not(.row-open)')) onOpen();
      }}
    >
      <div className="row-first">
        <span
          role="img"
          aria-label={agentName(member.agent)}
          className="row-mark"
        >
          <AgentIcon kind={member.agent} size={13} />
        </span>
        <button type="button" tabIndex={-1} className="row-open">
          {member.name}
        </button>
        {project.head === member.id && (
          <span
            role="img"
            aria-label="Head of staff"
            data-tip="Head of staff"
            className="shrink-0 text-muted-foreground"
          >
            <Crown size={12} strokeWidth={2} />
          </span>
        )}
        {pausedOf(project, member) && <PausedMark />}
        <span className="row-elsewhere max-w-[45%] truncate">
          {member.machine}
        </span>
        <span className="row-end">
          {newest && <When thread={newest.thread} now={now} unread={unread} />}
          <span className="row-buttons">
            <MemberMenu
              project={project}
              member={member}
              onAsk={onAsk}
              onOpen={onOpen}
              inRow
              onOpenChange={(open) => {
                if (open) onMenuOpen();
                setMenu(open);
              }}
              onClosed={onMenuClosed}
            />
          </span>
        </span>
      </div>
    </div>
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
  const [channelTick, setChannelTick] = useState(0);

  const onlineChatClients = useMemo(
    () =>
      clients.filter(
        (c) => c.state === 'online' && Boolean(c.machine?.channelChat)
      ),
    [clients]
  );
  const chatSig = onlineChatClients
    .map((c) => c.connection.id)
    .sort()
    .join(',');

  useEffect(() => {
    const unsubs = [
      subscribeChannelRead(() => setChannelTick((n) => n + 1)),
      ...onlineChatClients.map((c) =>
        c.channelChanged.subscribe(() => setChannelTick((n) => n + 1))
      ),
    ];
    return () => unsubs.forEach((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by chatSig
  }, [chatSig]);

  const channelIdsSig = activeProjects
    .flatMap((p) => channelsOf(p).map((c) => c.id))
    .sort()
    .join(',');

  useEffect(() => {
    if (!onlineChatClients.length || !channelIdsSig) return;
    let cancelled = false;
    const ids = channelIdsSig.split(',');
    void Promise.all(
      ids.flatMap((chId) =>
        onlineChatClients.map(async (client) => {
          try {
            const { messages } = await client.call<{
              messages: ChannelMessage[];
            }>('GET', `channels/${chId}/messages`);
            if (cancelled) return;
            for (const m of messages) client.putChannelMessage(m);
          } catch {
            /* ignore unavailable channel */
          }
        })
      )
    ).then(() => {
      if (!cancelled) setChannelTick((n) => n + 1);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by channelIdsSig + chatSig
  }, [channelIdsSig, chatSig]);

  // Compute unread channel topic and `@you` mention counts per channel so Home
  // KPIs agree with Inbox.
  const channelStats = useMemo(() => {
    void channelTick;
    const byChannel = new Map<string, { unread: number; mentions: number }>();
    for (const project of activeProjects) {
      for (const ch of channelsOf(project)) {
        const stream = mergeChannelStreams(
          onlineChatClients.map((c) => c.channelMessagesOf(ch.id))
        );
        if (!stream.length) continue;
        const roots: ChannelMessage[] = [];
        const repliesByRoot = new Map<string, ChannelMessage[]>();
        for (const msg of stream) {
          if (msg.replyTo) {
            const list = repliesByRoot.get(msg.replyTo) ?? [];
            list.push(msg);
            repliesByRoot.set(msg.replyTo, list);
          } else {
            roots.push(msg);
          }
        }
        let unread = 0;
        let mentions = 0;
        for (const root of roots) {
          const replies = repliesByRoot.get(root.id) ?? [];
          const full = [root, ...replies];
          const mentionsYou = full.some(
            (m) => m.author.kind !== 'person' && hasYouMention(m.text)
          );
          const hasPerson = full.some((m) => m.author.kind === 'person');
          if (!replies.length && !mentionsYou && !hasPerson) continue;
          const updatedAt = Math.max(...full.map((m) => m.createdAt));
          const lastMsg = full.at(-1)!;
          if (
            lastMsg.author.kind !== 'person' &&
            updatedAt > getChannelReadAt(root.id)
          ) {
            unread += 1;
            if (mentionsYou) mentions += 1;
          }
        }
        byChannel.set(ch.id, { unread, mentions });
      }
    }
    return byChannel;
  }, [activeProjects, onlineChatClients, channelTick]);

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
      showPage({ kind: 'project', id: next.project.id });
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
                {activeProjects.map((project) => {
                  const accent = projectAccent(project.name);
                  const channels = channelsOf(project);
                  const ordered = membersOf(project);
                  const working = ordered.filter((m) =>
                    threadsOf(all, m).some(
                      (e) =>
                        e.client.state === 'online' &&
                        e.thread.status === 'working'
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
                      key={project.id}
                      data-project-card={project.id}
                      aria-label={project.name}
                      className="home-project-card"
                    >
                      <div className={cn('h-[3px] w-full', accent.bar)} />
                      <div className="flex flex-1 flex-col gap-3 p-4">
                        <div className="flex items-start gap-2.5">
                          <button
                            type="button"
                            className="group flex min-w-0 flex-1 items-start gap-2.5 text-left"
                            onClick={() =>
                              showPage({ kind: 'project', id: project.id })
                            }
                          >
                            <ProjectBadge name={project.name} />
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
                            onAsk={handleAsk}
                            trigger={
                              <IconButton
                                icon={Ellipsis}
                                size={15}
                                label={`Actions for ${project.name}`}
                                tip="More"
                                className="-mr-1 -mt-0.5 h-7 w-7"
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
                            onClick={() => showPage({ kind: 'inbox' })}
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
                            {ordered.map((m) => {
                              const online =
                                clientOf(clients, m)?.state === 'online';
                              const busy = online
                                ? threadsOf(all, m).find(
                                    (e) =>
                                      e.client.state === 'online' &&
                                      e.thread.status === 'working'
                                  )
                                : undefined;
                              const elapsed = elapsedOf(
                                busy?.thread.startedAt,
                                now
                              );
                              const stateText = busy
                                ? `${busy.thread.title.slice(0, 18)}${busy.thread.title.length > 18 ? '…' : ''}${elapsed ? ` · ${elapsed}` : ''}`
                                : !online
                                  ? 'offline'
                                  : pausedOf(project, m)
                                    ? 'paused'
                                    : 'idle';
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs transition-colors hover:bg-accent"
                                  onClick={() => openMember(m)}
                                >
                                  <AgentAvatar
                                    name={m.name}
                                    size="xs"
                                    online={online}
                                  />
                                  <span className="font-medium text-foreground">
                                    {m.name}
                                  </span>
                                  <span className="truncate text-muted-foreground">
                                    {stateText}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {channels.length > 0 && (
                          <div className="mt-auto flex flex-wrap gap-1.5 border-t pt-2.5">
                            {channels.map((ch) => {
                              const chUnread =
                                threadsOfChannel(all, project, ch).filter((e) =>
                                  isUnread(e.thread)
                                ).length +
                                (channelStats.get(ch.id)?.unread ?? 0);
                              return (
                                <button
                                  key={ch.id}
                                  type="button"
                                  className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                                  onClick={() => openChannel(project, ch)}
                                >
                                  <Hash size={11} strokeWidth={2} />
                                  <span className="font-medium text-foreground">
                                    {ch.name}
                                  </span>
                                  {chUnread > 0 && (
                                    <span className="font-semibold tabular-nums text-info-text">
                                      {chUnread}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </section>
            </>
          )}
        </div>
      </div>
      <Asked ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

/** Where the history of a project is: a machine that is online and has it. */
export const historyOf = (clients: Client[], project: Project) => {
  const client = clients.find(
    (c) =>
      c.state === 'online' &&
      c.machine?.projects?.some((p) => p.id === project.id)
  );
  if (!client) throw new Error('No machine with this project is online.');
  return client.call<ProjectHistory>('GET', `projects/${project.id}/history`);
};

/** Earlier texts, newest first; the first one is the current one. */
export function Versions({
  project,
  what,
  load,
  after,
  onUse,
  onClose,
}: {
  project: Project;
  /** `the description`, `the role`. */
  what: string;
  load: (clients: Client[]) => Promise<Version[]>;
  /** What happens when an earlier one is used. */
  after: string;
  onUse: (text: string) => void;
  onClose: () => void;
}) {
  const { clients } = useProjects();
  const [versions, setVersions] = useState<Version[]>([]);
  const [chosen, setChosen] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    load(clients).then(setVersions, (e: Error) => setProblem(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, []);
  const shown = versions[chosen];
  return (
    <section className="card mt-2 p-3 text-[13px]" aria-label="Versions">
      <div className="mb-1 flex items-center font-medium text-muted-foreground">
        Earlier versions of {what}
        <Button small kind="quiet" className="ml-auto" onClick={onClose}>
          Close
        </Button>
      </div>
      {problem && <p className="text-destructive-text">{problem}</p>}
      {!problem && versions.length < 2 && (
        <p className="text-muted-foreground">No earlier version yet.</p>
      )}
      <ul>
        {versions.map((v, i) => (
          <li key={`${v.at}-${i}`}>
            <button
              type="button"
              aria-current={i === chosen || undefined}
              className="nav h-7 text-[13px]"
              onClick={() => setChosen(i)}
            >
              <History size={13} strokeWidth={1.75} />
              {dayAndTime(v.at)}, by {by(v.by, project)}
              {i === 0 && (
                <span className="ml-auto text-muted-foreground">now</span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {shown && chosen > 0 && (
        <div className="mt-2 rounded-lg border p-2.5">
          <p className="whitespace-pre-wrap">{shown.text}</p>
          <div className="mt-2 flex items-center gap-2">
            <Button small onClick={() => onUse(shown.text)}>
              Use this version
            </Button>
            <span className="text-xs text-muted-foreground">{after}</span>
          </div>
        </div>
      )}
    </section>
  );
}

function Description({
  project,
  editing,
  onEditing,
}: {
  project: Project;
  editing: boolean;
  onEditing: (on: boolean) => void;
}) {
  const { clients } = useProjects();
  const [text, setText] = useState(project.description);
  const [versions, setVersions] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (editing) setText(project.description);
  }, [editing, project.description]);
  const save = async (description: string) => {
    try {
      await saveProject(clients, changeProject(project, { description }));
      setProblem(null);
      onEditing(false);
      setVersions(false);
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  return (
    <section aria-label="Description">
      <div className="page-label">
        Description
        <span className="ml-auto font-normal">goes into every thread</span>
        <IconButton
          icon={History}
          size={14}
          label="Earlier versions"
          className="h-6 w-6"
          onClick={() => setVersions(!versions)}
        />
        <IconButton
          icon={Pencil}
          size={14}
          label="Edit the description"
          className="h-6 w-6"
          onClick={() => onEditing(true)}
        />
      </div>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(text);
          }}
        >
          <TextArea
            autoFocus
            aria-label="Description"
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {problem && (
            <p role="alert" className="mt-1 text-xs text-destructive-text">
              {problem}
            </p>
          )}
          <div className="mt-2 flex justify-end gap-2">
            <Button kind="second" onClick={() => onEditing(false)}>
              Cancel
            </Button>
            <Button type="submit">Save</Button>
          </div>
        </form>
      ) : (
        <div className="card whitespace-pre-wrap px-3.5 py-2.5 text-[13.5px] leading-5">
          {project.description || (
            <span className="text-muted-foreground">
              No description yet. Say what the project is, where things are, and
              your rules.
            </span>
          )}
        </div>
      )}
      {versions && (
        <Versions
          project={project}
          what="the description"
          load={async (clients) =>
            (await historyOf(clients, project)).description
          }
          after="Every new thread of the project gets it."
          onUse={(old) => void save(old)}
          onClose={() => setVersions(false)}
        />
      )}
    </section>
  );
}

function Channels({
  project,
  now,
  onAsk,
}: {
  project: Project;
  now: number;
  onAsk: (ask: Ask) => void;
}) {
  const { all } = useWorld();
  const openChannel = useOpenChannel();
  const channels = channelsOf(project);
  return (
    <section aria-label="Channels">
      <div className="page-label">
        Channels{channels.length > 0 ? ` · ${channels.length}` : ''}
        <IconButton
          icon={Plus}
          size={15}
          label="New channel"
          className="ml-auto h-6 w-6"
          onClick={() => onAsk({ kind: 'new-channel', project })}
        />
      </div>
      {channels.length === 0 ? (
        <div className="card p-3.5 text-[13px] leading-[18px]">
          <p className="text-muted-foreground">
            Create a shared channel for a feature, release, or topic where
            multiple agents collaborate in one timeline.
          </p>
          <Button
            small
            kind="second"
            className="mt-2.5"
            onClick={() => onAsk({ kind: 'new-channel', project })}
          >
            <Hash size={13} strokeWidth={2} />
            New channel
          </Button>
        </div>
      ) : (
        <ul className="card overflow-hidden">
          {channels.map((channel) => {
            const mine = threadsOfChannel(all, project, channel);
            const newest = priorityThread(mine);
            const unread = mine.some((e) => isUnread(e.thread));
            const participating = channelMembersOf(project, channel);
            return (
              <li key={channel.id} className="list-line member-line">
                <button
                  type="button"
                  className="member-open"
                  onClick={() => openChannel(project, channel)}
                >
                  <span className="tile">
                    <Hash size={15} strokeWidth={2} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <b
                        className={cn(
                          'truncate',
                          unread ? 'font-semibold' : 'font-medium'
                        )}
                      >
                        {channel.name}
                      </b>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {channel.members !== undefined
                          ? count(participating.length, 'agent')
                          : 'all agents'}
                      </span>
                    </span>
                    {channel.description && (
                      <span className="block truncate text-xs text-muted-foreground">
                        {channel.description}
                      </span>
                    )}
                    {newest && (
                      <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">
                        {newest.thread.title}
                      </span>
                    )}
                  </span>
                  <span className="member-state text-xs text-muted-foreground">
                    {newest ? (
                      <When thread={newest.thread} now={now} unread={unread} />
                    ) : (
                      'Quiet'
                    )}
                  </span>
                </button>
                <ChannelMenu
                  project={project}
                  channel={channel}
                  onAsk={onAsk}
                />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Agents({
  project,
  now,
  onAsk,
}: {
  project: Project;
  now: number;
  onAsk: (ask: Ask) => void;
}) {
  const { all } = useWorld();
  const openMember = useOpenMember();
  return (
    <section aria-label="Agents">
      <div className="page-label">
        Agents · {project.members.length}
        <IconButton
          icon={Plus}
          size={15}
          label="Add an agent"
          className="ml-auto h-6 w-6"
          onClick={() => onAsk({ kind: 'add', project })}
        />
      </div>
      {project.members.length === 0 ? (
        <div className="card p-3.5 text-[13px] leading-[18px]">
          <p>
            <b className="font-semibold">Add the first agent.</b> It becomes the
            head of staff: it gets what you write to the project, and its
            summary is the summary of the project.
          </p>
          <Button
            small
            className="mt-3"
            onClick={() => onAsk({ kind: 'add', project })}
          >
            <Plus size={14} strokeWidth={2} />
            Add an agent
          </Button>
        </div>
      ) : (
        <ul className="card overflow-hidden">
          {membersOf(project).map((member) => {
            const newest = threadsOf(all, member)[0];
            const waits = threadsOf(all, member).reduce(
              (n, e) => n + e.thread.queued,
              0
            );
            return (
              <li key={member.id} className="list-line member-line">
                <button
                  type="button"
                  className="member-open"
                  onClick={() => openMember(member)}
                >
                  <span className="tile">{member.name.slice(0, 1)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <b className="truncate font-medium">{member.name}</b>
                      {project.head === member.id && (
                        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                          <Crown size={12} strokeWidth={2} />
                          Head of staff
                        </span>
                      )}
                    </span>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <AgentIcon kind={member.agent} size={12} />
                      <span className="truncate">
                        {folderName(member.folder)} · {member.machine}
                      </span>
                    </span>
                    {newest && (
                      <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">
                        {newest.thread.title}
                      </span>
                    )}
                  </span>
                  <span className="member-state text-xs text-muted-foreground">
                    {pausedOf(project, member) && (
                      <span className="block">Paused</span>
                    )}
                    {newest ? (
                      <When thread={newest.thread} now={now} />
                    ) : (
                      'Idle'
                    )}
                    {waits > 0 && <span className="block">queue {waits}</span>}
                  </span>
                </button>
                <MemberMenu
                  project={project}
                  member={member}
                  onAsk={onAsk}
                  onOpen={() => openMember(member)}
                />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function ProjectPage({
  project,
  before,
  now,
}: {
  project: Project;
  before: ReactNode;
  now: number;
}) {
  const { open } = useWorld();
  const { clients } = useProjects();
  const attempt = useAttempt();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [editing, setEditing] = useState(false);
  // Kept, so that it is still there after a row was opened.
  const [tabs, setTabs] = useStored<Record<string, 'overview' | 'threads'>>(
    'project-tabs',
    {}
  );
  const tab = tabs[project.id] ?? 'overview';
  const setTab = (next: 'overview' | 'threads') =>
    setTabs({ ...tabs, [project.id]: next });
  const head = project.members.find((m) => m.id === project.head);
  const summary = head && summaryOf(clients, head);
  const client = head && clientOf(clients, head);
  const onAsk = (next: Ask) =>
    next.kind === 'description' ? setEditing(true) : setAsk(next);
  const description = (
    <Description project={project} editing={editing} onEditing={setEditing} />
  );
  return (
    <>
      <Header before={before}>
        <Boxes size={16} strokeWidth={1.75} className="text-muted-foreground" />
        <h1 className="truncate font-medium">{project.name}</h1>
        <span className="flex-1" />
        <ProjectMenu
          project={project}
          onAsk={onAsk}
          trigger={
            <IconButton icon={Ellipsis} label={`Actions for ${project.name}`} />
          }
        />
      </Header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-1">
        <div className="project-shell mx-auto w-full max-w-[1040px]">
          {project.archived && (
            <div
              role="status"
              className="card mb-4 flex items-center gap-3 px-3.5 py-2.5 text-[13px]"
            >
              <Archive
                size={15}
                strokeWidth={1.75}
                className="shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 text-muted-foreground">
                This project is archived. Its agents and threads stay intact.
              </span>
              <Button
                small
                kind="second"
                onClick={() =>
                  void attempt(
                    saveProject(
                      clients,
                      changeProject(project, { archived: false })
                    )
                  ).then((ok) => {
                    if (!ok) return;
                    document
                      .querySelector<HTMLElement>(
                        '[role="tablist"][aria-label="Views"] [aria-selected="true"]'
                      )
                      ?.focus();
                  })
                }
              >
                <ArchiveRestore size={14} strokeWidth={1.75} />
                Restore project
              </Button>
            </div>
          )}
          <div role="tablist" aria-label="Views" className="project-tabs">
            {(
              [
                ['overview', 'Overview'],
                ['threads', 'All threads'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === 'threads' ? (
            <AllThreads project={project} now={now} />
          ) : (
            <div className="project-columns">
              <div className="flex min-w-0 flex-col gap-5">
                {summary ? (
                  <section aria-label="Summary">
                    <div className="page-label">
                      Summary
                      <span className="ml-auto font-normal">
                        by {summary.by === 'owner' ? 'you' : head.name}, head of
                        staff · {ago(summary.at, now)}
                      </span>
                    </div>
                    <p className="whitespace-pre-wrap text-[13.5px] leading-5">
                      {summary.text}
                    </p>
                  </section>
                ) : (
                  description
                )}
                {!summary && (
                  <section aria-label="Summary">
                    <div className="page-label">Summary</div>
                    <p className="text-[13px] text-muted-foreground">
                      No summary yet. The head of staff writes it, in its own
                      words.
                    </p>
                  </section>
                )}
                <LatelyPart project={project} now={now} />
              </div>
              <div className="flex min-w-0 flex-col gap-5">
                <Channels project={project} now={now} onAsk={onAsk} />
                <Agents project={project} now={now} onAsk={onAsk} />
                {summary && description}
              </div>
            </div>
          )}
        </div>
      </div>
      {head && client && (
        <div className="mx-auto w-full max-w-[720px] px-4 pb-4">
          <Composer
            client={client}
            draftKey={`project/${project.id}`}
            folder={head.folder}
            workspaceFolder={head.folder}
            commands={[]}
            placeholder={`Write to ${project.name}`}
            off={client.state !== 'online'}
            left={
              <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
                <Crown size={13} strokeWidth={1.75} />
                <span>
                  Goes to{' '}
                  <b className="font-medium text-foreground">{head.name}</b>,
                  the head of staff
                </span>
              </span>
            }
            onSend={async (message) => {
              const thread = await client.start({
                agent: head.agent,
                member: head.id,
                message,
              });
              open(keyOf(client, thread));
            }}
          />
        </div>
      )}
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
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const { problem, busy, run } = useSave(onClose);
  return (
    <Dialog
      title="New project"
      about="A project has no machine and no folder. Its agents have."
      wide
      onClose={onClose}
      onSubmit={() =>
        run(async () => {
          const project = newProject(name, description);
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
        <Field label="Name">
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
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
  if (!first) return last;
  const client = clientOf(clients, first);
  return {
    ...last,
    machine: client?.connection.id ?? last.machine,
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
  const [state, setState] = useState<Partial<Place>>(() =>
    member
      ? {
          machine: clientOf(clients, member)?.connection.id ?? null,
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
      if (!place.folder) throw new Error('Choose a folder.');
      const fields = {
        name: name.trim(),
        role,
        machine: client.name,
        folder: place.folder,
        agent: place.agent,
        model: place.model,
        effort: place.effort,
        permission: place.permission,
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
          ? changeMember(project, member.id, fields)
          : addMember(project, fields, head)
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
        <Field label="Name">
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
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
              {clients.length > 1 ? (
                <MachinePicker chosen={chosen} clients={clients} />
              ) : (
                <span className="px-2">{client?.name}</span>
              )}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">Folder</span>
            <div className={box}>
              <FolderPicker chosen={chosen} />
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
