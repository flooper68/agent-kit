import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Attachment, Command, SendMessage } from '@agent-kit/protocol';
import { ArrowUp, Image, MessageSquare, Plus, X } from 'lucide-react';
import type { Client } from './client.ts';
import {
  changeDraft,
  draftOf,
  sendDraft,
  useDraft,
  type Draft,
} from './drafts.ts';
import { prepareImage } from './images.ts';
import { keysOf } from './keys.ts';
import { endOf, inDraft, mentionTitle, moved, toSent } from './mentions.tsx';
import {
  Suggestions,
  useSuggestions,
  type Suggestion,
} from './Suggestions.tsx';
import { Button, IconButton, Spin } from './ui.tsx';
import { ago, agentName, listOf, threadFolder } from './words.ts';
import { refOf, useWorld, type Entry } from './world.ts';

export function StoredImage({
  client,
  id,
  name,
  className,
}: {
  client: Client;
  id: string;
  name: string;
  className?: string;
}) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let wanted = true;
    client.image(id).then(
      (url) => wanted && setUrl(url),
      () => {}
    );
    return () => void (wanted = false);
  }, [client, id]);
  return url ? <img src={url} alt={name} className={className} /> : null;
}

export function Composer({
  client,
  clients = [client],
  draftKey,
  self,
  commands,
  working = false,
  off = false,
  closed = false,
  placeholder,
  rows = 1,
  focus = 0,
  taken = 0,
  left,
  right,
  onSend,
  onStop = () => {},
}: {
  client: Client;
  /** Where the message could go before. Its files may still be there. */
  clients?: Client[];
  /** Drafts are kept under this name. */
  draftKey: string;
  /** The open thread, which cannot be mentioned in itself. */
  self?: string;
  commands: Command[];
  working?: boolean;
  /** Writing still works, sending does not. */
  off?: boolean;
  /** Nothing can be written, but what works can be stopped. */
  closed?: boolean;
  placeholder: string;
  rows?: number;
  /** Another number puts the cursor into the message. */
  focus?: number;
  /** Another number: a message came into the draft, to be changed. */
  taken?: number;
  /** The pickers beside the attach button and beside the send button. */
  left?: ReactNode;
  right?: ReactNode;
  onSend: (message: SendMessage) => Promise<void>;
  onStop?: () => void;
}) {
  const here = client.connection.id;
  const draft = useDraft(draftKey);
  const change = (part: Partial<Draft>) => changeDraft(draftKey, part);
  const busy = Boolean(draft.sending);
  const [loading, setLoading] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [closedAt, setClosedAt] = useState<string | null>(null);
  const [caret, setCaret] = useState(draft.text.length);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const { text, attachments, mentions = [] } = draft;
  const empty = !text.trim() && !attachments.length;

  useEffect(() => input.current?.focus(), [draftKey, focus]);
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
  const before = text.slice(0, caret);
  const typed = /^\/(\S*)$/.exec(text)?.[1]?.toLowerCase();
  // Not behind a mention that is there already.
  const asked = mentions.some((m) => endOf(m) === caret)
    ? undefined
    : /(?:^|\s)@([^\s@]{0,40})$/.exec(before)?.[1]?.toLowerCase();
  const suggested: Suggestion[] =
    closedAt === text
      ? []
      : typed !== undefined
        ? commands
            .filter(({ name }) => name.toLowerCase().includes(typed))
            .sort(
              (a, b) =>
                Number(b.name.toLowerCase().startsWith(typed)) -
                Number(a.name.toLowerCase().startsWith(typed))
            )
            .map(({ name, description, argumentHint }) => ({
              key: name,
              view: (
                <>
                  <code className="w-[170px] shrink-0 truncate">
                    /{name}
                    {argumentHint && (
                      <span className="text-muted-foreground">
                        {' '}
                        {argumentHint}
                      </span>
                    )}
                  </code>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {description}
                  </span>
                </>
              ),
              take: () => place(`/${name} `, name.length + 2),
            }))
        : asked !== undefined
          ? all
              .filter(
                ({ key, thread }) =>
                  key !== self &&
                  !thread.archived &&
                  ` ${thread.title.toLowerCase()}`.includes(` ${asked}`)
              )
              .sort((a, b) => b.thread.updatedAt - a.thread.updatedAt)
              .slice(0, 30)
              .map((entry) => {
                const { client, thread, key } = entry;
                return {
                  key,
                  view: (
                    <>
                      <MessageSquare
                        size={15}
                        strokeWidth={1.75}
                        className="text-muted-foreground"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {thread.title}
                      </span>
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
                    const from = caret - asked.length;
                    const title = mentionTitle(thread.title);
                    const next = `${text.slice(0, from)}${title} ${text.slice(caret)}`;
                    const at = from + title.length + 1;
                    const mention = { title, ref: refOf(entry), at: from - 1 };
                    place(next, at, {
                      mentions: [...moved(mentions, text, next, at), mention],
                    });
                  },
                };
              })
          : [];
  const suggestions = useSuggestions(suggested);

  // --- images and sending

  const attach = async (list: Iterable<File>) => {
    if (off || closed || away) return;
    setProblem(null);
    for (const file of list) {
      setLoading((n) => n + 1);
      try {
        const image = await prepareImage(file);
        const added = await client.upload(image, file.name || 'image.png');
        change({
          attachments: [...draftOf(draftKey).attachments, added],
          from: here,
        });
      } catch (error) {
        setProblem((error as Error).message);
      }
      setLoading((n) => n - 1);
    }
  };

  // Another machine was chosen: the files go there too.
  const away =
    !off && attachments.length > 0 && (draft.from ?? here) !== here
      ? draft.from
      : undefined;
  useEffect(() => {
    if (!away) return;
    let wanted = true;
    const { attachments } = draftOf(draftKey);
    const before = clients.find((c) => c.connection.id === away);
    const move = async (file: Attachment) => {
      try {
        if (before?.state !== 'online') throw new Error();
        const blob = await before.file(file.id);
        return await client.upload(blob, file.name);
      } catch {
        return null;
      }
    };
    setProblem(null);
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
      setProblem(
        `${listOf(lost)} ${
          before?.state === 'online'
            ? 'could not be copied to this machine'
            : `${many ? 'are' : 'is'} on ${before?.name ?? away}, which does not answer`
        }. Attach ${many ? 'them' : 'it'} again.`
      );
    });
    return () => void (wanted = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each place
  }, [away, here]);

  const send = async (how: 'queue' | 'steer') => {
    if (empty || busy || off || closed || loading || away) return;
    setProblem(null);
    setCaret(0);
    input.current?.focus();
    try {
      await sendDraft(draftKey, ({ text, attachments, mentions = [] }) =>
        onSend({
          text: toSent(text, mentions),
          attachments: attachments.map((a) => a.id),
          how,
        })
      );
    } catch (error) {
      setProblem((error as Error).message);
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
        e.preventDefault();
        if (!off && !closed) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void attach(e.dataTransfer.files);
      }}
    >
      <Suggestions
        label={typed === undefined ? 'Threads' : 'Commands'}
        className={typed === undefined ? 'w-[420px] max-w-full' : 'w-full'}
        {...suggestions}
      />
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-[2] flex items-center justify-center gap-2 rounded-[17px] bg-card/95 font-medium">
          <Image size={16} strokeWidth={1.75} />
          Drop images here
        </div>
      )}
      {problem && (
        <p role="alert" className="px-4 pt-3 text-destructive-text">
          {problem}
        </p>
      )}
      {(attachments.length > 0 || loading > 0) && (
        <div className="flex flex-wrap gap-3 px-4 pb-1 pt-4">
          {attachments.map(({ id, name }) => (
            <div key={id} className="relative h-16 w-16" data-tip={name}>
              {(draft.from ?? here) === here ? (
                <StoredImage
                  client={client}
                  id={id}
                  name={name}
                  className="h-full w-full rounded-[10px] border object-cover"
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center rounded-[10px] border bg-muted">
                  <Spin size={18} />
                </span>
              )}
              <button
                type="button"
                aria-label={`Remove ${name}`}
                data-tip="Remove"
                className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground"
                onClick={() =>
                  change({
                    attachments: attachments.filter((a) => a.id !== id),
                  })
                }
              >
                <X size={12} strokeWidth={2.5} />
              </button>
            </div>
          ))}
          {Array.from({ length: loading }, (_, i) => (
            <div
              key={i}
              className="flex h-16 w-16 items-center justify-center rounded-[10px] border bg-muted"
            >
              <Spin size={18} />
            </div>
          ))}
        </div>
      )}
      <div className="relative">
        {/* The same text behind the field, where mentions have their colour. */}
        {mentions.length > 0 && (
          <div
            aria-hidden
            className="message-box pointer-events-none absolute inset-0 overflow-hidden"
          >
            {inDraft(text, mentions).map((part, i) => (
              <span key={i} className={part.mention ? 'chip' : undefined}>
                {part.text}
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={input}
          rows={rows}
          aria-label="Message"
          value={text}
          placeholder={placeholder}
          disabled={closed}
          className="message-box relative"
          style={
            mentions.length
              ? { color: 'transparent', caretColor: 'hsl(var(--foreground))' }
              : undefined
          }
          onChange={(e) => {
            const { value, selectionStart } = e.target;
            change({
              text: value,
              mentions: moved(mentions, text, value, selectionStart),
            });
            setCaret(selectionStart);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onPaste={(e) => {
            if (!e.clipboardData.files.length) return;
            e.preventDefault();
            void attach([...e.clipboardData.files]);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const plain = !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
            // A command typed in full is sent, not completed.
            const whole =
              e.key === 'Enter' &&
              suggestions.list[suggestions.chosen]?.key.toLowerCase() === typed;
            if (plain && !whole && suggestions.onKey(e.key))
              return e.preventDefault();
            if (e.key === 'Escape' && suggested.length) {
              e.preventDefault();
              return setClosedAt(text);
            }
            if (e.key === 'Backspace' && plain && removeMention())
              return e.preventDefault();
            if (e.key !== 'Enter' || e.shiftKey) return;
            e.preventDefault();
            // Held since it did something else.
            if (e.repeat) return;
            void send(working && (e.metaKey || e.ctrlKey) ? 'steer' : 'queue');
          }}
        />
      </div>
      <div className="flex items-center gap-0.5 px-2 pb-2 pt-1">
        <IconButton
          icon={Plus}
          label="Attach"
          disabled={off || closed}
          onClick={() => files.current?.click()}
        />
        <input
          ref={files}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            void attach([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        {left}
        <span className="min-w-0 flex-1" />
        {right}
        {working && !empty && (
          <>
            <Button
              kind="quiet"
              small
              aria-label="Steer"
              data-tip="Give it to the agent now"
              data-tip-keys="⌘↩"
              disabled={busy || off || closed}
              onClick={() => void send('steer')}
            >
              Steer <span className="font-normal opacity-60">⌘↩</span>
            </Button>
            <Button
              kind="second"
              small
              aria-label="Queue"
              data-tip="Send it when this turn ends"
              data-tip-keys="↩"
              disabled={busy || off || closed}
              onClick={() => void send('queue')}
            >
              Queue <span className="font-normal opacity-70">↩</span>
            </Button>
          </>
        )}
        {working ? (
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
            aria-label="Send"
            data-tip="Send"
            data-tip-keys="↩"
            disabled={
              empty || busy || off || closed || loading > 0 || Boolean(away)
            }
            onClick={() => void send('queue')}
          >
            <ArrowUp size={17} strokeWidth={2.25} />
          </button>
        )}
      </div>
    </div>
  );
}
