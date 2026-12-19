import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  DEFAULT_NOTES_BUDGET,
  estimateTokens,
  mergeProjectNote,
  NOTE_LONGEST,
  selectNotesForBudget,
  type ActivityEntry,
  type ActivityFilter,
  type Project,
  type ProjectActivity,
  type ProjectContextBudget,
  type ProjectHistory,
  type ProjectNote,
  type ProjectNotesList,
} from '@agent-kit/protocol';
import { cn, MarkdownRenderer, useToast } from '@agent-kit/ui';
import {
  Archive,
  ArchiveRestore,
  Copy,
  Ellipsis,
  Folder,
  Hash,
  History,
  MessageSquare,
  Pencil,
  Plus,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import type { Client } from './client.ts';
import { useHoverCard, type HoverCardData } from './HoverCard.tsx';
import { useAttempt, useStored } from './hooks.ts';
import { FILES } from './opening.tsx';
import {
  Asked,
  by,
  ChannelMenu,
  historyOf,
  MemberMenu,
  ProjectMenu,
  useOpenChannel,
  useOpenMember,
  Versions,
  type Ask,
} from './Projects.tsx';
import {
  changeProject,
  channelMembersOf,
  channelsOf,
  clientOf,
  membersOf,
  saveProject,
  useProjects,
} from './projects.ts';
import {
  AgentAvatar,
  dayLabel,
  hasYouMention,
  MachineBadge,
  PersonAvatar,
  projectAppearance,
  ProjectAppearancePicker,
  ProjectBadge,
  shortFolderPath,
} from './slack.tsx';
import { Header } from './ThreadView.tsx';
import {
  Button,
  contextPoint,
  IconButton,
  Input,
  MenuItem,
  PointMenu,
  TextArea,
} from './ui.tsx';
import { agentName, clock, count, firstLine } from './words.ts';
import { useWorld } from './world.ts';

// T-11 Boards 5.1–5.4: Project page (Activity, Notes, Setup, and Instructions).
// No summary, no mentions, no bottom message box.

type ProjectTab = 'activity' | 'setup';

/** Strip Markdown syntax for clean prose previews without mangling snake_case identifiers. */
function plainPreview(md: string): string {
  return md
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|[.,;:!?]|$)/g, '$1$2')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const ACTIVITY_FILTERS: readonly [ActivityFilter, string][] = [
  ['all', 'All'],
  ['messages', 'Messages'],
  ['work', 'Work'],
  ['notes', 'Notes'],
  ['changes', 'Changes'],
];

const INITIAL_NOTES_SHOWN = 5;
const OLDER_NOTES_STEP = 10;
const ACTIVITY_PAGE = 40;
const NOTES_SYNC_CHUNK = 500;
const BASE_AGENT_KIT_TOKENS = 250;

const isOwnerAuthor = (byValue: string) => byValue.toLowerCase() === 'owner';

async function syncNotesInChunks(
  client: Client,
  projectId: string,
  notes: ProjectNote[]
) {
  for (let i = 0; i < notes.length; i += NOTES_SYNC_CHUNK) {
    await client.call('POST', `projects/${projectId}/notes/sync`, {
      notes: notes.slice(i, i + NOTES_SYNC_CHUNK),
    });
  }
}

function formatNoteTime(at: number, now: number): string {
  const { label } = dayLabel(at, now);
  if (label === 'Today') return `today ${clock(at)}`;
  if (label === 'Yesterday') return `yesterday ${clock(at)}`;
  return `${label} ${clock(at)}`;
}

function activityKey(e: ActivityEntry): string {
  if (e.kind === 'note') return `note:${e.noteId}:${e.action}:${e.at}`;
  if (e.kind === 'work') return `work:${e.thread}:${e.status}:${e.at}`;
  if (e.kind === 'change')
    return `change:${e.what}:${e.member ?? ''}:${e.by}:${e.at}`;
  return `msg:${e.messageId ?? `${e.channel ?? ''}:${e.from ?? ''}:${e.at}:${e.text.slice(0, 40)}`}`;
}

function mergeNotesAcross(lists: ProjectNote[][]): ProjectNote[] {
  const byId = new Map<string, ProjectNote>();
  for (const list of lists) {
    for (const note of list) {
      const { note: merged } = mergeProjectNote(
        byId.get(note.id) ?? null,
        note
      );
      byId.set(merged.id, merged);
    }
  }
  return [...byId.values()].sort(
    (a, b) => b.at - a.at || b.id.localeCompare(a.id)
  );
}

