import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  Command,
  SendMessage,
  WorkspaceEntry,
  WorkspaceSearch,
} from '@agent-kit/protocol';
import { cn, DropdownMenu } from '@agent-kit/ui';
import {
  ArrowUp,
  AtSign,
  ChevronUp,
  CornerDownRight,
  FileText,
  Folder,
  ListEnd,
  MessageSquare,
  Paperclip,
  Plus,
  Square,
} from 'lucide-react';
import {
  canBeText,
  given,
  isLongPaste,
  isPicture,
  linesOf,
  pastedName,
  pathText,
  useUploads,
} from './attached.ts';
import type { Client } from './client.ts';
import { EmojiPickerButton } from './EmojiPicker.tsx';
import {
  changeDraft,
  draftOf,
  sendDraft,
  useDraft,
  type Attached,
  type Draft,
} from './drafts.ts';
import { ATTACH, messageField, scrollFromMessage } from './composing.ts';
import { useOneStop } from './hooks.ts';
import {
  detectComposerTrigger,
  formatWorkspaceMention,
  isTriggerDismissed,
  rankCommands,
  scoreMatch,
  splitWorkspacePath,
  type DismissedTrigger,
} from './composerTriggers.ts';
import { FolderDialog } from './FolderDialog.tsx';
import { FileChip, ShotButton, SmallPicture } from './FileChip.tsx';
import { keysOf } from './keys.ts';
import { endOf, inDraft, mentionTitle, moved, toSent } from './mentions.tsx';
import {
  Suggestions,
  useSuggestions,
  type Suggestion,
} from './Suggestions.tsx';
import { IconButton, MenuItem, Spin } from './ui.tsx';
import { ago, agentName, count, listOf, threadFolder } from './words.ts';
import { refOf, useWorld, type Entry } from './world.ts';
import { computer } from './computer.ts';

/** The keys that queue a message while a turn runs; Enter steers it. */
const MAC = window.desktop?.platform === 'darwin';
/** The keys that queue a message while a turn runs, start anew, and send. */
export const QUEUE = MAC ? '⌘↩' : 'Ctrl+Enter';
export const NEW = MAC ? '⌥↩' : 'Alt+Enter';
export const ENTER = MAC ? '↩' : 'Enter';

/** The rest is only counted. */
const MOST_PROBLEMS = 3;

