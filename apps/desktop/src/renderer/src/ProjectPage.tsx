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
  mergeProjectNote,
  NOTE_LONGEST,
  selectNotesForBudget,
  type ActivityEntry,
  type ActivityFilter,
  type Project,
  type ProjectActivity,
  type ProjectNote,
  type ProjectNotesList,
} from '@agent-kit/protocol';
import { cn, MarkdownRenderer, Popover, useToast } from '@agent-kit/ui';
import {
  Archive,
  ArchiveRestore,
  Copy,
  Ellipsis,
  Hash,
  History,
  MessageSquare,
  Pause,
  Play,
  Plus,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import type { Client } from './client.ts';
import { useHoverCard, type HoverCardData } from './HoverCard.tsx';
import { useAttempt, useStored } from './hooks.ts';
import { Asked, ProjectMenu, useOpenChannel, type Ask } from './Projects.tsx';
import {
  changeProject,
  channelsOf,
  latestProjectOf,
  queueProjectSave,
  useProjects,
} from './projects.ts';
import { FILES } from './opening.tsx';
import {
  AgentAvatar,
  DayDivider,
  dayLabel,
  hasYouMention,
  MarkdownField,
  PersonAvatar,
  ProjectAppearancePicker,
  ProjectBadge,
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
import { clock, count, firstLine } from './words.ts';
import { useWorld } from './world.ts';

// Project page: Activity, Notes, and unified Setup (inline autosave).

type ProjectTab = 'activity' | 'notes' | 'setup';

const ACTIVITY_FILTERS: readonly [ActivityFilter, string][] = [
  ['all', 'All'],
  ['messages', 'Messages'],
  ['work', 'Work'],
  ['changes', 'Changes'],
];

const INITIAL_NOTES_SHOWN = 5;
const OLDER_NOTES_STEP = 10;
const ACTIVITY_PAGE = 40;
const NOTES_SYNC_CHUNK = 500;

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

/** Direct inline autosave numeric input for `project.notesBudget`. */
function BudgetInput({
  budget,
  onSave,
  id,
  className = 'h-7 w-20 text-xs tabular-nums',
}: {
  budget: number;
  onSave: (next: number) => Promise<void>;
  id?: string;
  className?: string;
}) {
  const [value, setValue] = useState(String(budget));
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mountedRef = useRef(true);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const prevBudgetRef = useRef(budget);
  const budgetRef = useRef(budget);
  budgetRef.current = budget;
  const lastCommittedRef = useRef(budget);
  const pendingRef = useRef(0);

  useEffect(() => {
    const prev = prevBudgetRef.current;
    prevBudgetRef.current = budget;
    if (pendingRef.current === 0 && timer.current === undefined) {
      lastCommittedRef.current = budget;
      if (valueRef.current === String(prev)) {
        setValue(String(budget));
        valueRef.current = String(budget);
      }
    }
  }, [budget]);

  const commit = (rawVal: string, silent = false) => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const raw = rawVal.trim();
    const parsed = Number(raw);
    if (!raw || !Number.isInteger(parsed) || parsed < 0 || parsed > 20_000) {
      if (!silent && mountedRef.current) {
        setError('Enter a whole number between 0 and 20,000.');
      }
      return;
    }
    if (!silent && mountedRef.current) setError(null);
    if (parsed === lastCommittedRef.current) return;
    lastCommittedRef.current = parsed;
    pendingRef.current += 1;
    void onSaveRef
      .current(parsed)
      .catch((e: unknown) => {
        if (lastCommittedRef.current === parsed) {
          lastCommittedRef.current = budgetRef.current;
        }
        if (!silent && mountedRef.current) {
          setError(e instanceof Error ? e.message : 'Could not save budget.');
        }
      })
      .finally(() => {
        pendingRef.current = Math.max(0, pendingRef.current - 1);
      });
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timer.current !== undefined) {
        commit(valueRef.current, true);
      }
    };
  }, []);

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Input
        id={id}
        type="number"
        min={0}
        max={20000}
        step={100}
        aria-label="Notes token budget"
        value={value}
        onChange={(e) => {
          const next = e.target.value;
          setValue(next);
          valueRef.current = next;
          setError(null);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => commit(next), 500);
        }}
        onBlur={() => commit(value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit(value);
          }
        }}
        className={className}
      />
      {error && (
        <span role="alert" className="text-xs text-destructive-text">
          {error}
        </span>
      )}
    </span>
  );
}

