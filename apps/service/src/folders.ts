import { constants } from 'node:fs';
import { mkdir, open, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type {
  Folders,
  WorkspaceEntry,
  WorkspaceSearch,
} from '@agent-kit/protocol';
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
const CASE_INSENSITIVE_FS =
  process.platform === 'darwin' || process.platform === 'win32';
const inside = (path: string, own: string) => {
  const p = CASE_INSENSITIVE_FS ? path.toLowerCase() : path;
  const o = CASE_INSENSITIVE_FS ? own.toLowerCase() : own;
  return p === o || p.startsWith(`${o}/`);
};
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

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  'out',
  'build',
  'target',
  '.turbo',
  '.cache',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
  '.svelte-kit',
  '.astro',
]);

const MAX_WALK_ENTRIES = 5_000;
const MAX_WALK_DEPTH = 8;
const MAX_SEARCH_LIMIT = 100;
const WORKSPACE_CACHE_MS = 5_000;
const WORKSPACE_CACHE_MAX = 32;

const workspaceCache = new Map<
  string,
  { at: number; entries: WorkspaceEntry[]; truncated: boolean }
>();

const isBoundary = (text: string, index: number) => {
  if (index === 0) return true;
  const prev = text[index - 1]!;
  return (
    prev === '/' || prev === '-' || prev === '_' || prev === '.' || prev === ' '
  );
};

/** Ordered fuzzy subsequence score, or -1 if `query` does not match `text`. */
const fuzzyScore = (text: string, query: string): number => {
  let qi = 0;
  let score = 0;
  let run = 0;
  for (let i = 0; i < text.length && qi < query.length; i++) {
    if (text[i] === query[qi]) {
      score += 10 + run * 6 + (isBoundary(text, i) ? 15 : 0);
      run++;
      qi++;
    } else {
      run = 0;
    }
  }
  return qi === query.length ? score : -1;
};

const scoreEntry = (entry: WorkspaceEntry, query: string): number => {
  const path = entry.path.toLowerCase();
  const base = basename(path);
  const scoreTarget = (target: string, bonus: number): number => {
    if (target === query) return 1_000 + bonus;
    if (target.startsWith(query)) return 800 + bonus;
    const idx = target.indexOf(query);
    if (idx >= 0) {
      return (isBoundary(target, idx) ? 620 : 420) + bonus - Math.min(idx, 60);
    }
    const fuzzy = fuzzyScore(target, query);
    return fuzzy >= 0 ? 120 + Math.min(fuzzy, 240) + bonus : -1;
  };
  const baseScore = scoreTarget(base, 120);
  const pathScore = scoreTarget(path, 0);
  const best = Math.max(baseScore, pathScore);
  if (best < 0) return -1;
  // Slightly prefer shallower, shorter paths when scores tie.
  return best - Math.min(path.length, 80) * 0.1;
};

/**
 * Breadth-first workspace file & folder search for `@` mentions in the
 * composer. Skips common build/VCS directories and never follows symlinks.
 */
export async function searchWorkspace(
  wanted: string | null,
  query: string,
  machine: string,
  own: string,
  limit = 30
): Promise<WorkspaceSearch> {
  if (!wanted || !wanted.trim() || wanted.includes('\0')) {
    throw new UserError('The workspace folder is missing.');
  }
  const root = resolve(homedir(), fromHome(wanted.trim()));
  const ownResolved = resolve(own);
  notOurs(root, ownResolved);
  const info = await stat(root).catch((error: unknown) => {
    throw why(error, root, machine);
  });
  if (!info.isDirectory()) {
    throw new UserError(`${toHome(root)} is a file, not a folder.`);
  }
  const realRoot = await realpath(root).catch((error: unknown) => {
    throw why(error, root, machine);
  });
  const realOwn = await realpath(ownResolved).catch(() => ownResolved);
  notOurs(realRoot, realOwn);

  const cappedLimit = Math.max(
    1,
    Math.min(MAX_SEARCH_LIMIT, Math.floor(limit))
  );
  const now = Date.now();
  const cached = workspaceCache.get(realRoot);
  let collected: WorkspaceEntry[];
  let truncated: boolean;
  if (cached && now - cached.at < WORKSPACE_CACHE_MS) {
    collected = cached.entries;
    truncated = cached.truncated;
  } else {
    collected = [];
    truncated = false;
    const queue: { dir: string; rel: string; depth: number }[] = [
      { dir: realRoot, rel: '', depth: 0 },
    ];
    let head = 0;

    while (head < queue.length && collected.length < MAX_WALK_ENTRIES) {
      const { dir, rel, depth } = queue[head++]!;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (error: unknown) {
        if (depth === 0) throw why(error, root, machine);
        continue;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const e of entries) {
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory() && SKIP_DIRS.has(e.name)) continue;
        const abs = join(dir, e.name);
        if (inside(abs, ownResolved) || inside(abs, realOwn)) continue;
        const entryRel = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          collected.push({ path: entryRel, kind: 'folder' });
          if (depth + 1 < MAX_WALK_DEPTH) {
            queue.push({ dir: abs, rel: entryRel, depth: depth + 1 });
          } else {
            truncated = true;
          }
        } else if (e.isFile()) {
          collected.push({ path: entryRel, kind: 'file' });
        }
        if (collected.length >= MAX_WALK_ENTRIES) {
          truncated = true;
          break;
        }
      }
    }
    if (workspaceCache.size >= WORKSPACE_CACHE_MAX) {
      const oldest = workspaceCache.keys().next().value;
      if (oldest !== undefined) workspaceCache.delete(oldest);
    }
    workspaceCache.set(realRoot, { at: now, entries: collected, truncated });
  }

  const q = query.trim().toLowerCase().replace(/^@+/, '');
  if (!q) {
    const entries = [...collected]
      .sort((a, b) => {
        const da = a.path.split('/').length;
        const db = b.path.split('/').length;
        if (da !== db) return da - db;
        return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
      })
      .slice(0, cappedLimit);
    return { entries, truncated: truncated || collected.length > cappedLimit };
  }

  const scored = collected
    .map((entry) => ({ entry, score: scoreEntry(entry, q) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) =>
      b.score !== a.score
        ? b.score - a.score
        : a.entry.path.length !== b.entry.path.length
          ? a.entry.path.length - b.entry.path.length
          : a.entry.path < b.entry.path
            ? -1
            : a.entry.path > b.entry.path
              ? 1
              : 0
    );
  return {
    entries: scored.slice(0, cappedLimit).map((item) => item.entry),
    truncated: truncated || scored.length > cappedLimit,
  };
}