export function Composer({
  client,
  clients = [client],
  draftKey,
  self,
  agents,
  folder = null,
  workspaceFolder,
  side = 'top',
  commands,
  working = false,
  steers = working,
  off = false,
  closed = false,
  placeholder,
  rows = 1,
  focus = 0,
  autoFocus = true,
  taken = 0,
  problem,
  left,
  right,
  onSend,
  onNew,
  onStop = () => {},
  who,
  noAttach = false,
}: {
  client: Client;
  /** Where the message could go before. Its files may still be there. */
  clients?: Client[];
  /** Drafts are kept under this name. */
  draftKey: string;
  /** The open thread, which cannot be mentioned in itself. */
  self?: string;
  /** Channel agents suggested on `@` instead of unrelated threads. */
  agents?: { id: string; name: string; sub?: string }[];
  /** Where the agent works. Looking for another folder begins beside it. */
  folder?: string | null;
  /** Real workspace folder for `@file`/`@folder` suggestions (omit when none). */
  workspaceFolder?: string | null;
  /** Where its menu opens. */
  side?: 'top' | 'bottom';
  commands: Command[];
  working?: boolean;
  /** Enter steers, and Ctrl/⌘+Enter queues. Set while a turn runs. */
  steers?: boolean;
  /** Writing still works, sending does not. */
  off?: boolean;
  /** Nothing can be written, but what works can be stopped. */
  closed?: boolean;
  placeholder: string;
  rows?: number;
  /** Another number puts the cursor into the message. */
  focus?: number;
  /** Whether mounting / changing draftKey auto-focuses the input (default true). */
  autoFocus?: boolean;
  /** Another number: a message came into the draft, to be changed. */
  taken?: number;
  /** Something in the conversation did not work. A new one each time. */
  problem?: { text: string } | null;
  /** The pickers beside the attach button and beside the send button. */
  left?: ReactNode;
  right?: ReactNode;
  onSend: (message: SendMessage) => Promise<void>;
  /** Alt+Enter (⌥↩) sends with it instead: a message that starts anew. */
  onNew?: (message: SendMessage) => Promise<void>;
  onStop?: () => void;
  /** The name of the agent of a project that reads a steered message. */
  who?: string;
  /** Hides file/folder attachment controls and keeps long pastes inline. */
  noAttach?: boolean;
}) {
  const here = client.connection.id;
  const draft = useDraft(draftKey);
  const change = (part: Partial<Draft>) => changeDraft(draftKey, part);
  const busy = Boolean(draft.sending);
  const [problems, setProblems] = useState<string[]>([]);
  const addProblem = (text: string) =>
    setProblems((all) => (all.includes(text) ? all : [...all, text]));
  useEffect(() => {
    if (problem) setProblems([problem.text]);
  }, [problem]);
  const [dismissed, setDismissed] = useState<DismissedTrigger | null>(null);
  const [workspaceEntries, setWorkspaceEntries] = useState<WorkspaceEntry[]>(
    []
  );
  const workspaceReq = useRef(0);
  /** Clients whose older service returned 404 for `GET workspace`. */
  const unsupportedWorkspace = useRef(new Set<string>());
  const [caret, setCaret] = useState(draft.text.length);
  const [hasSelection, setHasSelection] = useState(false);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const files = useRef<HTMLInputElement>(null);
  // Asked from the palette.
  useEffect(() => {
    if (noAttach) return;
    const onAttach = (e: Event) => {
      // With two boxes on the page, only the one that commands go to.
      if (input.current !== messageField()) return;
      if ((e as CustomEvent).detail === 'folder') setBrowsing(true);
      else files.current?.click();
    };
    window.addEventListener(ATTACH, onAttach);
    return () => window.removeEventListener(ATTACH, onAttach);
  }, [noAttach]);
  const [browsing, setBrowsing] = useState(false);
  const browse = useRef(false);
  const { text, attachments, mentions = [] } = draft;
  const oneStop = useOneStop();
  const pictures = attachments.filter((a) => isPicture(a.mimeType));
  const others = attachments.filter((a) => !isPicture(a.mimeType));
  const empty = !text.trim() && !attachments.length;

  useEffect(() => {
    if (autoFocus || focus > 0) input.current?.focus();
  }, [draftKey, focus, autoFocus]);
  useLayoutEffect(() => {
    const box = input.current!;
    box.style.height = 'auto';
    box.style.height = `${Math.min(280, box.scrollHeight)}px`;
    box.style.overflowY = box.scrollHeight > 280 ? 'auto' : 'hidden';
  }, [text]);

  // --- commands and mentions

  // Moved together with the text, so that the next key already lands there.
  const moveTo = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = moveTo.current;
    if (at === null) return;
    moveTo.current = null;
    input.current?.focus();
    input.current?.setSelectionRange(at, at);
  });

  const place = (next: string, at: number, part: Partial<Draft> = {}) => {
    change({ ...part, text: next });
    setCaret(at);
    moveTo.current = at;
  };
  /** At the cursor of now, also when it comes later than it was asked for. */
  const insert = (added: string, part: Partial<Draft> = {}) => {
    const { text, mentions = [] } = draftOf(draftKey);
    const from = input.current?.selectionEnd ?? text.length;
    const at = from + added.length;
    const next = text.slice(0, from) + added + text.slice(from);
    place(next, at, { ...part, mentions: moved(mentions, text, next, at) });
  };
  useEffect(() => {
    if (!taken) return;
    const end = draftOf(draftKey).text.length;
    setCaret(end);
    input.current?.focus();
    input.current?.setSelectionRange(end, end);
  }, [draftKey, taken]);
  const { all } = useWorld();
  /** Another one in the list has the same title. */
  const twins = ({ key, thread }: Entry) =>
    all.some(
      (e) =>
        e.key !== key && !e.thread.archived && e.thread.title === thread.title
    );
  const rawTrigger = hasSelection
    ? null
    : detectComposerTrigger(text, caret, mentions);
  const activeTrigger = isTriggerDismissed(rawTrigger, dismissed)
    ? null
    : rawTrigger;
  useEffect(() => {
    if (dismissed && !isTriggerDismissed(rawTrigger, dismissed)) {
      setDismissed(null);
    }
  }, [dismissed, rawTrigger]);

  const mentionQuery =
    !agents && activeTrigger?.kind === 'mention' ? activeTrigger.query : null;
  useEffect(() => {
    if (
      mentionQuery === null ||
      !workspaceFolder ||
      client.state !== 'online' ||
      unsupportedWorkspace.current.has(client.connection.id)
    ) {
      workspaceReq.current++;
      setWorkspaceEntries([]);
      return;
    }
    const seq = ++workspaceReq.current;
    const delay = mentionQuery ? 90 : 0;
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({
        path: workspaceFolder,
        q: mentionQuery,
        limit: '12',
      });
      void client
        .call<WorkspaceSearch>('GET', `workspace?${qs.toString()}`)
        .then((res) => {
          if (workspaceReq.current === seq)
            setWorkspaceEntries(res.entries ?? []);
        })
        .catch((error: { status?: number }) => {
          if (error?.status === 404) {
            unsupportedWorkspace.current.add(client.connection.id);
          }
          if (workspaceReq.current === seq) setWorkspaceEntries([]);
        });
    }, delay);
    return () => {
      clearTimeout(timer);
      workspaceReq.current++;
    };
  }, [mentionQuery, workspaceFolder, client, client.state]);

  const { suggested, suggestionLabel } = (() => {
    if (!activeTrigger)
      return { suggested: [] as Suggestion[], suggestionLabel: 'Suggestions' };
    if (activeTrigger.kind === 'command' || activeTrigger.kind === 'skill') {
      const isSkillMode = activeTrigger.kind === 'skill';
      const list = rankCommands(
        commands,
        activeTrigger.query,
        activeTrigger.kind
      ).map(({ name, description, argumentHint, kind }) => ({
        key: name,
        view: (
          <>
            <code className="w-[170px] shrink-0 truncate">
              /{name}
              {argumentHint && (
                <span className="text-muted-foreground"> {argumentHint}</span>
              )}
            </code>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {description}
            </span>
            {!isSkillMode && kind === 'skill' && (
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                skill
              </span>
            )}
          </>
        ),
        take: () => {
          const head = text.slice(0, activeTrigger.rangeStart);
          const tail = text.slice(activeTrigger.rangeEnd);
          const hasSpace = tail.startsWith(' ');
          const inserted = `/${name}${hasSpace ? '' : ' '}`;
          const next = `${head}${inserted}${tail}`;
          const at = head.length + inserted.length + (hasSpace ? 1 : 0);
          place(next, at, { mentions: moved(mentions, text, next, at) });
        },
      }));
      return {
        suggested: list,
        suggestionLabel: isSkillMode ? 'Skills' : 'Commands',
      };
    }

    const asked = activeTrigger.query;
    if (agents) {
      const list = agents
        .map((agent, index) => ({
          agent,
          score: scoreMatch(agent.name, asked),
          index,
        }))
        .filter((item) => item.score >= 0)
        .sort((a, b) =>
          b.score !== a.score ? b.score - a.score : a.index - b.index
        )
        .map(({ agent: a }) => ({
          key: a.name,
          view: (
            <>
              <span className="tile h-5 w-5 rounded-[6px] text-[10px]">
                {a.name.slice(0, 1)}
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">
                @{a.name}
              </span>
              {a.sub && (
                <span className="shrink-0 text-xs text-muted-foreground">
                  {a.sub}
                </span>
              )}
            </>
          ),
          take: () => {
            const head = text.slice(0, activeTrigger.rangeStart);
            const tail = text.slice(activeTrigger.rangeEnd);
            const hasSpace = tail.startsWith(' ');
            const inserted = `@${a.name}${hasSpace ? '' : ' '}`;
            const next = `${head}${inserted}${tail}`;
            const at = head.length + inserted.length + (hasSpace ? 1 : 0);
            place(next, at);
          },
        }));
      return { suggested: list, suggestionLabel: 'Agents' };
    }

    const askedLower = asked.toLowerCase();
    const threadEntries = all
      .filter(({ key, thread }) => key !== self && !thread.archived)
      .map((entry) => ({
        entry,
        score: askedLower ? scoreMatch(entry.thread.title, askedLower) : 0,
      }))
      .filter(({ score }) => score >= 0)
      .sort((a, b) =>
        b.score !== a.score
          ? b.score - a.score
          : b.entry.thread.updatedAt - a.entry.thread.updatedAt
      )
      .slice(0, workspaceEntries.length > 0 ? 8 : 30)
      .map(({ entry }) => entry);

    const hasFiles = workspaceEntries.length > 0;
    const hasThreads = threadEntries.length > 0;
    const fileItems: Suggestion[] = workspaceEntries.map((entry) => {
      const { dir, name } = splitWorkspacePath(entry.path);
      const Icon = entry.kind === 'folder' ? Folder : FileText;
      return {
        key: `file:${entry.kind}:${entry.path}`,
        group: hasThreads ? 'Files & folders' : undefined,
        view: (
          <>
            <Icon
              size={15}
              strokeWidth={1.75}
              className="shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium">
                {name}
                {entry.kind === 'folder' ? '/' : ''}
              </span>
              {dir && (
                <span className="ml-1.5 text-xs text-muted-foreground">
                  {dir}
                </span>
              )}
            </span>
          </>
        ),
        take: () => {
          const head = text.slice(0, activeTrigger.rangeStart);
          const tail = text.slice(activeTrigger.rangeEnd);
          const hasSpace = tail.startsWith(' ');
          const token = formatWorkspaceMention(entry);
          const inserted = `${token}${hasSpace ? '' : ' '}`;
          const next = `${head}${inserted}${tail}`;
          const at = head.length + inserted.length + (hasSpace ? 1 : 0);
          place(next, at, { mentions: moved(mentions, text, next, at) });
        },
      };
    });

    const threadItems: Suggestion[] = threadEntries.map((entry) => {
      const { client, thread, key } = entry;
      return {
        key,
        group: hasFiles ? 'Threads' : undefined,
        view: (
          <>
            <MessageSquare
              size={15}
              strokeWidth={1.75}
              className="shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 flex-1 truncate">{thread.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {twins(entry)
                ? [
                    threadFolder(thread),
                    client.name,
                    ago(thread.updatedAt, Date.now()),
                  ].join(' · ')
                : `${threadFolder(thread)} · ${agentName(thread.agent)}`}
            </span>
          </>
        ),
        take: () => {
          const from = activeTrigger.rangeStart + 1;
          const tail = text.slice(activeTrigger.rangeEnd);
          const hasSpace = tail.startsWith(' ');
          const title = mentionTitle(thread.title);
          const inserted = `${title}${hasSpace ? '' : ' '}`;
          const next = `${text.slice(0, from)}${inserted}${tail}`;
          const at = from + inserted.length + (hasSpace ? 1 : 0);
          const mention = {
            title,
            ref: refOf(entry),
            at: activeTrigger.rangeStart,
          };
          place(next, at, {
            mentions: [...moved(mentions, text, next, at), mention],
          });
        },
      };
    });

    return {
      suggested: [...fileItems, ...threadItems],
      suggestionLabel:
        hasFiles && hasThreads
          ? 'Files and threads'
          : hasFiles
            ? 'Files'
            : 'Threads',
    };
  })();
  const suggestions = useSuggestions(suggested);

  // --- files and sending

  const { pending, upload } = useUploads(
    client,
    (file) =>
      change({
        attachments: [...draftOf(draftKey).attachments, file],
        from: here,
      }),
    addProblem
  );
  const attach = (list: Iterable<File>, folders: File[] = []) => {
    if (off || closed || away) return;
    setProblems(
      folders.length && !client.local
        ? [
            `${folders.length > 1 ? 'These folders are' : 'This folder is'} on this ${computer()}, and the thread runs on ${client.name}.`,
          ]
        : []
    );
    if (folders.length && client.local)
      insert(folders.map((f) => pathText(window.desktop.pathOf(f))).join(''));
    void upload([...list]);
  };
  const attachPasted = (text: string) => {
    const name = pastedName([...attachments, ...pending].map((f) => f.name));
    setProblems([]);
    void upload([new File([text], name, { type: 'text/plain' })], {
      lines: linesOf(text),
      onFailed: () => insert(text),
    });
  };
  const putIntoText = async (id: string) => {
    setProblems([]);
    try {
      const text = await (await client.file(id)).text();
      const { attachments } = draftOf(draftKey);
      // Pressed twice, or removed meanwhile.
      if (!attachments.some((a) => a.id === id)) return;
      insert(text, { attachments: attachments.filter((a) => a.id !== id) });
    } catch (error) {
      addProblem((error as Error).message);
    }
  };
  const removeFile = (id: string) => {
    setProblems([]);
    change({ attachments: attachments.filter((a) => a.id !== id) });
    input.current?.focus();
  };

  // Another machine was chosen: the files go there too, when all are stored.
  const away =
    !off && attachments.length > 0 && (draft.from ?? here) !== here
      ? draft.from
      : undefined;
  useEffect(() => {
    if (!away || pending.length) return;
    let wanted = true;
    const { attachments } = draftOf(draftKey);
    const before = clients.find((c) => c.connection.id === away);
    const move = async (file: Attached) => {
      try {
        if (before?.state !== 'online') throw new Error();
        const blob = await before.file(file.id);
        const { lines } = file;
        return { ...(await client.upload(blob, file.name)), lines };
      } catch {
        return null;
      }
    };
    setProblems([]);
    void Promise.all(attachments.map(move)).then((files) => {
      if (!wanted) return;
      const there = new Map(attachments.map((a, i) => [a.id, files[i]]));
      const still = draftOf(draftKey).attachments;
      change({
        // One may have been removed meanwhile.
        attachments: still.flatMap((a) => there.get(a.id) ?? []),
        from: here,
      });
      const lost = still.filter((a) => !there.get(a.id)).map((a) => a.name);
      if (!lost.length) return;
      const many = lost.length > 1;
      addProblem(
        `${listOf(lost)} ${
          before?.state === 'online'
            ? 'could not be copied to this machine'
            : `${many ? 'are' : 'is'} on ${before?.name ?? away}, which does not answer`
        }. Attach ${many ? 'them' : 'it'} again.`
      );
    });
    return () => void (wanted = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each place
  }, [away, here, pending.length]);

  const send = async (how: 'queue' | 'steer', fresh = false) => {
    if (empty || busy || off || closed || pending.length || away) return;
    setProblems([]);
    setCaret(0);
    input.current?.focus();
    try {
      const to = fresh && onNew ? onNew : onSend;
      await sendDraft(draftKey, ({ text, attachments, mentions = [] }) =>
        to({
          text: toSent(text, mentions),
          attachments: attachments.map((a) => a.id),
          how,
        })
      );
    } catch (error) {
      addProblem((error as Error).message);
    }
  };

  /** A mention is one thing: deleting into it removes all of it. */
  const removeMention = () => {
    const { selectionStart, selectionEnd } = input.current!;
    if (selectionStart !== selectionEnd) return false;
    const found = mentions.find((m) => endOf(m) === selectionStart);
    if (!found) return false;
    const from = found.at;
    const next = text.slice(0, from) + text.slice(selectionStart);
    place(next, from, { mentions: moved(mentions, text, next, from) });
    return true;
  };

  return (
    <div
      className="composer"
      data-drop={dragging || undefined}
      onDragOver={(e) => {
        if (noAttach) return;
        e.preventDefault();
        if (!off && !closed) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (noAttach) return;
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setDragging(false);
      }}
      onDrop={(e) => {
        if (noAttach) return;
        e.preventDefault();
        setDragging(false);
        const { files, folders } = given(e.dataTransfer);
        attach(files, folders);
      }}
    >
      <Suggestions
        label={suggestionLabel}
        className={
          activeTrigger?.kind === 'command' || activeTrigger?.kind === 'skill'
            ? 'w-full'
            : 'w-[460px] max-w-full'
        }
        {...suggestions}
      />
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-[2] flex items-center justify-center gap-2 rounded-[17px] bg-card/95 font-medium">
          <Paperclip size={16} strokeWidth={1.75} />
          Drop files here
        </div>
      )}
      {problems.length > 0 && (
        <div
          role="alert"
          className="flex flex-col gap-0.5 px-4 pt-3 text-destructive-text"
        >
          {problems.slice(0, MOST_PROBLEMS).map((text) => (
            <p key={text}>{text}</p>
          ))}
          {problems.length > MOST_PROBLEMS && (
            <p>and {count(problems.length - MOST_PROBLEMS, 'more file')}.</p>
          )}
        </div>
      )}
      {(attachments.length > 0 || pending.length > 0) && (
        <div
          className="attached"
          data-pictures
          data-tips-above
          ref={oneStop.ref}
          onKeyDown={oneStop.onKeyDown}
        >
          {(pictures.length > 0 || pending.some((p) => p.picture)) && (
            <div className="flex flex-wrap gap-3.5">
              {pictures.map(({ id, name }) => (
                <SmallPicture
                  key={id}
                  name={name}
                  onRemove={() => removeFile(id)}
                >
                  {away ? (
                    <Spin size={18} />
                  ) : (
                    <ShotButton
                      client={client}
                      id={id}
                      name={name}
                      className="h-full w-full cursor-zoom-in rounded-[9px] outline-none"
                      image="h-full w-full rounded-[9px] object-cover"
                    />
                  )}
                </SmallPicture>
              ))}
              {pending
                .filter((p) => p.picture)
                .map(({ key, name, cancel }) => (
                  <SmallPicture key={key} name={name} onRemove={cancel}>
                    <Spin size={18} />
                  </SmallPicture>
                ))}
            </div>
          )}
          {(others.length > 0 || pending.some((p) => !p.picture)) && (
            <div className="flex flex-wrap gap-2">
              {others.map((file) => (
                <FileChip
                  key={file.id}
                  {...file}
                  busy={Boolean(away)}
                  opens={{ client, id: file.id, onProblem: addProblem }}
                  onPut={
                    canBeText(file) && !away && !off
                      ? () => void putIntoText(file.id)
                      : undefined
                  }
                  onRemove={() => removeFile(file.id)}
                />
              ))}
              {pending
                .filter((p) => !p.picture)
                .map(({ key, name, size, lines, cancel }) => (
                  <FileChip
                    key={key}
                    name={name}
                    size={size}
                    lines={lines}
                    busy
                    onRemove={cancel}
                  />
                ))}
            </div>
          )}
        </div>
      )}
      <div className="relative">
        {/* The same text behind the field, where mentions have their colour. */}
        {(() => {
          const agentNames = agents?.map((a) => a.name) ?? [];
          const parts =
            mentions.length > 0 || (agentNames.length > 0 && text.includes('@'))
              ? inDraft(text, mentions, agentNames)
              : null;
          const hasHighlight = Boolean(
            parts?.some((p) => p.mention || p.agent)
          );
          return (
            <>
              {hasHighlight && parts && (
                <div
                  ref={backdrop}
                  aria-hidden
                  className="message-box pointer-events-none absolute inset-0 overflow-hidden"
                >
                  {parts.map((part, i) => (
                    <span
                      key={i}
                      className={
                        part.mention || part.agent ? 'chip' : undefined
                      }
                    >
                      {part.text}
                    </span>
                  ))}
                </div>
              )}
              <textarea
                ref={input}
                rows={rows}
                aria-label="Message"
                aria-controls={
                  suggested.length > 0 ? suggestions.id : undefined
                }
                aria-expanded={suggested.length > 0 ? true : undefined}
                aria-activedescendant={suggestions.activeId}
                value={text}
                placeholder={placeholder}
                disabled={closed}
                className="message-box relative"
                style={
                  hasHighlight
                    ? {
                        color: 'transparent',
                        caretColor: 'hsl(var(--foreground))',
                      }
                    : undefined
                }
                onScroll={(e) => {
                  if (backdrop.current) {
                    backdrop.current.scrollTop = e.currentTarget.scrollTop;
                  }
                }}
                onChange={(e) => {
                  const { value, selectionStart, selectionEnd } = e.target;
                  setProblems([]);
                  change({
                    text: value,
                    mentions: moved(mentions, text, value, selectionStart),
                  });
                  setCaret(selectionStart);
                  setHasSelection(selectionStart !== selectionEnd);
                }}
                onSelect={(e) => {
                  setCaret(e.currentTarget.selectionStart);
                  setHasSelection(
                    e.currentTarget.selectionStart !==
                      e.currentTarget.selectionEnd
                  );
                }}
                onPaste={(e) => {
                  if (noAttach) return;
                  const { files, folders } = given(e.clipboardData);
                  const text = e.clipboardData.getData('text/plain');
                  if (files.length || folders.length) attach(files, folders);
                  else if (isLongPaste(text) && !off && !away)
                    attachPasted(text);
                  else return;
                  e.preventDefault();
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  const plain =
                    !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
                  // A command, skill, or highlighted agent @mention typed in full is sent, not completed.
                  const chosenKey =
                    suggestions.list[suggestions.chosen]?.key.toLowerCase();
                  const whole =
                    e.key === 'Enter' &&
                    activeTrigger !== null &&
                    chosenKey !== undefined &&
                    (((activeTrigger.kind === 'command' ||
                      activeTrigger.kind === 'skill') &&
                      chosenKey === activeTrigger.query) ||
                      (activeTrigger.kind === 'mention' &&
                        Boolean(agents) &&
                        chosenKey === activeTrigger.query.toLowerCase()));
                  if (plain && !whole && suggestions.onKey(e.key))
                    return e.preventDefault();
                  if (e.key === 'Escape' && suggested.length && activeTrigger) {
                    e.preventDefault();
                    return setDismissed({
                      kind: activeTrigger.kind,
                      rangeStart: activeTrigger.rangeStart,
                      query: activeTrigger.query,
                    });
                  }
                  if (e.key === 'Backspace' && plain && removeMention())
                    return e.preventDefault();
                  if (scrollFromMessage(e, !text, e.currentTarget))
                    return e.preventDefault();
                  if (e.key !== 'Enter' || e.shiftKey) return;
                  e.preventDefault();
                  // Held since it did something else.
                  if (e.repeat) return;
                  // Alt/⌥ with it starts anew, where that can be done.
                  if (e.altKey && onNew) return void send('queue', true);
                  // While a turn runs Enter steers it, and Ctrl/⌘ with it queues.
                  void send(
                    steers && !(e.metaKey || e.ctrlKey) ? 'steer' : 'queue'
                  );
                }}
              />
            </>
          );
        })()}
      </div>
      <div className="flex items-center gap-0.5 px-2 pb-2 pt-1">
        {!noAttach && (
          <>
            <DropdownMenu>
              <DropdownMenu.Trigger asChild>
                <IconButton
                  icon={Plus}
                  label="Attach"
                  disabled={off || closed}
                />
              </DropdownMenu.Trigger>
              <DropdownMenu.Content
                align="start"
                side={side}
                className={client.local ? 'w-[170px]' : 'w-[250px]'}
                // The dialog gives the focus back to where it was: to the message.
                onCloseAutoFocus={(e) => {
                  e.preventDefault();
                  input.current?.focus();
                  if (browse.current) setBrowsing(true);
                  browse.current = false;
                }}
              >
                <MenuItem
                  icon={Paperclip}
                  note={client.local ? undefined : `from this ${computer()}`}
                  onSelect={() => files.current?.click()}
                >
                  Files…
                </MenuItem>
                <MenuItem
                  icon={Folder}
                  note={client.local ? undefined : `on ${client.name}`}
                  onSelect={() => (browse.current = true)}
                >
                  Folder…
                </MenuItem>
              </DropdownMenu.Content>
            </DropdownMenu>
            {browsing && (
              <FolderDialog
                client={client}
                from={folder}
                onChoose={(path) => insert(pathText(path))}
                onClose={() => setBrowsing(false)}
              />
            )}
            <input
              ref={files}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                attach([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
          </>
        )}
        {((agents && agents.length > 0) || Boolean(workspaceFolder)) && (
          <IconButton
            icon={AtSign}
            label={
              agents && agents.length > 0
                ? 'Mention an agent'
                : 'Mention a file or thread'
            }
            disabled={off || closed}
            onClick={() => {
              const el = input.current;
              const start = el?.selectionStart ?? text.length;
              const end = el?.selectionEnd ?? text.length;
              const needsBefore = start > 0 && !/\s/.test(text[start - 1]!);
              const needsAfter = end < text.length && !/\s/.test(text[end]!);
              const beforeText = needsBefore ? ' @' : '@';
              const afterText = needsAfter ? ' ' : '';
              const next = `${text.slice(0, start)}${beforeText}${afterText}${text.slice(end)}`;
              const caretAt = start + beforeText.length;
              setProblems([]);
              setHasSelection(false);
              setDismissed(null);
              place(next, caretAt, {
                mentions: moved(mentions, text, next, caretAt),
              });
            }}
          />
        )}
        <EmojiPickerButton
          variant="composer"
          align="start"
          side={side === 'bottom' ? 'bottom' : 'top'}
          disabled={off || closed}
          onPick={(emoji) => {
            const el = input.current;
            const start = el?.selectionStart ?? text.length;
            const end = el?.selectionEnd ?? text.length;
            const next = `${text.slice(0, start)}${emoji}${text.slice(end)}`;
            const caretAt = start + emoji.length;
            setProblems([]);
            setHasSelection(false);
            place(next, caretAt, {
              mentions: moved(mentions, text, next, caretAt),
            });
          }}
        />
        {left}
        <span className="min-w-0 flex-1" />
        {right}
        {steers && !empty && (
          <SendMenu
            who={who}
            disabled={busy || off || closed}
            onSend={(how) => void send(how)}
            onStop={working ? onStop : undefined}
            onClosed={() => input.current?.focus()}
          />
        )}
        {working && empty ? (
          <button
            type="button"
            className="round"
            aria-label="Stop"
            data-tip="Stop"
            data-tip-keys={keysOf('stop')}
            disabled={off}
            onClick={onStop}
          >
            <span className="h-2.5 w-2.5 rounded-[2px] bg-current" />
          </button>
        ) : (
          <button
            type="button"
            className="round"
            aria-label={steers ? 'Steer' : 'Send'}
            data-tip={steers ? 'Steer' : 'Send'}
            data-tip-keys="↩"
            disabled={
              empty ||
              busy ||
              off ||
              closed ||
              pending.length > 0 ||
              Boolean(away)
            }
            onClick={() => void send(steers ? 'steer' : 'queue')}
          >
            <ArrowUp size={17} strokeWidth={2.25} />
          </button>
        )}
      </div>
    </div>
  );
}

/** Keys as key caps: "⌘↩" or "Ctrl+Enter". */
const Caps = ({ keys }: { keys: string }) => (
  <span className="flex shrink-0 gap-1">
    {(keys.includes('+') ? keys.split('+') : [...keys]).map((key, i) => (
      <kbd key={i} className="keycap">
        {key}
      </kbd>
    ))}
  </span>
);

/** While a turn runs: the other ways to send, and Stop. */
function SendMenu({
  who,
  disabled,
  onSend,
  onStop,
  onClosed,
}: {
  who?: string;
  disabled: boolean;
  onSend: (how: 'queue' | 'steer') => void;
  /** Not given where the turn cannot be stopped from here. */
  onStop?: () => void;
  onClosed: () => void;
}) {
  const chose = useRef(false);
  const line = (
    Icon: typeof Square,
    name: string,
    about: string | undefined,
    keys: string,
    act: () => void
  ) => (
    <DropdownMenu.Item
      className={about ? 'items-start' : 'items-center'}
      onSelect={() => {
        chose.current = true;
        act();
      }}
    >
      <Icon
        size={15}
        strokeWidth={1.75}
        className={cn('text-muted-foreground', about && 'mt-px')}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{name}</span>
        {about && (
          <span className="text-xs text-muted-foreground">{about}</span>
        )}
      </span>
      <Caps keys={keys} />
    </DropdownMenu.Item>
  );
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="send-more"
          aria-label="More ways to send"
          data-tip="More ways to send"
          disabled={disabled}
        >
          <ChevronUp size={15} strokeWidth={1.75} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        side="top"
        align="end"
        alignOffset={-40}
        sideOffset={8}
        className="w-[360px]"
        onCloseAutoFocus={(e) => {
          // After a choice the message box has the focus, after esc the chevron.
          if (!chose.current) return;
          chose.current = false;
          e.preventDefault();
          onClosed();
        }}
      >
        {line(
          CornerDownRight,
          'Steer',
          `${who ?? 'The agent'} reads it after its current step`,
          '↩',
          () => onSend('steer')
        )}
        {line(
          ListEnd,
          'Queue as next turn',
          'Waits, and starts when this turn ends',
          QUEUE,
          () => onSend('queue')
        )}
        {onStop && <DropdownMenu.Separator />}
        {onStop &&
          line(
            Square,
            'Stop the turn',
            undefined,
            keysOf('stop') ?? '⌘.',
            onStop
          )}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}
