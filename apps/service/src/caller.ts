import { execFile } from 'node:child_process';
import { readFile, readlink } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { promisify } from 'node:util';

// Who is at the other end of the service's socket. The socket is for the
// person: a terminal, the app, a program they started. A process that the
// service started for a thread, or anything below it, is never the person,
// whatever its environment says. The kernel says which process it is, and
// its parents say whether it runs for a thread: a variable can be left out
// or forged, the process tree cannot.

const exec = promisify(execFile);

/** A program that says who holds what, with a time limit and a plain error. */
const run = (command: string, args: string[]) =>
  exec(command, args, { maxBuffer: 32 << 20, timeout: 5000 }).catch(
    (error: NodeJS.ErrnoException) => {
      throw new Error(
        error.code === 'ENOENT'
          ? `the command \`${command}\` is missing on this computer`
          : typeof error.code === 'number'
            ? `the command \`${command}\` failed (exit code ${error.code})`
            : `the command \`${command}\` did not answer`
      );
    }
  );

/** The processes that hold the other end of a socket connection. Throws when it cannot tell. */
type PeerOf = (socket: Socket) => Promise<number[]>;

/**
 * Who calls. `thread`: the threads whose program it runs under, more than one
 * when they share a program. `unknown`: why the service cannot tell.
 */
export type Calling =
  | { kind: 'person' }
  | { kind: 'thread'; ids: string[] }
  | { kind: 'unknown'; why: string };

const fdOf = (socket: Socket) =>
  (socket as unknown as { _handle?: { fd?: number } })._handle?.fd ?? -1;

/** One holder of an end of a socket. */
interface Holder {
  pid: number;
  fd: number;
}

/**
 * In what `ss -xpnH` prints, each end is "<inode> * <peer inode>" after its
 * address, which may have spaces, and then the processes that hold it, each
 * as ("name",pid=N,fd=M). The name is the program's, which may be anything:
 * what is found here is a candidate, until `/proc` says it holds the end.
 */
export const peerInSs = (listing: string, own: string) => {
  const ends = listing.split('\n').flatMap((line) => {
    const words = line.trim().split(/\s+/);
    // The last such three: the queues before may read "0 *" too.
    const at = words.findLastIndex(
      (w, i) =>
        /^\d+$/.test(w) &&
        words[i + 1] === '*' &&
        /^\d+$/.test(words[i + 2] ?? '')
    );
    if (at < 0) return [];
    const rest = words.slice(at + 3).join(' ');
    const holders = [...rest.matchAll(/pid=(\d+),fd=(\d+)/g)].map((m) => ({
      pid: Number(m[1]),
      fd: Number(m[2]),
    }));
    return { inode: words[at]!, peer: words[at + 2]!, holders };
  });
  const peer = ends.find((e) => e.inode === own)?.peer;
  const theirs = ends.find((e) => e.inode === peer && e.peer === own);
  return theirs ? { inode: theirs.inode, holders: theirs.holders } : null;
};

/** Linux: the inode of our end, `ss` for the other end, `/proc` to be sure of each holder. */
const linuxPeer: PeerOf = async (socket) => {
  const fd = fdOf(socket);
  if (fd < 0) throw new Error('the connection has closed');
  const link = await readlink(`/proc/self/fd/${fd}`);
  const own = /^socket:\[(\d+)\]$/.exec(link)?.[1];
  if (!own) throw new Error('the connection is not a socket');
  const { stdout } = await run('ss', ['-xpnH']);
  const found = peerInSs(stdout, own);
  if (!found) return [];
  const holding = await Promise.all(
    found.holders.map(async ({ pid, fd }) =>
      (await readlink(`/proc/${pid}/fd/${fd}`).catch(() => '')) ===
      `socket:[${found.inode}]`
        ? pid
        : null
    )
  );
  return [...new Set(holding.filter((pid) => pid !== null))];
};

/** One end of a socket in the list of `lsof`. */
interface End extends Holder {
  address: string;
  name: string;
}

/**
 * The unix sockets in what `lsof -nP -U -F0pfdn` prints: fields that end
 * with NUL, each starting with its letter. p: a process; f: a descriptor,
 * which starts an end; d: the address of the end on macOS; n: its name, for a
 * connected end "->" and the address of the other end. A name, which can be
 * a path, cannot hold a NUL, so it cannot make up fields.
 */
export const endsIn = (listing: string): End[] => {
  const ends: End[] = [];
  let pid = 0;
  for (const field of listing.split('\0')) {
    const text = field.replace(/^\n/, '');
    const value = text.slice(1);
    const end = ends.at(-1);
    if (text[0] === 'p') pid = Number(value) || 0;
    else if (text[0] === 'f')
      ends.push({ pid, fd: Number.parseInt(value, 10), address: '', name: '' });
    else if (text[0] === 'd' && end) end.address = value;
    else if (text[0] === 'n' && end) end.name = value;
  }
  return ends.filter((e) => e.pid && !Number.isNaN(e.fd));
};

