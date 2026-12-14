import { useState } from 'react';
import type { Attachment } from '@agent-kit/protocol';
import type { Client } from './client.ts';

// Files on their way to the machine of a thread.

const LARGEST = 100_000_000;
const LARGEST_SIDE = 2000;
const LARGEST_PICTURE = 4_000_000;

/** Agents get to see these. All other files they get only as a path. */
export const isPicture = (type: string) =>
  /^image\/(png|jpeg|gif|webp)$/.test(type);
export const isVideo = (type: string) => type.startsWith('video/');

/** A long name keeps its beginning and its end. */
export const cutName = (name: string) => {
  const signs = [...name];
  return signs.length < 25
    ? name
    : `${signs.slice(0, 12).join('')}…${signs.slice(-10).join('')}`;
};

/** `4 KB`, `1.2 MB`, `18 MB` */
export const sizeText = (bytes: number) => {
  const kb = Math.max(1, Math.round(bytes / 1000));
  if (kb < 1000) return `${kb} KB`;
  const mb = bytes / 1_000_000;
  return `${mb < 9.95 ? mb.toFixed(1).replace('.0', '') : Math.round(mb)} MB`;
};

const ENDS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
};

/**
 * What is sent in place of a file. A picture that an agent takes as it is stays
 * so, others are drawn again, smaller. One that cannot be drawn is a plain file.
 */
async function prepared(file: File): Promise<{ body: Blob; name: string }> {
  const name = file.name || 'image.png';
  if (!file.type.startsWith('image/')) return { body: file, name };
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) return { body: file, name };
  const scale = Math.min(1, LARGEST_SIDE / Math.max(image.width, image.height));
  if (scale === 1 && isPicture(file.type) && file.size < LARGEST_PICTURE)
    return { body: file, name };
  const canvas = new OffscreenCanvas(
    Math.round(image.width * scale),
    Math.round(image.height * scale)
  );
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  let body = await canvas.convertToBlob({ type: 'image/png' });
  if (body.size >= LARGEST_PICTURE)
    body = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  // It may be another kind now.
  const named = file.type === body.type ? name : name.replace(/\.[^.]*$/, '');
  return {
    body,
    name: named === name ? name : `${named}.${ENDS[body.type] ?? 'png'}`,
  };
}

/** Each with the reason why it does not work, if there is one. */
export const problemOf = ({ name, size }: Pick<File, 'name' | 'size'>) =>
  size > LARGEST
    ? `${name} is larger than 100 MB. Write its path into the message instead.`
    : size
      ? null
      : `${name} is empty.`;

export interface Pending {
  key: string;
  name: string;
  size: number;
  picture: boolean;
  cancel: () => void;
}

/** Stores files one after the other, and says which are on their way. */
export function useUploads(
  client: Client,
  onStored: (file: Attachment) => void,
  onProblem: (text: string) => void
) {
  const [pending, setPending] = useState<Pending[]>([]);
  const drop = (key: string) =>
    setPending((all) => all.filter((p) => p.key !== key));
  const upload = async (files: File[]) => {
    const good = files.flatMap((file) => {
      const problem = problemOf(file);
      if (problem) onProblem(problem);
      const stop = new AbortController();
      const key = crypto.randomUUID();
      const cancel = () => {
        stop.abort();
        drop(key);
      };
      return problem ? [] : [{ file, key, cancel, signal: stop.signal }];
    });
    setPending((all) => [
      ...all,
      ...good.map(({ file, key, cancel }) => ({
        key,
        name: file.name || 'image.png',
        size: file.size,
        picture: isPicture(file.type),
        cancel,
      })),
    ]);
    for (const { file, key, signal } of good) {
      if (signal.aborted) continue;
      try {
        const { body, name } = await prepared(file);
        const stored = await client.upload(body, name, signal);
        if (!signal.aborted) onStored(stored);
      } catch (error) {
        const { message } = error as Error;
        if (!signal.aborted)
          onProblem(
            // An older service.
            message.startsWith('Only PNG, JPEG')
              ? `Update Agent Kit on ${client.name} to attach files that are no images.`
              : message
          );
      }
      drop(key);
    }
  };
  return { pending, upload };
}

/** Files that were dropped, without folders, which have no content to read. */
export function droppedFiles({ items, files }: DataTransfer) {
  const folders = new Set(
    [...items].flatMap((item) => {
      const entry = item.webkitGetAsEntry();
      return entry?.isDirectory ? [entry.name] : [];
    })
  );
  return {
    files: [...files].filter((f) => !folders.has(f.name)),
    folders: [...folders],
  };
}
