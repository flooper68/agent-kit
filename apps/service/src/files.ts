import {
  closeSync,
  constants,
  createReadStream,
  createWriteStream,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Attachment, Item } from '@agent-kit/protocol';
import { newId, UserError } from './common.ts';
import type { Db } from './db.ts';
import { fromHome } from './folders.ts';

// The files that people attach to messages. Each has a folder of its own, so
// that it keeps its name.

const LARGEST = 100_000_000;
const VIEWED_IMAGE_MAX = 25_000_000;
const LONGEST_NAME = 200;
/** A file that no message names goes after this time. */
const KEEP_MS = 30 * 24 * 60 * 60_000;

const IMAGE_EXTS: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
};
const INLINE_IMAGE_MIMES = new Set(Object.values(IMAGE_EXTS));

/** Whether a path ends in an image extension the app renders inline. */
export const isImagePath = (filePath: string) => {
  const ext = /\.([a-z\d]+)$/i.exec(filePath)?.[1]?.toLowerCase() ?? '';
  return ext in IMAGE_EXTS;
};

const magicMime = (buf: Buffer): string | null => {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  )
    return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
    return 'image/jpeg';
  if (
    buf.length >= 6 &&
    /^GIF8[79]a/.test(buf.subarray(0, 6).toString('ascii'))
  )
    return 'image/gif';
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'image/webp';
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  if (
    buf.length >= 12 &&
    buf.subarray(4, 8).toString('ascii') === 'ftyp' &&
    /^(avif|avis)/.test(buf.subarray(8, 12).toString('ascii'))
  )
    return 'image/avif';
  return null;
};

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

  /** Copies a local file into the attachment store (used by `message_post` with `files`). */
  const storePath = async (
    filePath: string,
    folder: string,
    opts?: { allowOutside?: boolean }
  ): Promise<Attachment> => {
    if (!filePath || filePath.includes('\0'))
      throw new UserError('Invalid file path.');
    const asked = resolve(folder, fromHome(filePath));
    let realAsked: string;
    try {
      realAsked = realpathSync.native(asked);
    } catch {
      throw new UserError(`File "${filePath}" could not be read.`, 404);
    }
    if (!opts?.allowOutside) {
      let realFolder: string;
      try {
        realFolder = realpathSync.native(folder);
      } catch {
        throw new UserError('Working folder is unavailable.', 403);
      }
      const prefix = realFolder.endsWith(sep) ? realFolder : realFolder + sep;
      if (realAsked !== realFolder && !realAsked.startsWith(prefix))
        throw new UserError(
          `File "${filePath}" is outside your working folder.`,
          403
        );
    }
    let fd: number;
    try {
      fd = openSync(
        realAsked,
        constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0)
      );
    } catch {
      throw new UserError(`File "${filePath}" could not be read.`, 404);
    }
    const id = newId('f', 16);
    const name = cleanName(basename(realAsked));
    const place = join(root, id);
    let size = 0;
    let mimeType = 'application/octet-stream';
    try {
      const info = fstatSync(fd);
      if (!info.isFile())
        throw new UserError(`"${filePath}" is not a regular file.`);
      if (!info.size) throw new UserError(`${name} is empty.`);
      if (info.size > LARGEST)
        throw new UserError(`${name} is larger than 100 MB.`, 413);
      const header = Buffer.alloc(Math.min(16, info.size));
      readSync(fd, header, 0, header.length, 0);
      const ext = /\.([a-z\d]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
      mimeType =
        magicMime(header) ??
        IMAGE_EXTS[ext] ??
        (ext === 'pdf'
          ? 'application/pdf'
          : ext === 'json'
            ? 'application/json'
            : ext === 'txt' || ext === 'md' || ext === 'log'
              ? 'text/plain'
              : 'application/octet-stream');
      await mkdir(place, { recursive: true, mode: 0o700 });
      const stream = createReadStream('', { fd, start: 0, autoClose: true });
      fd = -1;
      await pipeline(
        stream,
        new Transform({
          transform(chunk: Buffer, _, done) {
            size += chunk.length;
            done(
              size > LARGEST
                ? new UserError(`${name} is larger than 100 MB.`, 413)
                : null,
              chunk
            );
          },
        }),
        createWriteStream(join(place, name), { mode: 0o600, flags: 'wx' })
      );
      if (!size) throw new UserError(`${name} is empty.`);
    } catch (error) {
      if (fd >= 0) closeSync(fd);
      await rm(place, { recursive: true, force: true });
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC')
        throw new UserError(`There is no space left on ${machine()}.`, 507);
      throw error;
    }
    const file: Attachment = { id, name, mimeType, size };
    db.run(
      'INSERT INTO files VALUES (?, ?, ?, ?)',
      file.id,
      file.name,
      file.mimeType,
      file.size
    );
    return file;
  };

  /**
   * Snapshots an image file viewed by an agent into the attachments store so
   * later overwrites or deletions of scratch paths do not break history.
   * Opens the file descriptor synchronously to prevent POSIX unlink races.
   */
  const snapshot = async (
    filePath: string,
    folder: string
  ): Promise<Attachment | null> => {
    if (!filePath || filePath.includes('\0')) return null;
    const asked = resolve(folder, fromHome(filePath));
    // Reuse an existing inline-renderable image attachment without duplicating bytes.
    const rel = relative(root, asked);
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
      const existingId = rel.split(/[\\/]/)[0];
      if (existingId) {
        const existing = find(existingId);
        if (
          existing &&
          INLINE_IMAGE_MIMES.has(existing.mimeType) &&
          resolve(pathOf(existing)) === asked
        )
          return existing;
      }
    }
    let fd: number;
    try {
      fd = openSync(asked, constants.O_RDONLY | constants.O_NONBLOCK);
    } catch {
      return null;
    }
    let mimeType: string | null = null;
    try {
      const about = fstatSync(fd);
      if (!about.isFile() || about.size <= 0 || about.size > VIEWED_IMAGE_MAX) {
        closeSync(fd);
        return null;
      }
      const head = Buffer.alloc(16);
      const bytesRead = readSync(fd, head, 0, 16, 0);
      const ext = /\.([a-z\d]+)$/i.exec(asked)?.[1]?.toLowerCase() ?? '';
      mimeType =
        magicMime(head.subarray(0, bytesRead)) ?? IMAGE_EXTS[ext] ?? null;
      if (!mimeType) {
        closeSync(fd);
        return null;
      }
    } catch {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
      return null;
    }
    const id = newId('f', 16);
    const name = cleanName(basename(asked));
    const place = join(root, id);
    let size = 0;
    let read: ReturnType<typeof createReadStream> | null = null;
    try {
      await mkdir(place, { recursive: true, mode: 0o700 });
      read = createReadStream('', { fd, start: 0, autoClose: true });
      const write = createWriteStream(join(place, name), {
        mode: 0o600,
        flags: 'wx',
      });
      await pipeline(
        read,
        new Transform({
          transform(chunk: Buffer, _, done) {
            size += chunk.length;
            done(
              size > VIEWED_IMAGE_MAX ? new Error('too large') : null,
              chunk
            );
          },
        }),
        write
      );
      if (!size) throw new Error('empty');
      const file: Attachment = { id, name, mimeType, size };
      db.run(
        'INSERT INTO files VALUES (?, ?, ?, ?)',
        file.id,
        file.name,
        file.mimeType,
        file.size
      );
      return file;
    } catch {
      if (read) read.destroy();
      else {
        try {
          closeSync(fd);
        } catch {
          /* ignore */
        }
      }
      await rm(place, { recursive: true, force: true }).catch(() => {});
      return null;
    }
  };

  const remove = async (id: string) => {
    db.run('DELETE FROM files WHERE id = ?', id);
    await rm(join(root, id), { recursive: true, force: true }).catch((error) =>
      log(`an attached file stays: ${(error as NodeJS.ErrnoException).code}`)
    );
  };

  /** The files that messages, channel messages, or viewed-image tool items name. */
  const named = () => {
    const ids = new Set<string>(
      db
        .all(
          `SELECT content FROM items WHERE (kind = 'user' AND content LIKE '%"attachments":[{%') OR (kind = 'tool' AND content LIKE '%"images":[{%')`
        )
        .flatMap((row) => idsIn(JSON.parse(row.content as string)))
    );
    for (const row of db.all(
      `SELECT data FROM channel_messages WHERE data LIKE '%"attachments":[{%'`
    )) {
      const msg = JSON.parse(row.data as string) as {
        attachments?: Attachment[];
      };
      for (const a of msg.attachments ?? []) ids.add(a.id);
    }
    return ids;
  };
  const idsIn = (content: Item['content']) =>
    content.kind === 'user'
      ? content.attachments.map((a) => a.id)
      : content.kind === 'tool'
        ? (content.images ?? []).map((a) => a.id)
        : [];

  /** Stores a buffer fetched from a remote/elastic guest into the attachment store. */
  const storeBuffer = async (
    rawName: string,
    data: Buffer,
    opts?: { maxBytes?: number; imageOnly?: boolean }
  ): Promise<Attachment> => {
    const limit = opts?.maxBytes ?? LARGEST;
    if (!data.byteLength) throw new UserError('File is empty.');
    if (data.byteLength > limit)
      throw new UserError(`File exceeds size limit.`, 413);
    const name = cleanName(rawName);
    const ext = /\.([a-z\d]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
    const detected =
      magicMime(data) ?? IMAGE_EXTS[ext] ?? 'application/octet-stream';
    if (opts?.imageOnly && !INLINE_IMAGE_MIMES.has(detected)) {
      throw new UserError('File is not a supported image.', 400);
    }
    const id = newId('f');
    const place = join(root, id);
    try {
      await mkdir(place, { mode: 0o700 });
      await writeFile(join(place, name), data, { mode: 0o600, flag: 'wx' });
    } catch (error) {
      await rm(place, { recursive: true, force: true });
      throw error;
    }
    const file: Attachment = {
      id,
      name,
      mimeType: detected,
      size: data.byteLength,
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

  return {
    folder: root,
    pathOf,
    find,
    store,
    storePath,
    storeBuffer,
    snapshot,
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
