import { constants } from 'node:fs';
import { copyFile, mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

// Reads the database of a program that can be at work in it. SQLite would put
// files next to it and take locks, so a database in use is copied first.

const TRIES = 3;

/** Both are 0 without the file. */
export const look = async (path: string) => {
  const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  return { size: info?.size ?? 0, mtime: Math.floor(info?.mtimeMs ?? 0) };
};
/** What was written last can still be in a file of its own. */
export async function lookAt(path: string) {
  const [main, log] = await Promise.all([look(path), look(`${path}-wal`)]);
  return {
    size: main.size + log.size,
    mtime: Math.max(main.mtime, log.mtime),
    busy: log.size > 0,
  };
}

/** `copies` is a folder for this alone. It is gone afterwards. */
export async function readDatabase<T>(
  path: string,
  copies: string,
  read: (sql: DatabaseSync) => T
): Promise<T> {
  for (let i = 0; i < TRIES; i++) {
    const before = await lookAt(path);
    let found: { value: T } | { error: unknown };
    let sql: DatabaseSync | null = null;
    try {
      if (before.busy) {
        await mkdir(copies, { recursive: true, mode: 0o700 });
        const copy = join(copies, 'copy.db');
        for (const end of ['', '-wal'])
          await copyFile(path + end, copy + end, constants.COPYFILE_FICLONE);
        sql = new DatabaseSync(copy);
      } else {
        const url = pathToFileURL(path);
        url.searchParams.set('immutable', '1');
        sql = new DatabaseSync(url, { readOnly: true });
      }
      found = { value: read(sql) };
    } catch (error) {
      found = { error };
    } finally {
      sql?.close();
      if (before.busy) await rm(copies, { recursive: true, force: true });
    }
    // A database that changed meanwhile can have been read half.
    const after = await lookAt(path);
    if (after.size !== before.size || after.mtime !== before.mtime) continue;
    if ('error' in found) throw found.error;
    return found.value;
  }
  throw new Error('it changes all the time');
}
