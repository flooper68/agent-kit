import { readdir, readFile } from 'node:fs/promises';
import { availableParallelism, platform } from 'node:os';
import type { Use } from '@agent-kit/protocol';
import { runProgram } from '../system.ts';

// What the programs of threads use. Only numbers leave this file: no names, no
// paths and no arguments, which can hold secrets.

export interface Process {
  pid: number;
  parent: number;
  /** When it was started. A number is used again, with another start. */
  started: string;
  /** Seconds of one core since then. */
  seconds: number;
}

/** The agent's program of one or more threads. */
export interface Root {
  key: string;
  pid: number;
}

/** `8:59.78`, or with hours before it. */
const secondsOf = (time: string) =>
  time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

/** From `ps -axo pid=,ppid=,time=,lstart=`. */
export const macProcesses = (ps: string): Process[] =>
  ps.split('\n').flatMap((line) => {
    const found = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    return found
      ? {
          pid: Number(found[1]),
          parent: Number(found[2]),
          seconds: secondsOf(found[3]!),
          started: found[4]!,
        }
      : [];
  });

/** Of `/proc/<pid>/stat`. Linux counts time in hundredths of a second. */
export function linuxProcess(stat: string): Process | undefined {
  // The name is in brackets, and can hold anything.
  const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  if (rest.length < 20) return undefined;
  return {
    pid: parseInt(stat),
    parent: Number(rest[1]),
    seconds: (Number(rest[11]) + Number(rest[12])) / 100,
    started: rest[19]!,
  };
}

/** One listing of all processes. */
const listProcesses = async (): Promise<Process[]> => {
  if (platform() === 'darwin') {
    const columns = 'pid=,ppid=,time=,lstart=';
    return macProcesses(
      (await runProgram('/bin/ps', ['-axo', columns])).output
    );
  }
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
  const all = await Promise.all(
    // One may end in between.
    pids.map((pid) => readFile(`/proc/${pid}/stat`, 'utf8').catch(() => ''))
  );
  return all.flatMap((stat) => linuxProcess(stat) ?? []);
};

/** From `footprint -f bytes`: what Activity Monitor calls memory. */
export const footprints = (text: string) =>
  new Map(
    [...text.matchAll(/\[(\d+)\]:[^\n]*Footprint: (\d+) B/g)].map(
      ([, pid, bytes]) => [Number(pid), Number(bytes)]
    )
  );

/** In bytes. What is shared with other processes does not count twice. */
async function readMemory(pids: number[]): Promise<Map<number, number>> {
  if (!pids.length) return new Map();
  if (platform() === 'darwin') {
    const { output } = await runProgram('/usr/bin/nice', [
      '-n',
      '19',
      '/usr/bin/footprint',
      '--noCategories',
      '-f',
      'bytes',
      ...pids.map(String),
    ]);
    return footprints(output);
  }
  const memory = new Map<number, number>();
  for (const pid of pids) {
    const text = await readFile(`/proc/${pid}/smaps_rollup`, 'utf8').catch(
      () => ''
    );
    // Shared memory, divided by those who share it.
    const share = /^Pss:\s+(\d+) kB/m.exec(text)?.[1];
    if (share) memory.set(pid, Number(share) * 1024);
  }
  return memory;
}

/** The program of each root, and everything it started that is still below it. */
export function treesOf(roots: Root[], all: Process[], service: number) {
  const below = new Map<number, Process[]>();
  for (const process of all) {
    const beside = below.get(process.parent);
    if (beside) beside.push(process);
    else below.set(process.parent, [process]);
  }
  return new Map(
    roots.map(({ key, pid }) => {
      // Only the service starts them. Another parent means another program.
      const tree = all.filter((p) => p.pid === pid && p.parent === service);
      for (const process of tree) tree.push(...(below.get(process.pid) ?? []));
      return [key, tree];
    })
  );
}

const idOf = ({ pid, started }: Process) => `${pid} ${started}`;
/** The memory takes the most time, so it may use a twentieth of it at most. */
const REST = 20;

export function createProcessReader(
  deps: {
    list: () => Promise<Process[]>;
    memory: (pids: number[]) => Promise<Map<number, number>>;
    cores: number;
    service: number;
    now: () => number;
  } = {
    list: listProcesses,
    memory: readMemory,
    cores: availableParallelism(),
    service: process.pid,
    now: () => performance.now(),
  }
) {
  let before: { at: number; seconds: Map<string, number> } | null = null;
  let memory = new Map<string, number>();
  let nextMemory = -Infinity;

  /** `since`: an older measurement says too little about now. */
  return async (roots: Root[], since: number): Promise<Record<string, Use>> => {
    if (!roots.length) {
      before = null;
      return {};
    }
    const all = await deps.list();
    const at = deps.now();
    const last = before && at - before.at < since ? before : null;
    const trees = treesOf(roots, all, deps.service);
    const ours = [...trees.values()].flat();
    // Of all, so that one that comes later is known to be new.
    before = { at, seconds: new Map(all.map((p) => [idOf(p), p.seconds])) };

    if (at >= nextMemory) {
      const read = await deps.memory(ours.map((p) => p.pid));
      memory = new Map(
        ours.flatMap((p) => {
          const bytes = read.get(p.pid);
          return bytes === undefined ? [] : [[idOf(p), bytes]];
        })
      );
      const end = deps.now();
      nextMemory = end + (end - at) * REST;
    }

    const sum = (values: (number | undefined)[]) => {
      const known = values.filter((v) => v !== undefined);
      return known.length ? known.reduce((a, b) => a + b, 0) : undefined;
    };
    return Object.fromEntries(
      [...trees].map(([key, tree]): [string, Use] => [
        key,
        {
          processor:
            last && tree.length
              ? (sum(
                  tree.map((p) =>
                    Math.max(0, p.seconds - (last.seconds.get(idOf(p)) ?? 0))
                  )
                )! /
                  ((at - last.at) / 1000) /
                  deps.cores) *
                100
              : undefined,
          memory: sum(tree.map((p) => memory.get(idOf(p)))),
        },
      ])
    );
  };
}
