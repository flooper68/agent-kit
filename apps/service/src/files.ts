import { createWriteStream, statSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Attachment, Item } from '@agent-kit/protocol';
import { newId, UserError } from './common.ts';
import type { Db } from './db.ts';

// The files that people attach to messages. Each has a folder of its own, so
// that it keeps its name.

const LARGEST = 100_000_000;
const LONGEST_NAME = 200;
/** A file that no message names goes after this time. */
const KEEP_MS = 30 * 24 * 60 * 60_000;

/** These an agent gets to see. All files it gets as a path. */
export const isPicture = ({ mimeType }: Pick<Attachment, 'mimeType'>) =>
  /^image\/(png|jpeg|gif|webp)$/.test(mimeType);

export const attachmentsFolder = (home: string) => join(home, 'attachments');

/** A name that is safe here, whatever the app sent. */
export function cleanName(name: string) {
  const last = name
    .split(/[/\\]/)
    .at(-1)!
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .trim();
  if (!last || last === '.' || last === '..') return 'file';
  if (Buffer.byteLength(last) <= LONGEST_NAME) return last;
  const end = /\.[^.\s]{1,16}$/.exec(last)?.[0] ?? '';
  let start = [...last.slice(0, last.length - end.length)];
  while (Buffer.byteLength(start.join('') + end) > LONGEST_NAME)
    start = start.slice(0, -1);
  return start.join('') + end;
}

const typeOf = (said: string | undefined) => {
  const type = said?.split(';')[0]!.trim().toLowerCase() ?? '';
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type)
    ? type
    : 'application/octet-stream';
};

const decoded = (name: unknown) => {
  try {
    return decodeURIComponent(String(name ?? ''));
  } catch {
    return '';
  }
};

export type Files = ReturnType<typeof createFiles>;

export function createFiles(
  db: Db,
  home: string,
  machine: () => string,
  log: (line: string) => void
) {
  const root = attachmentsFolder(home);

  /** Where it is. Older ones have no folder and no name. */
  const pathOf = ({ id, name }: Pick<Attachment, 'id' | 'name'>) => {
    const place = join(root, id);
    const isFolder = statSync(place, { throwIfNoEntry: false })?.isDirectory();
    return isFolder ? join(place, name) : place;
  };

  const find = (id: string): Attachment | null => {
    const row = db.one('SELECT * FROM files WHERE id = ?', id);
    if (!row) return null;
    return {
      id,
      name: row.name as string,
      mimeType: row.mime_type as string,
      size: row.size as number,
    };
  };

  /** Writes it as it arrives. One that does not arrive whole leaves nothing. */
  const store = async (req: IncomingMessage): Promise<Attachment> => {
    const id = newId('f', 16);
    const name = cleanName(decoded(req.headers['x-file-name']));
    const place = join(root, id);
    const tooLarge = new UserError(`${name} is larger than 100 MB.`, 413);
    if (Number(req.headers['content-length']) > LARGEST) throw tooLarge;
    let size = 0;
    try {
      await mkdir(place, { mode: 0o700 });
      await pipeline(
        req,
        new Transform({
          transform(chunk: Buffer, _, done) {
            size += chunk.length;
            done(size > LARGEST ? tooLarge : null, chunk);
          },
        }),
        createWriteStream(join(place, name), { mode: 0o600, flags: 'wx' })
      );
      if (!size) throw new UserError(`${name} is empty.`);
    } catch (error) {
      await rm(place, { recursive: true, force: true });
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC')
        throw new UserError(`There is no space left on ${machine()}.`, 507);
      throw error;
    }
    const file = {
      id,
      name,
      mimeType: typeOf(req.headers['content-type']),
      size,
    };
    db.run(
      'INSERT INTO files VALUES (?, ?, ?, ?)',
      file.id,
      file.name,
      file.mimeType,
      file.size
    );
    return file;
  };

  const remove = async (id: string) => {
    db.run('DELETE FROM files WHERE id = ?', id);
    await rm(join(root, id), { recursive: true, force: true }).catch((error) =>
      log(`an attached file stays: ${(error as NodeJS.ErrnoException).code}`)
    );
  };

  /** The files that messages name, in all threads. */
  const named = () =>
    new Set(
      db
        .all(
          `SELECT content FROM items WHERE kind = 'user' AND content LIKE '%"attachments":[{%'`
        )
        .flatMap((row) => idsIn(JSON.parse(row.content as string)))
    );
  const idsIn = (content: Item['content']) =>
    content.kind === 'user' ? content.attachments.map((a) => a.id) : [];

  return {
    folder: root,
    pathOf,
    find,
    store,
    idsIn,
    /** Those of a thread that is gone. Another one may still name them. */
    release: async (ids: string[]) => {
      if (!ids.length) return;
      const still = named();
      for (const id of new Set(ids)) if (!still.has(id)) await remove(id);
    },
    /** Those that nobody sent, also what is left of one that broke off. */
    clean: async (keepMs = KEEP_MS) => {
      const used = named();
      for (const id of await readdir(root)) {
        if (used.has(id)) continue;
        const about = await stat(join(root, id)).catch(() => null);
        if (about && Date.now() - about.mtimeMs > keepMs) await remove(id);
      }
    },
  };
}
