import { createReadStream } from 'node:fs';
import { open, readdir, stat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { createZstdDecompress } from 'node:zlib';
import type { AgentKind } from '@agent-kit/protocol';
import { claude } from './claude.ts';
import { codex } from './codex.ts';
import { asObject, type Format } from './format.ts';
import { hash, KEPT_MS, openStore, type Counted, type Store } from './store.ts';

// Reads the files in which the programs write down what they used. It only
// reads there. The newest files come first, and each is read once: later only
// what was added.

export const FORMATS: Partial<Record<AgentKind, Format>> = {
  claude,
  codex,
};

const PIECE = 1_000_000;
const UNPACKED = 256_000;
/** No line with numbers is as long as this. It is left out to save memory. */
const LONGEST = 4 * PIECE;
const GUARD = 64;
const NEWLINE = 0x0a;

export interface Source {
  kind: AgentKind;
  /** The folder of the program. */
  home: string;
}
export interface Job {
  /** The database with the totals. */
  store: string;
  sources: Source[];
  /** Where the list of prices is kept, and where a new one comes from. */
  prices?: { path: string; url: string } | null;
}
export interface Progress {
  kind: AgentKind;
  done: number;
  total: number;
  /** Everything after it is read. */
  since: number | null;
}

interface Found {
  path: string;
  size: number;
  mtime: number;
  format: Format;
}

async function list(folder: string, format: Format, after: number) {
  const found: Found[] = [];
  let failed = false;
  const walk = async (folder: string) => {
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch (error) {
      // A program that was never used has no folder.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failed = true;
      return;
    }
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && format.matches(entry.name)) {
        const info = await stat(path).catch(() => null);
        if (info && info.mtimeMs >= after)
          found.push({
            path,
            size: info.size,
            mtime: Math.floor(info.mtimeMs),
            format,
          });
      }
    }
  };
  await walk(folder);
  return { found, failed };
}

interface State {
  last: Counted | null;
  memory: Record<string, unknown>;
}
const fresh = (): State => ({ last: null, memory: {} });

/** Recognises a file by the bytes before a place. Only their hash is kept. */
async function guardAt(handle: FileHandle, at: number) {
  const before = Buffer.alloc(Math.min(GUARD, at));
  await handle.read(before, 0, before.length, at - before.length);
  return hash(before);
}