/** Board 5.2: Notes view inside Activity -> Notes filter. */
function ProjectNotesView({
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
  const { all } = useWorld();
  const [query, setQuery] = useState('');
  const [addingNote, setAddingNote] = useState(false);
  const [previewDraft, setPreviewDraft] = useState(false);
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
      setPreviewDraft(false);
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
              icon={member?.icon}
              size="xs"
              className="h-5 w-5"
            />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-foreground">
            <MarkdownRenderer
              content={note.text}
              parts={FILES}
              className="md note-md"
            />
          </div>
          <p className="mt-1 truncate text-xs text-muted-foreground">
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
    <section aria-label="Project notes" className="px-5 pt-4">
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
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <span>about {selection.usedTokens.toLocaleString()} of</span>
            <BudgetInput
              key={project.id}
              budget={budgetTokens}
              onSave={onChangeBudget}
            />
            <span>tokens</span>
          </span>
          <Input
            type="search"
            value={query}
            aria-label="Search the notes"
            placeholder="Search the notes"
            onChange={(e) => setQuery(e.target.value)}
            className="h-7 w-[180px] text-xs"
          />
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
          className="mb-3 flex flex-col gap-2 rounded-lg border bg-card p-3"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setAddingNote(false);
              setPreviewDraft(false);
              setDraft('');
            } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void submitNote();
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void submitNote();
          }}
        >
          {previewDraft ? (
            <div className="markdown-field-body min-h-[72px] rounded-lg border bg-background px-3 py-2">
              {draft.trim() ? (
                <MarkdownRenderer
                  content={draft}
                  parts={FILES}
                  className="md note-md"
                />
              ) : (
                <p className="text-xs text-muted-foreground">
                  Nothing to preview yet.
                </p>
              )}
            </div>
          ) : (
            <TextArea
              autoFocus
              rows={3}
              maxLength={NOTE_LONGEST}
              aria-label="New project note"
              placeholder="Write a standing note in Markdown that future threads should know…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="min-h-[72px] resize-y"
            />
          )}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              className="rounded-md px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              onClick={() => setPreviewDraft((v) => !v)}
            >
              {previewDraft ? 'Write' : 'Preview'}
            </button>
            <div className="flex items-center gap-2">
              <Button
                small
                kind="quiet"
                disabled={busy}
                onClick={() => {
                  setAddingNote(false);
                  setPreviewDraft(false);
                  setDraft('');
                }}
              >
                Cancel
              </Button>
              <Button small type="submit" disabled={!draft.trim() || busy}>
                Save
              </Button>
            </div>
          </div>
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
      className="work-row w-full"
      onClick={onClick}
      {...hover}
    >
      {children}
    </button>
  ) : (
    <div className="work-row w-full" {...hover}>
      {children}
    </div>
  );
}

