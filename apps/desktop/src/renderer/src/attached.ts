import { useState } from 'react';
import type { Client } from './client.ts';
import type { Attached } from './drafts.ts';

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

/** A longer text becomes a file when it is pasted. */
const LONGEST_PASTE = 10_000;
/** A longer one stays a file. */
const LONGEST_TEXT = 1_000_000;
const PASTED = /^pasted-text(?:-(\d+))?\.txt$/;

export const isLongPaste = (text: string) => text.length > LONGEST_PASTE;
export const canBeText = ({ name, size }: Pick<File, 'name' | 'size'>) =>
  PASTED.test(name) && size <= LONGEST_TEXT;

/** `pasted-text.txt`, then `pasted-text-2.txt` */
export function pastedName(names: string[]) {
  const numbers = names.flatMap((name) => {
    const found = PASTED.exec(name);
    return found ? [Number(found[1] ?? 1)] : [];
  });
  const next = Math.max(0, ...numbers) + 1;
  return next === 1 ? 'pasted-text.txt' : `pasted-text-${next}.txt`;
}
export const linesOf = (text: string) =>
  text.replace(/\r?\n$/, '').split('\n').length;

/** Each with the reason why it does not work, if there is one. */
export const problemOf = ({ name, size }: Pick<File, 'name' | 'size'>) =>
  size > LARGEST
    ? `${name} is larger than 100 MB. Write its path into the message instead.`
    : size
      ? null
      : `${name} is empty.`;

/** On its way to the machine. */
export interface Pending {
  key: string;
  name: string;
  size: number;
  picture: boolean;
  lines?: number;
  cancel: () => void;
}

/** Stores files one after the other, and says which are on their way. */
export function useUploads(
  client: Client,
  onStored: (file: Attached) => void,
  onProblem: (text: string) => void
) {
  const [pending, setPending] = useState<Pending[]>([]);
  const drop = (key: string) =>
    setPending((all) => all.filter((p) => p.key !== key));
  const upload = async (
    files: File[],
    /** Only for a pasted text, which must not get lost. */
    pasted?: { lines: number; onFailed: () => void }
  ) => {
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
        lines: pasted?.lines,
        cancel,
      })),
    ]);
    for (const { file, key, signal } of good) {
      if (signal.aborted) continue;
      try {
        const { body, name } = await prepared(file);
        const stored = await client.upload(body, name, signal);
        if (!signal.aborted)
          onStored(pasted ? { ...stored, lines: pasted.lines } : stored);
      } catch (error) {
        if (signal.aborted) continue;
        const { message } = error as Error;
        // An older service.
        const old = message.startsWith('Only PNG, JPEG');
        pasted?.onFailed();
        if (!old) onProblem(message);
        else if (!pasted)
          onProblem(
            `Update Agent Kit on ${client.name} to attach files that are no images.`
          );
      }
      drop(key);
    }
  };
  return { pending, upload };
}

/**
 * What was dropped or pasted. A folder comes as a file without content. This
 * has to be read at once: later it is gone.
 */
export function given({ items }: DataTransfer) {
  const files: File[] = [];
  const folders: File[] = [];
  for (const item of items) {
    const file = item.getAsFile();
    if (file)
      (item.webkitGetAsEntry()?.isDirectory ? folders : files).push(file);
  }
  return { files, folders };
}

/** As a person writes it into a message, with a space to go on. */
export const pathText = (path: string) =>
  /\s/.test(path) ? `\`${path}\` ` : `${path} `;