/** Inline numeric editor for `project.notesBudget`. */
function BudgetEditor({
  budget,
  onSave,
  onCancel,
}: {
  budget: number;
  onSave: (next: number) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(String(budget));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const raw = value.trim();
    const parsed = Number(raw);
    if (!raw || !Number.isInteger(parsed) || parsed < 0 || parsed > 20_000) {
      setError('Enter a whole number between 0 and 20,000.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(parsed);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <form
      className="inline-flex flex-wrap items-center gap-1.5"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Input
        autoFocus
        type="number"
        min={0}
        max={20000}
        step={100}
        aria-label="Notes token budget"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="h-7 w-24 text-xs tabular-nums"
      />
      <Button small type="submit" disabled={busy}>
        Save
      </Button>
      <Button small kind="quiet" onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
      {error && (
        <span role="alert" className="text-xs text-destructive-text">
          {error}
        </span>
      )}
    </form>
  );
}

/** Board 5.2: Notes view inside Activity -> Notes filter. */
function ProjectNotesView({
  project,
  now,
  query,
  notes,
  onAddNote,
  onRemoveNote,
  onChangeBudget,
}: {
  project: Project;
  now: number;
  query: string;
  notes: ProjectNote[];
  onAddNote: (text: string) => Promise<void>;
  onRemoveNote: (noteId: string) => Promise<void>;
  onChangeBudget: (next: number) => Promise<void>;
}) {
  const { all } = useWorld();
  const [editingBudget, setEditingBudget] = useState(false);
  const [addingNote, setAddingNote] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [showAllIncluded, setShowAllIncluded] = useState(false);
  const [olderLimit, setOlderLimit] = useState(INITIAL_NOTES_SHOWN);
  const { addToast } = useToast();

  const membersById = useMemo(
    () => new Map(project.members.map((m) => [m.id, m])),
    [project.members]
  );
  const threadTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of all) map.set(e.thread.id, e.thread.title);
    return map;
  }, [all]);

  const budgetTokens = project.notesBudget ?? DEFAULT_NOTES_BUDGET;
  const activeNotes = useMemo(
    () =>
      notes
        .filter((n) => !n.removed)
        .sort((a, b) => b.at - a.at || b.id.localeCompare(a.id)),
    [notes]
  );
  const selection = useMemo(
    () => selectNotesForBudget(activeNotes, budgetTokens),
    [activeNotes, budgetTokens]
  );
  const includedIds = useMemo(
    () => new Set(selection.included.map((n) => n.id)),
    [selection.included]
  );

  const q = query.trim().toLowerCase();
  const matchesQuery = useCallback(
    (note: ProjectNote) => {
      if (!q) return true;
      const author = isOwnerAuthor(note.by)
        ? 'you owner'
        : (membersById.get(note.by)?.name ?? note.byName ?? note.by);
      return (
        note.text.toLowerCase().includes(q) || author.toLowerCase().includes(q)
      );
    },
    [membersById, q]
  );

  const includedNotes = useMemo(
    () => selection.included.filter(matchesQuery),
    [selection.included, matchesQuery]
  );
  const omittedNotes = useMemo(
    () => activeNotes.filter((n) => !includedIds.has(n.id) && matchesQuery(n)),
    [activeNotes, includedIds, matchesQuery]
  );

  const visibleIncluded =
    showAllIncluded || q
      ? includedNotes
      : includedNotes.slice(0, INITIAL_NOTES_SHOWN);
  const hiddenIncludedCount = includedNotes.length - visibleIncluded.length;
  const visibleOmitted = q ? omittedNotes : omittedNotes.slice(0, olderLimit);
  const hasMoreOmitted = !q && omittedNotes.length > visibleOmitted.length;

  const submitNote = async () => {
    const clean = draft.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      await onAddNote(clean);
      setDraft('');
      setAddingNote(false);
    } catch (e) {
      addToast({ message: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const [noteCtx, setNoteCtx] = useState<{
    note: ProjectNote;
    at: { x: number; y: number };
  } | null>(null);

  const renderNoteRow = (note: ProjectNote, dimmed = false) => {
    const isOwner = isOwnerAuthor(note.by);
    const member = !isOwner ? membersById.get(note.by) : undefined;
    const authorName = isOwner
      ? 'You'
      : (member?.name ?? note.byName ?? note.by);
    const contextTitle = note.thread
      ? (threadTitleById.get(note.thread) ?? note.thread)
      : undefined;
    return (
      <div
        key={note.id}
        data-note-id={note.id}
        className={cn(
          'group flex items-start gap-3 border-b border-border/60 px-2 py-3 transition-colors hover:bg-accent/50',
          dimmed && 'opacity-65'
        )}
        onContextMenu={(e) => {
          if (window.getSelection()?.toString()) return;
          e.preventDefault();
          setNoteCtx({ note, at: contextPoint(e) });
        }}
      >
        <div className="mt-0.5 shrink-0">
          {isOwner ? (
            <PersonAvatar size="xs" className="h-5 w-5" />
          ) : (
            <AgentAvatar
              name={authorName}
              color={member?.color}
              size="xs"
              className="h-5 w-5"
            />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="whitespace-pre-wrap break-words text-[13.5px] leading-5 text-foreground">
            {note.text}
          </p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {authorName}
            {contextTitle ? ` · ${contextTitle}` : ''}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          <button
            type="button"
            aria-label={`Remove note: ${firstLine(note.text).slice(0, 40)}`}
            data-tip="Remove note"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
            onClick={() => {
              void onRemoveNote(note.id).catch((e: Error) =>
                addToast({ message: e.message })
              );
            }}
          >
            <X size={13} strokeWidth={1.75} />
          </button>
          <time className="text-xs tabular-nums text-muted-foreground">
            {formatNoteTime(note.at, now)}
          </time>
        </div>
      </div>
    );
  };

  return (
    <section aria-label="Project notes" className="mt-4">
      <PointMenu at={noteCtx?.at ?? null} onClose={() => setNoteCtx(null)}>
        {noteCtx && (
          <>
            <MenuItem
              icon={Copy}
              onSelect={() =>
                void navigator.clipboard.writeText(noteCtx.note.text)
              }
            >
              Copy note
            </MenuItem>
            <MenuItem
              icon={Trash2}
              danger
              onSelect={() => {
                const id = noteCtx.note.id;
                void onRemoveNote(id).catch((e: Error) =>
                  addToast({ message: e.message })
                );
              }}
            >
              Remove note
            </MenuItem>
          </>
        )}
      </PointMenu>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3.5 py-2.5 text-[13px]">
        <div className="min-w-0 text-foreground">
          {activeNotes.length === 0 ? (
            <span className="text-muted-foreground">
              No notes yet. Agents append short decisions with{' '}
              <code className="font-mono text-xs">note_add</code>.
            </span>
          ) : (
            <>
              In every new thread now:{' '}
              <b className="font-semibold">
                the newest {selection.included.length} of {activeNotes.length}{' '}
                {activeNotes.length === 1 ? 'note' : 'notes'}
              </b>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {editingBudget ? (
            <BudgetEditor
              budget={budgetTokens}
              onSave={async (next) => {
                await onChangeBudget(next);
                setEditingBudget(false);
              }}
              onCancel={() => setEditingBudget(false)}
            />
          ) : (
            <>
              <span className="tabular-nums">
                about {selection.usedTokens.toLocaleString()} of{' '}
                {budgetTokens.toLocaleString()} tokens, estimated
              </span>
              <button
                type="button"
                className="font-medium text-info-text hover:underline"
                onClick={() => setEditingBudget(true)}
              >
                Change
              </button>
            </>
          )}
          {!addingNote && (
            <button
              type="button"
              className="ml-1 inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 font-medium text-foreground hover:bg-accent"
              onClick={() => setAddingNote(true)}
            >
              <Plus size={12} strokeWidth={2} />
              Add note
            </button>
          )}
        </div>
      </div>

      {addingNote && (
        <form
          className="mb-3 flex items-center gap-2 rounded-lg border bg-card p-2.5"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setAddingNote(false);
              setDraft('');
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void submitNote();
          }}
        >
          <Input
            autoFocus
            maxLength={NOTE_LONGEST}
            aria-label="New project note"
            placeholder="Write one short line every future thread should know…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="flex-1"
          />
          <Button small type="submit" disabled={!draft.trim() || busy}>
            Save
          </Button>
          <Button
            small
            kind="quiet"
            disabled={busy}
            onClick={() => {
              setAddingNote(false);
              setDraft('');
            }}
          >
            Cancel
          </Button>
        </form>
      )}

      {visibleIncluded.length === 0 && visibleOmitted.length === 0 ? (
        <p className="py-10 text-center text-[13px] text-muted-foreground">
          {q ? 'No notes match your search.' : 'No project notes yet.'}
        </p>
      ) : (
        <>
          <div>{visibleIncluded.map((note) => renderNoteRow(note, false))}</div>

          {hiddenIncludedCount > 0 && (
            <div className="my-4 flex justify-center">
              <Button
                small
                kind="second"
                onClick={() => setShowAllIncluded(true)}
              >
                {hiddenIncludedCount} more that new threads get
              </Button>
            </div>
          )}

          {omittedNotes.length > 0 && (
            <>
              <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 border-t border-dashed border-border" />
                <span>
                  {count(omittedNotes.length, 'older note')} · not in new
                  threads · agents read them with activity_list or search
                </span>
                <span className="h-px flex-1 border-t border-dashed border-border" />
              </div>
              <div>
                {visibleOmitted.map((note) => renderNoteRow(note, true))}
              </div>
              {hasMoreOmitted && (
                <div className="mt-5 flex justify-center">
                  <Button
                    small
                    kind="second"
                    onClick={() => setOlderLimit((n) => n + OLDER_NOTES_STEP)}
                  >
                    Show older
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

function ActivityRow({
  clickable,
  card,
  onClick,
  children,
}: {
  clickable: boolean;
  card: HoverCardData;
  onClick?: () => void;
  children: ReactNode;
}) {
  const hover = useHoverCard(() => card);
  return clickable ? (
    <button
      type="button"
      className="flex w-full items-center gap-2.5 px-1.5 py-2.5 text-left transition-colors hover:bg-accent/50"
      onClick={onClick}
      {...hover}
    >
      {children}
    </button>
  ) : (
    <div className="flex items-center gap-2.5 px-1.5 py-2.5" {...hover}>
      {children}
    </div>
  );
}

/** Board 5.1 & 5.2: Activity tab (All / Messages / Work / Notes / Changes + Search). */
function ProjectActivityTab({
  project,
  now,
  notes,
  onAddNote,
  onRemoveNote,
  onChangeBudget,
}: {
  project: Project;
  now: number;
  notes: ProjectNote[];
  onAddNote: (text: string) => Promise<void>;
  onRemoveNote: (noteId: string) => Promise<void>;
  onChangeBudget: (next: number) => Promise<void>;
}) {
  const { all, open } = useWorld();
  const { clients } = useProjects();
  const openChannel = useOpenChannel();
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [query, setQuery] = useState('');
  const [recentEntries, setRecentEntries] = useState<ActivityEntry[]>([]);
  const [olderEntries, setOlderEntries] = useState<ActivityEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [channelTick, setChannelTick] = useState(0);

  const onlineProjectClients = useMemo(
    () =>
      clients.filter(
        (c) =>
          c.state === 'online' &&
          c.machine?.projects?.some((p) => p.id === project.id)
      ),
    [clients, project.id]
  );
  const clientSig = onlineProjectClients
    .map((c) => c.connection.id)
    .sort()
    .join(',');

  // Subscribe to live channel messages so Activity refreshes in real time.
  useEffect(() => {
    const unsubs = onlineProjectClients.map((c) =>
      c.channelChanged.subscribe(() => setChannelTick((n) => n + 1))
    );
    return () => unsubs.forEach((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by clientSig
  }, [clientSig]);

  // Reset pagination when switching project or filter.
  useEffect(() => {
    setOlderEntries([]);
    setRecentEntries([]);
    setHasMore(false);
  }, [project.id, filter]);

  // Reload top page when filter, clients, notes (including removals), channels,
  // threads, or project metadata (instructions/roles) change.
  const notesSig = useMemo(
    () => notes.map((n) => `${n.id}:${n.removedAt ?? 0}`).join(','),
    [notes]
  );
  const projectThreadSig = useMemo(
    () =>
      all
        .filter(
          (e) =>
            e.thread.project === project.id ||
            project.members.some((m) => m.id === e.thread.member)
        )
        .map((e) => `${e.thread.id}:${e.thread.status}:${e.thread.updatedAt}`)
        .join(','),
    [all, project.id, project.members]
  );

  useEffect(() => {
    if (filter === 'notes') return;
    if (!onlineProjectClients.length) {
      setRecentEntries([]);
      setOlderEntries([]);
      setHasMore(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void Promise.all(
      onlineProjectClients.map(async (client) => {
        try {
          return await client.call<ProjectActivity>(
            'GET',
            `projects/${project.id}/activity?kind=${filter}&limit=${ACTIVITY_PAGE}`
          );
        } catch {
          return { entries: [], more: false } as ProjectActivity;
        }
      })
    ).then((results) => {
      if (cancelled) return;
      const byKey = new Map<string, ActivityEntry>();
      let more = false;
      for (const r of results) {
        if (r.more) more = true;
        for (const e of r.entries) {
          byKey.set(activityKey(e), e);
        }
      }
      const merged = [...byKey.values()].sort((a, b) => b.at - a.at);
      setRecentEntries(merged);
      setHasMore((prev) => (olderEntries.length > 0 ? prev : more));
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- driven by clientSig, notesSig, projectThreadSig, channelTick, project.updated
  }, [
    project.id,
    project.updated,
    filter,
    clientSig,
    notesSig,
    projectThreadSig,
    channelTick,
  ]);

  const entries = useMemo(() => {
    if (!olderEntries.length) return recentEntries;
    const byKey = new Map<string, ActivityEntry>();
    for (const e of recentEntries) byKey.set(activityKey(e), e);
    for (const e of olderEntries) byKey.set(activityKey(e), e);
    return [...byKey.values()].sort((a, b) => b.at - a.at);
  }, [recentEntries, olderEntries]);

  const loadOlder = async () => {
    if (!onlineProjectClients.length || loadingOlder || !entries.length) return;
    const oldestAt = entries.at(-1)!.at;
    setLoadingOlder(true);
    try {
      const results = await Promise.all(
        onlineProjectClients.map(async (client) => {
          try {
            return await client.call<ProjectActivity>(
              'GET',
              `projects/${project.id}/activity?kind=${filter}&before=${oldestAt}&limit=${ACTIVITY_PAGE}`
            );
          } catch {
            return { entries: [], more: false } as ProjectActivity;
          }
        })
      );
      const added: ActivityEntry[] = [];
      let more = false;
      for (const r of results) {
        if (r.more) more = true;
        for (const e of r.entries) added.push(e);
      }
      if (!added.length) {
        setHasMore(false);
        return;
      }
      setOlderEntries((prev) => {
        const byKey = new Map<string, ActivityEntry>();
        for (const e of prev) byKey.set(activityKey(e), e);
        for (const e of added) byKey.set(activityKey(e), e);
        return [...byKey.values()].sort((a, b) => b.at - a.at);
      });
      setHasMore(more);
    } finally {
      setLoadingOlder(false);
    }
  };

  const membersById = useMemo(
    () => new Map(project.members.map((m) => [m.id, m])),
    [project.members]
  );
  const channelsById = useMemo(
    () => new Map(channelsOf(project).map((c) => [c.id, c])),
    [project]
  );
  const allChannelsById = useMemo(
    () => new Map((project.channels ?? []).map((c) => [c.id, c])),
    [project.channels]
  );
  const threadIds = useMemo(() => new Set(all.map((e) => e.thread.id)), [all]);

  const q = query.trim().toLowerCase();
  const filteredEntries = useMemo(() => {
    if (!q) return entries;
    return entries.filter((e) => {
      if (e.kind === 'message') {
        return (
          e.text.toLowerCase().includes(q) ||
          (e.from ?? 'you').toLowerCase().includes(q) ||
          (e.channelName ?? '').toLowerCase().includes(q)
        );
      }
      if (e.kind === 'work') {
        return (
          e.title.toLowerCase().includes(q) ||
          e.memberName.toLowerCase().includes(q)
        );
      }
      if (e.kind === 'note') {
        const author = isOwnerAuthor(e.by)
          ? 'you owner'
          : (membersById.get(e.by)?.name ?? e.byName ?? e.by);
        return (
          e.text.toLowerCase().includes(q) || author.toLowerCase().includes(q)
        );
      }
      const author = isOwnerAuthor(e.by)
        ? 'you owner'
        : (membersById.get(e.by)?.name ?? e.by);
      const target = e.member
        ? (membersById.get(e.member)?.name ?? e.member)
        : '';
      return (
        e.what.toLowerCase().includes(q) ||
        author.toLowerCase().includes(q) ||
        target.toLowerCase().includes(q)
      );
    });
  }, [entries, membersById, q]);

  const dayGroups = useMemo(() => {
    const groups: { key: string; label: string; items: ActivityEntry[] }[] = [];
    for (const entry of filteredEntries) {
      const dl = dayLabel(entry.at, now);
      const last = groups.at(-1);
      if (last && last.key === dl.key) last.items.push(entry);
      else groups.push({ key: dl.key, label: dl.label, items: [entry] });
    }
    return groups;
  }, [filteredEntries, now]);

  const openEntryTarget = (entry: ActivityEntry) => {
    if (entry.kind === 'work') {
      const found = all.find((e) => e.thread.id === entry.thread);
      if (found) open(found.key);
    } else if (entry.kind === 'message') {
      if (entry.channel) {
        const ch = channelsById.get(entry.channel);
        if (ch) {
          openChannel(project, ch);
          return;
        }
      }
      if (entry.thread) {
        const found = all.find((e) => e.thread.id === entry.thread);
        if (found) open(found.key);
      }
    }
  };

  return (
    <div className="pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Activity filter"
          className="flex flex-wrap items-center gap-1.5"
        >
          {ACTIVITY_FILTERS.map(([key, label]) => {
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                className={cn(
                  'rounded-full px-3 py-1 text-[13px] transition-colors',
                  active
                    ? 'bg-foreground font-medium text-background'
                    : 'border bg-background text-foreground hover:bg-accent'
                )}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            );
          })}
        </div>
        <Input
          type="search"
          value={query}
          aria-label={
            filter === 'notes' ? 'Search the notes' : 'Search the log'
          }
          placeholder={
            filter === 'notes' ? 'Search the notes' : 'Search the log'
          }
          onChange={(e) => setQuery(e.target.value)}
          className="h-8 w-[210px] text-[13px]"
        />
      </div>

      {filter === 'notes' ? (
        <ProjectNotesView
          project={project}
          now={now}
          query={query}
          notes={notes}
          onAddNote={onAddNote}
          onRemoveNote={onRemoveNote}
          onChangeBudget={onChangeBudget}
        />
      ) : (
        <section aria-label="Activity log" className="mt-3">
          {!onlineProjectClients.length ? (
            <p className="py-10 text-center text-[13px] text-muted-foreground">
              No machine with this project is online.
            </p>
          ) : loading && filteredEntries.length === 0 ? (
            <p className="py-10 text-center text-[13px] text-muted-foreground">
              Loading activity…
            </p>
          ) : filteredEntries.length === 0 ? (
            <p className="py-10 text-center text-[13px] text-muted-foreground">
              {q
                ? 'No activity matches your search.'
                : project.members.length === 0
                  ? 'No activity yet. Add an agent in Setup to get started.'
                  : 'No activity yet.'}
            </p>
          ) : (
            <>
              {dayGroups.map((group) => (
                <div key={group.key} className="mb-4">
                  <h2 className="mb-1 mt-3 text-xs font-medium text-muted-foreground">
                    {group.label}
                  </h2>
                  <div className="divide-y divide-border/60">
                    {group.items.map((entry) => {
                      const key = activityKey(entry);
                      const clickable =
                        entry.kind === 'work'
                          ? threadIds.has(entry.thread)
                          : entry.kind === 'message'
                            ? Boolean(
                                (entry.channel &&
                                  channelsById.has(entry.channel)) ||
                                  (entry.thread && threadIds.has(entry.thread))
                              )
                            : false;

                      let iconNode: ReactNode;
                      let textNode: ReactNode;
                      let whereLabel = '';

                      if (entry.kind === 'note') {
                        const isOwner = isOwnerAuthor(entry.by);
                        const who = isOwner
                          ? 'You'
                          : (membersById.get(entry.by)?.name ??
                            entry.byName ??
                            entry.by);
                        iconNode = (
                          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-amber-400/20 text-amber-700 dark:text-amber-300">
                            <StickyNote size={12} strokeWidth={1.75} />
                          </span>
                        );
                        textNode = (
                          <>
                            <b className="font-semibold">{who}</b>{' '}
                            {entry.action === 'removed'
                              ? 'removed note:'
                              : 'noted:'}{' '}
                            {firstLine(entry.text)}
                          </>
                        );
                      } else if (entry.kind === 'change') {
                        const isOwner = isOwnerAuthor(entry.by);
                        const actorMember = !isOwner
                          ? membersById.get(entry.by)
                          : undefined;
                        const who = isOwner
                          ? 'You'
                          : (actorMember?.name ?? entry.by);
                        const targetMember = entry.member
                          ? (membersById.get(entry.member)?.name ??
                            entry.member)
                          : undefined;
                        iconNode = isOwner ? (
                          <PersonAvatar size="xs" className="h-5 w-5" />
                        ) : (
                          <AgentAvatar
                            name={who}
                            color={actorMember?.color}
                            size="xs"
                            className="h-5 w-5"
                          />
                        );
                        textNode = (
                          <>
                            <b className="font-semibold">{who}</b>{' '}
                            {entry.what === 'instructions' ? (
                              'changed the instructions for agents'
                            ) : (
                              <>
                                changed the role of{' '}
                                <b className="font-semibold">
                                  {targetMember ?? 'an agent'}
                                </b>
                              </>
                            )}
                          </>
                        );
                      } else if (entry.kind === 'work') {
                        const verb =
                          entry.status === 'working'
                            ? 'started work:'
                            : entry.status === 'idle'
                              ? 'finished:'
                              : entry.status === 'failed'
                                ? 'failed:'
                                : 'needs you:';
                        iconNode = (
                          <AgentAvatar
                            name={entry.memberName}
                            color={membersById.get(entry.member)?.color}
                            size="xs"
                            className="h-5 w-5"
                          />
                        );
                        textNode = (
                          <>
                            <b className="font-semibold">{entry.memberName}</b>{' '}
                            {verb} “{entry.title}”
                          </>
                        );
                        whereLabel = entry.channel
                          ? `#${allChannelsById.get(entry.channel)?.name ?? entry.channel}`
                          : 'direct message';
                      } else {
                        const isPerson = entry.from === null;
                        const who = isPerson ? 'You' : entry.from!;
                        const line = firstLine(entry.text);
                        const asksYou = !isPerson && hasYouMention(entry.text);
                        const isTopicReply = Boolean(
                          entry.topicId &&
                            entry.messageId &&
                            entry.topicId !== entry.messageId
                        );
                        const authorColor = !isPerson
                          ? project.members.find((m) => m.name === who)?.color
                          : undefined;
                        iconNode = isPerson ? (
                          <PersonAvatar size="xs" className="h-5 w-5" />
                        ) : (
                          <AgentAvatar
                            name={who}
                            color={authorColor}
                            size="xs"
                            className="h-5 w-5"
                          />
                        );
                        if (asksYou) {
                          const cleanAsk = line.replace(/^@you[\s,:—-]+/i, '');
                          textNode = (
                            <>
                              <b className="font-semibold">{who}</b> asked{' '}
                              <b className="font-semibold">you</b>:{' '}
                              {cleanAsk || line}
                            </>
                          );
                        } else if (entry.channelName) {
                          textNode = (
                            <>
                              <b className="font-semibold">{who}</b>{' '}
                              {isTopicReply
                                ? 'answered in a topic of'
                                : 'wrote in'}{' '}
                              <b className="font-semibold">
                                #{entry.channelName}
                              </b>
                              {line ? `: “${line}”` : ''}
                            </>
                          );
                        } else if (entry.to) {
                          textNode = (
                            <>
                              <b className="font-semibold">{who}</b> wrote to{' '}
                              <b className="font-semibold">{entry.to}</b>:{' '}
                              {line}
                            </>
                          );
                        } else {
                          textNode = (
                            <>
                              <b className="font-semibold">{who}</b>: {line}
                            </>
                          );
                        }
                        whereLabel = entry.channelName
                          ? `#${entry.channelName}`
                          : 'direct message';
                      }

                      const activityCard: HoverCardData =
                        entry.kind === 'note'
                          ? {
                              title:
                                entry.action === 'removed'
                                  ? 'Note removed'
                                  : 'Project note',
                              state: { label: clock(entry.at), tone: 'muted' },
                              body: entry.text,
                              meta: [
                                {
                                  icon: (
                                    <StickyNote size={12} strokeWidth={1.75} />
                                  ),
                                  text: isOwnerAuthor(entry.by)
                                    ? 'By You'
                                    : `By ${membersById.get(entry.by)?.name ?? entry.byName ?? entry.by}`,
                                },
                              ],
                            }
                          : entry.kind === 'change'
                            ? {
                                title:
                                  entry.what === 'instructions'
                                    ? 'Instructions updated'
                                    : `Role updated · ${
                                        entry.member
                                          ? (membersById.get(entry.member)
                                              ?.name ?? entry.member)
                                          : 'agent'
                                      }`,
                                state: {
                                  label: clock(entry.at),
                                  tone: 'muted',
                                },
                                meta: [
                                  {
                                    icon: (
                                      <History size={12} strokeWidth={1.75} />
                                    ),
                                    text: isOwnerAuthor(entry.by)
                                      ? 'Changed by You'
                                      : `Changed by ${membersById.get(entry.by)?.name ?? entry.by}`,
                                  },
                                ],
                              }
                            : entry.kind === 'work'
                              ? {
                                  title: entry.memberName,
                                  state: {
                                    label: clock(entry.at),
                                    tone:
                                      entry.status === 'working'
                                        ? 'working'
                                        : 'muted',
                                  },
                                  body: entry.title,
                                  meta: whereLabel
                                    ? [
                                        {
                                          icon: whereLabel.startsWith('#') ? (
                                            <Hash size={12} strokeWidth={2} />
                                          ) : (
                                            <MessageSquare
                                              size={12}
                                              strokeWidth={1.75}
                                            />
                                          ),
                                          text: whereLabel,
                                        },
                                      ]
                                    : [],
                                }
                              : {
                                  title:
                                    entry.from === null ? 'You' : entry.from,
                                  state: {
                                    label: clock(entry.at),
                                    tone: 'muted',
                                  },
                                  body: entry.text,
                                  meta: whereLabel
                                    ? [
                                        {
                                          icon: whereLabel.startsWith('#') ? (
                                            <Hash size={12} strokeWidth={2} />
                                          ) : (
                                            <MessageSquare
                                              size={12}
                                              strokeWidth={1.75}
                                            />
                                          ),
                                          text: whereLabel,
                                        },
                                      ]
                                    : [],
                                };

                      const rowContent = (
                        <>
                          {iconNode}
                          <span className="min-w-0 flex-1 truncate text-[13.5px] leading-5 text-foreground">
                            {textNode}
                          </span>
                          {whereLabel && (
                            <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                              {whereLabel}
                            </span>
                          )}
                          <time className="shrink-0 whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground">
                            {clock(entry.at)}
                          </time>
                        </>
                      );

                      return (
                        <ActivityRow
                          key={key}
                          clickable={clickable}
                          card={activityCard}
                          onClick={
                            clickable ? () => openEntryTarget(entry) : undefined
                          }
                        >
                          {rowContent}
                        </ActivityRow>
                      );
                    })}
                  </div>
                </div>
              ))}
              {hasMore && !q && (
                <div className="mt-4 flex justify-center pb-4">
                  <Button
                    small
                    kind="second"
                    disabled={loading || loadingOlder}
                    onClick={() => void loadOlder()}
                  >
                    Show older
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

/** Board 5.4: Instructions for agents subview inside Setup. */
function ProjectInstructionsView({
  project,
  now,
  notes,
  initialEditing,
  onClearInitialEditing,
  onChangeBudget,
}: {
  project: Project;
  now: number;
  notes: ProjectNote[];
  initialEditing: boolean;
  onClearInitialEditing: () => void;
  onChangeBudget: (next: number) => Promise<void>;
}) {
  const { clients } = useProjects();
  const [editing, setEditing] = useState(initialEditing);
  const [text, setText] = useState(project.description);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [editingBudget, setEditingBudget] = useState(false);
  const [budgetInfo, setBudgetInfo] = useState<ProjectContextBudget | null>(
    null
  );
  const [lastVersion, setLastVersion] = useState<{
    by: string;
    at: number;
  } | null>(null);

  useEffect(() => {
    if (initialEditing) {
      setEditing(true);
      setText(project.description);
      onClearInitialEditing();
    }
  }, [initialEditing, project.description, onClearInitialEditing]);

  useEffect(() => {
    if (!editing) setText(project.description);
  }, [editing, project.description]);

  const onlineClient = useMemo(
    () =>
      clients.find(
        (c) =>
          c.state === 'online' &&
          Boolean(c.machine?.projectNotes) &&
          c.machine?.projects?.some((p) => p.id === project.id)
      ) ??
      clients.find(
        (c) =>
          c.state === 'online' &&
          c.machine?.projects?.some((p) => p.id === project.id)
      ),
    [clients, project.id]
  );

  // Load context budget breakdown and latest description version metadata.
  useEffect(() => {
    if (!onlineClient) return;
    let cancelled = false;
    const sampleMember = project.head ?? project.members[0]?.id;
    const qs = sampleMember
      ? `?member=${encodeURIComponent(sampleMember)}`
      : '';
    void onlineClient
      .call<ProjectContextBudget>(
        'GET',
        `projects/${project.id}/context-budget${qs}`
      )
      .then((res) => {
        if (!cancelled) setBudgetInfo(res);
      })
      .catch(() => {});
    void onlineClient
      .call<ProjectHistory>('GET', `projects/${project.id}/history`)
      .then((hist) => {
        if (cancelled) return;
        const newest = hist.description[0];
        if (newest) setLastVersion({ by: newest.by, at: newest.at });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    onlineClient,
    project.id,
    project.head,
    project.members,
    project.updated,
  ]);

  const save = async (description: string) => {
    setSaving(true);
    try {
      await saveProject(clients, changeProject(project, { description }));
      setProblem(null);
      setEditing(false);
      setVersionsOpen(false);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const notesBudget = project.notesBudget ?? DEFAULT_NOTES_BUDGET;
  const liveNotesTokens = useMemo(
    () => selectNotesForBudget(notes, notesBudget).usedTokens,
    [notes, notesBudget]
  );
  const notesTokens = notes.length
    ? liveNotesTokens
    : (budgetInfo?.notesTokens ?? 0);
  const instructionsTokens = estimateTokens(
    editing ? text : project.description
  );
  const sampleMember =
    project.members.find((m) => m.id === project.head) ?? project.members[0];
  const roleTokens =
    budgetInfo?.roleTokens ?? estimateTokens(sampleMember?.role ?? '');
  const otherAgentsText = project.members
    .filter((m) => m.id !== sampleMember?.id)
    .map((m) => `${m.name}: ${firstLine(m.role)}`)
    .join('\n');
  const otherAgentsTokens = Math.max(
    estimateTokens(otherAgentsText),
    project.members.length > 1 ? 20 : 0
  );
  const totalEstimated =
    instructionsTokens +
    roleTokens +
    otherAgentsTokens +
    notesTokens +
    BASE_AGENT_KIT_TOKENS;

  return (
    <div className="pt-4">
      <section aria-label="Instructions for agents">
        <div className="mb-2.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            One text, written by you. It goes into the system prompt of every
            thread of {project.name}.
          </span>
          <span className="ml-auto flex items-center gap-1.5">
            {lastVersion && (
              <span>
                Changed by {by(lastVersion.by, project)} ·{' '}
                {formatNoteTime(lastVersion.at, now)}
              </span>
            )}
            <IconButton
              icon={History}
              size={14}
              label="Earlier versions"
              className="h-7 w-7"
              onClick={() => setVersionsOpen((v) => !v)}
            />
            <IconButton
              icon={Pencil}
              size={14}
              label="Edit the instructions"
              className="h-7 w-7"
              onClick={() => {
                setText(project.description);
                setEditing(true);
              }}
            />
          </span>
        </div>

        {editing ? (
          <form
            className="rounded-xl border bg-card p-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save(text);
            }}
          >
            <TextArea
              autoFocus
              aria-label="Instructions for agents"
              rows={10}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            {problem && (
              <p role="alert" className="mt-1.5 text-xs text-destructive-text">
                {problem}
              </p>
            )}
            <div className="mt-3 flex justify-end gap-2">
              <Button
                kind="second"
                disabled={saving}
                onClick={() => setEditing(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                Save
              </Button>
            </div>
          </form>
        ) : (
          <div className="rounded-xl border bg-card p-5 text-[13.5px] leading-6">
            {project.description ? (
              <MarkdownRenderer
                className="md"
                content={project.description}
                parts={FILES}
              />
            ) : (
              <p className="text-muted-foreground">
                No instructions yet. Say what the project is, where things are,
                and your rules.
              </p>
            )}
          </div>
        )}

        {problem && !editing && (
          <p role="alert" className="mt-2 text-xs text-destructive-text">
            {problem}
          </p>
        )}

        {versionsOpen && (
          <Versions
            project={project}
            what="the instructions"
            load={async (list) => (await historyOf(list, project)).description}
            after="Every new thread of the project gets it."
            onUse={(old) => void save(old)}
            onClose={() => setVersionsOpen(false)}
          />
        )}
      </section>

      <section aria-label="What a thread starts with" className="mt-6">
        <div className="mb-2 flex items-center justify-between gap-2 text-xs">
          <h2 className="font-medium text-foreground">
            What a thread starts with
          </h2>
          <span className="tabular-nums text-muted-foreground">
            about {totalEstimated.toLocaleString()} tokens, estimated
          </span>
        </div>
        <div className="card divide-y overflow-hidden text-[13px]">
          <div className="grid grid-cols-[180px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 max-[640px]:grid-cols-1">
            <span className="font-medium text-foreground">
              These instructions
            </span>
            <span className="text-muted-foreground">the text above, whole</span>
            <span className="tabular-nums text-muted-foreground">
              about {instructionsTokens.toLocaleString()}
            </span>
          </div>
          <div className="grid grid-cols-[180px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 max-[640px]:grid-cols-1">
            <span className="font-medium text-foreground">
              The role of the agent
            </span>
            <span className="text-muted-foreground">its own, from About</span>
            <span className="tabular-nums text-muted-foreground">
              about {roleTokens.toLocaleString()}
            </span>
          </div>
          <div className="grid grid-cols-[180px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 max-[640px]:grid-cols-1">
            <span className="font-medium text-foreground">
              The other agents
            </span>
            <span className="text-muted-foreground">a line for each</span>
            <span className="tabular-nums text-muted-foreground">
              about {otherAgentsTokens.toLocaleString()}
            </span>
          </div>
          <div className="grid grid-cols-[180px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 max-[640px]:grid-cols-1">
            <span className="font-medium text-foreground">Latest notes</span>
            <span className="text-muted-foreground">
              the newest that fit; older ones stay in Activity
            </span>
            <div className="flex items-center gap-2.5">
              {editingBudget ? (
                <BudgetEditor
                  budget={notesBudget}
                  onSave={async (next) => {
                    await onChangeBudget(next);
                    setEditingBudget(false);
                  }}
                  onCancel={() => setEditingBudget(false)}
                />
              ) : (
                <>
                  <span className="tabular-nums text-muted-foreground">
                    up to {notesBudget.toLocaleString()}
                  </span>
                  <Button
                    small
                    kind="second"
                    onClick={() => setEditingBudget(true)}
                  >
                    Change
                  </Button>
                </>
              )}
            </div>
          </div>
          <div className="grid grid-cols-[180px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 max-[640px]:grid-cols-1">
            <span className="font-medium text-foreground">
              How Agent Kit works
            </span>
            <span className="text-muted-foreground">
              from the app, the same for all
            </span>
            <span className="tabular-nums text-muted-foreground">
              about {BASE_AGENT_KIT_TOKENS.toLocaleString()}
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}

/** Board 5.3: Setup tab (identity, instructions preview, agents, channels, remove). */
function ProjectSetupTab({
  project,
  now,
  onAsk,
  onOpenInstructions,
}: {
  project: Project;
  now: number;
  onAsk: (ask: Ask) => void;
  onOpenInstructions: (edit?: boolean) => void;
}) {
  const { clients } = useProjects();
  const openMember = useOpenMember();
  const openChannel = useOpenChannel();
  const attempt = useAttempt();
  const { addToast } = useToast();
  const [renaming, setRenaming] = useState(false);
  const [editingAppearance, setEditingAppearance] = useState(false);
  const [appearanceDraft, setAppearanceDraft] = useState<{
    color?: Project['color'];
    icon?: Project['icon'];
  }>({});
  const projectRef = useRef(project);
  projectRef.current = project;
  const clientsRef = useRef(clients);
  clientsRef.current = clients;
  const setupGenRef = useRef(0);
  const appearanceDraftRef = useRef<{
    color?: Project['color'];
    icon?: Project['icon'];
  }>({});
  const appearancePendingRef = useRef(0);
  const setupUpdatedRef = useRef(0);
  const setupQueue = useRef(Promise.resolve());

  useEffect(() => {
    setupGenRef.current += 1;
    setRenaming(false);
    setEditingAppearance(false);
    setAppearanceDraft({});
    appearanceDraftRef.current = {};
    appearancePendingRef.current = 0;
    setupUpdatedRef.current = 0;
  }, [project.id]);

  const effectiveProject = useMemo(
    () => ({
      ...project,
      color: appearanceDraft.color ?? project.color,
      icon: appearanceDraft.icon ?? project.icon,
    }),
    [project, appearanceDraft.color, appearanceDraft.icon]
  );

  const changeAppearance = (next: {
    color?: Project['color'];
    icon?: Project['icon'];
  }) => {
    const gen = setupGenRef.current;
    const merged = { ...appearanceDraftRef.current, ...next };
    appearanceDraftRef.current = merged;
    setAppearanceDraft(merged);
    appearancePendingRef.current += 1;
    setupQueue.current = setupQueue.current
      .then(async () => {
        if (setupGenRef.current !== gen) return;
        const latest = projectRef.current;
        const base = {
          ...latest,
          updated: Math.max(latest.updated, setupUpdatedRef.current),
        };
        const delta = {
          color: appearanceDraftRef.current.color ?? latest.color,
          icon: appearanceDraftRef.current.icon ?? latest.icon,
        };
        const updated = changeProject(base, delta);
        setupUpdatedRef.current = updated.updated;
        await saveProject(clientsRef.current, updated);
      })
      .catch((e: Error) => {
        if (setupGenRef.current === gen) addToast({ message: e.message });
      })
      .finally(() => {
        if (setupGenRef.current !== gen) return;
        appearancePendingRef.current = Math.max(
          0,
          appearancePendingRef.current - 1
        );
        if (appearancePendingRef.current === 0) {
          appearanceDraftRef.current = {};
          setAppearanceDraft({});
        }
      });
  };
  const [nameDraft, setNameDraft] = useState(project.name);
  const [renameBusy, setRenameBusy] = useState(false);
  const [lastVersion, setLastVersion] = useState<{
    by: string;
    at: number;
  } | null>(null);

  useEffect(() => {
    setNameDraft(project.name);
  }, [project.name]);

  const onlineClient = useMemo(
    () =>
      clients.find(
        (c) =>
          c.state === 'online' &&
          c.machine?.projects?.some((p) => p.id === project.id)
      ),
    [clients, project.id]
  );

  useEffect(() => {
    if (!onlineClient) return;
    let cancelled = false;
    void onlineClient
      .call<ProjectHistory>('GET', `projects/${project.id}/history`)
      .then((hist) => {
        if (cancelled) return;
        const newest = hist.description[0];
        if (newest) setLastVersion({ by: newest.by, at: newest.at });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [onlineClient, project.id, project.updated]);

  const lastChanged = lastVersion
    ? `changed by ${by(lastVersion.by, project)}, ${formatNoteTime(lastVersion.at, now)}`
    : null;

  const [memberCtx, setMemberCtx] = useState<{
    id: string;
    at: { x: number; y: number };
  } | null>(null);
  const [channelCtx, setChannelCtx] = useState<{
    id: string;
    at: { x: number; y: number };
  } | null>(null);

  const accent = projectAppearance(effectiveProject);
  const orderedMembers = membersOf(project);
  const channels = channelsOf(project);
  const firstWithFolder = orderedMembers.find((m) => m.folder);
  const firstClient = firstWithFolder
    ? clientOf(clients, firstWithFolder)
    : undefined;

  const saveName = async () => {
    const clean = nameDraft.trim();
    if (!clean || clean === project.name) {
      setRenaming(false);
      setNameDraft(project.name);
      return;
    }
    const gen = setupGenRef.current;
    setRenameBusy(true);
    const run = setupQueue.current.then(async () => {
      if (setupGenRef.current !== gen) return;
      const latest = projectRef.current;
      const base = {
        ...latest,
        updated: Math.max(latest.updated, setupUpdatedRef.current),
      };
      const updated = changeProject(base, {
        name: clean,
        ...(appearanceDraftRef.current.color !== undefined
          ? { color: appearanceDraftRef.current.color }
          : {}),
        ...(appearanceDraftRef.current.icon !== undefined
          ? { icon: appearanceDraftRef.current.icon }
          : {}),
      });
      setupUpdatedRef.current = updated.updated;
      await saveProject(clientsRef.current, updated);
    });
    setupQueue.current = run.catch(() => {});
    try {
      await run;
      if (setupGenRef.current === gen) setRenaming(false);
    } catch (e) {
      if (setupGenRef.current === gen)
        addToast({ message: (e as Error).message });
    } finally {
      if (setupGenRef.current === gen) setRenameBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 pt-4 pb-8">
      {/* Top grouped identity card */}
      <div className="card divide-y overflow-hidden text-[13.5px]">
        <div className="grid grid-cols-[150px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3">
          <span className="text-[13px] text-muted-foreground">Name</span>
          {renaming ? (
            <form
              className="col-span-2 flex items-center gap-2"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setRenaming(false);
                  setNameDraft(project.name);
                }
              }}
              onSubmit={(e) => {
                e.preventDefault();
                void saveName();
              }}
            >
              <Input
                autoFocus
                maxLength={100}
                aria-label="Project name"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                className="h-8 max-w-[260px]"
              />
              <Button
                small
                type="submit"
                disabled={!nameDraft.trim() || renameBusy}
              >
                Save
              </Button>
              <Button
                small
                kind="quiet"
                disabled={renameBusy}
                onClick={() => {
                  setRenaming(false);
                  setNameDraft(project.name);
                }}
              >
                Cancel
              </Button>
            </form>
          ) : (
            <>
              <span className="truncate font-semibold text-foreground">
                {project.name}
              </span>
              <Button small kind="second" onClick={() => setRenaming(true)}>
                Rename
              </Button>
            </>
          )}
        </div>

        <div role="region" aria-label="Colour and icon" className="px-4 py-3">
          <div className="grid grid-cols-[150px_minmax(0,1fr)_auto] items-center gap-3">
            <span className="text-[13px] text-muted-foreground">
              Colour and icon
            </span>
            <span className="flex items-center gap-2 text-foreground">
              <ProjectBadge project={effectiveProject} size="sm" />
              <span className="truncate text-[13px]">
                {accent.name} · {accent.iconName}
              </span>
            </span>
            <Button
              small
              kind="second"
              onClick={() => setEditingAppearance((v) => !v)}
            >
              {editingAppearance ? 'Done' : 'Change'}
            </Button>
          </div>
          {editingAppearance && (
            <div className="mt-3 border-t pt-3 pl-[162px] max-[640px]:pl-0">
              <ProjectAppearancePicker
                name={effectiveProject.name}
                color={effectiveProject.color}
                icon={effectiveProject.icon}
                onChange={changeAppearance}
              />
            </div>
          )}
        </div>

        <div className="grid grid-cols-[150px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3">
          <span className="text-[13px] text-muted-foreground">Folder</span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px]">
            {firstWithFolder ? (
              <>
                <span
                  className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[12.5px] text-foreground"
                  data-tip={firstWithFolder.folder}
                >
                  <Folder
                    size={13}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground"
                  />
                  <span className="truncate">
                    {shortFolderPath(firstWithFolder.folder)}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <MachineBadge
                    machine={firstWithFolder.machine}
                    client={firstClient}
                    folder={firstWithFolder.folder}
                  />
                  {firstWithFolder.machine}
                </span>
              </>
            ) : (
              <span className="text-muted-foreground">
                Chosen per agent when you add one
              </span>
            )}
          </span>
          {firstWithFolder && (
            <Button
              small
              kind="second"
              onClick={() =>
                onAsk({ kind: 'edit', project, member: firstWithFolder })
              }
            >
              Change
            </Button>
          )}
        </div>
      </div>

      {/* Instructions for agents preview card */}
      <section aria-label="Instructions for agents">
        <h2 className="mb-2 text-xs font-medium text-muted-foreground">
          Instructions for agents
        </h2>
        <div className="card p-4">
          <p className="text-xs text-muted-foreground">
            Goes into every thread of {project.name} · about{' '}
            {estimateTokens(project.description).toLocaleString()} tokens
            {lastChanged ? ` · ${lastChanged}` : ''}
          </p>
          <p className="mt-1.5 line-clamp-2 text-[13.5px] leading-5 text-foreground">
            {plainPreview(project.description) || (
              <span className="text-muted-foreground">
                No instructions yet. Say what the project is, where things are,
                and your rules.
              </span>
            )}
          </p>
          <button
            type="button"
            className="mt-2 text-[13px] font-medium text-info-text hover:underline"
            onClick={() => onOpenInstructions(false)}
          >
            Open
          </button>
        </div>
      </section>

      {/* Agents · N */}
      <section aria-label="Agents">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">
            Agents · {project.members.length}
          </h2>
          <Button
            small
            kind="second"
            aria-label="Add an agent"
            onClick={() => onAsk({ kind: 'add', project })}
          >
            <Plus size={13} strokeWidth={2} />
            Add agent
          </Button>
        </div>
        {orderedMembers.length === 0 ? (
          <div className="card p-4 text-[13px] leading-5">
            <p className="text-muted-foreground">
              <b className="font-semibold text-foreground">
                Add the first agent.
              </b>{' '}
              It becomes the head of staff and coordinates work for{' '}
              {project.name}.
            </p>
          </div>
        ) : (
          <ul className="card divide-y overflow-hidden">
            {orderedMembers.map((member) => {
              const memberClient = clientOf(clients, member);
              const ctx = memberCtx?.id === member.id ? memberCtx.at : null;
              return (
                <li
                  key={member.id}
                  className="flex items-center gap-2 px-3.5 py-2.5 transition-colors hover:bg-accent/40"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMemberCtx({
                      id: member.id,
                      at: contextPoint(e),
                    });
                  }}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    onClick={() => openMember(member)}
                  >
                    <AgentAvatar
                      name={member.name}
                      color={member.color}
                      size="sm"
                      offline={memberClient?.state !== 'online'}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <b className="truncate text-[13.5px] font-semibold text-foreground">
                          {member.name}
                        </b>
                        {project.head === member.id && (
                          <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                            Head of staff
                          </span>
                        )}
                        <MachineBadge
                          machine={member.machine}
                          client={memberClient}
                          folder={member.folder}
                        />
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                        {member.role ? firstLine(member.role) : 'No role yet'}
                      </span>
                    </span>
                    <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                      {agentName(member.agent)}
                      {member.model ? ` · ${member.model}` : ''}
                    </span>
                  </button>
                  <MemberMenu
                    project={project}
                    member={member}
                    onAsk={onAsk}
                    onOpen={() => openMember(member)}
                    open={ctx ? true : undefined}
                    at={ctx}
                    onOpenChange={(open) => {
                      if (!open && ctx) setMemberCtx(null);
                    }}
                    trigger={
                      <IconButton
                        icon={Ellipsis}
                        size={15}
                        label={`Actions for ${member.name}`}
                        tip="More"
                        className="h-7 w-7 shrink-0"
                      />
                    }
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Channels · N */}
      <section aria-label="Channels">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">
            Channels · {channels.length}
          </h2>
          <Button
            small
            kind="second"
            onClick={() => onAsk({ kind: 'new-channel', project })}
          >
            <Plus size={13} strokeWidth={2} />
            New channel
          </Button>
        </div>
        {channels.length === 0 ? (
          <div className="card p-4 text-[13px] leading-5 text-muted-foreground">
            Create a shared channel for a feature, release, or topic where
            multiple agents collaborate in one timeline.
          </div>
        ) : (
          <ul className="card divide-y overflow-hidden">
            {channels.map((channel) => {
              const participating = channelMembersOf(project, channel);
              const ctx = channelCtx?.id === channel.id ? channelCtx.at : null;
              return (
                <li
                  key={channel.id}
                  className="flex items-center gap-2 px-3.5 py-2.5 transition-colors hover:bg-accent/40"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setChannelCtx({
                      id: channel.id,
                      at: contextPoint(e),
                    });
                  }}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    onClick={() => openChannel(project, channel)}
                  >
                    <Hash
                      size={15}
                      strokeWidth={2}
                      className="shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1">
                      <b className="block truncate text-[13.5px] font-semibold text-foreground">
                        {channel.name}
                      </b>
                      {channel.description && (
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {channel.description}
                        </span>
                      )}
                    </span>
                    {participating.length > 0 && (
                      <span
                        className="hidden shrink-0 items-center gap-1 sm:flex"
                        aria-label={`${participating.length} agents`}
                      >
                        {participating.slice(0, 5).map((m) => (
                          <AgentAvatar
                            key={m.id}
                            name={m.name}
                            color={m.color}
                            size="xs"
                          />
                        ))}
                      </span>
                    )}
                  </button>
                  <ChannelMenu
                    project={project}
                    channel={channel}
                    onAsk={onAsk}
                    open={ctx ? true : undefined}
                    at={ctx}
                    onOpenChange={(open) => {
                      if (!open && ctx) setChannelCtx(null);
                    }}
                    trigger={
                      <IconButton
                        icon={Ellipsis}
                        size={15}
                        label={`Actions for #${channel.name}`}
                        tip="More"
                        className="h-7 w-7 shrink-0"
                      />
                    }
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Bottom project actions (Archive / Remove) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
        <div className="flex flex-wrap items-center gap-2">
          {!project.archived && (
            <Button
              small
              kind="second"
              onClick={() =>
                void attempt(
                  saveProject(
                    clients,
                    changeProject(project, { archived: true })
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
              <Archive size={13} strokeWidth={1.75} />
              Archive project
            </Button>
          )}
          <span
            data-tip={
              project.members.length > 0
                ? 'Remove its agents first'
                : `Remove ${project.name}`
            }
          >
            <Button
              small
              kind="danger"
              disabled={project.members.length > 0}
              onClick={() => onAsk({ kind: 'remove', project })}
            >
              <Trash2 size={13} strokeWidth={1.75} />
              Remove project
            </Button>
          </span>
        </div>
        {project.members.length > 0 && (
          <span className="text-xs text-muted-foreground">
            Remove its {count(project.members.length, 'agent')} first to remove
            this project.
          </span>
        )}
      </div>
    </div>
  );
}

/** T-11 Project Page: Activity (Boards 5.1 & 5.2) and Setup (Boards 5.3 & 5.4). */
export function ProjectPage({
  project,
  before,
  now,
  editInstructions,
}: {
  project: Project;
  before: ReactNode;
  now: number;
  editInstructions?: boolean;
}) {
  const { clients } = useProjects();
  const attempt = useAttempt();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [tabs, setTabs] = useStored<Record<string, ProjectTab>>(
    'project-tabs',
    {}
  );
  // Capture initial default tab per project so adding the first agent on Setup
  // never unexpectedly jumps the user to Activity mid-setup.
  const [defaultByProject, setDefaultByProject] = useState<
    Record<string, ProjectTab>
  >(() => ({
    [project.id]:
      editInstructions || project.members.length === 0 ? 'setup' : 'activity',
  }));
  useEffect(() => {
    setDefaultByProject((prev) =>
      prev[project.id]
        ? prev
        : {
            ...prev,
            [project.id]:
              editInstructions || project.members.length === 0
                ? 'setup'
                : 'activity',
          }
    );
  }, [project.id, project.members.length, editInstructions]);
  const storedTab = tabs[project.id];
  const tab: ProjectTab =
    storedTab === 'activity' || storedTab === 'setup'
      ? storedTab
      : (defaultByProject[project.id] ??
        (project.members.length === 0 ? 'setup' : 'activity'));
  const [instructionsOpen, setInstructionsOpen] = useState(
    Boolean(editInstructions)
  );
  const [editInstructionsOnOpen, setEditInstructionsOnOpen] = useState(
    Boolean(editInstructions)
  );
  const [noteTick, setNoteTick] = useState(0);
  const [notesLoaded, setNotesLoaded] = useState(false);

  // Reset subview when switching projects, or open Instructions when requested.
  useEffect(() => {
    if (editInstructions) {
      if (tabs[project.id] !== 'setup') {
        setTabs({ ...tabs, [project.id]: 'setup' });
      }
      setInstructionsOpen(true);
      setEditInstructionsOnOpen(true);
    } else {
      setInstructionsOpen(false);
      setEditInstructionsOnOpen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only respond to project switch or explicit editInstructions
  }, [project.id, editInstructions]);

  const setTab = (next: ProjectTab) => {
    setInstructionsOpen(false);
    setTabs({ ...tabs, [project.id]: next });
  };

  // Online machines that host this project and support project notes.
  const noteClients = useMemo(
    () =>
      clients.filter(
        (c) =>
          c.state === 'online' &&
          Boolean(c.machine?.projectNotes) &&
          c.machine?.projects?.some((p) => p.id === project.id)
      ),
    [clients, project.id]
  );
  const noteClientSig = noteClients
    .map((c) => c.connection.id)
    .sort()
    .join(',');

  // Subscribe to live WS `project_note` events.
  useEffect(() => {
    const unsubs = noteClients.map((c) =>
      c.noteChanged.subscribe(() => setNoteTick((n) => n + 1))
    );
    return () => unsubs.forEach((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by noteClientSig
  }, [noteClientSig]);

  // Load and converge project notes across all online machines hosting this project.
  useEffect(() => {
    if (!noteClients.length) {
      setNotesLoaded(true);
      return;
    }
    let cancelled = false;
    setNotesLoaded(false);
    void Promise.all(
      noteClients.map(async (client) => {
        try {
          const res = await client.call<ProjectNotesList>(
            'GET',
            `projects/${project.id}/notes?all=1`
          );
          if (cancelled)
            return { client, ok: false, notes: [] as ProjectNote[] };
          for (const n of res.notes) client.putProjectNote(n);
          return { client, ok: true, notes: res.notes };
        } catch {
          return { client, ok: false, notes: [] as ProjectNote[] };
        }
      })
    ).then((results) => {
      if (cancelled) return;
      setNotesLoaded(true);
      setNoteTick((n) => n + 1);
      const reachable = results.filter((r) => r.ok);
      if (reachable.length < 2) return;
      const merged = mergeNotesAcross(reachable.map((r) => r.notes));
      for (const { client, notes: local } of reachable) {
        const localById = new Map(local.map((n) => [n.id, n]));
        const diff = merged.filter(
          (m) => mergeProjectNote(localById.get(m.id) ?? null, m).changed
        );
        if (diff.length) {
          void syncNotesInChunks(client, project.id, diff).catch(() => {});
        }
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by noteClientSig
  }, [project.id, noteClientSig]);

  const notes = useMemo(() => {
    void noteTick;
    return mergeNotesAcross(
      noteClients.map((c) => c.projectNotesOf(project.id))
    );
  }, [noteClients, project.id, noteTick]);

  // Live cross-machine replication: push newly received WS `project_note` adds
  // and tombstones to peer machines (in chunks of 500).
  const syncedNoteDigest = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (!notesLoaded || noteClients.length < 2 || !notes.length) return;
    for (const client of noteClients) {
      const localById = new Map(
        client.projectNotesOf(project.id).map((n) => [n.id, n])
      );
      const diff = notes.filter(
        (m) => mergeProjectNote(localById.get(m.id) ?? null, m).changed
      );
      if (!diff.length) continue;
      const digest = diff
        .map((n) => `${n.id}:${n.removed ? 1 : 0}:${n.removedAt ?? 0}`)
        .join('|');
      const key = `${client.connection.id}:${project.id}`;
      if (syncedNoteDigest.current.get(key) === digest) continue;
      syncedNoteDigest.current.set(key, digest);
      void syncNotesInChunks(client, project.id, diff).catch(() => {
        syncedNoteDigest.current.delete(key);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- driven by notesLoaded, notes, noteClientSig
  }, [notesLoaded, notes, project.id, noteClientSig]);

  const addNote = async (text: string) => {
    const primary = noteClients[0];
    if (!primary) throw new Error('No online machine supports project notes.');
    const created = await primary.call<ProjectNote>(
      'POST',
      `projects/${project.id}/notes`,
      { text }
    );
    primary.putProjectNote(created);
    for (const other of noteClients.slice(1)) {
      void syncNotesInChunks(other, project.id, [created]).catch(() => {});
    }
  };

  const removeNote = async (noteId: string) => {
    if (!noteClients.length) {
      throw new Error('No online machine supports project notes.');
    }
    // Target a machine that already has the note so multi-machine deletions never 404.
    const primary =
      noteClients.find((c) =>
        c.projectNotesOf(project.id).some((n) => n.id === noteId)
      ) ?? noteClients[0]!;
    const removed = await primary.call<ProjectNote>(
      'DELETE',
      `projects/${project.id}/notes/${encodeURIComponent(noteId)}`
    );
    primary.putProjectNote(removed);
    for (const other of noteClients.filter((c) => c !== primary)) {
      void syncNotesInChunks(other, project.id, [removed]).catch(() => {});
    }
  };

  const changeBudget = async (notesBudget: number) => {
    await saveProject(clients, changeProject(project, { notesBudget }));
  };

  const onAsk = (next: Ask) => {
    if (next.kind === 'description') {
      setTabs({ ...tabs, [project.id]: 'setup' });
      setInstructionsOpen(true);
      setEditInstructionsOnOpen(true);
      return;
    }
    setAsk(next);
  };

  const clearInitialEditing = useCallback(
    () => setEditInstructionsOnOpen(false),
    []
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header before={before}>
        <nav
          aria-label="Way back"
          className="flex min-w-0 flex-1 items-center gap-1.5"
        >
          <ProjectBadge project={project} size="sm" />
          {tab === 'setup' && instructionsOpen ? (
            <button
              type="button"
              className="truncate text-[14px] text-muted-foreground hover:text-foreground"
              onClick={() => setInstructionsOpen(false)}
            >
              {project.name}
            </button>
          ) : (
            <span className="truncate text-[14px] text-muted-foreground">
              {project.name}
            </span>
          )}
          <span className="text-muted-foreground">/</span>
          {tab === 'setup' && instructionsOpen ? (
            <>
              <button
                type="button"
                className="shrink-0 text-[14px] text-muted-foreground hover:text-foreground"
                onClick={() => setInstructionsOpen(false)}
              >
                Setup
              </button>
              <span className="text-muted-foreground">/</span>
              <h1 className="truncate font-semibold text-foreground">
                Instructions for agents
              </h1>
            </>
          ) : (
            <h1 className="truncate font-semibold text-foreground">
              {tab === 'activity' ? 'Activity' : 'Setup'}
            </h1>
          )}
        </nav>
        <ProjectMenu
          project={project}
          onAsk={onAsk}
          trigger={
            <IconButton icon={Ellipsis} label={`Actions for ${project.name}`} />
          }
        />
      </Header>

      <div role="tablist" aria-label="Views" className="page-tabs">
        {(
          [
            ['activity', 'Activity'],
            ['setup', 'Setup'],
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

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8">
        <div className="w-full">
          {project.archived && (
            <div
              role="status"
              className="card mt-4 flex items-center gap-3 px-3.5 py-2.5 text-[13px]"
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

          {tab === 'activity' ? (
            <ProjectActivityTab
              project={project}
              now={now}
              notes={notes}
              onAddNote={addNote}
              onRemoveNote={removeNote}
              onChangeBudget={changeBudget}
            />
          ) : instructionsOpen ? (
            <ProjectInstructionsView
              project={project}
              now={now}
              notes={notes}
              initialEditing={editInstructionsOnOpen}
              onClearInitialEditing={clearInitialEditing}
              onChangeBudget={changeBudget}
            />
          ) : (
            <ProjectSetupTab
              project={project}
              now={now}
              onAsk={onAsk}
              onOpenInstructions={(edit) => {
                setEditInstructionsOnOpen(Boolean(edit));
                setInstructionsOpen(true);
              }}
            />
          )}
        </div>
      </div>

      <Asked ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}
