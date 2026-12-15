import { constants } from 'node:fs';
import { mkdir, open, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { Folders } from '@agent-kit/protocol';
import { UserError } from './common.ts';

// The folders of this computer, for the folder picker of the app, and the files
// that a conversation names.

/** A path as people write it: `~` is the home folder. */
export const fromHome = (path: string) => path.replace(/^~(?=\/|$)/, homedir());

/** And back, for people to read. */
export const toHome = (path: string) =>
  path === homedir() || path.startsWith(`${homedir()}/`)
    ? `~${path.slice(homedir().length)}`
    : path;

/** `machine` is named, because the person may sit at another one. */
export const noFolder = (path: string, machine: string) =>
  new UserError(`There is no folder ${toHome(path)} on ${machine}.`);

const why = (error: unknown, folder: string, machine: string) => {
  const path = toHome(folder);
  switch ((error as NodeJS.ErrnoException).code) {
    case 'ENOENT':
      return noFolder(folder, machine);
    case 'ENOTDIR':
      return new UserError(`${path} is a file, not a folder.`);
    case 'EEXIST':
      return new UserError(`${path} is there already.`);
    case 'EPERM':
      // The answer of macOS for Documents, Desktop, Downloads and others.
      if (process.platform === 'darwin')
        return new UserError(
          `macOS does not let Agent Kit use ${path} on ${machine}. To allow it, open System Settings there, Privacy & Security, Files and Folders.`
        );
    // falls through
    case 'EACCES':
    case 'EROFS':
      return new UserError(
        `Agent Kit is not allowed to use ${path} on ${machine}.`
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

/** Agent Kit's own data is no place to choose: it is not shown, nor opened. */
const inside = (path: string, own: string) =>
  path === own || path.startsWith(`${own}/`);
const notOurs = (path: string, own: string) => {
  if (inside(path, own))
    throw new UserError(
      `Agent Kit keeps its own data in ${toHome(own)}. Choose another folder.`
    );
};

export async function listFolders(
  wanted: string | null,
  machine: string,
  own: string
): Promise<Folders> {
  const asked = resolve(homedir(), fromHome(wanted || '~'));
  notOurs(asked, resolve(own));
  try {
    const entries = await readdir(asked, { withFileTypes: true });
    const folders = await Promise.all(
      entries.map(async (e) =>
        inside(join(asked, e.name), resolve(own))
          ? []
          : e.isDirectory() ||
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
    throw why(error, asked, machine);
  }
}

/** Makes one folder inside a folder that exists. */
export async function makeFolder(
  wanted: unknown,
  machine: string,
  own: string
): Promise<Folders> {
  if (typeof wanted !== 'string' || !wanted.trim())
    throw new UserError('The folder needs a name.');
  const path = resolve(homedir(), fromHome(wanted));
  notOurs(path, resolve(own));
  await mkdir(path).catch((error: unknown) => {
    throw why(error, path, machine);
  });
  return listFolders(path, machine, own);
}

const LARGEST = 100_000_000;

/**
 * Opens a file for the app. Anything the service can read: whoever has the
 * token of an app can start a thread that reads it too.
 */
export async function openFile(wanted: string, from: string, machine: string) {
  if (!wanted || wanted.includes('\0'))
    throw new UserError('The path of a file is missing.');
  const asked = resolve(from, fromHome(wanted));
  const path = toHome(asked);
  // Without waiting: a pipe that nobody writes to would never open.
  const file = await open(
    asked,
    constants.O_RDONLY | constants.O_NONBLOCK
  ).catch((error: unknown) => {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR')
      throw new UserError(`There is no file ${path} on ${machine}.`);
    if (code === 'ENXIO') throw noOrdinary(path);
    throw why(error, asked, machine);
  });
  try {
    const about = await file.stat();
    if (about.isDirectory())
      throw new UserError(
        `${path} is a folder on ${machine}. Only files can be opened from another machine.`
      );
    if (!about.isFile()) throw noOrdinary(path);
    if (about.size > LARGEST)
      throw new UserError(
        `${basename(asked)} is larger than 100 MB. Open it on ${machine}.`,
        413
      );
    return { size: about.size, file };
  } catch (error) {
    await file.close();
    throw error;
  }
}
const noOrdinary = (path: string) =>
  new UserError(`${path} is not an ordinary file.`);
