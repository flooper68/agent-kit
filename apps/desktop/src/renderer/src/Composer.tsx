import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Attachment, Command, SendMessage } from '@agent-kit/protocol';
import {
  Button,
  CommandAutocomplete,
  IconButton,
  Textarea,
} from '@agent-kit/ui';
import { ArrowUp, ImagePlus, Square, X } from 'lucide-react';
import type { Client } from './client.ts';
import { useStored } from './hooks.ts';
import { prepareImage } from './images.ts';

interface Draft {
  text: string;
  attachments: Attachment[];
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
  commands,
  working,
  placeholder,
  onSend,
  onStop,
  children,
}: {
  client: Client;
  /** Drafts are kept under this name. */
  draftKey: string;
  commands: Command[];
  working: boolean;
  placeholder: string;
  onSend: (message: SendMessage) => Promise<void>;
  onStop: () => void;
  /** The pickers. */
  children: ReactNode;
}) {
  const [draft, setDraft] = useStored<Draft>(`draft:${draftKey}`, EMPTY);
  const latest = useRef(draft);
  latest.current = draft;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [closedAt, setClosedAt] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const { text, attachments } = draft;
  const empty = !text.trim() && !attachments.length;
  const choosing =
    /^\/\S*$/.test(text) && commands.length > 0 && closedAt !== text;

  useEffect(() => input.current?.focus(), [draftKey]);

  const attach = async (list: Iterable<File>) => {
    setProblem(null);
    for (const file of list)
      try {
        const image = await prepareImage(file);
        const added = await client.upload(image, file.name || 'image.png');
        setDraft({
          ...latest.current,
          attachments: [...latest.current.attachments, added],
        });
      } catch (error) {
        setProblem((error as Error).message);
      }
  };

  const send = async (how: 'queue' | 'steer') => {
    if (empty || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await onSend({ text, attachments: attachments.map((a) => a.id), how });
      setDraft(EMPTY);
    } catch (error) {
      setProblem((error as Error).message);
    }
    setBusy(false);
    input.current?.focus();
  };

  return (
    <div
      className={`rounded-xl border bg-background shadow-sm focus-within:border-primary/50 ${dragging ? 'border-primary ring-1 ring-primary' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void attach(e.dataTransfer.files);
      }}
    >
      {problem && (
        <p role="alert" className="px-4 pt-3 text-sm text-destructive">
          {problem}
        </p>
      )}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 pt-3">
          {attachments.map(({ id, name }) => (
            <div key={id} className="relative h-16 w-16 rounded-md border">
              <StoredImage
                client={client}
                id={id}
                name={name}
                className="h-full w-full rounded-md object-cover"
              />
              <button
                type="button"
                aria-label={`Remove ${name}`}
                className="absolute -right-1.5 -top-1.5 rounded-full border bg-background p-0.5"
                onClick={() =>
                  setDraft({
                    ...draft,
                    attachments: attachments.filter((a) => a.id !== id),
                  })
                }
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}
      <Textarea
        ref={input}
        aria-label="Message"
        value={text}
        placeholder={placeholder}
        autoResize
        maxHeight={280}
        className="min-h-[60px] border-0 px-4 pt-3 shadow-none focus-visible:ring-0"
        onChange={(e) => setDraft({ ...draft, text: e.target.value })}
        onPaste={(e) => {
          if (!e.clipboardData.files.length) return;
          e.preventDefault();
          void attach([...e.clipboardData.files]);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing)
            return;
          e.preventDefault();
          void send(working && (e.metaKey || e.ctrlKey) ? 'steer' : 'queue');
        }}
      />
      <CommandAutocomplete
        open={choosing}
        value={text}
        anchorRef={input}
        commands={commands.map(({ name, description, argumentHint }) => ({
          id: name,
          key: name,
          name: argumentHint ? `/${name} ${argumentHint}` : `/${name}`,
          description,
          prompt: '',
        }))}
        onSelect={({ key }) => {
          setDraft({ ...draft, text: `/${key} ` });
          input.current?.focus();
        }}
        onClose={() => setClosedAt(text)}
      />
      <div className="flex items-center gap-1 px-2 pb-2">
        <IconButton
          icon={<ImagePlus className="h-4 w-4" />}
          label="Attach images"
          size="sm"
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
        {children}
        <div className="ml-auto flex items-center gap-1">
          {working && (
            <>
              {!empty && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    title="Give it to the agent now (⌘↩)"
                    disabled={busy}
                    onClick={() => void send('steer')}
                  >
                    Steer
                  </Button>
                  <Button
                    size="sm"
                    title="Send it when this turn ends (↩)"
                    disabled={busy}
                    onClick={() => void send('queue')}
                  >
                    Queue
                  </Button>
                </>
              )}
              <IconButton
                icon={<Square className="h-3.5 w-3.5 fill-current" />}
                label="Stop"
                size="sm"
                variant="outline"
                onClick={onStop}
              />
            </>
          )}
          {!working && (
            <IconButton
              icon={<ArrowUp className="h-4 w-4" />}
              label="Send"
              size="sm"
              variant="primary"
              disabled={empty || busy}
              onClick={() => void send('queue')}
            />
          )}
        </div>
      </div>
    </div>
  );
}
