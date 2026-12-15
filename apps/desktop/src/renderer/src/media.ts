import type { Client } from './client.ts';

// Pictures and videos that the app shows itself.

const IMAGES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
};
/** A MOV plays as what it nearly is. */
const VIDEOS: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/mp4',
  webm: 'video/webm',
};

const endOf = (name: string) =>
  /\.([a-z\d]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';

export const mediaOf = (name: string): 'image' | 'video' | null => {
  const end = endOf(name);
  return end in IMAGES ? 'image' : end in VIDEOS ? 'video' : null;
};

/** Where a file is: attached, or named by the agent of a thread. */
export type At =
  | { file: string }
  | { thread: string; folder: string; path: string };

export interface Shown {
  name: string;
  client: Client;
  at: At;
}

/** With the type that the browser needs, whatever the machine said. */
export async function load({ name, client, at }: Shown, limit?: number) {
  const blob =
    'file' in at
      ? await client.file(at.file)
      : await client.fileAt(at.thread, at.path, limit);
  const end = endOf(name);
  return blob.slice(0, blob.size, IMAGES[end] ?? VIDEOS[end] ?? blob.type);
}

/** In the place of the picture. `again` when another try can help. */
export function whyNot({ name, client }: Shown, error: unknown) {
  const { message, status } = error as Error & { status?: number };
  return {
    text: message.startsWith('There is no file ')
      ? `${name} is no longer on ${client.name}.`
      : message,
    again: !status,
    large: status === 413,
  };
}
export type Why = ReturnType<typeof whyNot>;
