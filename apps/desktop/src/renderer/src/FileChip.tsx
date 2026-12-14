import { useEffect, useState, type ReactNode } from 'react';
import type { Attachment } from '@agent-kit/protocol';
import { CirclePlay, File, TextCursorInput, X } from 'lucide-react';
import { cutName, isVideo, sizeText } from './attached.ts';
import type { Client } from './client.ts';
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

/** A file that is no picture, in the composer and in a sent message. */
export function FileChip({
  name,
  size,
  mimeType = '',
  lines,
  busy = false,
  onPut,
  onRemove,
}: Pick<Attachment, 'name' | 'size'> & {
  mimeType?: string;
  /** Of a pasted text, in place of its size. */
  lines?: number;
  /** It is on its way to the machine. */
  busy?: boolean;
  /** Makes it a part of the message again. */
  onPut?: () => void;
  onRemove?: () => void;
}) {
  const Icon = isVideo(mimeType) ? CirclePlay : File;
  const short = cutName(name);
  return (
    <span className="file-chip">
      <span
        className="flex min-w-0 items-center gap-2 px-1.5 pl-[9px]"
        data-tip={short === name ? undefined : name}
      >
        {busy ? (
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
      </span>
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