/** Reads what is new in one file, and says whether it could be opened. */
async function readFile(store: Store, file: Found, oldest: number) {
  const { format, path } = file;
  const id = hash(path, 16);
  const known = store.file(id);
  const anew = known?.unread != null && known.version < format.version;
  if (
    known &&
    !anew &&
    known.size === file.size &&
    Number(known.mtime) === file.mtime
  )
    return true;
  let handle;
  try {
    handle = await open(path, 'r');
  } catch (error) {
    // The program may have deleted it since it was listed.
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
  try {
    let at = 0;
    let state = fresh();
    let unread: number | null = null;
    // A packed file is read from its beginning: nothing is counted twice.
    const packed = path.endsWith('.zst');
    if (known && !anew && !packed && known.at <= file.size) {
      if ((await guardAt(handle, known.at)).equals(known.guard)) {
        at = known.at;
        state = JSON.parse(known.state) as State;
        unread = known.unread;
      }
    }
    const markers = format.markers.map((marker) => Buffer.from(marker));
    let lines: Buffer[] = [];
    const take = () => {
      for (const line of lines) {
        if (!markers.some((marker) => line.includes(marker))) continue;
        let value: Record<string, unknown> | null = null;
        try {
          value = asObject(JSON.parse(line.toString('utf8')));
        } catch {
          // Counted as unreadable below.
        }
        const answers = value && format.read(value, state.memory);
        if (!answers) {
          unread ??= file.mtime;
          continue;
        }
        for (const answer of answers)
          state.last = store.add(format.kind, answer, state.last, oldest);
      }
      lines = [];
    };
    /** The rest of a line that goes on in the next piece. */
    let rest: Buffer[] = [];
    let restSize = 0;
    let position = at;
    const save = async (done: boolean) => {
      const guard = await guardAt(handle, at);
      store.atOnce(() => {
        take();
        store.keepFile(id, format.kind, {
          version: format.version,
          // Until the end is reached it counts as changed.
          size: done ? file.size : -1,
          mtime: file.mtime,
          at,
          guard,
          state: JSON.stringify(state),
          unread,
        });
      });
    };
    const next = async (data: Buffer) => {
      let from = 0;
      for (;;) {
        const end = data.indexOf(NEWLINE, from);
        if (end < 0) break;
        const part = data.subarray(from, end);
        if (restSize + part.length <= LONGEST)
          lines.push(rest.length ? Buffer.concat([...rest, part]) : part);
        rest = [];
        restSize = 0;
        from = end + 1;
        if (!packed) at = position + from;
      }
      if (from < data.length) {
        restSize += data.length - from;
        if (restSize <= LONGEST) rest.push(data.subarray(from));
        else rest = [];
      }
      position += data.length;
      // The numbers and how far they reach are saved as one step.
      if (lines.length) await save(false);
    };
    if (packed) {
      // Such a file can have several parts. Node stops after the first.
      for (let from = 0; from < file.size; ) {
        const unpack = createZstdDecompress({ chunkSize: UNPACKED });
        const source = createReadStream(path, { start: from });
        source.on('error', (error) => unpack.destroy(error));
        for await (const data of source.pipe(unpack) as AsyncIterable<Buffer>)
          await next(data);
        source.destroy();
        if (!unpack.bytesWritten) break;
        from += unpack.bytesWritten;
      }
    } else
      while (position < file.size) {
        const size = Math.min(PIECE, file.size - position);
        const piece = Buffer.allocUnsafe(size);
        const { bytesRead } = await handle.read(piece, 0, size, position);
        if (!bytesRead) break;
        await next(piece.subarray(0, bytesRead));
      }
    await save(true);
    return true;
  } catch {
    return false;
  } finally {
    await handle.close().catch(() => {});
  }
}

/** Reads everything that is new, and says from time to time how far it is. */
export async function scan(
  job: Job,
  tell: (progress: Progress) => void,
  stopped: () => boolean = () => false
) {
  const store = openStore(job.store);
  try {
    const oldest = Date.now() - KEPT_MS;
    store.atOnce(() => store.forget(oldest));
    const all: Found[] = [];
    const kinds = new Map<
      AgentKind,
      { files: Found[]; failed: number | null }
    >();
    for (const { kind, home } of job.sources) {
      const format = FORMATS[kind];
      if (!format) continue;
      const at = { files: [] as Found[], failed: null as number | null };
      for (const folder of format.folders(home)) {
        const { found, failed } = await list(folder, format, oldest);
        at.files.push(...found);
        if (failed) at.failed = Date.now();
      }
      at.files.sort((a, b) => b.mtime - a.mtime);
      kinds.set(kind, at);
      all.push(...at.files);
    }
    all.sort((a, b) => b.mtime - a.mtime);
    const done = new Map<AgentKind, number>();
    const say = (kind: AgentKind) => {
      const { files } = kinds.get(kind)!;
      const n = done.get(kind) ?? 0;
      tell({
        kind,
        done: n,
        total: files.length,
        since: files[n]?.mtime ?? null,
      });
    };
    for (const kind of kinds.keys()) say(kind);
    for (const file of all) {
      if (stopped()) return;
      const { kind } = file.format;
      const of = kinds.get(kind)!;
      if (!(await readFile(store, file, oldest)))
        of.failed = Math.min(of.failed ?? Infinity, file.mtime);
      done.set(kind, (done.get(kind) ?? 0) + 1);
      say(kind);
    }
    for (const [kind, { failed }] of kinds) {
      const unread = store.firstUnread(kind);
      const problem =
        failed === null && unread === null
          ? null
          : Math.min(failed ?? Infinity, unread ?? Infinity);
      store.finished(kind, Date.now(), problem);
    }
  } finally {
    store.close();
  }
}