/** Board 5.1: Activity tab (All / Messages / Work / Changes + Search). */
function ProjectActivityTab({
  project,
  now,
  notes,
}: {
  project: Project;
  now: number;
  notes: ProjectNote[];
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
  const [collapsedDays, setCollapsedDays] = useState<Set<string>>(
    () => new Set()
  );
  useEffect(() => {
    setCollapsedDays(new Set());
  }, [project.id]);
  const toggleDay = (key: string) =>
    setCollapsedDays((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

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
    <div className="pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5">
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
          aria-label="Search the log"
          placeholder="Search the log"
          onChange={(e) => setQuery(e.target.value)}
          className="h-8 w-[210px] text-[13px]"
        />
      </div>

      <section aria-label="Activity log" className="mt-2">
        {!onlineProjectClients.length ? (
          <p className="px-5 py-10 text-center text-[13px] text-muted-foreground">
            No machine with this project is online.
          </p>
        ) : loading && filteredEntries.length === 0 ? (
          <p className="px-5 py-10 text-center text-[13px] text-muted-foreground">
            Loading activity…
          </p>
        ) : filteredEntries.length === 0 ? (
          <p className="px-5 py-10 text-center text-[13px] text-muted-foreground">
            {q
              ? 'No activity matches your search.'
              : project.members.length === 0
                ? 'No activity yet. Add an agent from the sidebar or project menu to get started.'
                : 'No activity yet.'}
          </p>
        ) : (
          <>
            {dayGroups.map((group) => {
              const collapsed = collapsedDays.has(group.key);
              return (
                <div key={group.key}>
                  <DayDivider
                    label={group.label}
                    collapsed={collapsed}
                    hiddenCount={group.items.length}
                    onToggle={() => toggleDay(group.key)}
                  />
                  {!collapsed && (
                    <div className="work-list">
                      {group.items.map((entry) => {
                        const key = activityKey(entry);
                        const clickable =
                          entry.kind === 'work'
                            ? threadIds.has(entry.thread)
                            : entry.kind === 'message'
                              ? Boolean(
                                  (entry.channel &&
                                    channelsById.has(entry.channel)) ||
                                    (entry.thread &&
                                      threadIds.has(entry.thread))
                                )
                              : false;

                        let iconNode: ReactNode;
                        let authorName = '';
                        let actionLabel = '';
                        let bodyText = '';
                        let whereLabel = '';
                        let statusNode: ReactNode = null;

                        if (entry.kind === 'note') {
                          const isOwner = isOwnerAuthor(entry.by);
                          authorName = isOwner
                            ? 'You'
                            : (membersById.get(entry.by)?.name ??
                              entry.byName ??
                              entry.by);
                          iconNode = (
                            <span className="channel-msg-avatar bg-amber-400/20 text-amber-700 dark:text-amber-300">
                              <StickyNote size={15} strokeWidth={1.75} />
                            </span>
                          );
                          actionLabel =
                            entry.action === 'removed'
                              ? 'removed note'
                              : 'noted';
                          bodyText = firstLine(entry.text);
                        } else if (entry.kind === 'change') {
                          const isOwner = isOwnerAuthor(entry.by);
                          const actorMember = !isOwner
                            ? membersById.get(entry.by)
                            : undefined;
                          authorName = isOwner
                            ? 'You'
                            : (actorMember?.name ?? entry.by);
                          const targetMember = entry.member
                            ? (membersById.get(entry.member)?.name ??
                              entry.member)
                            : undefined;
                          iconNode = isOwner ? (
                            <PersonAvatar />
                          ) : (
                            <AgentAvatar
                              name={authorName}
                              color={actorMember?.color}
                              icon={actorMember?.icon}
                            />
                          );
                          actionLabel =
                            entry.what === 'instructions'
                              ? 'changed the instructions for agents'
                              : `changed the role of ${targetMember ?? 'an agent'}`;
                        } else if (entry.kind === 'work') {
                          const workMember = membersById.get(entry.member);
                          authorName = entry.memberName;
                          iconNode = (
                            <AgentAvatar
                              name={entry.memberName}
                              color={workMember?.color}
                              icon={workMember?.icon}
                            />
                          );
                          whereLabel = entry.channel
                            ? `#${allChannelsById.get(entry.channel)?.name ?? entry.channel}`
                            : 'direct message';
                          actionLabel = whereLabel;
                          bodyText = entry.title;
                          statusNode =
                            entry.status === 'working' ? (
                              <span className="text-muted-foreground">
                                Works
                              </span>
                            ) : entry.status === 'failed' ? (
                              <span className="font-medium text-destructive-text">
                                Failed
                              </span>
                            ) : entry.status === 'needs_you' ? (
                              <span className="inline-flex items-center gap-1 font-medium text-warning-text">
                                <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                                Needs you
                              </span>
                            ) : (
                              <span className="text-muted-foreground">
                                {entry.channel ? 'Answered' : 'Done'}
                              </span>
                            );
                        } else {
                          const isPerson = entry.from === null;
                          authorName = isPerson ? 'You' : entry.from!;
                          const line = firstLine(entry.text);
                          const asksYou =
                            !isPerson && hasYouMention(entry.text);
                          const isTopicReply = Boolean(
                            entry.topicId &&
                              entry.messageId &&
                              entry.topicId !== entry.messageId
                          );
                          const authorMember = !isPerson
                            ? project.members.find((m) => m.name === authorName)
                            : undefined;
                          iconNode = isPerson ? (
                            <PersonAvatar />
                          ) : (
                            <AgentAvatar
                              name={authorName}
                              color={authorMember?.color}
                              icon={authorMember?.icon}
                            />
                          );
                          whereLabel = entry.channelName
                            ? `#${entry.channelName}`
                            : 'direct message';
                          if (asksYou) {
                            actionLabel = entry.channelName
                              ? `asked you in #${entry.channelName}`
                              : 'asked you';
                            bodyText =
                              line.replace(/^@you[\s,:—-]+/i, '') || line;
                          } else if (entry.channelName) {
                            actionLabel = isTopicReply
                              ? `answered in #${entry.channelName}`
                              : `wrote in #${entry.channelName}`;
                            bodyText = line;
                          } else if (entry.to) {
                            actionLabel = `wrote to ${entry.to}`;
                            bodyText = line;
                          } else {
                            actionLabel = 'direct message';
                            bodyText = line;
                          }
                        }

                        const activityCard: HoverCardData =
                          entry.kind === 'note'
                            ? {
                                title:
                                  entry.action === 'removed'
                                    ? 'Note removed'
                                    : 'Project note',
                                state: {
                                  label: clock(entry.at),
                                  tone: 'muted',
                                },
                                body: entry.text,
                                meta: [
                                  {
                                    icon: (
                                      <StickyNote
                                        size={12}
                                        strokeWidth={1.75}
                                      />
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
                            <span className="channel-msg-gutter">
                              {iconNode}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="mb-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                                <span className="text-[13.5px] font-semibold text-foreground">
                                  {authorName}
                                </span>
                                {actionLabel && (
                                  <>
                                    {' '}
                                    <span className="text-[12px] text-muted-foreground">
                                      {actionLabel}
                                    </span>
                                  </>
                                )}
                                <time className="text-[11.5px] tabular-nums text-muted-foreground">
                                  {clock(entry.at)}
                                </time>
                                {statusNode && (
                                  <span className="ml-auto shrink-0 text-xs">
                                    {statusNode}
                                  </span>
                                )}
                              </span>
                              {bodyText && (
                                <span className="line-clamp-2 block break-words text-[13.5px] leading-[21px] text-foreground">
                                  {bodyText}
                                </span>
                              )}
                            </span>
                          </>
                        );

                        return (
                          <ActivityRow
                            key={key}
                            clickable={clickable}
                            card={activityCard}
                            onClick={
                              clickable
                                ? () => openEntryTarget(entry)
                                : undefined
                            }
                          >
                            {rowContent}
                          </ActivityRow>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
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
    </div>
  );
}

/** Unified Project Setup tab: centered inline-autosave editor matching Agent Setup. */
function ProjectSetupTab({
  project,
  focusInstructions,
  onClearFocusInstructions,
  onAsk,
  onChangeBudget,
}: {
  project: Project;
  focusInstructions: boolean;
  onClearFocusInstructions: () => void;
  onAsk: (ask: Ask) => void;
  onChangeBudget: (next: number) => Promise<void>;
}) {
  const { clients } = useProjects();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [appearanceDraft, setAppearanceDraft] = useState<{
    color?: Project['color'];
    icon?: Project['icon'];
  }>({});
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>(
    'idle'
  );
  const [problem, setProblem] = useState<string | null>(null);

  const projectRef = useRef(project);
  projectRef.current = project;
  const clientsRef = useRef(clients);
  clientsRef.current = clients;
  const mountedRef = useRef(true);
  const genRef = useRef(0);
  const pendingSavesRef = useRef(0);
  const pendingTextSavesRef = useRef(0);
  const pendingAppearanceRef = useRef(0);
  const textTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const pendingTextRef = useRef<{
    project: Project;
    name: string;
    description: string;
  } | null>(null);
  const committedTextRef = useRef({
    id: project.id,
    name: project.name,
    description: project.description,
  });
  const prevBaseline = useRef({
    id: project.id,
    name: project.name,
    description: project.description,
  });

  const enqueueSave = (
    target: Project,
    mutate: (base: Project) => Project | null,
    opts?: {
      kind?: 'text' | 'appearance';
      silent?: boolean;
      onError?: () => void;
    }
  ) => {
    const gen = genRef.current;
    const isCurrent = () => mountedRef.current && genRef.current === gen;
    if (!opts?.silent && isCurrent()) {
      pendingSavesRef.current += 1;
      if (opts?.kind === 'text') pendingTextSavesRef.current += 1;
      if (opts?.kind === 'appearance') pendingAppearanceRef.current += 1;
      setSaveState('saving');
      setProblem(null);
      clearTimeout(savedTimer.current);
    }
    let failed = false;
    void queueProjectSave(clientsRef.current, target, mutate)
      .then((saved) => {
        if (!saved) return;
        if (!opts?.silent && isCurrent()) {
          committedTextRef.current = {
            id: saved.id,
            name: saved.name,
            description: saved.description,
          };
        }
      })
      .catch((e: unknown) => {
        failed = true;
        opts?.onError?.();
        if (!opts?.silent && isCurrent()) {
          setProblem(
            e instanceof Error ? e.message : 'Could not save changes.'
          );
        }
      })
      .finally(() => {
        if (opts?.silent || !isCurrent()) return;
        pendingSavesRef.current = Math.max(0, pendingSavesRef.current - 1);
        if (opts?.kind === 'text') {
          pendingTextSavesRef.current = Math.max(
            0,
            pendingTextSavesRef.current - 1
          );
        }
        if (opts?.kind === 'appearance') {
          pendingAppearanceRef.current = Math.max(
            0,
            pendingAppearanceRef.current - 1
          );
          if (pendingAppearanceRef.current === 0) {
            setAppearanceDraft({});
          }
        }
        if (pendingSavesRef.current === 0) {
          if (failed) {
            setSaveState('idle');
          } else {
            setSaveState('saved');
            clearTimeout(savedTimer.current);
            savedTimer.current = setTimeout(() => {
              if (isCurrent() && pendingSavesRef.current === 0) {
                setSaveState('idle');
              }
            }, 1600);
          }
        }
      });
  };

  const commitText = (
    nextName: string,
    nextDescription: string,
    target: Project = projectRef.current,
    silent = false
  ) => {
    clearTimeout(textTimer.current);
    textTimer.current = undefined;
    pendingTextRef.current = null;
    const cleanName = nextName.trim();
    const committed =
      committedTextRef.current.id === target.id
        ? committedTextRef.current
        : latestProjectOf(target);
    if (
      cleanName === committed.name &&
      nextDescription === committed.description
    ) {
      return;
    }
    if (!cleanName) {
      if (!silent) setProblem('Give the project a name.');
      return;
    }
    const prevCommitted = { ...committedTextRef.current };
    if (!silent && committedTextRef.current.id === target.id) {
      committedTextRef.current = {
        id: target.id,
        name: cleanName,
        description: nextDescription,
      };
    }
    enqueueSave(
      target,
      (base) => {
        if (cleanName === base.name && nextDescription === base.description) {
          return null;
        }
        return changeProject(base, {
          name: cleanName,
          description: nextDescription,
        });
      },
      {
        kind: 'text',
        silent,
        onError: () => {
          if (
            !silent &&
            committedTextRef.current.id === target.id &&
            committedTextRef.current.name === cleanName &&
            committedTextRef.current.description === nextDescription
          ) {
            committedTextRef.current = prevCommitted;
          }
        },
      }
    );
  };

  useEffect(() => {
    const prev = prevBaseline.current;
    if (prev.id !== project.id) {
      if (pendingTextRef.current) {
        const p = pendingTextRef.current;
        commitText(p.name, p.description, p.project, true);
      }
      genRef.current += 1;
      pendingSavesRef.current = 0;
      pendingTextSavesRef.current = 0;
      pendingAppearanceRef.current = 0;
      clearTimeout(textTimer.current);
      textTimer.current = undefined;
      clearTimeout(savedTimer.current);
      const latest = latestProjectOf(project);
      setName(latest.name);
      setDescription(latest.description);
      setAppearanceDraft({});
      setSaveState('idle');
      setProblem(null);
      committedTextRef.current = {
        id: latest.id,
        name: latest.name,
        description: latest.description,
      };
    } else if (
      pendingTextSavesRef.current === 0 &&
      textTimer.current === undefined
    ) {
      setName((cur) => (cur === prev.name ? project.name : cur));
      setDescription((cur) =>
        cur === prev.description ? project.description : cur
      );
      committedTextRef.current = {
        id: project.id,
        name: project.name,
        description: project.description,
      };
    }
    prevBaseline.current = {
      id: project.id,
      name: project.name,
      description: project.description,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flush old project and sync unchanged fields
  }, [project.id, project.name, project.description]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pendingTextRef.current) {
        const p = pendingTextRef.current;
        commitText(p.name, p.description, p.project, true);
      }
      clearTimeout(textTimer.current);
      textTimer.current = undefined;
      clearTimeout(savedTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount cleanup only
  }, []);

  useEffect(() => {
    if (!focusInstructions) return;
    const id = requestAnimationFrame(() => {
      document.getElementById(`project-instructions-${project.id}`)?.focus();
    });
    onClearFocusInstructions();
    return () => cancelAnimationFrame(id);
  }, [focusInstructions, onClearFocusInstructions, project.id]);

  const scheduleTextSave = (nextName: string, nextDescription: string) => {
    clearTimeout(textTimer.current);
    setProblem(null);
    pendingTextRef.current = {
      project: projectRef.current,
      name: nextName,
      description: nextDescription,
    };
    textTimer.current = setTimeout(
      () => commitText(nextName, nextDescription),
      450
    );
  };

  const latestBase = latestProjectOf(project);
  const effectiveProject = useMemo(
    () => ({
      ...latestBase,
      color: appearanceDraft.color ?? latestBase.color,
      icon: appearanceDraft.icon ?? latestBase.icon,
    }),
    [latestBase, appearanceDraft.color, appearanceDraft.icon]
  );

  const changeAppearance = (next: {
    color?: Project['color'];
    icon?: Project['icon'];
  }) => {
    setAppearanceDraft((prev) => ({ ...prev, ...next }));
    enqueueSave(
      projectRef.current,
      (base) =>
        changeProject(base, {
          color: next.color ?? base.color,
          icon: next.icon ?? base.icon,
        }),
      { kind: 'appearance' }
    );
  };

  const budgetTokens = latestBase.notesBudget ?? DEFAULT_NOTES_BUDGET;
  const projectPaused = Boolean(latestBase.paused);
  const projectArchived = Boolean(latestBase.archived);

  return (
    <div className="mx-auto flex w-full max-w-[640px] flex-col gap-5 py-6 pb-10">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`project-name-${project.id}`}
              className="font-medium"
            >
              Name
            </label>
            {saveState !== 'idle' && (
              <span role="status" className="text-xs text-muted-foreground">
                {saveState === 'saving' ? 'Saving…' : 'Saved'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <Popover.Root>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  aria-label="Change icon and colour"
                  data-tip="Change icon and colour"
                  className="rounded-lg ring-1 ring-border ring-offset-2 ring-offset-background transition-shadow hover:ring-foreground/50"
                >
                  <ProjectBadge project={effectiveProject} size="md" />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  align="start"
                  sideOffset={6}
                  className="z-50 w-[320px] rounded-xl border bg-popover p-3 shadow-pop"
                >
                  <ProjectAppearancePicker
                    name={name.trim() || project.name}
                    color={effectiveProject.color}
                    icon={effectiveProject.icon}
                    onChange={changeAppearance}
                  />
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            <Input
              id={`project-name-${project.id}`}
              maxLength={100}
              aria-label="Project name"
              value={name}
              onChange={(e) => {
                const next = e.target.value;
                setName(next);
                scheduleTextSave(next, description);
              }}
              onBlur={() => commitText(name, description)}
              className="flex-1"
            />
          </div>
        </div>

        <MarkdownField
          key={project.id}
          id={`project-instructions-${project.id}`}
          label="Instructions for agents"
          rows={6}
          minHeightClass="min-h-[140px]"
          forceEdit={focusInstructions}
          value={description}
          placeholder="Describe what this project is, where plans and docs live, and any standing rules for its agents."
          onChange={(next) => {
            setDescription(next);
            scheduleTextSave(name, next);
          }}
          onBlur={() => commitText(name, description)}
          hint={`Goes into the system prompt of every thread in ${project.name}. Changes save automatically and apply from the next thread.`}
        />

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card/50 px-3.5 py-3">
          <div className="min-w-0">
            <label
              htmlFor={`project-budget-${project.id}`}
              className="text-[13.5px] font-medium text-foreground"
            >
              Notes token budget
            </label>
            <p className="text-xs text-muted-foreground">
              Newest project notes included automatically in each new thread
              (0–20,000 tokens).
            </p>
          </div>
          <BudgetInput
            key={project.id}
            id={`project-budget-${project.id}`}
            budget={budgetTokens}
            onSave={onChangeBudget}
            className="h-8 w-24 text-sm tabular-nums"
          />
        </div>

        {problem && (
          <p role="alert" className="text-xs text-destructive-text">
            {problem}
          </p>
        )}
      </div>

      <section
        aria-label="Project actions"
        className="flex flex-col gap-3 border-t pt-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card/50 px-3.5 py-3">
          <div className="min-w-0">
            <div className="text-[13.5px] font-medium text-foreground">
              {projectPaused ? 'Project is paused' : 'Pause project'}
            </div>
            <p className="text-xs text-muted-foreground">
              {projectPaused
                ? 'All agents in this project are paused until you resume.'
                : 'Pauses every agent in this project after its current turn.'}
            </p>
          </div>
          <Button
            small
            kind="second"
            onClick={() =>
              enqueueSave(projectRef.current, (base) =>
                changeProject(base, { paused: !base.paused })
              )
            }
          >
            {projectPaused ? (
              <>
                <Play size={13} strokeWidth={2} />
                Resume project
              </>
            ) : (
              <>
                <Pause size={13} strokeWidth={2} />
                Pause project
              </>
            )}
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card/50 px-3.5 py-3">
          <div className="min-w-0">
            <div className="text-[13.5px] font-medium text-foreground">
              {projectArchived ? 'Project is archived' : 'Archive project'}
            </div>
            <p className="text-xs text-muted-foreground">
              {projectArchived
                ? 'Moves this project back into the active Projects list.'
                : 'Hides this project under Archived in the sidebar. Its agents and threads stay intact.'}
            </p>
          </div>
          <Button
            small
            kind="second"
            onClick={() =>
              enqueueSave(projectRef.current, (base) =>
                changeProject(base, { archived: !base.archived })
              )
            }
          >
            {projectArchived ? (
              <>
                <ArchiveRestore size={13} strokeWidth={1.75} />
                Restore project
              </>
            ) : (
              <>
                <Archive size={13} strokeWidth={1.75} />
                Archive project
              </>
            )}
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-card/50 px-3.5 py-3">
          <div className="min-w-0">
            <div className="text-[13.5px] font-medium text-foreground">
              Remove project
            </div>
            <p className="text-xs text-muted-foreground">
              {project.members.length > 0
                ? `Remove its ${count(project.members.length, 'agent')} first to remove this project.`
                : `Deletes ${project.name} from your projects list.`}
            </p>
          </div>
          <span
            data-tip={
              project.members.length > 0
                ? 'Remove its agents first'
                : `Remove ${project.name}`
            }
          >
            <Button
              small
              kind="second"
              className="text-destructive-text hover:text-destructive-text"
              disabled={project.members.length > 0}
              onClick={() => onAsk({ kind: 'remove', project })}
            >
              <Trash2 size={13} strokeWidth={1.75} />
              Remove project
            </Button>
          </span>
        </div>
      </section>
    </div>
  );
}

/** Project Page: Activity (including Notes) and unified Setup. */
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
    storedTab === 'activity' || storedTab === 'notes' || storedTab === 'setup'
      ? storedTab
      : (defaultByProject[project.id] ??
        (project.members.length === 0 ? 'setup' : 'activity'));
  const [focusInstructions, setFocusInstructions] = useState(
    Boolean(editInstructions)
  );
  const [noteTick, setNoteTick] = useState(0);
  const [notesLoaded, setNotesLoaded] = useState(false);

  useEffect(() => {
    if (editInstructions) {
      if (tabs[project.id] !== 'setup') {
        setTabs({ ...tabs, [project.id]: 'setup' });
      }
      setFocusInstructions(true);
    } else {
      setFocusInstructions(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only respond to project switch or explicit editInstructions
  }, [project.id, editInstructions]);

  const setTab = (next: ProjectTab) => {
    setFocusInstructions(false);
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
    await queueProjectSave(clients, project, (base) =>
      (base.notesBudget ?? DEFAULT_NOTES_BUDGET) === notesBudget
        ? null
        : changeProject(base, { notesBudget })
    );
  };

  const pendingDescriptionFocusRef = useRef(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);

  const onAsk = (next: Ask) => {
    if (next.kind === 'description') {
      pendingDescriptionFocusRef.current = true;
      setTabs({ ...tabs, [project.id]: 'setup' });
      setFocusInstructions(true);
      return;
    }
    setAsk(next);
  };

  const clearFocusInstructions = useCallback(
    () => setFocusInstructions(false),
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
          <span className="truncate text-[14px] text-muted-foreground">
            {project.name}
          </span>
          <span className="text-muted-foreground">/</span>
          <h1 className="truncate font-semibold text-foreground">
            {tab === 'activity'
              ? 'Activity'
              : tab === 'notes'
                ? 'Notes'
                : 'Setup'}
          </h1>
        </nav>
        <ProjectMenu
          project={project}
          onAsk={onAsk}
          onClosed={() => {
            if (pendingDescriptionFocusRef.current) {
              pendingDescriptionFocusRef.current = false;
              requestAnimationFrame(() => {
                document
                  .getElementById(`project-instructions-${project.id}`)
                  ?.focus();
              });
            } else {
              menuTriggerRef.current?.focus();
            }
          }}
          trigger={
            <IconButton
              ref={menuTriggerRef}
              icon={Ellipsis}
              label={`Actions for ${project.name}`}
            />
          }
        />
      </Header>

      <div role="tablist" aria-label="Views" className="page-tabs">
        {(
          [
            ['activity', 'Activity'],
            ['notes', 'Notes'],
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

      <div
        className={cn(
          'min-h-0 flex-1 overflow-y-auto pb-8',
          tab === 'setup' && 'px-6'
        )}
      >
        <div className="w-full">
          {project.archived && tab !== 'setup' && (
            <div
              role="status"
              className="card mx-5 mt-4 flex items-center gap-3 px-3.5 py-2.5 text-[13px]"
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
                    queueProjectSave(clients, project, (base) =>
                      changeProject(base, { archived: false })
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
            <ProjectActivityTab project={project} now={now} notes={notes} />
          ) : tab === 'notes' ? (
            <ProjectNotesView
              project={project}
              now={now}
              notes={notes}
              onAddNote={addNote}
              onRemoveNote={removeNote}
              onChangeBudget={changeBudget}
            />
          ) : (
            <ProjectSetupTab
              project={project}
              focusInstructions={focusInstructions}
              onClearFocusInstructions={clearFocusInstructions}
              onAsk={onAsk}
              onChangeBudget={changeBudget}
            />
          )}
        </div>
      </div>

      <Asked ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}
