import { mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Folders } from '@agent-kit/protocol';
import { UserError } from './common.ts';

// The folders of this computer, for the folder picker of the app.

/** A path as people write it: `~` is the home folder. */
export const fromHome = (path: string) => path.replace(/^~(?=\/|$)/, homedir());

const why = (error: unknown, path: string) => {
  switch ((error as NodeJS.ErrnoException).code) {
    case 'ENOENT':
      return new UserError(`There is no folder ${path} on this machine.`);
    case 'ENOTDIR':
      return new UserError(`${path} is a file, not a folder.`);
    case 'EEXIST':
      return new UserError(`${path} is there already.`);
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return new UserError(
        `Agent Kit is not allowed to use ${path} on this machine.`
      );
    default:
      return error;
  }
};

const isFolder = (path: string) =>
  stat(path).then(
    (s) => s.isDirectory(),
    () => false
  );

export async function listFolders(wanted: string | null): Promise<Folders> {
  const asked = resolve(homedir(), fromHome(wanted || '~'));
  try {
    const entries = await readdir(asked, { withFileTypes: true });
    const folders = await Promise.all(
      entries.map(async (e) =>
        e.isDirectory() ||
        (e.isSymbolicLink() && (await isFolder(join(asked, e.name))))
          ? [e.name]
          : []
      )
    );
    return {
      // With the capitals the disk has, so that a folder has one path only.
      path: await realpath(asked).then((real) =>
        real.toLowerCase() === asked.toLowerCase() ? real : asked
      ),
      home: homedir(),
      folders: folders
        .flat()
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
    };
  } catch (error) {
    throw why(error, asked);
  }
}

/** Makes one folder inside a folder that exists. */
export async function makeFolder(wanted: unknown): Promise<Folders> {
  if (typeof wanted !== 'string' || !wanted.trim())
    throw new UserError('The folder needs a name.');
  const path = resolve(homedir(), fromHome(wanted));
  await mkdir(path).catch((error: unknown) => {
    throw why(error, path);
  });
  return listFolders(path);
}
