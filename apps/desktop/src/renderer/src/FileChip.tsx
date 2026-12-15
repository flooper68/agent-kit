import { useContext, useEffect, useState, type ReactNode } from 'react';
import type { Attachment } from '@agent-kit/protocol';
import { CirclePlay, File, TextCursorInput, X } from 'lucide-react';
import { cutName, isVideo, sizeText } from './attached.ts';
import type { Client } from './client.ts';
import { mediaOf } from './media.ts';
import { PlaceContext, useOpening } from './opening.tsx';
import { useSmall } from './Preview.tsx';
import { Spin } from './ui.tsx';
import { count } from './words.ts';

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

/** A stored picture that a click shows large. */
export function ShotButton({
  client,
  id,
  name,
  className,
  image,
}: {
  client: Client;
  id: string;
  name: string;
  className: string;
  /** The classes of the picture in it. */
  image: string;
}) {
  const small = useSmall({ name, client, at: { file: id } });
  return (
    <button type="button" className={className} aria-label={name} {...small}>
      <StoredImage client={client} id={id} name={name} className={image} />
    </button>
  );
}

/** A file that is no picture, in the composer and in a sent message. */
export function FileChip({
  name,
  size,
  mimeType = '',
  lines,
  busy = false,
  opens,
  onPut,
  onRemove,
}: Pick<Attachment, 'name' | 'size'> & {
  mimeType?: string;
  /** Of a pasted text, in place of its size. */
  lines?: number;
  /** It is on its way to the machine. */
  busy?: boolean;
  /** It is stored there. A click opens a copy. */
  opens?: { client: Client; id: string; onProblem?: (text: string) => void };
  /** Makes it a part of the message again. */
  onPut?: () => void;
  onRemove?: () => void;
}) {
  const Icon = isVideo(mimeType) ? CirclePlay : File;
  const short = cutName(name);
  const place = useContext(PlaceContext);
  const { late, open } = useOpening(
    opens?.onProblem ?? place?.onProblem ?? (() => {})
  );
  const shows = opens && !busy && mediaOf(name);
  const small = useSmall(
    shows ? { name, client: opens.client, at: { file: opens.id } } : null
  );
  return (
    <span className="file-chip">
      <button
        type="button"
        className="name"
        aria-label={name}
        data-tip={short === name ? undefined : name}
        disabled={!opens || busy}
        {...small}
        onClick={(e) => {
          if (shows) small.onClick(e);
          else if (opens)
            void open({
              connection: opens.client.connection.id,
              machine: opens.client.name,
              file: opens.id,
              name,
            });
        }}
      >
        {busy || late ? (
          <Spin size={15} />
        ) : (
          <Icon
            size={15}
            strokeWidth={1.75}
            className="shrink-0 text-muted-foreground"
          />
        )}
        <span className="truncate">{short}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {lines ? count(lines, 'line') : sizeText(size)}
        </span>
      </button>
      {onPut && (
        <button
          type="button"
          aria-label={`Put ${name} into the message`}
          data-tip="Put into the message"
          onClick={onPut}
        >
          <TextCursorInput size={14} strokeWidth={1.75} />
        </button>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${name}`}
          data-tip="Remove"
          onClick={onRemove}
        >
          <X size={14} strokeWidth={1.75} />
        </button>
      )}
    </span>
  );
}

/** A picture in the composer, or the place where it comes. */
export function SmallPicture({
  name,
  onRemove,
  children,
}: {
  name: string;
  onRemove: () => void;
  children: ReactNode;
}) {
  return (
    <div className="small-picture" data-tip={name}>
      {children}
      <button
        type="button"
        aria-label={`Remove ${name}`}
        data-tip="Remove"
        onClick={onRemove}
      >
        <X size={12} strokeWidth={2.5} />
      </button>
    </div>
  );
}
