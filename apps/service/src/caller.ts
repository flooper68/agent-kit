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

const run = promisify(execFile);

/** The process that has the other end of a socket connection, if it can be known. */
type PeerOf = (socket: Socket) => Promise<number | null>;

/** Who calls. `unknown`: started by the service, but for no thread that is open now. */
export type Calling =
  | { kind: 'person' }
  | { kind: 'thread'; id: string }
  | { kind: 'unknown' };

const fdOf = (socket: Socket) =>
  (socket as unknown as { _handle?: { fd?: number } })._handle?.fd ?? -1;

/** Linux: the inode of our end, then `ss`, which knows the peer of each end. */
const linuxPeer: PeerOf = async (socket) => {
  const fd = fdOf(socket);
  if (fd < 0) return null;
  const link = await readlink(`/proc/self/fd/${fd}`);
  const own = /^socket:\[(\d+)\]$/.exec(link)?.[1];
  if (!own) return null;
  const { stdout } = await run('ss', ['-xpnH'], { maxBuffer: 16 << 20 });
  return peerInSs(stdout, own);
};

/**
 * In what `ss -xpnH` prints, each end is "<inode> * <peer inode>" after its
 * address, which may have spaces, and then the processes that hold it.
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
    const pid = /pid=(\d+)/.exec(words.slice(at + 3).join(' '))?.[1];
    return {
      inode: words[at]!,
      peer: words[at + 2]!,
      pid: Number(pid) || null,
    };
  });
  const peer = ends.find((e) => e.inode === own)?.peer;
  return ends.find((e) => e.inode === peer && e.peer === own)?.pid ?? null;
};

/** One end of a socket in the list of `lsof`. */
interface End {
  pid: number;
  fd: number;
  address: string;
  name: string;
}

/**
 * The unix sockets in what `lsof -nP -U` prints: COMMAND PID USER FD TYPE
 * DEVICE SIZE/OFF [NODE] NAME. On macOS DEVICE is the address of the end, and
 * the NAME of a connected end is "->" and the address of the other end.
 */
export const endsIn = (listing: string): End[] =>
  listing.split('\n').flatMap((line) => {
    const words = line.trim().split(/\s+/);
    // The name of the command may have spaces: count from the type.
    const at = words.indexOf('unix');
    if (at < 4) return [];
    const pid = Number(words[at - 3]);
    const fd = Number.parseInt(words[at - 1]!, 10);
    const address = words[at + 1] ?? '';
    if (!pid || Number.isNaN(fd) || !address.startsWith('0x')) return [];
    const name =
      words.slice(at + 2).find((w) => w.startsWith('->')) ?? words.at(-1) ?? '';
    return { pid, fd, address, name };
  });

/** The other end of one of ours: the end that points to ours, or that ours points to. */
export const peerIn = (ends: End[], pid: number, fd: number) => {
  const mine = ends.find((e) => e.pid === pid && e.fd === fd);
  if (!mine) return null;
  const theirs = ends.find(
    (e) =>
      e.pid !== pid &&
      (e.name === `->${mine.address}` || `->${e.address}` === mine.name)
  );
  return theirs?.pid ?? null;
};

/** macOS: `lsof` shows our end's address, and the other end points to it. */
const macPeer: PeerOf = async (socket) => {
  const fd = fdOf(socket);
  if (fd < 0) return null;
  const { stdout } = await run('lsof', ['-nP', '-U'], { maxBuffer: 16 << 20 });
  return peerIn(endsIn(stdout), process.pid, fd);
};

/** The parents of a process, the nearest first, up to the first process. */
const parentsOf = async (pid: number) => {
  const parent = new Map<number, number>();
  if (process.platform === 'linux') {
    for (let at = pid; at > 1 && parent.size < 64; ) {
      // Field 4 of stat, after the name in brackets, which may hold anything.
      const stat = await readFile(`/proc/${at}/stat`, 'utf8').catch(() => '');
      const up = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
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

/**
 * Linux: a service that runs as a unit of systemd keeps all that it started in
 * its own group, also what left its parents behind. A terminal is never in it.
 */
const inServiceGroup = async (pid: number) => {
  if (process.platform !== 'linux') return false;
  const group = async (of: number | 'self') =>
    (await readFile(`/proc/${of}/cgroup`, 'utf8').catch(() => '')).trim();
  const own = await group('self');
  return /\.service$/.test(own) && (await group(pid)) === own;
};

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
  peerOf: PeerOf | null = PEER_OF
): Promise<Calling> => {
  let pid: number | null = null;
  try {
    pid = (await peerOf?.(socket)) ?? null;
  } catch {
    // Without the tool that says it, nobody is taken for the person.
  }
  if (!pid) return { kind: 'unknown' };
  const chain = [pid, ...(await parentsOf(pid).catch(() => []))];
  const open = programs();
  for (const at of chain) {
    const found = open.find((p) => p.pid === at);
    if (found) return { kind: 'thread', id: found.id };
  }
  if (await inServiceGroup(pid)) return { kind: 'unknown' };
  return { kind: 'person' };
};
