import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { app, shell } from 'electron';
import type { ToOpen } from '../shared.ts';
import { wayOf } from './kinds.ts';
import { remoteConnections } from './machines.ts';
import { localConnection } from './service.ts';

/** "Mac" there, else "computer". */
const COMPUTER = process.platform === 'darwin' ? 'Mac' : 'computer';

// Opens the files that a conversation names. One on another machine, and one
// that was attached, is copied first. The copy cannot be changed.

const COPY_MS = 10 * 60_000;
const KEEP_MS = 24 * 60 * 60_000;

/** In the app's own folder, where nobody else can put something first. */
const copies = () => join(app.getPath('userData'), 'copies');

/** Those of yesterday. Their programs have read them. */
export async function removeOldCopies() {
  for (const name of await readdir(copies()).catch(() => [])) {
    const path = join(copies(), name);
    const about = await stat(path).catch(() => null);
    if (about && Date.now() - about.mtimeMs > KEEP_MS)
      await rm(path, { recursive: true, force: true }).catch(() => {});
  }
}

/** What a person can read about why it did not work. */
class Problem extends Error {}

const toHome = (path: string) =>
  path === homedir() || path.startsWith(`${homedir()}/`)
    ? `~${path.slice(homedir().length)}`
    : path;

/** A name that came from elsewhere, made safe for this disk. */
const cleanName = (name: string) => {
  const last = name
    .split(/[/\\]/)
    .at(-1)!
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .trim();
  return !last || last === '.' || last === '..' ? 'file' : last;
};

async function copy(what: ToOpen): Promise<string> {
  const { connection: id, machine } = what;
  const connection =
    id === 'local'
      ? await localConnection()
      : remoteConnections().find((c) => c.id === id);
  const away = new Problem(`${machine} does not answer.`);
  if (!connection) throw away;
  const address =
    'file' in what
      ? `files/${encodeURIComponent(what.file)}`
      : `threads/${encodeURIComponent(what.thread)}/file?path=${encodeURIComponent(what.path)}`;
  const signal = AbortSignal.timeout(COPY_MS);
  const response = await fetch(`${connection.url}/api/v1/${address}`, {
    headers: { authorization: `Bearer ${connection.token}` },
    signal,
  }).catch(() => {
    throw away;
  });
  if (!response.ok || !response.body) {
    if (response.status === 404 && !('file' in what))
      throw new Problem(`Update Agent Kit on ${machine} to open its files.`);
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Problem(body?.error ?? `${machine} answered ${response.status}.`);
  }
  const folder = join(copies(), randomUUID());
  const path = join(
    folder,
    cleanName('file' in what ? what.name : basename(what.path))
  );
  await mkdir(folder, { recursive: true, mode: 0o700 });
  try {
    await pipeline(
      Readable.fromWeb(response.body as ReadableStream),
      createWriteStream(path, { mode: 0o600, flags: 'wx' })
    );
    await chmod(path, 0o400);
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw (error as NodeJS.ErrnoException).code === 'ENOSPC'
      ? new Problem(`There is no space left on this ${COMPUTER}.`)
      : away;
  }
  return path;
}

/** Where it really is, after all links. */
async function find(wanted: string, folder: string, machine: string) {
  const asked = resolve(folder, wanted.replace(/^~(?=\/|$)/, homedir()));
  try {
    return await realpath(asked);
  } catch (error) {
    const path = toHome(asked);
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR')
      throw new Problem(`There is no file ${path} on ${machine}.`);
    throw notAllowed(path);
  }
}

const notAllowed = (path: string) =>
  new Problem(
    process.platform === 'darwin'
      ? `macOS does not let Agent Kit use ${path}. To allow it, open System Settings, Privacy & Security, Files and Folders.`
      : `Agent Kit is not allowed to use ${path}.`
  );

async function show(path: string) {
  const about = await stat(path).catch(() => null);
  if (!about) throw notAllowed(toHome(path));
  const way = wayOf(path, {
    folder: about.isDirectory(),
    runs: Boolean(about.mode & 0o111),
  });
  if (way === 'show') return shell.showItemInFolder(path);
  if (way === 'editor' && process.platform === 'darwin') {
    const failed = await new Promise((done) =>
      execFile('/usr/bin/open', ['-t', path], done)
    );
    if (!failed) return;
  }
  // No program for it, for example.
  if (await shell.openPath(path)) shell.showItemInFolder(path);
}

/** Null, or why it did not work. */
export async function openFile(what: ToOpen): Promise<string | null> {
  try {
    await show(
      what.connection === 'local' && !('file' in what)
        ? await find(what.path, what.folder, what.machine)
        : await copy(what)
    );
    return null;
  } catch (error) {
    if (error instanceof Problem) return error.message;
    console.error('a file was not opened', error);
    return 'The file could not be opened.';
  }
}