/**
 * The holders of the other end of one of ours: the ends that point to ours, or
 * that ours points to. The other end may be in this process too, as in tests.
 */
export const peerIn = (ends: End[], pid: number, fd: number) => {
  const mine = ends.find((e) => e.pid === pid && e.fd === fd);
  if (!mine?.address.startsWith('0x')) return [];
  const theirs = ends.filter(
    (e) =>
      e !== mine &&
      e.address !== mine.address &&
      e.address.startsWith('0x') &&
      (e.name === `->${mine.address}` || `->${e.address}` === mine.name)
  );
  return [...new Set(theirs.map((e) => e.pid))];
};

/**
 * The fields are one argument with `-F`: as an argument of its own, `lsof`
 * takes `pfdn` for a file, lists nothing, and nobody is let in.
 */
export const LSOF_ARGS = ['-nP', '-U', '-F0pfdn'];

/** macOS: `lsof` shows our end's address, and the other end points to it. */
const macPeer: PeerOf = async (socket) => {
  const fd = fdOf(socket);
  if (fd < 0) throw new Error('the connection has closed');
  const { stdout } = await run('lsof', LSOF_ARGS);
  return peerIn(endsIn(stdout), process.pid, fd);
};

/** The parents of a process, the nearest first, up to the first process. */
const parentsOf = async (pid: number) => {
  const parent = new Map<number, number>();
  if (process.platform === 'linux') {
    for (let at = pid; at > 1 && parent.size < 64; ) {
      const up = await parentOf(at);
      if (!up) break;
      parent.set(at, up);
      at = up;
    }
  } else {
    const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=']);
    for (const line of stdout.trim().split('\n')) {
      const [child, up] = line.trim().split(/\s+/).map(Number);
      if (child && up) parent.set(child, up);
    }
  }
  const chain: number[] = [];
  for (let at = parent.get(pid); at && chain.length < 64; at = parent.get(at))
    chain.push(at);
  return chain;
};

/** Linux: field 4 of stat, after the name in brackets, which may hold anything. */
const parentOf = async (pid: number | 'self') => {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
  return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) || 0;
};

const groupOf = async (pid: number | 'self') =>
  (await readFile(`/proc/${pid}/cgroup`, 'utf8').catch(() => '')).trim();

/**
 * Linux: the group of the service, when systemd started it as a unit of its
 * own: then all that it started stays in it, also what left its parents
 * behind, and a terminal is never in it. A service that something else started
 * (a development service in a terminal, or below another service) has none.
 */
const serviceGroup = (async () => {
  if (process.platform !== 'linux') return null;
  const own = await groupOf('self');
  if (!/\.service$/.test(own)) return null;
  const up = await parentOf('self');
  const name = (
    await readFile(`/proc/${up}/comm`, 'utf8').catch(() => '')
  ).trim();
  return name === 'systemd' ? own : null;
})();

export const PEER_OF: PeerOf | null =
  process.platform === 'linux'
    ? linuxPeer
    : process.platform === 'darwin'
      ? macPeer
      : null;

/**
 * Who is at the other end of a connection to the socket. `programs`: the
 * process of each open session, by thread. Not known for sure: not the person.
 */
export const callingOn = async (
  socket: Socket,
  programs: () => { id: string; pid?: number }[],
  peerOf: PeerOf | null = PEER_OF,
  group: Promise<string | null> = serviceGroup
): Promise<Calling> => {
  if (!peerOf)
    return {
      kind: 'unknown',
      why: 'this system does not say which process calls',
    };
  let pids: number[];
  try {
    pids = await peerOf(socket);
  } catch (error) {
    return { kind: 'unknown', why: (error as Error).message };
  }
  if (!pids.length)
    return { kind: 'unknown', why: 'the process that calls cannot be found' };
  const open = programs();
  const ids = new Set<string>();
  // Each holder of the other end: if any runs for a thread, a thread calls.
  for (const pid of pids) {
    const chain = [pid, ...(await parentsOf(pid).catch(() => []))];
    for (const at of chain) {
      const found = open.filter((p) => p.pid === at);
      for (const { id } of found) ids.add(id);
      if (found.length) break;
    }
  }
  if (ids.size) return { kind: 'thread', ids: [...ids] };
  const own = await group;
  if (own)
    for (const pid of pids)
      if ((await groupOf(pid)) === own)
        return {
          kind: 'unknown',
          why: 'a process that it started, but for no open thread',
        };
  return { kind: 'person' };
};
