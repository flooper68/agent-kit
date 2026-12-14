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
import { useStored } from './hooks.ts';
import { prepareImage } from './images.ts';
import { inDraft, toSent, type Mention } from './mentions.tsx';
import {
  Suggestions,
  useSuggestions,
  type Suggestion,
} from './Suggestions.tsx';
import { Button, IconButton, Spin } from './ui.tsx';
import { agentName, threadFolder } from './words.ts';
import { refOf, useWorld } from './world.ts';

interface Draft {
  text: string;
  attachments: Attachment[];
  mentions?: Mention[];
}
const EMPTY: Draft = { text: '', attachments: [] };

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
  draftKey,
  self,
  commands,
  working = false,
  off = false,
  closed = false,
  placeholder,
  rows = 1,
  focus = 0,
  left,
  right,
  onSend,
  onStop = () => {},
}: {
  client: Client;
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
  /** The pickers beside the attach button and beside the send button. */
  left?: ReactNode;
  right?: ReactNode;
  onSend: (message: SendMessage) => Promise<void>;
  onStop?: () => void;
}) {
  const [draft, setDraft] = useStored<Draft>(`draft:${draftKey}`, EMPTY);
  const latest = useRef(draft);
  latest.current = draft;
  const change = (part: Partial<Draft>) => {
    latest.current = { ...latest.current, ...part };
    setDraft(latest.current);
  };
  const [busy, setBusy] = useState(false);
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
  const { all } = useWorld();
  const before = text.slice(0, caret);
  const typed = /^\/(\S*)$/.exec(text)?.[1]?.toLowerCase();
  const asked = /(?:^|\s)@([^\s@]{0,40})$/.exec(before)?.[1]?.toLowerCase();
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
                const { thread, key } = entry;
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
                        {threadFolder(thread)} · {agentName(thread.agent)}
                      </span>
                    </>
                  ),
                  take: () => {
                    const from = caret - asked.length;
                    const { title } = thread;
                    place(
                      `${text.slice(0, from)}${title} ${text.slice(caret)}`,
                      from + title.length + 1,
                      {
                        mentions: [
                          ...mentions.filter((m) => m.title !== title),
                          { title, ref: refOf(entry) },
                        ],
                      }
                    );
                  },
                };
              })
          : [];
  const suggestions = useSuggestions(suggested);

  // --- images and sending

  const attach = async (list: Iterable<File>) => {
    if (off || closed) return;
    setProblem(null);
    for (const file of list) {
      setLoading((n) => n + 1);
      try {
        const image = await prepareImage(file);
        const added = await client.upload(image, file.name || 'image.png');
        change({ attachments: [...latest.current.attachments, added] });
      } catch (error) {
        setProblem((error as Error).message);
      }
      setLoading((n) => n - 1);
    }
  };

  const send = async (how: 'queue' | 'steer') => {
    if (empty || busy || off || closed || loading) return;
    setBusy(true);
    setProblem(null);
    try {
      await onSend({
        text: toSent(text, mentions),
        attachments: attachments.map((a) => a.id),
        how,
      });
      change({ ...EMPTY, mentions: [] });
      setCaret(0);
    } catch (error) {
      setProblem((error as Error).message);
    }
    setBusy(false);
    input.current?.focus();
  };

  /** A mention is one thing: deleting into it removes all of it. */
  const removeMention = () => {
    const { selectionStart, selectionEnd } = input.current!;
    if (selectionStart !== selectionEnd) return false;
    const start = text.slice(0, selectionStart);
    const found = mentions.find(({ title }) => start.endsWith(`@${title}`));
    if (!found) return false;
    const from = selectionStart - found.title.length - 1;
    place(text.slice(0, from) + text.slice(selectionStart), from);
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
            <div key={id} className="relative h-16 w-16" title={name}>
              <StoredImage
                client={client}
                id={id}
                name={name}
                className="h-full w-full rounded-[10px] border object-cover"
              />
              <button
                type="button"
                aria-label={`Remove ${name}`}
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
            change({
              text: e.target.value,
              mentions: mentions.filter((m) =>
                e.target.value.includes(`@${m.title}`)
              ),
            });
            setCaret(e.target.selectionStart);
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
          label="Attach images"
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
              title="Give it to the agent now (⌘↩)"
              disabled={busy || off || closed}
              onClick={() => void send('steer')}
            >
              Steer <span className="font-normal opacity-60">⌘↩</span>
            </Button>
            <Button
              kind="second"
              small
              aria-label="Queue"
              title="Send it when this turn ends (↩)"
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
            title="Stop (⌘.)"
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
            title="Send (↩)"
            disabled={empty || busy || off || closed || loading > 0}
            onClick={() => void send('queue')}
          >
            <ArrowUp size={17} strokeWidth={2.25} />
          </button>
        )}
      </div>
    </div>
  );
}
